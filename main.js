"use strict";

/*
 * Created with @iobroker/create-adapter v3.1.2
 */

const utils = require("@iobroker/adapter-core");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const SunCalc = require("suncalc");

const {
	I18N_WEEKDAYS,
	I18N_DESCRIPTIONS,
	I18N_MOON_PHASES,
	I18N_POLLEN_LEVELS,
	I18N_SUMMARY,
	I18N_WARNINGS,
	I18N_CHART,
	I18N_DAILY_IMAGE,
} = require("./lib/i18n");
const { buildChartWidget, hasLightText } = require("./lib/chart-widget");
const { buildNowcast, isSnow, THUNDER_LP } = require("./lib/nowcast");
const { sendToMessenger, listMessengers, MESSENGERS, adapterOf } = require("./lib/messengers");
const {
	DEFAULT_LAYOUT,
	THEMES,
	collectDailyData,
	buildDailyImageSvg,
	renderPng,
	analyzeIcon,
	nextDailyImageTime,
} = require("./lib/daily-image");

/** categories that are warnings: higher priority for messengers that have one */
const ALERT_CATEGORIES = new Set(["official_warning", "storm", "thunderstorm"]);

const ICONS = {
	0: "☀️",
	1: "🌤️",
	2: "⛅",
	3: "⛅",
	45: "🌫️",
	48: "🌫️",
	51: "🌦️",
	53: "🌦️",
	55: "🌧️",
	56: "🌨️",
	57: "🌨️",
	61: "🌦️",
	63: "🌧️",
	65: "🌧️",
	66: "🌧️",
	67: "🌧️",
	71: "❄️",
	73: "❄️",
	75: "❄️",
	77: "❄️",
	80: "🌦️",
	81: "🌧️",
	82: "🌧️",
	85: "❄️",
	86: "❄️",
	95: "⛈️",
	96: "⛈️",
	99: "⛈️",
};

// Precipitation type codes
const RAIN_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);

const WALLPAPER_TEMPLATE_PATH = path.join(__dirname, "lib", "wallpaper-template.html");
/**
 * Date as local time of a timezone in the format Open-Meteo uses for sunrise/sunset ("YYYY-MM-DDTHH:MM").
 *
 * @param {Date} date - point in time
 * @param {string} [timeZone] - IANA timezone of the Open-Meteo response (handles DST per date)
 * @param {number} [offsetSeconds] - fallback: utc_offset_seconds of the response
 * @returns {string} local time
 */
function localIsoMinute(date, timeZone, offsetSeconds) {
	try {
		if (timeZone && timeZone !== "auto") {
			// "sv-SE" formats as "YYYY-MM-DD HH:MM"
			return new Intl.DateTimeFormat("sv-SE", {
				timeZone,
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit",
				hourCycle: "h23",
			})
				.format(date)
				.replace(" ", "T");
		}
	} catch {
		// unknown timezone: fall back to the fixed offset
	}
	return new Date(date.getTime() + (Number(offsetSeconds) || 0) * 1000).toISOString().slice(0, 16);
}

// Screensaver warning banner: at most this many (grouped) warnings, the rest as "+N more"
const WALLPAPER_WARN_MAX = 3;
const WARN_MORE = new Map(
	Object.entries({
		en: "+{n} more",
		de: "+{n} weitere",
		ru: "+{n} ещё",
		pt: "+{n} mais",
		nl: "+{n} meer",
		fr: "+{n} de plus",
		it: "+{n} altri",
		es: "+{n} más",
		pl: "+{n} więcej",
		uk: "+{n} ще",
		"zh-cn": "另有 {n} 条",
	}),
);

// Heading of the warning modal in the widgets, per system language
const WARN_TITLE = new Map(
	Object.entries({
		en: "Official warnings",
		de: "Amtliche Warnungen",
		ru: "Официальные предупреждения",
		pt: "Avisos oficiais",
		nl: "Officiële waarschuwingen",
		fr: "Alertes officielles",
		it: "Avvisi ufficiali",
		es: "Avisos oficiales",
		pl: "Oficjalne ostrzeżenia",
		uk: "Офіційні попередження",
		"zh-cn": "官方预警",
	}),
);
let wallpaperTemplateCache = null;

// WMO-Rohcode (0-99) auf die 8 Wetterlagen-Buckets der Wallpaper-Animation abbilden.
function mapWmoToWallpaperBucket(code) {
	if (code === 0) {
		return 0;
	}
	if ([1, 2, 3].includes(code)) {
		return 2;
	}
	if ([45, 48].includes(code)) {
		return 45;
	}
	if ([51, 53, 55, 56, 57].includes(code)) {
		return 51;
	}
	if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) {
		return 63;
	}
	if (SNOW_CODES.has(code)) {
		return 73;
	}
	if (code === 95) {
		return 95;
	}
	if ([96, 99].includes(code)) {
		return 99;
	}
	return 2;
}

// 0 = Nacht, 100 = Sonnenhoechststand - aus den echten Sonnenauf-/-untergangszeiten
// des Ortes berechnet, nicht aus einer fest programmierten Uhrzeit.
//
// Open-Meteo liefert sunrise/sunset als "naive" lokale Zeit OHNE Zeitzonen-Kennung
// (z.B. "2026-09-09T06:53" fuer Europe/Berlin, siehe utc_offset_seconds in derselben
// Antwort). new Date(sunriseIso) wuerde das als lokale Zeit DES HOST-SYSTEMS
// interpretieren, nicht als die des Ortes - laeuft der ioBroker-Host in einer
// anderen Zeitzone als der konfigurierte Ort (z.B. Host auf UTC, Ort Europe/Berlin),
// verschiebt sich "ist gerade Tag oder Nacht?" dadurch um die Zeitzonendifferenz.
// Live beobachtet: real taghell, Wallpaper zeigte trotzdem Nacht. Fix: String erst
// als UTC parsen ("Z" anhaengen), dann um den echten UTC-Offset des Ortes (aus
// derselben Open-Meteo-Antwort) zurueckrechnen - danach mit Date.now() (immer
// echte UTC-Epoch, unabhaengig von der Host-Systemzeitzone) sicher vergleichbar.
// Fruehere Version bildete den Fortschritt zwischen Sonnenauf- und -untergang per
// sin(progress*PI) ab - das steigt/faellt ueber den GANZEN Tag hinweg und erreicht
// 100 nur exakt zum Sonnenhoechststand (Mittag). In der Praxis war es dadurch noch
// ~1-2 Stunden nach echtem Sonnenaufgang "sehr dunkel" im Wallpaper, obwohl es
// draussen laengst richtig hell ist - echte Tageshelligkeit steigt viel schneller
// (innerhalb weniger Dutzend Minuten Daemmerung) auf ihr Maximum und bleibt dann bis
// kurz vor Sonnenuntergang etwa gleich hell, statt einer Parabel ueber den ganzen Tag
// zu folgen. Stattdessen jetzt ein Trapez: linear von 0 auf 100 waehrend der
// Daemmerung nach Sonnenaufgang, Plateau bei 100 tagsueber, linear zurueck auf 0
// waehrend der Daemmerung vor Sonnenuntergang.
const WALLPAPER_TWILIGHT_MINUTES = 45;

function wallpaperTimeOfDayValue(sunriseIso, sunsetIso, utcOffsetSeconds) {
	if (!sunriseIso || !sunsetIso) {
		return 50;
	}
	const offsetMs = (utcOffsetSeconds || 0) * 1000;
	const now = Date.now();
	const sr = new Date(`${sunriseIso}Z`).getTime() - offsetMs;
	const ss = new Date(`${sunsetIso}Z`).getTime() - offsetMs;
	if (Number.isNaN(sr) || Number.isNaN(ss) || now < sr || now > ss) {
		return 5;
	}
	const minutesSinceSunrise = (now - sr) / 60000;
	const minutesUntilSunset = (ss - now) / 60000;
	const brightness = Math.min(
		1,
		minutesSinceSunrise / WALLPAPER_TWILIGHT_MINUTES,
		minutesUntilSunset / WALLPAPER_TWILIGHT_MINUTES,
	);
	return Math.round(Math.max(0, brightness) * 100);
}

// Muss zu WallpaperConfig in src-admin/src/types.ts passen (Defaults dort und in
// io-package.json native.wallpaper identisch halten).
const WALLPAPER_POSITIONS = ["top-left", "top-right", "bottom-left", "bottom-right"];

const DEFAULT_WALLPAPER_CONFIG = {
	position: "bottom-left",
	showLocation: true,
	showTemperature: true,
	showWindDirection: false,
	showWindSpeed: false,
	fontSize: 17,
	textColor: "#ffffff",
	bgColor: "#0f172a",
	bgOpacity: 55,
	edgeMargin: 12,
	warnEnabled: true,
	warnTextColor: "#ff5252",
	warnFontSize: 20,
	carouselEnabled: false,
	timeEnabled: false,
	timePosition: "top-left",
	timeTextColor: "#ffffff",
	timeBgColor: "#0f172a",
	timeBgOpacity: 55,
	timeFontSize: 24,
	timeEdgeMargin: 12,
};

// Abstand vom Bildschirmrand ist jetzt konfigurierbar (edgeMargin) statt fest 12px.
function wallpaperPositionCss(position, edgeMargin) {
	const margin = Math.max(0, Math.min(100, Number(edgeMargin) || 0));
	const [vertical, horizontal] = (position || "bottom-left").split("-");
	return `${vertical}:${margin}px;${horizontal}:${margin}px;`;
}

function escapeHtmlText(str) {
	return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Fuer's Einbetten eines HTML-Strings als JS-String-Literal (Startwert direkt im
// Script, siehe __OVERLAY_HTML_JS__) - der String selbst enthaelt "..." von den
// HTML-Attributen, die sonst das umschliessende JS-String-Literal aufbrechen wuerden.
function toJsStringLiteral(str) {
	return String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function hexToRgba(hex, opacityPercent) {
	const clean = /^#[0-9a-fA-F]{6}$/.test(hex || "") ? hex : "#0f172a";
	const r = parseInt(clean.slice(1, 3), 16);
	const g = parseInt(clean.slice(3, 5), 16);
	const b = parseInt(clean.slice(5, 7), 16);
	const opacity = Math.max(0, Math.min(100, Number(opacityPercent) || 0)) / 100;
	return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

/**
 * Baut den HTML-Block fuer die Info-Anzeige (Ort/Temperatur/Windrichtung/-staerke)
 * im Wallpaper, konfigurierbar ueber den Admin-Tab "Wallpaper" (Position, welche
 * Felder, Farben, Schriftgroesse). Gibt "" zurueck, wenn kein Feld aktiviert ist.
 *
 * @param {object} rawConfig - native.wallpaper (kann unvollstaendig/undefined sein, z.B. bei alten Configs)
 * @param {string} locationName - Anzeigename des Ortes
 * @param {string} tempText - fertig formatierter Temperaturtext, z.B. "18.3°C"
 * @param {string} windDirText - Windrichtung als Kompasstext, z.B. "NW"
 * @param {string} windSpeedText - fertig formatierter Windgeschwindigkeitstext
 * @returns {string} fertiger HTML-Block oder "" wenn kein Feld aktiviert ist
 */
function buildWallpaperOverlayHtml(rawConfig, locationName, tempText, windDirText, windSpeedText) {
	const config = { ...DEFAULT_WALLPAPER_CONFIG, ...(rawConfig || {}) };
	const fields = [];
	if (config.showLocation) {
		fields.push(escapeHtmlText(locationName));
	}
	if (config.showTemperature && tempText) {
		fields.push(escapeHtmlText(tempText));
	}
	if (config.showWindDirection && windDirText) {
		fields.push(escapeHtmlText(windDirText));
	}
	if (config.showWindSpeed && windSpeedText) {
		fields.push(escapeHtmlText(windSpeedText));
	}
	if (fields.length === 0) {
		return "";
	}
	const posCss = wallpaperPositionCss(config.position, config.edgeMargin);
	const fontSize = Math.max(10, Math.min(100, Number(config.fontSize) || 17));
	const textColor = /^#[0-9a-fA-F]{6}$/.test(config.textColor || "") ? config.textColor : "#ffffff";
	const background = hexToRgba(config.bgColor, config.bgOpacity);
	return `<div class="info-overlay" data-edge="${config.position}" style="${posCss}color:${textColor};font-size:${fontSize}px;background:${background};">${fields.join(" · ")}</div>`;
}

/**
 * Baut die Uhrzeit-Anzeige als eigenstaendiges, unabhaengig positionierbares Element
 * (eigene Position/Farben/Groesse/Randabstand, Admin-Tab "Wallpaper" -> "Uhrzeit").
 * Enthaelt nur einen leeren Platzhalter-Span - der wird im Browser per setInterval()
 * sekuendlich befuellt (siehe Template), da eine serverseitig gebackene Uhrzeit sonst
 * zwischen zwei Refreshs (5-60 Min.) einfach stehen bliebe statt wirklich live zu sein.
 *
 * @param {object} rawConfig - native.wallpaper (kann unvollstaendig/undefined sein)
 * @returns {string} fertiger HTML-Block oder "" wenn deaktiviert
 */
function buildWallpaperClockHtml(rawConfig) {
	const config = { ...DEFAULT_WALLPAPER_CONFIG, ...(rawConfig || {}) };
	if (!config.timeEnabled) {
		return "";
	}
	const posCss = wallpaperPositionCss(config.timePosition, config.timeEdgeMargin);
	const fontSize = Math.max(10, Math.min(100, Number(config.timeFontSize) || 24));
	const textColor = /^#[0-9a-fA-F]{6}$/.test(config.timeTextColor || "") ? config.timeTextColor : "#ffffff";
	const background = hexToRgba(config.timeBgColor, config.timeBgOpacity);
	return `<div class="info-overlay" data-edge="${config.timePosition}" style="${posCss}color:${textColor};font-size:${fontSize}px;background:${background};"><span id="wallpaperClock"></span></div>`;
}

/**
 * Baut den Warnungs-Banner (oben, volle Breite) fuer aktive amtliche Wetterwarnungen
 * (dieselbe Quelle wie die Warn-Badges der Widgets, this.getActiveWarnings()). Bewusst
 * als Text statt als roter Rahmen/Puls - Farbe/Groesse ueber den Admin-Tab "Wallpaper"
 * einstellbar. Gibt "" zurueck, wenn deaktiviert oder keine Warnung aktiv ist.
 *
 * @param {object} rawConfig - native.wallpaper (kann unvollstaendig/undefined sein)
 * Gleiche Ueberschriften werden zusammengefasst ("… (2)"), die hoechste Warnstufe steht
 * vorne, hoechstens WALLPAPER_WARN_MAX Eintraege plus "+N weitere"; der Text ist
 * auf 2 Zeilen begrenzt, damit das Band nie einen grossen Teil des Bildes verdeckt.
 * @param {object} rawConfig - native.wallpaper (kann unvollstaendig/undefined sein)
 * @param {Array<{headline: string, level: number}>} warnings - siehe getActiveWarnings()
 * @param {string} [lang] - Systemsprache fuer "+N weitere"
 * @returns {string} fertiger HTML-Block oder ""
 */
function buildWallpaperWarningHtml(rawConfig, warnings, lang = "en") {
	const config = { ...DEFAULT_WALLPAPER_CONFIG, ...(rawConfig || {}) };
	if (!config.warnEnabled || !warnings || warnings.length === 0) {
		return "";
	}
	const textColor = /^#[0-9a-fA-F]{6}$/.test(config.warnTextColor || "") ? config.warnTextColor : "#ff5252";
	const fontSize = Math.max(10, Math.min(100, Number(config.warnFontSize) || 20));
	// gleiche Ueberschriften zusammenfassen, hoechste Stufe zuerst (stabil: sonst Reihenfolge des DWD)
	const byHeadline = new Map();
	for (const w of warnings) {
		const headline = String(w.headline || "");
		const g = byHeadline.get(headline);
		if (g) {
			g.count++;
			g.level = Math.max(g.level, w.level || 0);
		} else {
			byHeadline.set(headline, { headline, count: 1, level: w.level || 0 });
		}
	}
	const groups = [...byHeadline.values()].sort((a, b) => b.level - a.level);
	const shown = groups.slice(0, WALLPAPER_WARN_MAX);
	const text = shown.map(g => `${escapeHtmlText(g.headline)}${g.count > 1 ? ` (${g.count})` : ""}`).join(" · ");
	const rest = groups.length - shown.length;
	const l = String(lang || "en").toLowerCase();
	const more =
		rest > 0
			? String(WARN_MORE.get(l) || WARN_MORE.get(l.split("-")[0]) || WARN_MORE.get("en")).replace(
					"{n}",
					String(rest),
				)
			: "";
	// Automatisch gegenueber der Info-Anzeige platzieren, damit sich beide nie
	// ueberlappen: steht die Info-Anzeige oben (top-left/top-right), geht die
	// Warnung nach unten, und umgekehrt - keine eigene Einstellung dafuer noetig.
	const verticalCss = (config.position || "bottom-left").startsWith("top") ? "bottom:0;" : "top:0;";
	return (
		`<div class="warning-banner" style="${verticalCss}color:${textColor};font-size:${fontSize}px;display:flex;justify-content:center;align-items:center;gap:0.5em;">` +
		`<span style="min-width:0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden;">⚠ ${text}</span>` +
		`${more ? `<span style="flex:none;white-space:nowrap;opacity:0.85;">${more}</span>` : ""}</div>`
	);
}

// Meteorologische Windrichtung (Grad, "kommt aus") in eine horizontale Drift fuer die
// 2D-Seitenansicht der Regen-/Nebel-Partikel umgerechnet - Nord/Sued-Anteil laesst sich
// in einer reinen Seitenansicht nicht sinnvoll darstellen, daher nur der Ost/West-Anteil
// (Sinus der Blaswinkel-Richtung) skaliert mit der Windstaerke.
function wallpaperWindDrift(windDirDeg, windSpeedRaw) {
	if (windDirDeg == null || windSpeedRaw == null) {
		return 0;
	}
	const blowsToRad = ((windDirDeg + 180) % 360) * (Math.PI / 180);
	const eastWestFactor = Math.sin(blowsToRad);
	return Math.max(-20, Math.min(20, eastWestFactor * (windSpeedRaw / 5)));
}

// Skaliert die Partikelzahl/-intensitaet an der echten Niederschlagsmenge (mm), statt
// immer dieselbe feste Zahl je WMO-Bucket zu nehmen - 1.0 = wie im Original, mehr/weniger
// je nachdem wie viel es laut Messwert tatsaechlich regnet/schneit.
function wallpaperPrecipScale(precipAmount) {
	if (precipAmount == null || precipAmount <= 0) {
		return 1;
	}
	return Math.max(0.5, Math.min(2.5, 0.6 + precipAmount * 0.3));
}

// Diese suncalc-Version (2.0.1) gibt azimuth/altitude in GRAD zurueck (0=Nord, im
// Uhrzeigersinn), nicht in Radiant wie die allgemeine SunCalc-Doku nahelegt - direkt
// am Quellcode geprueft (azimuth() / altitude() Helper teilen intern durch "rad").
//
// Die echte Altitude/Azimut 1:1 auf den ganzen Bildschirm gemappt sah in der Praxis
// schlecht aus: das Objekt kann dabei mitten im Bild oder ploetzlich am unteren Rand
// auftauchen. Stattdessen eine dekorative, aber an der echten Position orientierte
// Wanderung, die IMMER im oberen Bildschirmbereich bleibt und ueber die
// Sichtbarkeitsdauer von rechts (Aufgang) nach links (Untergang) zieht - dafuer wird
// nur der Azimut benutzt: Aufgang liegt ungefaehr bei Azimut 90 (Ost), Kulmination
// bei 180 (Sued), Untergang bei 270 (West); daraus ergibt sich ein Fortschritt 0..1
// fuer eine flache Bogenkurve nahe der Oberkante. x geht bewusst ueber 0..1 hinaus
// (bis leicht negativ/ueber 1), damit Sonne/Mond wirklich rechts ins Bild hinein- und
// links wieder herausfliegen, statt bei 8%/92% Bildbreite abrupt stehenzubleiben.
// Sonne und Mond nutzen bewusst dieselbe Kurve fuer eine einheitliche Optik. Ob das
// Objekt ueberhaupt sichtbar ist, bleibt echte Altitude.
function wallpaperArcPosition(pos) {
	const azDeg = ((pos.azimuth % 360) + 360) % 360;
	const progress = Math.max(0, Math.min(1, (azDeg - 90) / 180));
	return {
		x: 1.08 - progress * 1.16,
		y: 0.22 - Math.sin(progress * Math.PI) * 0.12,
		visible: pos.altitude > 0,
	};
}

function wallpaperSunPosition(lat, lon) {
	if (lat == null || lon == null) {
		return { x: 0.78, y: 0.22, visible: true };
	}
	return wallpaperArcPosition(SunCalc.getPosition(new Date(), lat, lon));
}

function wallpaperMoonPosition(lat, lon) {
	if (lat == null || lon == null) {
		return { x: 0.2, y: 0.15, visible: false };
	}
	return wallpaperArcPosition(SunCalc.getMoonPosition(new Date(), lat, lon));
}

/**
 * Berechnet die Anzeigewerte des Wallpapers aus den Rohdaten - einmal hier, damit
 * sowohl das gebackene HTML als auch die kleine Begleit-JSON-Datei (die das HTML
 * selbst per fetch() nachlaedt) exakt dieselben Werte verwenden.
 *
 * @param {object} p - Parameter
 * @param {number} p.wmoCode - aktueller WMO-Wettercode
 * @param {string} p.sunriseIso - Sonnenaufgang heute (ISO-Zeitstempel)
 * @param {string} p.sunsetIso - Sonnenuntergang heute (ISO-Zeitstempel)
 * @param {number|null} p.temperature - aktuelle Temperatur
 * @param {string} p.tempUnit - Einheit, z.B. "°C"
 * @param {object} p.wallpaperConfig - native.wallpaper
 * @param {string} p.locationName - Anzeigename des Ortes
 * @param {number|null} p.windDirDeg - Windrichtung in Grad
 * @param {number|null} p.windSpeedRaw - Windgeschwindigkeit (schon in windUnit)
 * @param {string} p.windUnit - Einheit, z.B. "km/h"
 * @param {number|null} p.precipAmount - aktuelle Niederschlagsmenge in mm
 * @param {number|null} p.lat - Breitengrad des Ortes (fuer Sonnenposition)
 * @param {number|null} p.lon - Laengengrad des Ortes (fuer Sonnenposition)
 * @param {Array<{headline: string, level: number}>} p.warnings - siehe getActiveWarnings()
 * @param {number|null} p.utcOffsetSeconds - utc_offset_seconds aus derselben Open-Meteo-Antwort (fuer korrekte Tag/Nacht-Berechnung unabhaengig von der Host-Zeitzone)
 * @param {string} [p.lang] - Systemsprache (Warnungs-Band)
 * @returns {object} siehe Rueckgabe-Objekt
 */
function computeWallpaperValues({
	wmoCode,
	sunriseIso,
	sunsetIso,
	temperature,
	tempUnit,
	wallpaperConfig,
	locationName,
	windDirDeg,
	windSpeedRaw,
	windUnit,
	precipAmount,
	lat,
	lon,
	warnings,
	utcOffsetSeconds,
	lang,
}) {
	const tempText = temperature != null ? `${temperature}${tempUnit}` : "";
	const windDirText = windDirDeg != null ? degreesToCompass(windDirDeg) : "";
	const windSpeedText = windSpeedRaw != null ? `${Math.round(windSpeedRaw)} ${windUnit}` : "";
	// SunCalc-Mondphase (0=Neumond, 0.25=zunehmender Halbmond, 0.5=Vollmond,
	// 0.75=abnehmender Halbmond, 1=wieder Neumond) wird 1:1 als "phase" ans Template
	// gereicht - dort wird daraus wie bei einem echten Mond die beleuchtete Sichel
	// per Canvas gezeichnet (kein PNG-Icon mehr fuer das Wallpaper selbst).
	const moonIllum = SunCalc.getMoonIllumination(new Date());
	const sun = wallpaperSunPosition(lat, lon);
	const moonPos = wallpaperMoonPosition(lat, lon);
	return {
		bucket: mapWmoToWallpaperBucket(wmoCode),
		timeValue: wallpaperTimeOfDayValue(sunriseIso, sunsetIso, utcOffsetSeconds),
		tempText,
		overlayHtml: buildWallpaperOverlayHtml(wallpaperConfig, locationName, tempText, windDirText, windSpeedText),
		clockHtml: buildWallpaperClockHtml(wallpaperConfig),
		warningHtml: buildWallpaperWarningHtml(wallpaperConfig, warnings, lang),
		windDrift: wallpaperWindDrift(windDirDeg, windSpeedRaw),
		precipScale: wallpaperPrecipScale(precipAmount),
		sunX: sun.x,
		sunY: sun.y,
		sunVisible: sun.visible,
		moonPhase: moonIllum.phase,
		moonX: moonPos.x,
		moonY: moonPos.y,
		moonVisible: moonPos.visible,
		carouselEnabled: !!(wallpaperConfig || {}).carouselEnabled,
	};
}

/**
 * Baut das self-contained Wallpaper-HTML fuer einen Ort aus dem Template
 * (lib/wallpaper-template.html) - Platzhalter statt Template-Strings, damit das
 * im Template enthaltene JavaScript (das selbst massenhaft ${...} verwendet)
 * nicht versehentlich hier ausgewertet wird. Die Werte sind sowohl als
 * Startwerte eingebacken (sofort korrekt beim ersten Rendern) als auch ueber
 * die Begleit-JSON-Datei per fetch() nachladbar (siehe dataFilename) - kein
 * externer REST-Aufruf noetig, kein voller Seiten-Reload noetig.
 *
 * @param {string} locationName - Anzeigename des Ortes
 * @param {string} locId - normalisierte Orts-ID (fuers Karussell-Manifest)
 * @param {string} dataFilename - Dateiname der Begleit-JSON (liegt im selben Ordner)
 * @param {string} bgFilename - Dateiname des Hintergrundfotos (liegt im selben Ordner, siehe ensureWallpaperBackgroundPhoto())
 * @param {object} values - siehe computeWallpaperValues()
 * @returns {string} fertiges HTML-Dokument
 */
function buildWallpaperHtml(locationName, locId, dataFilename, bgFilename, values) {
	if (wallpaperTemplateCache === null) {
		wallpaperTemplateCache = fs.readFileSync(WALLPAPER_TEMPLATE_PATH, "utf8");
	}
	return wallpaperTemplateCache
		.split("__LOCATION_NAME__")
		.join(locationName)
		.split("__LOCATION_ID__")
		.join(locId)
		.split("__DATA_FILENAME__")
		.join(dataFilename)
		.split("__BG_FILENAME__")
		.join(bgFilename)
		.split("__CAROUSEL_ENABLED__")
		.join(String(values.carouselEnabled))
		.split("__WMO_BUCKET__")
		.join(String(values.bucket))
		.split("__TIME_VALUE__")
		.join(String(values.timeValue))
		.split("__WIND_DRIFT__")
		.join(String(values.windDrift))
		.split("__PRECIP_SCALE__")
		.join(String(values.precipScale))
		.split("__SUN_X__")
		.join(String(values.sunX))
		.split("__SUN_Y__")
		.join(String(values.sunY))
		.split("__SUN_VISIBLE__")
		.join(String(values.sunVisible))
		.split("__MOON_PHASE__")
		.join(String(values.moonPhase))
		.split("__MOON_X__")
		.join(String(values.moonX))
		.split("__MOON_Y__")
		.join(String(values.moonY))
		.split("__MOON_VISIBLE__")
		.join(String(values.moonVisible))
		.split("__OVERLAY_HTML_JS__")
		.join(toJsStringLiteral(values.overlayHtml))
		.split("__OVERLAY_HTML__")
		.join(values.overlayHtml)
		.split("__CLOCK_HTML_JS__")
		.join(toJsStringLiteral(values.clockHtml))
		.split("__CLOCK_HTML__")
		.join(values.clockHtml)
		.split("__WARNING_HTML_JS__")
		.join(toJsStringLiteral(values.warningHtml))
		.split("__WARNING_HTML__")
		.join(values.warningHtml);
}

const WALLPAPER_DEFAULT_BG_PATH = path.join(__dirname, "lib", "wallpaper-default-bg.jpg");

/**
 * Legt einmalig ein Standard-Hintergrundfoto fuer einen Ort an, falls dort noch
 * keins liegt (Admin -> Dateien -> openmeteo-notify.0/wallpapers/<ort>.jpg) - wird
 * NIE ueberschrieben, falls schon vorhanden, damit ein eigenes Foto des Nutzers
 * erhalten bleibt.
 *
 * @param {object} adapterInstance - this des Adapters (fuer fileExistsAsync/writeFileAsync/log/namespace)
 * @param {string} locId - normalisierte Orts-ID
 * @param {string} bgFilename - Dateiname des Hintergrundfotos
 */
async function ensureWallpaperBackgroundPhoto(adapterInstance, locId, bgFilename) {
	const relPath = `wallpapers/${bgFilename}`;
	let exists = false;
	try {
		exists = await adapterInstance.fileExistsAsync(adapterInstance.namespace, relPath);
	} catch (e) {
		adapterInstance.log.debug(
			`Konnte nicht pruefen, ob Wallpaper-Hintergrundfoto fuer ${locId} existiert: ${e.message}`,
		);
		return;
	}
	if (exists) {
		return;
	}
	try {
		const defaultPhoto = fs.readFileSync(WALLPAPER_DEFAULT_BG_PATH);
		await adapterInstance.writeFileAsync(adapterInstance.namespace, relPath, defaultPhoto);
		adapterInstance.log.info(
			`Standard-Hintergrundfoto fuer Wallpaper "${locId}" angelegt - kann in Admin -> Dateien -> ${adapterInstance.namespace}/${relPath} durch ein eigenes Foto ersetzt werden.`,
		);
	} catch (e) {
		adapterInstance.log.warn(`Standard-Hintergrundfoto fuer ${locId} konnte nicht angelegt werden: ${e.message}`);
	}
}

/**
 * Schreibt eine kleine Manifest-Datei mit allen konfigurierten Orten (id + Anzeigename)
 * neben die Wallpaper-Dateien - das Karussell (siehe Admin-Tab "Wallpaper") liest sie
 * per fetch(), um zu wissen, zwischen welchen Orten es wechseln kann. Einmal pro
 * vollem Update-Zyklus geschrieben, unabhaengig vom Erfolg einzelner Orts-Abrufe.
 *
 * @param {object} adapterInstance - this des Adapters
 * @param {Array<{name: string}>} locations - this.config.locations
 */
async function ensureWallpaperCarouselManifest(adapterInstance, locations) {
	try {
		const manifest = locations
			.map(loc => ({ id: normalizeId(loc.name), name: loc.name }))
			.filter(entry => entry.id);
		await adapterInstance.writeFileAsync(
			adapterInstance.namespace,
			"wallpapers/_locations.json",
			JSON.stringify(manifest),
		);
	} catch (e) {
		adapterInstance.log.warn(`Wallpaper-Karussell-Manifest konnte nicht geschrieben werden: ${e.message}`);
	}
}

// MeteoAlarm country feed names (ISO 3166-1 alpha-2 → feed slug)
const METEOALARM_COUNTRIES = {
	at: "austria",
	be: "belgium",
	bg: "bulgaria",
	hr: "croatia",
	cy: "cyprus",
	cz: "czechia",
	dk: "denmark",
	ee: "estonia",
	fi: "finland",
	fr: "france",
	gr: "greece",
	hu: "hungary",
	is: "iceland",
	ie: "ireland",
	il: "israel",
	it: "italy",
	lv: "latvia",
	lt: "lithuania",
	lu: "luxembourg",
	mt: "malta",
	md: "moldova",
	me: "montenegro",
	nl: "netherlands",
	mk: "north-macedonia",
	no: "norway",
	pl: "poland",
	pt: "portugal",
	ro: "romania",
	rs: "serbia",
	sk: "slovakia",
	si: "slovenia",
	es: "spain",
	se: "sweden",
	ch: "switzerland",
	tr: "turkey",
	ua: "ukraine",
	gb: "united-kingdom",
};

// MeteoAlarm severity to numeric level (mirrors DWD levels 1–4)
const METEOALARM_SEVERITY = { Minor: 1, Moderate: 2, Severe: 3, Extreme: 4 };

/**
 * Ray-casting point-in-polygon test.
 * polygonStr is a MeteoAlarm polygon string: "lat1,lon1 lat2,lon2 ..."
 *
 * @param {number} lat
 * @param {number} lon
 * @param {string} polygonStr
 * @returns {boolean}
 */
function pointInPolygon(lat, lon, polygonStr) {
	const pts = polygonStr
		.trim()
		.split(/\s+/)
		.map(p => p.split(",").map(Number));
	let inside = false;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const [xi, yi] = pts[i];
		const [xj, yj] = pts[j];
		if (yi > lon !== yj > lon && lat < ((xj - xi) * (lon - yi)) / (yj - yi) + xi) {
			inside = !inside;
		}
	}
	return inside;
}

/**
 * Normalizes a location name to a valid ioBroker object ID segment
 *
 * @param {string} name - Location name
 * @returns {string} Normalized ID string safe for use as ioBroker object ID
 */
function normalizeId(name) {
	return name
		.toLowerCase()
		.replace(/ä/g, "ae")
		.replace(/ö/g, "oe")
		.replace(/ü/g, "ue")
		.replace(/ß/g, "ss")
		.replace(/[^a-z0-9_]/g, "_")
		.replace(/_+/g, "_")
		.replace(/^_|_$/g, "");
}

/**
 * Derives precipitation type from weathercode
 * 0 = none, 1 = rain, 2 = snow
 *
 * @param {number} code - WMO weathercode
 * @returns {number} 0 = none, 1 = rain, 2 = snow
 */
/**
 * Returns the relative URL to the weather icon for the given weathercode and icon set
 *
 * @param {number} code - WMO weathercode
 * @param {string} iconSet - Icon set: "wmo", "basmilius" or "basmilius_animated"
 * @returns {string} Relative URL path to the icon file
 */
/**
 * WMO codes that have distinct night variants in Basmilius icon set
 */
const WMO_HAS_NIGHT = new Set([
	0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99,
]);

/**
 * Returns the relative URL to the weather icon for the given weathercode and icon set
 *
 * @param {number} code - WMO weathercode
 * @param {string} iconSet - Icon set: "wmo", "basmilius" or "basmilius_animated"
 * @param {boolean} isDay - Whether it is currently daytime
 * @returns {string} Relative URL path to the icon file
 */
// WMO icon set does not have icons for codes 56/57/66/67 → fall back to nearest equivalent
const WMO_CODE_FALLBACK = { 56: 55, 57: 55, 66: 65, 67: 65 };

// amCharts icon name mapping: WMO code → { day, night } filename (without .svg)
// Rain/snow/thunder have no day/night variant — same file used for both
const AMCHARTS_MAP = {
	0: { day: "day", night: "night" },
	1: { day: "cloudy-day-1", night: "cloudy-night-1" },
	2: { day: "cloudy-day-2", night: "cloudy-night-2" },
	3: { day: "cloudy-day-3", night: "cloudy-night-3" },
	45: { day: "cloudy", night: "cloudy" },
	48: { day: "cloudy", night: "cloudy" },
	51: { day: "rainy-1", night: "rainy-1" },
	53: { day: "rainy-1", night: "rainy-1" },
	55: { day: "rainy-2", night: "rainy-2" },
	56: { day: "rainy-1", night: "rainy-1" },
	57: { day: "rainy-2", night: "rainy-2" },
	61: { day: "rainy-3", night: "rainy-3" },
	63: { day: "rainy-4", night: "rainy-4" },
	65: { day: "rainy-5", night: "rainy-5" },
	66: { day: "rainy-3", night: "rainy-3" },
	67: { day: "rainy-5", night: "rainy-5" },
	71: { day: "snowy-1", night: "snowy-1" },
	73: { day: "snowy-2", night: "snowy-2" },
	75: { day: "snowy-3", night: "snowy-3" },
	77: { day: "snowy-1", night: "snowy-1" },
	80: { day: "rainy-4", night: "rainy-4" },
	81: { day: "rainy-5", night: "rainy-5" },
	82: { day: "rainy-6", night: "rainy-6" },
	85: { day: "snowy-4", night: "snowy-4" },
	86: { day: "snowy-5", night: "snowy-5" },
	95: { day: "thunder", night: "thunder" },
	96: { day: "thunder", night: "thunder" },
	99: { day: "thunder", night: "thunder" },
};

const WIDGET_ICON_SETS = [
	"basmilius",
	"basmilius_animated",
	"amcharts_animated",
	"amcharts_static",
	"wmo_svg",
	"custom",
];

function weatherIconUrl(code, iconSet, isDay) {
	const padded = String(code).padStart(2, "0");
	if (iconSet === "basmilius" || iconSet === "basmilius_animated") {
		if (!isDay && WMO_HAS_NIGHT.has(code)) {
			const ext = iconSet === "basmilius_animated" ? "svg" : "png";
			const nightSet = iconSet === "basmilius_animated" ? "basmilius_animated_night" : "basmilius_night";
			return `/adapter/openmeteo-notify/icons/${nightSet}/wmo_${padded}.${ext}`;
		}
		const ext = iconSet === "basmilius_animated" ? "svg" : "png";
		return `/adapter/openmeteo-notify/icons/${iconSet}/wmo_${padded}.${ext}`;
	}
	if (iconSet === "amcharts_animated" || iconSet === "amcharts_static") {
		const entry = AMCHARTS_MAP[code] || AMCHARTS_MAP[WMO_CODE_FALLBACK[code]] || { day: "cloudy", night: "cloudy" };
		const name = isDay ? entry.day : entry.night;
		const folder = iconSet === "amcharts_animated" ? "animated" : "static";
		return `/adapter/openmeteo-notify/icons/amcharts/${folder}/${name}.svg`;
	}
	// WMO SVG set (fallback for unknown iconSet values)
	const wmoCode = WMO_CODE_FALLBACK[code] ?? code;
	return `/adapter/openmeteo-notify/icons/wmo_svg/wmo_${String(wmoCode).padStart(2, "0")}.svg`;
}

/**
 * Returns moon phase text from SunCalc phase value (0–1)
 *
 * @param {number} phase - Moon phase value 0–1
 * @param {string} lang - Language code
 * @returns {{ text: string, idx: number }} Phase text and icon index (0–7)
 */
function moonPhaseInfo(phase, lang) {
	const phases = I18N_MOON_PHASES[lang] || I18N_MOON_PHASES.en;
	const idx = Math.round(phase * 8) % 8;
	return { idx, text: phases[idx] };
}

/**
 * Converts a pollen value (Grains/m³) to a human-readable level text
 *
 * @param {number|null} value - Pollen concentration in Grains/m³
 * @param {string} type - Pollen type key (e.g. "grass_pollen")
 * @param {string} lang - Language code
 * @returns {string} Level text in the requested language
 */
function pollenLevelText(value, type, lang) {
	const { levels, na } = I18N_POLLEN_LEVELS[lang] || I18N_POLLEN_LEVELS.en;
	if (value == null) {
		return na;
	}
	// Thresholds differ by pollen type (source: German pollen forecast service)
	const thresholds = {
		grass_pollen: [1, 10, 50],
		birch_pollen: [1, 10, 100],
		alder_pollen: [1, 10, 100],
		mugwort_pollen: [1, 10, 50],
		ragweed_pollen: [1, 5, 20],
		olive_pollen: [1, 10, 100],
	};
	const [low, mid, high] = thresholds[type] || [1, 10, 50];
	if (value < low) {
		return levels[0];
	}
	if (value < mid) {
		return levels[1];
	}
	if (value < high) {
		return levels[2];
	}
	return levels[3];
}

const COMPASS_DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const COMPASS_EMOJIS = ["⬆️", "↗️", "➡️", "↘️", "⬇️", "↙️", "⬅️", "↖️"];
const BEAUFORT_KMH = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];

/**
 * Converts wind direction in degrees to compass text (N, NE, E, …)
 *
 * @param {number} deg - Wind direction in degrees (0–360)
 * @returns {string} Compass direction abbreviation
 */
function degreesToCompass(deg) {
	const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
	return COMPASS_DIRS[idx];
}

/**
 * Converts wind direction in degrees to a directional emoji
 *
 * @param {number} deg - Wind direction in degrees (0–360)
 * @returns {string} Directional arrow emoji
 */
function degreesToEmoji(deg) {
	const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
	return COMPASS_EMOJIS[idx];
}

/**
 * Returns the relative URL to the wind direction arrow icon
 *
 * @param {number} deg - Wind direction in degrees (0–360)
 * @returns {string} Relative URL path to the SVG arrow icon
 */
function windDirIconUrl(deg) {
	return `/adapter/openmeteo-notify/icons/wind/${degreesToCompass(deg)}.svg`;
}

/**
 * Converts wind speed to Beaufort scale (0–12)
 *
 * @param {number} speed - Wind speed value
 * @param {string} unit - Unit: "kmh" | "ms" | "mph" | "kn"
 * @returns {number} Beaufort number 0–12
 */
function speedToBeaufort(speed, unit) {
	let kmh = speed;
	if (unit === "ms") {
		kmh = speed * 3.6;
	} else if (unit === "mph") {
		kmh = speed * 1.60934;
	} else if (unit === "kn") {
		kmh = speed * 1.852;
	}
	for (let b = 0; b < BEAUFORT_KMH.length; b++) {
		if (kmh < BEAUFORT_KMH[b]) {
			return b;
		}
	}
	return 12;
}

/**
 * Returns the relative URL to the Beaufort wind speed icon
 *
 * @param {number} beaufort - Beaufort number 0–12
 * @returns {string} Relative URL path to the Beaufort SVG icon
 */
function windBeaufortIconUrl(beaufort) {
	return `/adapter/openmeteo-notify/icons/wind/beaufort_${beaufort}.svg`;
}

/**
 * Generates a short weather summary text from a set of hourly data points
 *
 * @param {Array<{weathercode:number,temperature:number,windspeedKmh:number,cloudcover:number}>} hours - Hourly data
 * @param {string} lang - Language code
 * @param {boolean} isNight - Whether this is a night summary
 * @returns {string|null} Summary text or null if no data
 */
function generateSummary(hours, lang, isNight) {
	if (!hours || hours.length === 0) {
		return null;
	}
	const t = I18N_SUMMARY[lang] || I18N_SUMMARY.en;
	const codes = hours.map(h => h.weathercode);
	const temps = hours.map(h => h.temperature).filter(v => v != null);
	const winds = hours.map(h => h.windspeedKmh).filter(v => v != null);
	const clouds = hours.map(h => h.cloudcover).filter(v => v != null);
	const capes = hours.map(h => h.cape).filter(v => v != null);

	const hasCode = (...c) => codes.some(code => c.includes(code));

	// DWD precipitation frequency thresholds
	const RAIN_CODES_SET = new Set([61, 63, 65, 80, 81, 82]);
	const SNOW_CODES_SET = new Set([71, 73, 75, 77, 85, 86]);

	const rainHours = hours.filter(h => RAIN_CODES_SET.has(h.weathercode));
	const snowHours = hours.filter(h => SNOW_CODES_SET.has(h.weathercode));

	// DWD frequency: isolated 1–2 h, intermittent 3–5 h, persistent 6+ h
	const precipFreq = count => (count >= 6 ? "persistent" : count >= 3 ? "intermittent" : "isolated");

	// DWD intensity: light <2.5 mm/h, moderate 2.5–10 mm/h, heavy >10 mm/h
	const precipIntensity = maxMm => (maxMm >= 10 ? "heavy" : maxMm >= 2.5 ? "moderate" : "light");

	let weather;
	let precipSuffix = null;
	if (hasCode(95, 96, 99)) {
		weather = t.thunderstorm;
	} else if (hasCode(56, 57, 66, 67)) {
		weather = t.freezing;
	} else if (snowHours.length > 0) {
		const totalSnowCm = Math.round(snowHours.reduce((s, h) => s + (h.snowfall || 0), 0) * 10) / 10;
		if (totalSnowCm > 0) {
			precipSuffix = `${totalSnowCm} cm`;
		}
		if (hasCode(75, 86)) {
			weather = t.snow_heavy;
		} else {
			weather = t[`snow_${precipFreq(snowHours.length)}`];
		}
	} else if (rainHours.length > 0) {
		const maxRainPrecip = Math.max(...rainHours.map(h => h.precipitation || 0));
		const totalRainMm = Math.round(rainHours.reduce((s, h) => s + (h.precipitation || 0), 0) * 10) / 10;
		if (totalRainMm > 0) {
			precipSuffix = `${totalRainMm} mm`;
		}
		const freq = precipFreq(rainHours.length);
		const inten = precipIntensity(maxRainPrecip);
		weather = t[`rain_${freq}_${inten}`];
	} else if (hasCode(51, 53, 55)) {
		weather = t.drizzle;
	} else if (hasCode(45, 48)) {
		weather = t.fog;
	} else {
		const avgCloud = clouds.length > 0 ? clouds.reduce((a, b) => a + b, 0) / clouds.length : 0;
		if (avgCloud >= 87) {
			weather = t.overcast;
		} else if (avgCloud >= 62) {
			weather = t.cloudy;
		} else if (avgCloud >= 25) {
			weather = t.partly_cloudy;
		} else {
			weather = isNight ? t.clear_night : t.sunny;
		}
	}

	// DWD temperature thresholds (based on max temp)
	const tempMin = temps.length > 0 ? Math.round(Math.min(...temps)) : null;
	const tempMax = temps.length > 0 ? Math.round(Math.max(...temps)) : null;
	let tempPart = null;
	if (tempMax != null) {
		let tempLabel;
		if (tempMax >= 30) {
			tempLabel = t.hot;
		} else if (tempMax >= 25) {
			tempLabel = t.warm;
		} else if (tempMax >= 15) {
			tempLabel = t.mild;
		} else if (tempMax >= 5) {
			tempLabel = t.cool;
		} else if (tempMax >= 0) {
			tempLabel = t.cold;
		} else if (tempMax >= -10) {
			tempLabel = t.frost;
		} else {
			tempLabel = t.hard_frost;
		}
		const tempStr = tempMin === tempMax ? `${tempMax}°C` : `${tempMin}–${tempMax}°C`;
		tempPart = `${tempLabel} (${tempStr})`;
	}

	// DWD wind: Bft 4 ≥20, Bft 5–6 ≥29, Bft 7 ≥50, Bft 8–9 ≥62, Bft 10+ ≥89 km/h
	const maxWind = winds.length > 0 ? Math.max(...winds) : 0;
	let windPart = null;
	if (maxWind >= 89) {
		windPart = t.storm;
	} else if (maxWind >= 62) {
		windPart = t.stormy;
	} else if (maxWind >= 50) {
		windPart = t.strong;
	} else if (maxWind >= 29) {
		windPart = t.fresh;
	} else if (maxWind >= 20) {
		windPart = t.breezy;
	}

	// CAPE-based thunderstorm risk (only when no thunderstorm weathercode already active)
	const maxCape = capes.length > 0 ? Math.max(...capes) : 0;
	let capePart = null;
	if (!hasCode(95, 96, 99) && maxCape >= 2500) {
		capePart = t.thunderstorm_severe;
	} else if (!hasCode(95, 96, 99) && maxCape >= 1000) {
		capePart = t.thunderstorm_danger;
	} else if (!hasCode(95, 96, 99) && maxCape >= 500) {
		capePart = t.thunderstorm_risk;
	}

	const weatherPart = precipSuffix ? `${weather} (${precipSuffix})` : weather;
	return [weatherPart, tempPart, windPart, capePart].filter(Boolean).join(", ");
}

function precipitationType(code) {
	if (RAIN_CODES.has(code)) {
		return 1;
	}
	if (SNOW_CODES.has(code)) {
		return 2;
	}
	return 0;
}

/**
 * Heat Index (Rothfusz), valid when T >= 27°C and RH >= 40%.
 *
 * @param {number} T - Temperature in °C
 * @param {number} RH - Relative humidity in %
 * @returns {number|null}
 */
function calcHeatIndex(T, RH) {
	if (T == null || RH == null) {
		return null;
	}
	const Tf = (T * 9) / 5 + 32;
	// prettier-ignore
	const hi =
		-42.379 +
		2.04901523 * Tf +
		10.14333127 * RH -
		0.22475541 * Tf * RH -
		0.00683783 * Tf * Tf -
		0.05481717 * RH * RH +
		0.00122874 * Tf * Tf * RH +
		0.00085282 * Tf * RH * RH -
		0.00000199 * Tf * Tf * RH * RH;
	return Math.round((((hi - 32) * 5) / 9) * 10) / 10;
}

/**
 * Wind Chill (NWS formula), valid when T <= 10°C and wind > 4.8 km/h.
 *
 * @param {number} T - Temperature in °C
 * @param {number} vKmh - Wind speed in km/h
 * @returns {number|null}
 */
function calcWindchill(T, vKmh) {
	if (T == null || vKmh == null) {
		return null;
	}
	const wc = 13.12 + 0.6215 * T - 11.37 * Math.pow(vKmh, 0.16) + 0.3965 * T * Math.pow(vKmh, 0.16);
	return Math.round(wc * 10) / 10;
}

/**
 * Humidex (Canadian formula).
 *
 * @param {number} T - Temperature in °C
 * @param {number} Td - Dew point in °C
 * @returns {number}
 */
function calcHumidex(T, Td) {
	if (T == null || Td == null) {
		return null;
	}
	const e = 6.112 * Math.exp((17.67 * Td) / (Td + 243.5));
	return Math.round((T + 0.5555 * (e - 10)) * 10) / 10;
}

/**
 * Humidex discomfort level 1–5.
 *
 * @param {number} humidex
 * @returns {number}
 */
function humidexLevel(humidex) {
	if (humidex == null) {
		return null;
	}
	if (humidex < 29) {
		return 1;
	}
	if (humidex < 35) {
		return 2;
	}
	if (humidex < 40) {
		return 3;
	}
	if (humidex < 46) {
		return 4;
	}
	return 5;
}

/**
 * UV index level string.
 *
 * @param {number} uv
 * @returns {string}
 */
function uvLevel(uv) {
	if (uv == null) {
		return null;
	}
	if (uv < 3) {
		return "low";
	}
	if (uv < 6) {
		return "moderate";
	}
	if (uv < 8) {
		return "high";
	}
	if (uv < 11) {
		return "very_high";
	}
	return "extreme";
}

/**
 * Convert °C to configured temp unit.
 *
 * @param {number} valC - value in °C
 * @param {string} unit - 'celsius' | 'fahrenheit'
 * @returns {number}
 */
function celsiusToUnit(valC, unit) {
	if (valC == null) {
		return null;
	}
	return unit === "fahrenheit" ? Math.round(((valC * 9) / 5 + 32) * 10) / 10 : valC;
}

/**
 * Ensure wind speed is in km/h for comfort formulas.
 *
 * @param {number} val
 * @param {string} unit
 * @returns {number}
 */
function windToKmh(val, unit) {
	if (val == null) {
		return null;
	}
	if (unit === "ms") {
		return val * 3.6;
	}
	if (unit === "mph") {
		return val * 1.60934;
	}
	if (unit === "kn") {
		return val * 1.852;
	}
	return val;
}

/**
 * Ensure temperature is in °C for comfort formulas.
 *
 * @param {number} val
 * @param {string} unit
 * @returns {number}
 */
function unitToCelsius(val, unit) {
	if (val == null) {
		return null;
	}
	return unit === "fahrenheit" ? ((val - 32) * 5) / 9 : val;
}

class Openmeteo extends utils.Adapter {
	/**
	 * @param {Partial<utils.AdapterOptions>} [options] - Adapter options
	 */
	constructor(options) {
		super({
			...options,
			name: "openmeteo-notify",
		});
		this.updateInterval = null;
		this.updateTimeout = null;
		this.warnTimeout = null;
		this.liveUpdateInterval = null;
		this.dailyImageTimeouts = [];
		this.consecutiveFailures = 0;
		this.warnState = {};
		this._recentNotifications = new Map();
		// 15-minute forecast: per location, whether "precipitation soon" was already announced
		// for the current wet spell (reset once the window is dry again)
		this._minutelyNotified = new Map();
		this._notifyHistory = [];
		this.customNightIcons = new Set();
		this._locationInfo = {};
		this._systemLang = "en";
		this._webApiInstances = []; // siehe discoverWebApiInstances()
		// Jitter values computed once at adapter start to spread cloud requests
		this._jitterMs = Math.floor(Math.random() * 60_000); // up to 1 min for sub-daily intervals
		this._dailyJitterMs = Math.floor(Math.random() * 300_000); // up to 5 min for daily interval
		this._warnJitterMs = Math.floor(Math.random() * 60_000); // up to 1 min for warn interval
		this._widgetRenderCache = new Map(); // Web-Komponente: gerenderte Widgets je Ort und Einstellungen
		this.on("ready", this.onReady.bind(this));
		this.on("unload", this.onUnload.bind(this));
		this.on("message", this.onMessage.bind(this));
	}

	/**
	 * Messages via sendTo. "renderWidget" is used by the web component (admin/webcomponents):
	 * it renders a widget with the same functions as the HTML widget data points, either a
	 * widget from the adapter settings or settings chosen in the visualization.
	 *
	 * @param {ioBroker.Message} obj - message
	 */
	async onMessage(obj) {
		if (!obj || !obj.command) {
			return;
		}
		const reply = res => obj.callback && this.sendTo(obj.from, obj.command, res, obj.callback);
		const handlers = {
			renderWidget: m => this.renderWidgetForComponent(m),
			renderWallpaper: m => this.renderWallpaperForComponent(m),
			// Auswahllisten fuer die Web-Komponenten (selectSendTo): value = volle Objekt-ID wie bei der
			// bisherigen Objektauswahl, damit eingerichtete Widgets gueltig bleiben
			getLocations: () => this.locationOptions(),
			getWidgets: () => this.widgetOptions(),
			// messengers for the notifications (settings) and a test message to the chosen ones
			getMessengers: () => this.messengerOptions(),
			// daily weather image: send it now (button in the settings)
			sendDailyImage: async m => ({ result: await this.sendDailyImage(m.row || {}, m.index) }),
			testMessengers: async m => {
				const rows = Array.isArray(m.messengers) ? m.messengers : this.config.messengers || [];
				const text =
					this._systemLang === "de" ? "Open-Meteo Notify: Testnachricht" : "Open-Meteo Notify: test message";
				let n = 0;
				const errors = [];
				for (const row of rows) {
					if (row && row.instance && row.enabled !== false) {
						try {
							await sendToMessenger(this, row, { title: "Open-Meteo", text, alert: false });
							n++;
						} catch (err) {
							errors.push(err.message);
						}
					}
				}
				return errors.length ? { result: n, error: errors.join("; ") } : { result: n };
			},
		};
		const handler = handlers[obj.command];
		if (!handler) {
			return reply({ error: `unknown command ${obj.command}` });
		}
		try {
			reply(await handler(obj.message || {}));
		} catch (err) {
			this.log.debug(`${obj.command}: ${err.message}`);
			reply({ error: err.message });
		}
	}

	/**
	 * Options for a selectSendTo setting of the web components: the configured locations.
	 *
	 * @returns {{value: string, label: string}[]} value = channel id of the location
	 */
	locationOptions() {
		const seen = new Set();
		const out = [];
		for (const l of Array.isArray(this.config.locations) ? this.config.locations : []) {
			const id = normalizeId(l.name || "");
			if (id && !seen.has(id)) {
				seen.add(id);
				out.push({ value: `${this.namespace}.${id}`, label: String(l.name) });
			}
		}
		return out;
	}

	/**
	 * Options for a selectSendTo setting of the web components: the configured HTML widgets.
	 *
	 * @returns {{value: string, label: string}[]} value = state id of the widget
	 */
	widgetOptions() {
		const locs = new Set(this.locationOptions().map(o => o.value));
		const out = [];
		for (const w of Array.isArray(this.config.widgets) ? this.config.widgets : []) {
			const wid = normalizeId(w.id || "");
			const locId = normalizeId(w.locationName || "");
			if (wid && locId && locs.has(`${this.namespace}.${locId}`)) {
				out.push({ value: `${this.namespace}.${locId}.widget.${wid}`, label: `${w.locationName} – ${w.id}` });
			}
		}
		return out;
	}

	/**
	 * Screensaver (wallpaper) for the web component: the animation of the wallpaper page with
	 * the overlay, clock and warnings of the instance or of the widget, and an own background
	 * image from the ioBroker file system if wanted. The page comes back as HTML (for the iframe
	 * of the component, without a web server); later updates only send `values`.
	 *
	 * @param {{location?: string, settings?: object, withHtml?: boolean}} msg - message of the component
	 * @returns {Promise<{html?: string, values: object}>} page and current values
	 */
	async renderWallpaperForComponent(msg) {
		const ns = `${this.namespace}.`;
		const locId = String(msg.location || "").startsWith(ns) ? String(msg.location).slice(ns.length) : "";
		if (!locId || !(this.config.locations || []).some(l => normalizeId(l.name || "") === locId)) {
			throw new Error("location not found");
		}
		const loc = (this.config.locations || []).find(l => normalizeId(l.name) === locId);
		let base;
		try {
			const file = await this.readFileAsync(this.namespace, `wallpapers/${locId}-data.json`);
			base = JSON.parse(String(file.file));
		} catch {
			throw new Error("no wallpaper data yet");
		}
		// eigene Einstellungen des Widgets ueber die der Instanz legen - nur bekannte Felder
		const own = msg.settings && typeof msg.settings === "object" ? msg.settings : null;
		const cfg = { ...DEFAULT_WALLPAPER_CONFIG, ...(this.config.wallpaper || {}) };
		if (own) {
			for (const [k, def] of Object.entries(DEFAULT_WALLPAPER_CONFIG)) {
				if (k === "carouselEnabled" || own[k] === undefined || own[k] === null || own[k] === "") {
					continue;
				}
				if (typeof def === "boolean") {
					cfg[k] = own[k] === true || own[k] === "true";
				} else if (typeof def === "number") {
					const n = Number(own[k]);
					if (Number.isFinite(n)) {
						cfg[k] = n;
					}
				} else if (k.endsWith("osition")) {
					if (WALLPAPER_POSITIONS.includes(own[k])) {
						cfg[k] = own[k];
					}
				} else if (/^#[0-9a-f]{6}$/i.test(String(own[k]))) {
					cfg[k] = own[k];
				}
			}
		}
		const gv = async id => (await this.getStateAsync(`${locId}.${id}`))?.val ?? null;
		const windDeg = await gv("current.winddirection");
		const windSpeed = await gv("current.windspeed");
		const wsu = this.config.windspeedUnit || "kmh";
		const windUnit = wsu === "ms" ? "m/s" : wsu === "mph" ? "mph" : wsu === "kn" ? "kn" : "km/h";
		const name = loc ? loc.name : locId;
		const values = {
			...base,
			overlayHtml: buildWallpaperOverlayHtml(
				cfg,
				name,
				base.tempText || "",
				windDeg !== null ? degreesToCompass(windDeg) : "",
				windSpeed !== null ? `${Math.round(windSpeed)} ${windUnit}` : "",
			),
			clockHtml: buildWallpaperClockHtml(cfg),
			warningHtml: buildWallpaperWarningHtml(cfg, await this.getActiveWarnings(locId), this._systemLang),
			carouselEnabled: false,
		};
		if (!msg.withHtml) {
			return { values };
		}
		const bg = await this._wallpaperBackground(locId, own && own.bgPath);
		// leerer Dateiname = eingebettet: keine eigenen Abrufe, Werte kommen per postMessage
		return { html: buildWallpaperHtml(name, locId, "", bg || "data:,", values), values };
	}

	/**
	 * Background photo of a screensaver widget as data URL - an image of the ioBroker file
	 * system ("/0_userdata.0/bilder/garten.jpg") or the photo of the location.
	 *
	 * @param {string} locId - location
	 * @param {string} [bgPath] - own image, "/<adapter or folder>/<path>"
	 * @returns {Promise<string>} data URL or ""
	 */
	async _wallpaperBackground(locId, bgPath) {
		const types = {
			jpg: "image/jpeg",
			jpeg: "image/jpeg",
			png: "image/png",
			webp: "image/webp",
			gif: "image/gif",
			svg: "image/svg+xml",
		};
		const read = async (adapter, file) => {
			const ext = String(file).split(".").pop().toLowerCase();
			if (!types[ext]) {
				throw new Error(`not an image: ${file}`);
			}
			const res = await this.readFileAsync(adapter, file);
			const buf = Buffer.isBuffer(res.file) ? res.file : Buffer.from(res.file);
			return `data:${types[ext]};base64,${buf.toString("base64")}`;
		};
		const own = String(bgPath || "")
			.trim()
			.replace(/^\/+/, "")
			.replace(/^files\//, "");
		if (own && !own.includes("..")) {
			const slash = own.indexOf("/");
			if (slash > 0) {
				try {
					return await read(own.slice(0, slash), own.slice(slash + 1));
				} catch (e) {
					this.log.debug(`Screensaver-Hintergrund ${own} nicht lesbar: ${e.message}`);
				}
			}
		}
		try {
			return await read(this.namespace, `wallpapers/${locId}.jpg`);
		} catch {
			return "";
		}
	}

	/**
	 * Renders a widget for the web component.
	 *
	 * @param {object} msg - { widgetId?: string, location?: string, widget?: object, follow?: { text: string } }
	 * @returns {Promise<{html: string, updated: number}>} rendered HTML
	 */
	async renderWidgetForComponent(msg) {
		const ns = `${this.namespace}.`;
		const strip = id => (typeof id === "string" && id.startsWith(ns) ? id.slice(ns.length) : String(id || ""));
		const locations = (this.config.locations || []).map(l => normalizeId(l.name || ""));
		const widgets = Array.isArray(this.config.widgets) ? this.config.widgets : [];
		let widget;
		let locId;
		if (msg.widgetId) {
			// "<loc>.widget.<id>" – a widget from the adapter settings
			const m = /^([^.]+)\.widget\.([^.]+)$/.exec(strip(msg.widgetId));
			if (!m) {
				throw new Error("widget not found");
			}
			locId = m[1];
			widget = widgets.find(w => normalizeId(w.locationName || "") === locId && normalizeId(w.id || "") === m[2]);
			if (!widget) {
				throw new Error("widget not found");
			}
			widget = { ...widget };
		} else {
			locId = strip(msg.location).split(".")[0];
			const w = msg.widget && typeof msg.widget === "object" ? msg.widget : {};
			const num = (v, d, min, max) => {
				const n = Number(v);
				return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
			};
			const ATTRS = ["temp", "feels", "prob", "wind", "hum", "press", "uv"];
			let attrs = Array.isArray(w.chartAttrs) ? w.chartAttrs.filter(a => ATTRS.includes(a)) : ATTRS;
			if (!attrs.length) {
				attrs = ATTRS;
			}
			const locCfg = (this.config.locations || []).find(l => normalizeId(l.name || "") === locId);
			widget = {
				id: "wc",
				locationName: locCfg ? locCfg.name : locId,
				days: [5, 7, 14].includes(Number(w.days)) ? Number(w.days) : 7,
				variant: ["simple", "detailed", "chart"].includes(w.variant) ? w.variant : "simple",
				theme: ["light", "dark", "custom"].includes(w.theme) ? w.theme : "dark",
				width: 450,
				bgColor: /^#[0-9a-f]{6}$/i.test(w.bgColor || "") ? w.bgColor : "transparent",
				textBase: /^#[0-9a-f]{6}$/i.test(w.textBase || "") ? w.textBase : "#000000",
				hourlyRange: num(w.hourlyRange, 20, 2, 48),
				hourlyStep: num(w.hourlyStep, 2, 1, 6),
				scaleHeader: num(w.scaleHeader, 0, -5, 5),
				scaleDetails: num(w.scaleDetails, 0, -5, 5),
				scaleForecast: num(w.scaleForecast, 0, -5, 5),
				showWarnBadge: w.showWarnBadge !== false,
				showMoon: w.showMoon !== false,
				nowcast: w.nowcast !== false,
				chartShowDetails: w.chartShowDetails !== false,
				chartShowWind: w.chartShowWind !== false,
				chartView: ["daily", "hourly", "dailyOnly"].includes(w.chartView) ? w.chartView : "daily",
				chartAttrs: attrs,
			};
			if (WIDGET_ICON_SETS.includes(w.iconSet)) {
				widget.iconSet = w.iconSet;
			}
		}
		if (!locId || !locations.includes(locId)) {
			throw new Error("location not found");
		}
		// Farben der Visualisierung übernehmen: Textfarbe aus dem Theme, Hintergrund durchsichtig
		if (msg.follow && /^#[0-9a-f]{6}$/i.test(msg.follow.text || "")) {
			widget.theme = "custom";
			widget.textBase = msg.follow.text;
			widget.bgColor = "transparent";
		}
		const key = `${locId}|${JSON.stringify(widget)}`;
		const cached = this._widgetRenderCache.get(key);
		if (cached) {
			return cached;
		}
		const html =
			widget.variant === "detailed"
				? await this.buildDetailedWidgetHtml(widget, locId)
				: widget.variant === "chart"
					? await this.buildChartWidgetHtml(widget, locId)
					: await this.buildWidgetHtml(widget, locId);
		const res = { html, updated: Date.now() };
		if (this._widgetRenderCache.size > 200) {
			this._widgetRenderCache.clear();
		}
		this._widgetRenderCache.set(key, res);
		return res;
	}

	/**
	 * Findet alle aktivierten Instanzen von simple-api/rest-api/web im System und
	 * loest ihre wirkliche LAN-IP ueber das system.host.<hostname>-Objekt auf (statt
	 * ueber os.networkInterfaces() hier lokal - das waere falsch, sobald Adapter und
	 * simple-api/web auf unterschiedlichen ioBroker-Hosts laufen). Ergebnis wird auf
	 * this._webApiInstances gecacht und als Diagnose-Datenpunkt geschrieben, damit
	 * man in ioBroker direkt sieht, was gefunden wurde - keine manuelle IP/Port-
	 * Konfiguration noetig.
	 *
	 * @returns {Promise<Array<object>>} gefundene Instanzen
	 */
	async discoverWebApiInstances() {
		const candidateTypes = ["simple-api", "rest-api", "web"];
		const results = [];
		const hostIpCache = new Map();

		const resolveHostIp = async hostName => {
			if (hostIpCache.has(hostName)) {
				return hostIpCache.get(hostName);
			}
			let ip = null;
			try {
				const hostObj = await this.getForeignObjectAsync(`system.host.${hostName}`);
				const ifaces = hostObj?.native?.hardware?.networkInterfaces || {};
				for (const entries of Object.values(ifaces)) {
					const found = (entries || []).find(e => e.family === "IPv4" && !e.internal);
					if (found) {
						ip = found.address;
						break;
					}
				}
			} catch (e) {
				this.log.debug(`Konnte IP fuer Host ${hostName} nicht ermitteln: ${e.message}`);
			}
			hostIpCache.set(hostName, ip);
			return ip;
		};

		for (const adapterType of candidateTypes) {
			let objs;
			try {
				objs = await this.getForeignObjectsAsync(`system.adapter.${adapterType}.*`, "instance");
			} catch (e) {
				this.log.debug(`Konnte Instanzen von ${adapterType} nicht abfragen: ${e.message}`);
				continue;
			}
			for (const [id, obj] of Object.entries(objs || {})) {
				if (!obj || !obj.common || obj.common.enabled !== true) {
					continue;
				}
				const native = obj.native || {};
				const port = native.port;
				if (!port) {
					continue;
				}
				const secure = native.secure === true || native.https === true;
				const hostName = obj.common.host;
				const ip = await resolveHostIp(hostName);
				results.push({
					id,
					adapterType,
					host: hostName,
					ip,
					port,
					secure,
					baseUrl: ip ? `http${secure ? "s" : ""}://${ip}:${port}` : null,
				});
			}
		}

		this._webApiInstances = results;
		await this.setDP("info.webApiInstances", JSON.stringify(results), {
			name: "Gefundene simple-api/rest-api/web-Instanzen (fuer Wallpaper-REST-Variante)",
			type: "string",
			role: "json",
		});
		this.log.info(
			`Web-API-Instanzen gefunden: ${results.map(r => `${r.id} -> ${r.baseUrl || "IP unbekannt"}`).join(", ") || "keine"}`,
		);
		return results;
	}

	async ensureCustomIconsReadme() {
		const readme = [
			"Custom Weather Icons – openmeteo-notify",
			"========================================",
			"",
			`Upload your SVG files here (Admin → Files → ${this.namespace}/icons/custom/).`,
			"",
			"IMPORTANT – Widget file size:",
			"  Icons are embedded as Base64 strings directly in the widget datapoint.",
			"  To keep the datapoint small:",
			"    • Use pure vector SVGs (no embedded raster images).",
			"    • If your SVG contains pixel images, choose the lowest resolution possible.",
			"    • Avoid unnecessary metadata, comments or unused definitions in the SVG.",
			"",
			"Required day icons (24 files):",
			"  wmo_00.svg   Clear sky",
			"  wmo_01.svg   Mainly clear",
			"  wmo_02.svg   Partly cloudy",
			"  wmo_03.svg   Overcast",
			"  wmo_45.svg   Fog",
			"  wmo_48.svg   Rime fog",
			"  wmo_51.svg   Light drizzle",
			"  wmo_53.svg   Moderate drizzle",
			"  wmo_55.svg   Dense drizzle",
			"  wmo_61.svg   Slight rain",
			"  wmo_63.svg   Moderate rain",
			"  wmo_65.svg   Heavy rain",
			"  wmo_71.svg   Slight snow",
			"  wmo_73.svg   Moderate snow",
			"  wmo_75.svg   Heavy snow",
			"  wmo_77.svg   Snow grains",
			"  wmo_80.svg   Slight showers",
			"  wmo_81.svg   Moderate showers",
			"  wmo_82.svg   Violent showers",
			"  wmo_85.svg   Slight snow showers",
			"  wmo_86.svg   Heavy snow showers",
			"  wmo_95.svg   Thunderstorm",
			"  wmo_96.svg   Thunderstorm + slight hail",
			"  wmo_99.svg   Thunderstorm + heavy hail",
			"",
			"Optional night icons (same codes, suffix 'n'):",
			"  wmo_00n.svg  wmo_01n.svg  wmo_02n.svg  ... wmo_99n.svg",
			"  If a night icon is missing, the day icon is used as fallback.",
			"",
			"Note: codes 56/57 → wmo_55, codes 66/67 → wmo_65 (fallback, no separate file needed).",
		].join("\n");

		try {
			const meta = await this.getForeignObjectAsync(this.namespace);
			if (!meta) {
				await this.setForeignObjectAsync(this.namespace, {
					type: "meta",
					common: { name: `${this.namespace} user files`, type: "meta.user" },
					native: {},
				});
			}
			// Seed the DB namespace with the bundled WMO icons on first run so
			// the user sees them immediately in Admin → Files as a starting point.
			const iconsExist = await this.fileExistsAsync(this.namespace, "icons/custom/wmo_00.svg");
			this.log.info(
				`Custom icons: wmo_00.svg ${iconsExist ? "exists in DB — skipping seed" : "NOT FOUND — seeding defaults"}`,
			);
			if (!iconsExist) {
				const srcDir = path.join(__dirname, "admin", "icons", "wmo_svg");
				const wmoCodes = [
					"00",
					"01",
					"02",
					"03",
					"45",
					"48",
					"51",
					"53",
					"55",
					"61",
					"63",
					"65",
					"71",
					"73",
					"75",
					"77",
					"80",
					"81",
					"82",
					"85",
					"86",
					"95",
					"96",
					"99",
				];
				for (const code of wmoCodes) {
					try {
						const svg = fs.readFileSync(path.join(srcDir, `wmo_${code}.svg`));
						await this.writeFileAsync(this.namespace, `icons/custom/wmo_${code}.svg`, svg);
					} catch (iconErr) {
						this.log.debug(`Could not seed icon wmo_${code}.svg: ${iconErr.message}`);
					}
				}
				this.log.info(`Seeded example WMO icons into ${this.namespace}/icons/custom/`);
			}
			await this.writeFileAsync(this.namespace, "icons/custom/README.txt", readme);
		} catch (e) {
			this.log.warn(`Could not initialise custom icons DB folder: ${e.message}`);
		}
	}

	async _loadCustomNightIcons() {
		let entries;
		try {
			entries = await this.readDirAsync(this.namespace, "icons/custom");
		} catch {
			return;
		}
		if (!Array.isArray(entries)) {
			return;
		}
		this.customNightIcons = new Set(entries.filter(e => !e.isDir && e.file.endsWith("n.svg")).map(e => e.file));
	}

	/**
	 * Icon set of a widget: its own choice (web component) or the one of the instance.
	 *
	 * @param {object} widget - Widget settings
	 * @returns {string} Icon set
	 */
	_widgetIconSet(widget) {
		const own = widget && widget.iconSet;
		return own && WIDGET_ICON_SETS.includes(own) ? own : this.config.iconSet || "basmilius";
	}

	/**
	 * Wraps a state getter so that the weather icon of a widget with its own icon set is
	 * built from the weather code instead of the stored icon_url of the instance set.
	 *
	 * @param {object} widget - Widget settings
	 * @param {(id: string) => Promise<any>} get - Original getter
	 * @returns {(id: string) => Promise<any>} Getter
	 */
	_iconSetGetter(widget, get) {
		const set = this._widgetIconSet(widget);
		if (set === (this.config.iconSet || "basmilius")) {
			return get;
		}
		return async id => {
			const m = /^(.*\.(?:current|day\d+(?:\.hourly\.h\d+)?))\.icon_url$/.exec(id);
			if (!m) {
				return get(id);
			}
			const code = (await this.getStateAsync(`${m[1]}.weathercode`))?.val;
			if (code === null || code === undefined || code === "") {
				return get(id);
			}
			// day icons are always drawn as day icons, like the stored ones
			const isDay = /\.day\d+$/.test(m[1]) ? true : (await this.getStateAsync(`${m[1]}.is_day`))?.val;
			return this._weatherIconUrl(Number(code), set, isDay === true || isDay === 1 || isDay === "1");
		};
	}

	_weatherIconUrl(code, iconSet, isDay) {
		if (iconSet === "custom") {
			const customCode = WMO_CODE_FALLBACK[code] ?? code;
			const customPadded = String(customCode).padStart(2, "0");
			if (!isDay && WMO_HAS_NIGHT.has(customCode) && this.customNightIcons.has(`wmo_${customPadded}n.svg`)) {
				return `/files/${this.namespace}/icons/custom/wmo_${customPadded}n.svg`;
			}
			return `/files/${this.namespace}/icons/custom/wmo_${customPadded}.svg`;
		}
		return weatherIconUrl(code, iconSet, isDay);
	}

	async onReady() {
		await this.setState("info.connection", false, true);
		await this.ensureCustomIconsReadme();
		await this._loadCustomNightIcons();
		try {
			await this.discoverWebApiInstances();
		} catch (e) {
			this.log.warn(`Web-API-Erkennung fehlgeschlagen: ${e.message}`);
		}

		// Fetch system language once for use in Nominatim requests
		const sysConfig = await this.getForeignObjectAsync("system.config");
		this._systemLang = sysConfig?.common?.language ?? "en";

		// Validate warnIntervalMinutes before use
		if (!this.config.warnIntervalMinutes || this.config.warnIntervalMinutes < 1) {
			this.config.warnIntervalMinutes = 15;
			this.log.warn("warnIntervalMinutes must be >= 1, reset to 15");
		}

		// Restore warnState so restart does not re-send already-sent warnings
		await this._loadWarnState();

		// daily weather image: scheduled before the first update, so that a failing update cannot keep it off
		this.scheduleDailyImages();

		// Sofort beim Start abrufen
		await this.runUpdate();
		await this.runWarnUpdate();

		// Schedule repeating weather updates aligned to clock boundaries:
		// 30 min → :00 and :30, 60 min → :00, 120 min → even hours, daily → 01:00
		const intervalMinutes = Math.min(Math.max(1, this.config.updateInterval || 60), 35791);
		if (intervalMinutes >= 1440) {
			// Daily at 01:00
			const msUntilNext1am = () => {
				const now = new Date();
				const next = new Date();
				next.setHours(1, 0, 0, 0);
				if (next <= now) {
					next.setDate(next.getDate() + 1);
				}
				return next - now;
			};
			const scheduleDailyNext = async () => {
				await this.runUpdate();
				this.updateTimeout = this.setTimeout(scheduleDailyNext, msUntilNext1am() + this._dailyJitterMs);
			};
			this.updateTimeout = this.setTimeout(scheduleDailyNext, msUntilNext1am() + this._dailyJitterMs);
		} else {
			const intervalMs = intervalMinutes * 60 * 1000;
			const msUntilNextAligned = () => {
				const now = new Date();
				const localMs =
					(now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) * 1000 + now.getMilliseconds();
				const remaining = intervalMs - (localMs % intervalMs);
				// avoid back-to-back firing if update finishes right at the boundary
				return remaining < 10000 ? remaining + intervalMs : remaining;
			};
			const scheduleNext = async () => {
				await this.runUpdate();
				const delay = msUntilNextAligned() + this._jitterMs;
				const nextTime = new Date(Date.now() + delay);
				this.log.debug(`Next weather update: ${nextTime.toLocaleTimeString()}`);
				this.updateTimeout = this.setTimeout(scheduleNext, delay);
			};
			const delay = msUntilNextAligned() + this._jitterMs;
			this.log.debug(`First weather update: ${new Date(Date.now() + delay).toLocaleTimeString()}`);
			this.updateTimeout = this.setTimeout(scheduleNext, delay);
		}

		// Schedule separate official warning updates aligned to clock boundaries
		if (this.config.warnOfficial || this.config.warnOfficialFetch) {
			const warnIntervalMinutes = Math.min(Math.max(1, this.config.warnIntervalMinutes || 15), 35791);
			const warnIntervalMs = warnIntervalMinutes * 60 * 1000;
			const msUntilNextWarn = () => {
				const now = new Date();
				const localMs =
					(now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) * 1000 + now.getMilliseconds();
				const remaining = warnIntervalMs - (localMs % warnIntervalMs);
				return remaining < 10000 ? remaining + warnIntervalMs : remaining;
			};
			const scheduleNextWarn = async () => {
				await this.runWarnUpdate();
				const delay = msUntilNextWarn() + this._warnJitterMs;
				this.log.debug(`Next warning update: ${new Date(Date.now() + delay).toLocaleTimeString()}`);
				this.warnTimeout = this.setTimeout(scheduleNextWarn, delay);
			};
			const warnDelay = msUntilNextWarn() + this._warnJitterMs;
			this.log.debug(`First warning update: ${new Date(Date.now() + warnDelay).toLocaleTimeString()}`);
			this.warnTimeout = this.setTimeout(scheduleNextWarn, warnDelay);
		}

		// Optionaler schneller Live-Takt (nur current.* + Wallpaper, kein voller
		// Tage-/Stunden-Abruf) - deaktiviert per Default (0), da der grosse Abruf
		// oben schon "sofort beim Start" laeuft. Kein Clock-Alignment noetig bei so
		// kurzen Intervallen, daher einfacher setInterval statt der Ausrichtung oben.
		const liveUpdateMinutes = Math.min(Math.max(0, this.config.liveUpdateMinutes || 0), 1440);
		if (liveUpdateMinutes > 0) {
			this.liveUpdateInterval = this.setInterval(
				() => {
					this.runLiveUpdate().catch(e => this.log.warn(`Live-Update fehlgeschlagen: ${e.message}`));
				},
				liveUpdateMinutes * 60 * 1000,
			);
		}

		// Optional 15-minute forecast (minutely_15) with its own, aligned interval
		if (this.config.minutelyEnabled) {
			const minutelyMs = [15, 30, 60].includes(this.config.minutelyInterval)
				? this.config.minutelyInterval * 60 * 1000
				: 15 * 60 * 1000;
			const msUntilNextMinutely = () => {
				const now = new Date();
				const localMs =
					(now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) * 1000 + now.getMilliseconds();
				const remaining = minutelyMs - (localMs % minutelyMs);
				return remaining < 10000 ? remaining + minutelyMs : remaining;
			};
			const scheduleNextMinutely = async () => {
				await this.runMinutelyUpdate();
				this.minutelyTimeout = this.setTimeout(scheduleNextMinutely, msUntilNextMinutely() + this._jitterMs);
			};
			await this.runMinutelyUpdate();
			this.minutelyTimeout = this.setTimeout(scheduleNextMinutely, msUntilNextMinutely() + this._jitterMs);
		} else {
			await this.removeMinutelyStates();
		}
	}

	/**
	 * Schneller, schlanker Update-Takt: nur current.* (Temperatur, Wettercode, Wind,
	 * Luftfeuchte, Druck) neu abrufen und das Wallpaper daraus neu generieren - kein
	 * voller Tage-/Stunden-/Luftqualitaets-/Pollen-Abruf wie bei runUpdate(). Fuer
	 * Sonnenauf-/-untergang wird der zuletzt von runUpdate() geschriebene Wert
	 * wiederverwendet (aendert sich innerhalb weniger Stunden kaum), kein eigener
	 * Astronomie-Abruf noetig. Nur aktiv, wenn liveUpdateMinutes > 0 konfiguriert ist.
	 */
	async runLiveUpdate() {
		const locations = this.config.locations;
		if (!Array.isArray(locations) || locations.length === 0) {
			return;
		}
		const temperatureUnit = this.config.temperatureUnit || "celsius";
		const windspeedUnit = this.config.windspeedUnit || "kmh";
		const precipitationUnit = this.config.precipitationUnit || "mm";
		const iconSet = this.config.iconSet || "basmilius";
		const tempUnit = temperatureUnit === "fahrenheit" ? "°F" : "°C";
		const windUnit =
			windspeedUnit === "ms" ? "m/s" : windspeedUnit === "mph" ? "mph" : windspeedUnit === "kn" ? "kn" : "km/h";
		const precipUnit = precipitationUnit === "inch" ? "inch" : "mm";

		const sysConfig = await this.getForeignObjectAsync("system.config");
		const rawLang = (sysConfig?.common?.language || "en").toLowerCase();
		const SUPPORTED_LANGS = ["de", "en", "fr", "it", "es", "pt", "nl", "pl", "ru", "uk", "zh-cn"];
		const lang = SUPPORTED_LANGS.includes(rawLang)
			? rawLang
			: SUPPORTED_LANGS.includes(rawLang.split("-")[0])
				? rawLang.split("-")[0]
				: "en";
		const timezone = sysConfig?.common?.timezone || "auto";
		const descriptions = I18N_DESCRIPTIONS[lang] || I18N_DESCRIPTIONS.en;

		for (const loc of locations) {
			const locId = normalizeId(loc.name);
			if (!locId) {
				continue;
			}
			try {
				const data = await this.fetchCurrentWeather(
					loc.lat,
					loc.lon,
					temperatureUnit,
					windspeedUnit,
					precipitationUnit,
					timezone,
				);
				const cur = data.current;
				if (!cur) {
					continue;
				}
				const curCode = cur.weathercode;
				const curDesc = descriptions[curCode] || descriptions[0] || "?";

				await this.setDP(`${locId}.current.temperature`, Math.round(cur.temperature_2m * 10) / 10, {
					name: "Temperature",
					type: "number",
					unit: tempUnit,
					role: "value.temperature",
				});
				await this.setDP(`${locId}.current.feels_like`, Math.round(cur.apparent_temperature * 10) / 10, {
					name: "Feels like",
					type: "number",
					unit: tempUnit,
					role: "value.temperature.feelslike",
				});
				await this.setDP(`${locId}.current.weathercode`, curCode, {
					name: "Weather code",
					type: "number",
					role: "value",
				});
				await this.setDP(`${locId}.current.icon`, ICONS[curCode] || "🌡️", {
					name: "Icon",
					type: "string",
					role: "weather.icon.name",
				});
				await this.setDP(
					`${locId}.current.icon_url`,
					this._weatherIconUrl(curCode, iconSet, cur.is_day === 1),
					{
						name: "Icon URL",
						type: "string",
						role: "weather.icon",
					},
				);
				await this.setDP(`${locId}.current.description`, curDesc, {
					name: "Description",
					type: "string",
					role: "weather.state",
				});
				await this.setDP(`${locId}.current.windspeed`, cur.windspeed_10m, {
					name: "Wind",
					type: "number",
					unit: windUnit,
					role: "value.speed.wind",
				});
				await this.setDP(`${locId}.current.winddirection`, cur.winddirection_10m, {
					name: "Wind direction",
					type: "number",
					unit: "°",
					role: "value.direction.wind",
				});
				await this.setDP(`${locId}.current.winddirection_text`, degreesToCompass(cur.winddirection_10m), {
					name: "Wind direction text",
					type: "string",
					role: "weather.direction.wind",
				});
				await this.setDP(`${locId}.current.humidity`, cur.relative_humidity_2m, {
					name: "Humidity",
					type: "number",
					unit: "%",
					role: "value.humidity",
				});
				await this.setDP(`${locId}.current.pressure`, Math.round(cur.pressure_msl * 10) / 10, {
					name: "Pressure",
					type: "number",
					unit: "hPa",
					role: "value.pressure",
				});
				await this.setDP(`${locId}.current.precipitation`, cur.precipitation, {
					name: "Precipitation",
					type: "number",
					unit: precipUnit,
					role: "value.precipitation.hour",
				});
				await this.setDP(`${locId}.current.is_day`, cur.is_day === 1, {
					name: "Daytime",
					type: "boolean",
					role: "indicator",
				});

				const sunriseState = await this.getStateAsync(`${locId}.day0.astronomy.sunrise`);
				const sunsetState = await this.getStateAsync(`${locId}.day0.astronomy.sunset`);
				const activeWarnings = await this.getActiveWarnings(locId);
				const wallpaperValues = computeWallpaperValues({
					wmoCode: curCode,
					sunriseIso: sunriseState?.val,
					sunsetIso: sunsetState?.val,
					temperature: Math.round(cur.temperature_2m * 10) / 10,
					tempUnit,
					wallpaperConfig: this.config.wallpaper,
					locationName: loc.name,
					windDirDeg: cur.winddirection_10m,
					windSpeedRaw: cur.windspeed_10m,
					windUnit,
					precipAmount: cur.precipitation,
					lat: loc.lat,
					lon: loc.lon,
					warnings: activeWarnings,
					lang: this._systemLang,
					utcOffsetSeconds: data.utc_offset_seconds,
				});
				const dataFilename = `${locId}-data.json`;
				const bgFilename = `${locId}.jpg`;
				const wallpaperHtml = buildWallpaperHtml(loc.name, locId, dataFilename, bgFilename, wallpaperValues);
				await this.writeFileAsync(this.namespace, `wallpapers/${locId}.html`, wallpaperHtml);
				await this.writeFileAsync(
					this.namespace,
					`wallpapers/${dataFilename}`,
					JSON.stringify(wallpaperValues),
				);
			} catch (e) {
				this.log.debug(`Live-Update fuer ${locId} fehlgeschlagen: ${e.message}`);
			}
		}
	}

	/**
	 * Removes the minutely channels of all locations (15-minute forecast disabled).
	 */
	async removeMinutelyStates() {
		for (const loc of this.config.locations || []) {
			const locId = normalizeId(loc.name);
			if (!locId) {
				continue;
			}
			try {
				if (await this.getObjectAsync(`${locId}.minutely`)) {
					await this.delObjectAsync(`${locId}.minutely`, { recursive: true });
				}
			} catch {
				/* ok */
			}
		}
	}

	/**
	 * 15-minute forecast (Open-Meteo minutely_15) for the next 1-4 hours: one channel per slot,
	 * plus when precipitation starts / ends and an optional "precipitation soon" notification.
	 */
	async runMinutelyUpdate() {
		const locations = this.config.locations;
		if (!Array.isArray(locations) || locations.length === 0) {
			return;
		}
		const temperatureUnit = this.config.temperatureUnit || "celsius";
		const windspeedUnit = this.config.windspeedUnit || "kmh";
		const precipitationUnit = this.config.precipitationUnit || "mm";
		const tempUnit = temperatureUnit === "fahrenheit" ? "°F" : "°C";
		const windUnit =
			windspeedUnit === "ms" ? "m/s" : windspeedUnit === "mph" ? "mph" : windspeedUnit === "kn" ? "kn" : "km/h";
		const precipUnit = precipitationUnit === "inch" ? "inch" : "mm";
		const slots = Math.min(Math.max(1, Number(this.config.minutelyHours) || 4), 4) * 4;
		// threshold is configured in mm; convert for inch
		const thresholdMm = Math.max(0.01, Number(this.config.minutelyNotifyThreshold) || 0.1);
		const threshold = precipUnit === "inch" ? thresholdMm / 25.4 : thresholdMm;
		const leadMin = Math.min(Math.max(15, Number(this.config.minutelyNotifyLead) || 30), 240);
		const sysConfig = await this.getForeignObjectAsync("system.config");
		const timezone = sysConfig?.common?.timezone || "auto";
		const lang = String(this._systemLang || "en").toLowerCase();
		const warnT = I18N_WARNINGS[lang] || I18N_WARNINGS[lang.split("-")[0]] || I18N_WARNINGS.en;

		for (const loc of locations) {
			const locId = normalizeId(loc.name);
			if (!locId) {
				continue;
			}
			let data;
			try {
				data = await this.fetchMinutely(
					loc.lat,
					loc.lon,
					temperatureUnit,
					windspeedUnit,
					precipitationUnit,
					timezone,
					slots,
				);
			} catch (e) {
				this.log.warn(`15-minute forecast for "${loc.name}" failed: ${e.message}`);
				continue;
			}
			const m = data && data.minutely_15;
			if (!m || !Array.isArray(m.time)) {
				continue;
			}
			const offsetMs = (Number(data.utc_offset_seconds) || 0) * 1000;
			const startMs = t => Date.parse(`${t}Z`) - offsetMs;
			const val = (key, i) => (Array.isArray(m[key]) && m[key][i] !== undefined ? m[key][i] : null);
			const base = `${locId}.minutely`;
			await this.setObjectNotExistsAsync(base, {
				type: "channel",
				common: { name: "15-minute forecast" },
				native: {},
			});
			const count = Math.min(slots, m.time.length);
			// one folder per quarter hour, named by the minutes from now: 0min, 15min, 30min …
			const slotId = i => `${base}.${i * 15}min`;
			for (let i = 0; i < count; i++) {
				const p = slotId(i);
				await this.setObjectNotExistsAsync(p, {
					type: "channel",
					common: { name: `+${i * 15} min` },
					native: {},
				});
				await this.setDP(`${p}.time`, m.time[i], { name: "Start time", type: "string", role: "date" });
				await this.setDP(`${p}.precipitation`, val("precipitation", i), {
					name: "Precipitation",
					type: "number",
					unit: precipUnit,
					role: "value.precipitation",
				});
				await this.setDP(`${p}.rain`, val("rain", i), {
					name: "Rain",
					type: "number",
					unit: precipUnit,
					role: "value.precipitation",
				});
				await this.setDP(`${p}.showers`, val("showers", i), {
					name: "Showers",
					type: "number",
					unit: precipUnit,
					role: "value.precipitation",
				});
				await this.setDP(`${p}.snowfall`, val("snowfall", i), {
					name: "Snowfall",
					type: "number",
					unit: "cm",
					role: "value.snow",
				});
				await this.setDP(`${p}.precipitation_probability`, val("precipitation_probability", i), {
					name: "Precipitation probability",
					type: "number",
					unit: "%",
					role: "value.precipitation.chance",
				});
				await this.setDP(`${p}.weathercode`, val("weathercode", i), {
					name: "Weather code",
					type: "number",
					role: "value",
				});
				await this.setDP(`${p}.temperature`, val("temperature_2m", i), {
					name: "Temperature",
					type: "number",
					unit: tempUnit,
					role: "value.temperature",
				});
				await this.setDP(`${p}.windgusts`, val("windgusts_10m", i), {
					name: "Wind gusts",
					type: "number",
					unit: windUnit,
					role: "value.speed.wind.gust",
				});
				// only provided by ICON-D2 (Germany / Central Europe), elsewhere null
				if (val("lightning_potential", i) !== null) {
					await this.setDP(`${p}.lightning_potential`, val("lightning_potential", i), {
						name: "Lightning potential",
						type: "number",
						unit: "J/kg",
						role: "value",
					});
				}
			}
			// fewer slots configured than before: remove the surplus channels
			for (let i = count; i < 16; i++) {
				try {
					if (await this.getObjectAsync(slotId(i))) {
						await this.delObjectAsync(slotId(i), { recursive: true });
					}
				} catch {
					/* ok */
				}
			}

			// precipitation start / end within the window
			const wet = i => (Number(val("precipitation", i)) || 0) >= threshold;
			const now = Date.now();
			let first = -1;
			for (let i = 0; i < count; i++) {
				if (wet(i)) {
					first = i;
					break;
				}
			}
			const startsIn = first < 0 ? null : Math.max(0, Math.round((startMs(m.time[first]) - now) / 60000));
			let endsAt = "";
			if (first === 0) {
				for (let i = 1; i < count; i++) {
					if (!wet(i)) {
						endsAt = String(m.time[i]).slice(11, 16);
						break;
					}
				}
			}
			await this.setDP(`${base}.rain_starts_in`, startsIn, {
				name: "Precipitation starts in (0 = now, empty = not within the window)",
				type: "number",
				unit: "min",
				role: "value",
			});
			await this.setDP(`${base}.rain_ends_at`, endsAt, {
				name: "Precipitation ends at (empty = not raining or not within the window)",
				type: "string",
				role: "text",
			});
			const nc = buildNowcast(
				m.time.slice(0, count).map((t, i) => ({
					time: String(t).slice(11, 16),
					prec: Number(val("precipitation", i)) || 0,
					snow: Number(val("snowfall", i)) || 0,
					lp: Number(val("lightning_potential", i)) || 0,
				})),
				threshold,
				lang,
				startsIn,
				first < 0 ? await this.laterPrecipStart(locId, String(m.time[count - 1]), threshold) : null,
			);
			await this.setDP(`${base}.text`, nc ? nc.text : "", {
				name: "Short-range forecast as text (e.g. rain from 08:30 (in 45 min))",
				type: "string",
				role: "text",
			});

			// notification: once per wet spell, when it starts within the lead time (not if it already rains)
			if (first < 0) {
				this._minutelyNotified.delete(locId);
			} else if (
				this.config.minutelyNotify &&
				startsIn !== null &&
				startsIn > 0 &&
				startsIn <= leadMin &&
				!this._minutelyNotified.get(locId)
			) {
				let amount = 0;
				for (let i = first; i < count && wet(i); i++) {
					amount += Number(val("precipitation", i)) || 0;
				}
				const amountText = `${Math.round(amount * 10) / 10} ${precipUnit}`;
				await this._sendNotification(
					"precipitation_soon",
					warnT.precipSoon(loc.name, startsIn, String(m.time[first]).slice(11, 16), amountText),
				);
				this._minutelyNotified.set(locId, true);
			}

			// widgets show the short-range forecast: rebuild them with the new 15-minute data
			await this.rebuildWidgets(locId, "15-minute update");
		}
	}

	/**
	 * Short-range forecast for a widget from the minutely states (null if disabled or not available)
	 *
	 * @param {any} widget - widget config
	 * @param {string} locId - location id
	 * @returns {Promise<any>} nowcast
	 */
	async widgetNowcast(widget, locId) {
		if (!this.config.minutelyEnabled || widget.nowcast === false) {
			return null;
		}
		const gs = async id => (await this.getStateAsync(id))?.val ?? null;
		const slots = [];
		for (let i = 0; i < 16; i++) {
			const b = `${locId}.minutely.${i * 15}min.`;
			const time = await gs(`${b}time`);
			if (!time) {
				break;
			}
			slots.push({
				time: String(time).slice(11, 16),
				date: String(time).slice(0, 10),
				prec: Number(await gs(`${b}precipitation`)) || 0,
				snow: Number(await gs(`${b}snowfall`)) || 0,
				lp: Number(await gs(`${b}lightning_potential`)) || 0,
			});
		}
		// minutes until the start, corrected by the age of the value
		const st = await this.getStateAsync(`${locId}.minutely.rain_starts_in`);
		const startsIn =
			st && typeof st.val === "number" ? Math.max(1, st.val - Math.round((Date.now() - st.ts) / 60000)) : null;
		const thresholdMm = Math.max(0.01, Number(this.config.minutelyNotifyThreshold) || 0.1);
		const threshold = this.config.precipitationUnit === "inch" ? thresholdMm / 25.4 : thresholdMm;
		const wetSlot = slots.some(x => x.prec >= threshold);
		const later =
			!wetSlot && slots.length
				? await this.laterPrecipStart(
						locId,
						`${slots[slots.length - 1].date}T${slots[slots.length - 1].time}`,
						threshold,
					)
				: null;
		return buildNowcast(slots, threshold, this._systemLang, startsIn, later);
	}

	/**
	 * First hour with precipitation after the 15-minute window, from the hourly forecast
	 *
	 * @param {string} locId - location id
	 * @param {string} lastSlot - start of the last 15-minute slot "YYYY-MM-DDTHH:MM"
	 * @param {number} threshold - precipitation per 15 min from which it counts (applied per hour)
	 * @returns {Promise<{time: string, kind: string}|null>} start "HH:MM" and kind (rain/snow/thunder), null if none within the hourly forecast
	 */
	async laterPrecipStart(locId, lastSlot, threshold) {
		const gs = async id => (await this.getStateAsync(id))?.val ?? null;
		const endDate = lastSlot.slice(0, 10);
		const endHour = parseInt(lastSlot.slice(11, 13), 10);
		for (let d = 0; d < 16; d++) {
			const date = await gs(`${locId}.day${d}.date`);
			if (!date) {
				break;
			}
			if (date < endDate) {
				continue;
			}
			for (let h = date === endDate ? endHour + 1 : 0; h < 24; h++) {
				const hp = `${locId}.day${d}.hourly.h${String(h).padStart(2, "0")}.`;
				const prec = await gs(`${hp}precipitation`);
				if (prec === null) {
					return null; // end of the hourly forecast
				}
				if (Number(prec) >= threshold) {
					const snow = Number(await gs(`${hp}snowfall`)) || 0;
					const kind =
						(await gs(`${hp}is_thunderstorm`)) === true
							? "thunder"
							: snow > 0 && snow * 7 >= Number(prec)
								? "snow"
								: "rain";
					return { time: `${String(h).padStart(2, "0")}:00`, kind };
				}
			}
		}
		return null;
	}

	/**
	 * Thin precipitation strip of the short-range forecast on the time axis of the hourly row
	 * (replaces a divider line of the same height, so the widget keeps its size)
	 *
	 * @param {any} nc - nowcast
	 * @param {string} height - CSS height
	 * @param {string} divColor - divider colour
	 * @param {number} startMin - start of the hourly row (minutes after midnight)
	 * @param {number} totalMin - duration of the hourly row in minutes
	 * @returns {string} HTML
	 */
	nowcastStrip(nc, height, divColor, startMin, totalMin) {
		const max = Math.max(0.5, ...nc.slots.map(x => x.prec));
		const toMin = hm => parseInt(hm.slice(0, 2), 10) * 60 + parseInt(hm.slice(3, 5), 10);
		const segs = nc.slots
			.map(x => {
				if (!x.wet) {
					return "";
				}
				let off = toMin(x.time) - startMin;
				if (off < 0) {
					off += 1440;
				}
				if (off >= totalMin) {
					return "";
				}
				const col = isSnow(x) ? "230,240,255" : x.lp >= THUNDER_LP ? "255,193,7" : "66,165,245";
				const alpha = (0.45 + 0.55 * Math.min(1, x.prec / max)).toFixed(2);
				return `<span style="position:absolute;top:0;bottom:0;left:${((off / totalMin) * 100).toFixed(2)}%;width:${((15 / totalMin) * 100).toFixed(2)}%;background:rgba(${col},${alpha});"></span>`;
			})
			.join("");
		return `<div title="${nc.text}" style="position:relative;height:${height};box-sizing:border-box;border-top:1px solid ${divColor};overflow:hidden;">${segs}</div>`;
	}

	/**
	 * Rebuilds all widgets of a location (e.g. after new warnings or 15-minute data)
	 *
	 * @param {string} locId - location id
	 * @param {string} reason - for the log
	 */
	async rebuildWidgets(locId, reason) {
		// Web-Komponente: zwischengespeicherte Widgets dieses Ortes verwerfen und Aktualisierung melden
		for (const k of this._widgetRenderCache.keys()) {
			if (k.startsWith(`${locId}|`)) {
				this._widgetRenderCache.delete(k);
			}
		}
		await this.setDP(`${locId}.widgetUpdated`, Date.now(), {
			name: "Widget data updated (for the web component)",
			type: "number",
			role: "date",
		});
		const widgets = Array.isArray(this.config.widgets) ? this.config.widgets : [];
		for (const widget of widgets) {
			const safeWId = normalizeId(widget.id || "");
			if (!safeWId || normalizeId(widget.locationName) !== locId) {
				continue;
			}
			try {
				const html =
					widget.variant === "detailed"
						? await this.buildDetailedWidgetHtml(widget, locId)
						: widget.variant === "chart"
							? await this.buildChartWidgetHtml(widget, locId)
							: await this.buildWidgetHtml(widget, locId);
				await this.setDPChanged(`${locId}.widget.${safeWId}`, html, {
					name: `Widget ${widget.id}`,
					type: "string",
					role: "html",
				});
			} catch (err) {
				this.log.error(`Widget rebuild (${reason}): ${err.message}`);
			}
		}
	}

	/**
	 * Open-Meteo 15-minute forecast for the next slots (each slot = 15 minutes)
	 *
	 * @param {number} lat - latitude
	 * @param {number} lon - longitude
	 * @param {string} temperatureUnit - "celsius" or "fahrenheit"
	 * @param {string} windspeedUnit - "kmh", "ms", "mph" or "kn"
	 * @param {string} precipitationUnit - "mm" or "inch"
	 * @param {string} timezone - e.g. "Europe/Berlin" or "auto"
	 * @param {number} slots - number of 15-minute slots (max. 16)
	 * @returns {Promise<any>} parsed response (minutely_15, utc_offset_seconds)
	 */
	fetchMinutely(lat, lon, temperatureUnit, windspeedUnit, precipitationUnit, timezone, slots) {
		const url =
			`https://api.open-meteo.com/v1/forecast` +
			`?latitude=${lat}&longitude=${lon}` +
			`&minutely_15=precipitation,rain,showers,snowfall,precipitation_probability,weathercode,temperature_2m,windgusts_10m,lightning_potential` +
			`&forecast_minutely_15=${slots}` +
			`&timezone=${encodeURIComponent(timezone)}` +
			`&temperature_unit=${temperatureUnit}` +
			`&windspeed_unit=${windspeedUnit}` +
			`&precipitation_unit=${precipitationUnit}`;
		return new Promise((resolve, reject) => {
			const req = https.get(url, { timeout: 15000 }, res => {
				let raw = "";
				res.on("data", c => (raw += c));
				res.on("end", () => {
					if (res.statusCode && res.statusCode >= 400) {
						let reason = raw;
						try {
							reason = JSON.parse(raw)?.reason || raw;
						} catch {
							/* ignore */
						}
						reject(new Error(`HTTP ${res.statusCode}: ${reason}`));
						return;
					}
					try {
						resolve(JSON.parse(raw));
					} catch (e) {
						reject(e);
					}
				});
			});
			req.on("timeout", () => req.destroy(new Error("Request timed out")));
			req.on("error", reject);
		});
	}

	/**
	 * Runs a full weather update for all configured locations
	 */
	async runUpdate() {
		let locations = this.config.locations;
		const daysCount = Math.min(Math.max(1, this.config.daysCount ?? 7), 16);
		const hourlyDays = this.config.hourlyDays ?? 3;
		const temperatureUnit = this.config.temperatureUnit || "celsius";
		const windspeedUnit = this.config.windspeedUnit || "kmh";
		const precipitationUnit = this.config.precipitationUnit || "mm";
		const iconSet = this.config.iconSet || "basmilius";
		const enablePollen = !!this.config.enablePollen;
		const warnOfficial = !!this.config.warnOfficial;
		const enableAirQuality = this.config.enableAirQuality !== false;
		const enableAirQualityHourly = enableAirQuality && !!this.config.enableAirQualityHourly;
		const enableAstronomy = this.config.enableAstronomy !== false;
		const enableAstronomyHourly = enableAstronomy && !!this.config.enableAstronomyHourly;
		const enableAgriculture = !!this.config.enableAgriculture;
		const enableAgricultureHourly = enableAgriculture && !!this.config.enableAgricultureHourly;
		const enablePollenHourly = enablePollen && !!this.config.enablePollenHourly;
		const enableComfort = !!this.config.enableComfort;
		const enableComfortHourly = enableComfort && !!this.config.enableComfortHourly;

		// Read system.config once for language, timezone and location fallback
		const sysConfig = await this.getForeignObjectAsync("system.config");
		const rawLang = (sysConfig?.common?.language || "en").toLowerCase();
		const SUPPORTED_LANGS = ["de", "en", "fr", "it", "es", "pt", "nl", "pl", "ru", "uk", "zh-cn"];
		const lang = SUPPORTED_LANGS.includes(rawLang)
			? rawLang
			: SUPPORTED_LANGS.includes(rawLang.split("-")[0])
				? rawLang.split("-")[0]
				: "en";
		const timezone = sysConfig?.common?.timezone || "auto";

		if (!Array.isArray(locations) || locations.length === 0) {
			// Fallback: use ioBroker system coordinates from system.config
			const lat = sysConfig?.common?.latitude;
			const lon = sysConfig?.common?.longitude;
			const city = sysConfig?.common?.city || "Home";
			if (lat != null && lon != null) {
				this.log.info(`No locations configured – using ioBroker system location: ${city} (${lat}, ${lon})`);
				locations = [{ name: city, lat, lon }];
			} else {
				this.log.error("No locations configured and no system location set in ioBroker.");
				await this.setState("info.connection", false, true);
				return;
			}
		}

		if (hourlyDays > daysCount) {
			this.log.error(`hourlyDays (${hourlyDays}) must not exceed daysCount (${daysCount})!`);
			await this.setState("info.connection", false, true);
			return;
		}

		const tempUnit = temperatureUnit === "fahrenheit" ? "°F" : "°C";
		const windUnit =
			windspeedUnit === "ms" ? "m/s" : windspeedUnit === "mph" ? "mph" : windspeedUnit === "kn" ? "kn" : "km/h";
		const precipUnit = precipitationUnit === "inch" ? "inch" : "mm";
		const units = { tempUnit, windUnit, precipUnit, windspeedUnit };

		const validLocationIds = new Set(locations.map(loc => normalizeId(loc.name)).filter(id => id.length > 0));
		await ensureWallpaperCarouselManifest(this, locations);

		let anySuccess = false;

		for (const loc of locations) {
			const locId = normalizeId(loc.name);
			if (!locId) {
				continue;
			}

			try {
				let data;
				let lastErr;
				for (let attempt = 1; attempt <= 3; attempt++) {
					try {
						data = await this.fetchWeather(
							loc.lat,
							loc.lon,
							daysCount,
							temperatureUnit,
							windspeedUnit,
							precipitationUnit,
							timezone,
						);
						lastErr = null;
						break;
					} catch (err) {
						lastErr = err;
						if (attempt < 3) {
							this.log.warn(
								`Fetch failed for "${loc.name}" (attempt ${attempt}/3): ${err.message} – retrying in 60s`,
							);
							await this.delay(60000);
						}
					}
				}
				if (lastErr) {
					throw lastErr;
				}

				await this.setObjectNotExistsAsync(locId, {
					type: "channel",
					common: { name: loc.name },
					native: {},
				});

				await this.processData(
					data,
					locId,
					daysCount,
					hourlyDays,
					units,
					iconSet,
					loc,
					enableAstronomy,
					enableAstronomyHourly,
					enableAgriculture,
					enableAgricultureHourly,
					enableComfort,
					enableComfortHourly,
					lang,
				);
				await this.cleanupLocation(locId, daysCount, hourlyDays);

				if (enablePollen || enableAirQuality) {
					try {
						const aq = await this.fetchAirQuality(loc.lat, loc.lon, timezone);
						await this.processPollen(
							aq,
							locId,
							hourlyDays,
							enablePollen,
							enableAirQuality,
							enableAirQualityHourly,
							enablePollenHourly,
							lang,
						);
					} catch (err) {
						const hint = err.message.includes("timed out")
							? " (network timeout – will retry next cycle)"
							: " (location may be outside supported region)";
						this.log.warn(`Pollen/air quality fetch failed for "${loc.name}": ${err.message}${hint}`);
					}
				} else {
					// Both pollen and air quality disabled – clean up all related channels
					try {
						await this.delObjectAsync(`${locId}.current.air_quality`, { recursive: true });
					} catch {
						/* ok */
					}
					try {
						await this.delObjectAsync(`${locId}.current.pollen`, { recursive: true });
					} catch {
						/* ok */
					}
					for (let d = 0; d < daysCount; d++) {
						try {
							await this.delObjectAsync(`${locId}.day${d}.pollen`, { recursive: true });
						} catch {
							/* ok */
						}
						try {
							await this.delObjectAsync(`${locId}.day${d}.air_quality`, { recursive: true });
						} catch {
							/* ok */
						}
					}
					for (let d = 0; d < hourlyDays; d++) {
						for (let hh = 0; hh < 24; hh++) {
							const _hk = `h${String(hh).padStart(2, "0")}`;
							try {
								await this.delObjectAsync(`${locId}.day${d}.hourly.${_hk}.pollen`, { recursive: true });
							} catch {
								/* ok */
							}
							try {
								await this.delObjectAsync(`${locId}.day${d}.hourly.${_hk}.air_quality`, {
									recursive: true,
								});
							} catch {
								/* ok */
							}
						}
					}
				}

				if (!warnOfficial) {
					try {
						await this.delObjectAsync(`${locId}.warnings`, { recursive: true });
					} catch {
						/* ok */
					}
				}

				anySuccess = true;
				this.log.info(`OpenMeteo updated: ${loc.name} (${daysCount} days, ${hourlyDays} with hourly data)`);
			} catch (err) {
				this.log.error(`Error fetching weather data for "${loc.name}": ${err.message}`);
			}
		}

		if (anySuccess) {
			this.consecutiveFailures = 0;
		} else {
			this.consecutiveFailures++;
			this.log.warn(`All locations failed (${this.consecutiveFailures}x in a row) – keeping last state`);
		}
		await this.setState("info.connection", anySuccess || this.consecutiveFailures < 1, true);
		if (anySuccess) {
			await this.setObjectNotExistsAsync("info.lastUpdate", {
				type: "state",
				common: { name: "Last Update", type: "string", role: "date", read: true, write: false },
				native: {},
			});
			await this.setState("info.lastUpdate", new Date().toISOString(), true);
		}
		await this.cleanupOrphanedLocations(validLocationIds);

		// Generate widget HTML DPs
		if (anySuccess) {
			const widgets = Array.isArray(this.config.widgets) ? this.config.widgets : [];
			const activeWidgetKeys = new Set();
			for (const widget of widgets) {
				if (!widget.id || !widget.locationName) {
					continue;
				}
				const safeWidgetId = normalizeId(widget.id);
				if (!safeWidgetId) {
					continue;
				}
				const locId = normalizeId(widget.locationName);
				if (!validLocationIds.has(locId)) {
					continue;
				}
				const dpKey = `${locId}.widget.${safeWidgetId}`;
				activeWidgetKeys.add(dpKey);
				try {
					const html =
						widget.variant === "detailed"
							? await this.buildDetailedWidgetHtml(widget, locId)
							: widget.variant === "chart"
								? await this.buildChartWidgetHtml(widget, locId)
								: await this.buildWidgetHtml(widget, locId);
					await this.setObjectNotExistsAsync(`${locId}.widget`, {
						type: "channel",
						common: { name: "Widget" },
						native: {},
					});
					await this.setDPChanged(dpKey, html, {
						name: `Widget ${widget.id}`,
						type: "string",
						role: "html",
					});
				} catch (err) {
					this.log.error(`Widget ${widget.id} error: ${err.message}`);
				}
			}
			// Cleanup removed widgets
			await this.cleanupOrphanedWidgets(validLocationIds, activeWidgetKeys);
		}

		// Weather warnings
		if (anySuccess) {
			await this.checkWeatherWarnings(locations, lang);
		}
	}

	/**
	 * Races a promise against a hard timeout so a single hung request (e.g. a socket that never
	 * emits "timeout" or "error") can never permanently stall the recurring warning-update schedule.
	 *
	 * @param {Promise} promise
	 * @param {number} ms
	 * @param {string} label
	 * @returns {Promise}
	 */
	_withHardTimeout(promise, ms, label) {
		return new Promise((resolve, reject) => {
			const t = this.setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
			promise.then(
				v => {
					this.clearTimeout(t);
					resolve(v);
				},
				e => {
					this.clearTimeout(t);
					reject(e);
				},
			);
		});
	}

	async runWarnUpdate() {
		if (!this.config.warnOfficial && !this.config.warnOfficialFetch) {
			return;
		}
		const locations = this.config.locations;
		if (!locations || !locations.length) {
			return;
		}
		for (const loc of locations) {
			const locId = normalizeId(loc.name);
			if (!locId) {
				continue;
			}
			try {
				await this._withHardTimeout(
					(async () => {
						const locInfo = await this.fetchLocationInfo(loc.lat, loc.lon);
						this.log.debug(
							`Location info for "${loc.name}": country=${locInfo.countryCode}, warnCell=${locInfo.warncellId}`,
						);
						if (locInfo.countryCode === "de" && locInfo.warncellId) {
							const dwdWarnings = await this.fetchDwdWarnings(locInfo.warncellId);
							this.log.debug(`DWD: ${dwdWarnings.length} warning(s) for "${loc.name}"`);
							await this.processDwdWarnings(dwdWarnings, locId);
						} else if (METEOALARM_COUNTRIES[locInfo.countryCode]) {
							const warnings = await this.fetchMeteoAlarmWarnings(loc.lat, loc.lon, locInfo.countryCode);
							this.log.debug(`MeteoAlarm: ${warnings.length} warning(s) for "${loc.name}"`);
							await this.processMeteoAlarmWarnings(warnings, locId);
						} else {
							this.log.debug(
								`Official warnings: no supported service for country "${locInfo.countryCode}" (${loc.name})`,
							);
						}
					})(),
					60000,
					`Official warnings fetch for "${loc.name}"`,
				);
			} catch (err) {
				const hint = err.message.includes("timed out")
					? " (network timeout – will retry next cycle)"
					: " (service may be unavailable or location outside supported region)";
				this.log.warn(`Official warnings fetch failed for "${loc.name}": ${err.message}${hint}`);
			}
			await this._saveWarnState();

			// Rebuild widgets for this location so the badge reflects current warnings
			await this.rebuildWidgets(locId, "warn update");
		}
	}

	/**
	 * Checks upcoming hourly data for storm and thunderstorm warnings and sends notifications once per event.
	 *
	 * @param {Array} locations - List of location configs
	 */
	/**
	 * Finds the end of a weather event by scanning raw hourly data forward from startTime.
	 * Returns "HH:00 Uhr" of the first hour the event is gone, or null if it lasts only 1 hour.
	 *
	 * @param {object} hoursByDate - raw hourly data keyed by date string "YYYY-MM-DD"
	 * @param {Date} startTime - start of the event (the targetTime from checkWeatherWarnings)
	 * @param {Function} checkFn - returns true if the event is active for a given hourly data object
	 * @param lang
	 * @returns {string|null}
	 */
	findEventEnd(hoursByDate, startTime, checkFn, lang = "en") {
		let lastTrueTime = startTime;
		const cur = new Date(startTime.getTime() + 60 * 60 * 1000); // start at next hour

		for (let step = 0; step < 24 * 14; step++) {
			const dateKey = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`;
			const hData = (hoursByDate[dateKey] || [])[cur.getHours()];
			if (!hData || !checkFn(hData)) {
				break;
			}
			lastTrueTime = new Date(cur.getTime());
			cur.setTime(cur.getTime() + 60 * 60 * 1000);
		}

		if (lastTrueTime === startTime) {
			return null;
		}
		const warnT = I18N_WARNINGS[lang] || I18N_WARNINGS.en;
		const weekdays = I18N_WEEKDAYS[lang] || I18N_WEEKDAYS.en;
		const endTime = new Date(lastTrueTime.getTime() + 60 * 60 * 1000);
		const endHourStr = `${String(endTime.getHours()).padStart(2, "0")}:00${warnT.hourSuffix}`;
		const startDay = new Date(startTime.getFullYear(), startTime.getMonth(), startTime.getDate());
		const endDay = new Date(endTime.getFullYear(), endTime.getMonth(), endTime.getDate());
		const dayDiff = Math.round((endDay - startDay) / (24 * 60 * 60 * 1000));
		const str = dayDiff > 0 ? `${weekdays[endTime.getDay()]} ${endHourStr}` : endHourStr;
		return { str, endMs: endTime.getTime() };
	}

	async checkWeatherWarnings(locations, lang = "en") {
		const warnStorm = !!this.config.warnStorm;
		const warnThunderstorm = !!this.config.warnThunderstorm;
		const warnFrost = !!this.config.warnFrost;
		if (!warnStorm && !warnThunderstorm && !warnFrost) {
			return;
		}
		const leadHours = this.config.warnLeadHours ?? 2;
		const stormBft = this.config.warnStormBft ?? 8;
		const frostThreshold = this.config.warnFrostThreshold ?? 0;
		const now = new Date();

		for (const loc of locations) {
			const locId = normalizeId(loc.name);
			if (!locId) {
				continue;
			}

			const hoursByDate = this._latestHoursByDate?.[locId] || {};
			const targetTime = new Date(now.getTime() + leadHours * 60 * 60 * 1000);
			const targetDateKey = `${targetTime.getFullYear()}-${String(targetTime.getMonth() + 1).padStart(2, "0")}-${String(targetTime.getDate()).padStart(2, "0")}`;
			const targetHour = targetTime.getHours();
			const hData = (hoursByDate[targetDateKey] || [])[targetHour];
			const warnT = I18N_WARNINGS[lang] || I18N_WARNINGS.en;
			const weekdays = I18N_WEEKDAYS[lang] || I18N_WEEKDAYS.en;
			const todayDay = new Date().getDay();
			const fromHourStr = `${String(targetHour).padStart(2, "0")}:00${warnT.hourSuffix}`;
			const fromStr =
				targetTime.getDay() !== todayDay ? `${weekdays[targetTime.getDay()]} ${fromHourStr}` : fromHourStr;

			const stormKey = `${locId}_storm`;
			const thunderKey = `${locId}_thunder`;

			try {
				if (warnStorm) {
					const isStorm = hData != null && speedToBeaufort(hData.gustKmh, "kmh") >= stormBft;
					if (isStorm) {
						const end = this.findEventEnd(
							hoursByDate,
							targetTime,
							hd => speedToBeaufort(hd.gustKmh, "kmh") >= stormBft,
							lang,
						);
						const timeRange = end ? warnT.timeRange(fromStr, end.str) : warnT.timeAt(fromStr);
						if (!this.warnState[stormKey]) {
							this.warnState[stormKey] = { active: true, endMs: end?.endMs ?? null };
							this.log.warn(`Storm warning for ${loc.name} in ${leadHours}h`);
							await this._sendNotification("storm", warnT.storm(loc.name, stormBft, timeRange));
						} else if (
							end &&
							this.warnState[stormKey].endMs &&
							end.endMs > this.warnState[stormKey].endMs + 60 * 60 * 1000
						) {
							this.warnState[stormKey].endMs = end.endMs;
							this.log.warn(`Storm warning extended for ${loc.name}`);
							await this._sendNotification("storm", warnT.stormExt(loc.name, stormBft, end.str));
						}
					} else {
						this.warnState[stormKey] = null;
					}
				}

				if (warnThunderstorm) {
					const isThunder = hData != null && [95, 96, 99].includes(hData.weathercode);
					if (isThunder) {
						const end = this.findEventEnd(
							hoursByDate,
							targetTime,
							hd => [95, 96, 99].includes(hd.weathercode),
							lang,
						);
						const timeRange = end ? warnT.timeRange(fromStr, end.str) : warnT.timeAt(fromStr);
						if (!this.warnState[thunderKey]) {
							this.warnState[thunderKey] = { active: true, endMs: end?.endMs ?? null };
							this.log.warn(`Thunderstorm warning for ${loc.name} in ${leadHours}h`);
							await this._sendNotification("thunderstorm", warnT.thunder(loc.name, timeRange));
						} else if (
							end &&
							this.warnState[thunderKey].endMs &&
							end.endMs > this.warnState[thunderKey].endMs + 60 * 60 * 1000
						) {
							this.warnState[thunderKey].endMs = end.endMs;
							this.log.warn(`Thunderstorm warning extended for ${loc.name}`);
							await this._sendNotification("thunderstorm", warnT.thunderExt(loc.name, end.str));
						}
					} else {
						this.warnState[thunderKey] = null;
					}
				}

				if (warnFrost) {
					const frostKey = `${locId}_frost`;
					const isFrost = hData != null && hData.temperature !== null && hData.temperature <= frostThreshold;
					if (isFrost) {
						if (!this.warnState[frostKey]) {
							this.warnState[frostKey] = true;
							const end = this.findEventEnd(
								hoursByDate,
								targetTime,
								hd => hd.temperature !== null && hd.temperature <= frostThreshold,
								lang,
							);
							const timeRange = end ? warnT.timeRange(fromStr, end.str) : warnT.timeAt(fromStr);
							this.log.warn(`Frost warning for ${loc.name}: ${hData.temperature}°C in ${leadHours}h`);
							await this._sendNotification(
								"frost_warning",
								warnT.frost(loc.name, hData.temperature, timeRange),
							);
						}
					} else {
						this.warnState[frostKey] = null;
					}
				}
			} catch (err) {
				this.log.error(`Error during weather warning check for ${loc.name}: ${err.message}`);
			}
		}
	}

	/**
	 * Builds HTML widget string from adapter states
	 *
	 * @param {object} widget - Widget config
	 * @param {string} locId - Location channel ID
	 * @returns {Promise<string>} HTML string
	 */
	async buildWidgetHtml(widget, locId) {
		const p = locId;
		// c(x): converts a design-px value (at 450 px reference width) to a
		// container-relative cqw unit so every size scales with the actual cell width.
		const c = x => `${(x / 4.5).toFixed(2)}cqw`;
		const sh = Math.max(0.1, 1 + (widget.scaleHeader ?? 0) * 0.2);
		const sd = Math.max(0.1, 1 + (widget.scaleDetails ?? 0) * 0.2);
		const sfv = Math.max(0.1, 1 + (widget.scaleForecast ?? 0) * 0.2);
		const ch = x => c(x * sh);
		const cd = x => c(x * sd);
		const cf = x => c(x * sfv);
		const isLight = widget.theme === "light";
		const isCustom = widget.theme === "custom";

		let textColor, subColor, fadeColor, divColor, iconColor, bgColor;

		if (isCustom) {
			const textBase = widget.textBase || "#000000";
			bgColor = widget.bgColor && widget.bgColor !== "transparent" ? widget.bgColor : "transparent";
			const hexToRgba = (hex, alpha) => {
				const r = parseInt(hex.slice(1, 3), 16);
				const g = parseInt(hex.slice(3, 5), 16);
				const b = parseInt(hex.slice(5, 7), 16);
				return `rgba(${r},${g},${b},${alpha})`;
			};
			textColor = hexToRgba(textBase, 0.9);
			subColor = hexToRgba(textBase, 0.7);
			fadeColor = hexToRgba(textBase, 0.45);
			divColor = hexToRgba(textBase, 0.2);
			iconColor = hexToRgba(textBase, 0.85);
		} else {
			bgColor = "transparent";
			textColor = isLight ? "rgba(255,255,255,1)" : "rgba(0,0,0,0.87)";
			subColor = isLight ? "rgba(255,255,255,0.7)" : "rgba(0,0,0,0.6)";
			fadeColor = isLight ? "rgba(255,255,255,0.45)" : "rgba(0,0,0,0.45)";
			divColor = isLight ? "rgba(255,255,255,0.2)" : "rgba(0,0,0,0.15)";
			iconColor = isLight ? "rgba(255,255,255,0.85)" : "rgba(0,0,0,0.6)";
		}

		const _iconSet = this._widgetIconSet(widget);
		const isAmcharts = _iconSet.startsWith("amcharts");
		const isBasmilius = _iconSet.startsWith("basmilius");
		const isWmoSvg = _iconSet === "wmo_svg";
		const mainIconCqw = ch(isAmcharts ? 95 : isBasmilius ? 82 : 75);
		const wmoSvgFilter = isWmoSvg && hasLightText(widget) ? "filter:invert(1);" : "";
		const imgScale = isAmcharts
			? "transform:scale(1.6);transform-origin:center;"
			: isBasmilius
				? "transform:scale(1.1);transform-origin:center;"
				: "";

		// SVG icons use inline CSS width/height so cqw units apply correctly.
		const mdi = (path, size = 16, ml = 0, scale = 1) =>
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" style="width:${c(size * scale)};height:${c(size * scale)};vertical-align:middle;fill:${iconColor};flex-shrink:0;${ml ? `margin-left:${c(ml)};` : ""}"><path d="${path}"/></svg>`;

		const MDI = {
			wind: "M4,10A1,1 0 0,1 3,9A1,1 0 0,1 4,8H12A2,2 0 0,0 14,6A2,2 0 0,0 12,4C11.45,4 10.95,4.22 10.59,4.59C10.2,5 9.56,5 9.17,4.59C8.78,4.2 8.78,3.56 9.17,3.17C9.9,2.45 10.9,2 12,2A4,4 0 0,1 16,6A4,4 0 0,1 12,10H4M19,12A1,1 0 0,0 20,11A1,1 0 0,0 19,10C18.72,10 18.47,10.11 18.29,10.29C17.9,10.68 17.27,10.68 16.88,10.29C16.5,9.9 16.5,9.27 16.88,8.88C17.42,8.34 18.17,8 19,8A3,3 0 0,1 22,11A3,3 0 0,1 19,14H5A1,1 0 0,1 4,13A1,1 0 0,1 5,12H19M18,18H4A1,1 0 0,1 3,17A1,1 0 0,1 4,16H18A3,3 0 0,1 21,19A3,3 0 0,1 18,22C17.17,22 16.42,21.66 15.88,21.12C15.5,20.73 15.5,20.1 15.88,19.71C16.27,19.32 16.9,19.32 17.29,19.71C17.47,19.89 17.72,20 18,20A1,1 0 0,0 19,19A1,1 0 0,0 18,18Z",
			sun: "M3.55 19.09L4.96 20.5L6.76 18.71L5.34 17.29M12 6C8.69 6 6 8.69 6 12S8.69 18 12 18 18 15.31 18 12C18 8.68 15.31 6 12 6M20 13H23V11H20M17.24 18.71L19.04 20.5L20.45 19.09L18.66 17.29M20.45 5L19.04 3.6L17.24 5.39L18.66 6.81M13 1H11V4H13M6.76 5.39L4.96 3.6L3.55 5L5.34 6.81L6.76 5.39M1 13H4V11H1M13 20H11V23H13",
			humid: "M12,3.25C12,3.25 6,10 6,14C6,17.32 8.69,20 12,20A6,6 0 0,0 18,14C18,10 12,3.25 12,3.25M14.47,9.97L15.53,11.03L9.53,17.03L8.47,15.97M9.75,10A1.25,1.25 0 0,1 11,11.25A1.25,1.25 0 0,1 9.75,12.5A1.25,1.25 0 0,1 8.5,11.25A1.25,1.25 0 0,1 9.75,10M14.25,14.5A1.25,1.25 0 0,1 15.5,15.75A1.25,1.25 0 0,1 14.25,17A1.25,1.25 0 0,1 13,15.75A1.25,1.25 0 0,1 14.25,14.5Z",
			press: "M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M12,4A8,8 0 0,1 20,12C20,14.4 19,16.5 17.3,18C15.9,16.7 14,16 12,16C10,16 8.2,16.7 6.7,18C5,16.5 4,14.4 4,12A8,8 0 0,1 12,4M14,5.89C13.62,5.9 13.26,6.15 13.1,6.54L11.81,9.77L11.71,10C11,10.13 10.41,10.6 10.14,11.26C9.73,12.29 10.23,13.45 11.26,13.86C12.29,14.27 13.45,13.77 13.86,12.74C14.12,12.08 14,11.32 13.57,10.76L13.67,10.5L14.96,7.29L14.97,7.26C15.17,6.75 14.92,6.17 14.41,5.96C14.28,5.91 14.15,5.89 14,5.89M10,6A1,1 0 0,0 9,7A1,1 0 0,0 10,8A1,1 0 0,0 11,7A1,1 0 0,0 10,6M7,9A1,1 0 0,0 6,10A1,1 0 0,0 7,11A1,1 0 0,0 8,10A1,1 0 0,0 7,9M17,9A1,1 0 0,0 16,10A1,1 0 0,0 17,11A1,1 0 0,0 18,10A1,1 0 0,0 17,9Z",
			rain: "M6,14.03A1,1 0 0,1 7,15.03C7,15.58 6.55,16.03 6,16.03C3.24,16.03 1,13.79 1,11.03C1,8.27 3.24,6.03 6,6.03C7,3.68 9.3,2.03 12,2.03C15.43,2.03 18.24,4.69 18.5,8.06L19,8.03A4,4 0 0,1 23,12.03C23,14.23 21.21,16.03 19,16.03H18C17.45,16.03 17,15.58 17,15.03C17,14.47 17.45,14.03 18,14.03H19A2,2 0 0,0 21,12.03A2,2 0 0,0 19,10.03H17V9.03C17,6.27 14.76,4.03 12,4.03C9.5,4.03 7.45,5.84 7.06,8.21C6.73,8.09 6.37,8.03 6,8.03A3,3 0 0,0 3,11.03A3,3 0 0,0 6,14.03M12,14.15C12.18,14.39 12.37,14.66 12.56,14.94C13,15.56 14,17.03 14,18C14,19.11 13.1,20 12,20A2,2 0 0,1 10,18C10,17.03 11,15.56 11.44,14.94C11.63,14.66 11.82,14.4 12,14.15M12,11.03L11.5,11.59C11.5,11.59 10.65,12.55 9.79,13.81C8.93,15.06 8,16.56 8,18A4,4 0 0,0 12,22A4,4 0 0,0 16,18C16,16.56 15.07,15.06 14.21,13.81C13.35,12.55 12.5,11.59 12.5,11.59",
		};

		const gs = this._iconSetGetter(widget, async id => (await this.getStateAsync(id))?.val ?? "");

		// For custom icons: resolve /files/ URLs to base64 data URLs so they work
		// outside admin context (VIS, jarvis, etc. don't have access to /files/).
		const iconCache = new Map();
		const resolveIcon = async url => {
			if (!url || !url.startsWith("/files/")) {
				return url;
			}
			const filePath = url.split("?")[0].replace(`/files/${this.namespace}/`, "");
			if (iconCache.has(filePath)) {
				return iconCache.get(filePath);
			}
			try {
				const raw = await this.readFileAsync(this.namespace, filePath);
				const buf = Buffer.isBuffer(raw)
					? raw
					: raw?.file instanceof Buffer
						? raw.file
						: typeof raw?.file === "string"
							? Buffer.from(raw.file)
							: raw?.data instanceof Buffer
								? raw.data
								: null;
				if (!buf) {
					return url;
				}
				const dataUrl = `data:image/svg+xml;base64,${buf.toString("base64")}`;
				iconCache.set(filePath, dataUrl);
				return dataUrl;
			} catch {
				return url;
			}
		};

		const [curTemp, curDesc, curIconRaw, curSummary, sunH, sunriseRaw, sunsetRaw] = await Promise.all([
			gs(`${p}.current.temperature`),
			gs(`${p}.current.description`),
			gs(`${p}.current.icon_url`),
			gs(`${p}.current.summary`),
			gs(`${p}.day0.sunshine_hours`),
			gs(`${p}.day0.astronomy.sunrise`),
			gs(`${p}.day0.astronomy.sunset`),
		]);
		const sunrise = sunriseRaw ? String(sunriseRaw).split("T")[1]?.substring(0, 5) || "" : "";
		const sunset = sunsetRaw ? String(sunsetRaw).split("T")[1]?.substring(0, 5) || "" : "";
		const curIcon = await resolveIcon(curIconRaw);

		// Never more days than are fetched – a 14-day widget on a 7-day forecast drew a second row without values
		const days = Math.min(widget.days ?? 5, 14, Math.min(Math.max(1, this.config.daysCount ?? 7), 16));

		// Fetch day data in parallel, then resolve custom icon URLs
		const dayDataRaw = await Promise.all(
			Array.from({ length: days }, (_, i) =>
				Promise.all([
					gs(`${p}.day${i}.weekday`),
					gs(`${p}.day${i}.icon_url`),
					gs(`${p}.day${i}.temp_max`),
					gs(`${p}.day${i}.temp_min`),
					gs(`${p}.day${i}.precipitation_probability`),
					gs(`${p}.day${i}.precipitation`),
					gs(`${p}.day${i}.windspeed`),
				]),
			),
		);
		const dayData = await Promise.all(
			dayDataRaw.map(async row => {
				const resolved = await resolveIcon(row[1]);
				return [row[0], resolved, row[2], row[3], row[4], row[5], row[6]];
				//       weekday icon  tMax  tMin  precipProb precipMm windMax
			}),
		);

		// Moon phase icons (conditional)
		const showMoon = widget.showMoon !== false;
		let moonIcons = [];
		let hasMoon = false;
		if (showMoon) {
			const moonIconsRaw = await Promise.all(
				Array.from({ length: days }, (_, i) => gs(`${p}.day${i}.astronomy.moon_phase_icon_url`)),
			);
			moonIcons = await Promise.all(moonIconsRaw.map(url => resolveIcon(url)));
			hasMoon = moonIcons.some(url => url && url !== "");
		}

		// Outer div is the cqw query container (container-type:inline-size).
		// Inner div carries background/padding; its children use cqw for all sizes.
		const nc = await this.widgetNowcast(widget, locId);
		const activeWarnings = await this.getActiveWarnings(locId);
		const icons = this._makeIconClasses(`omw-${String(Object(widget).id).replace(/[^A-Za-z0-9_-]/g, "")}`);
		let html = `<div style="container-type:inline-size;width:100%;">`;
		html += `<div style="position:relative;background:${bgColor};color:${textColor};padding:${c(10)} ${c(5)} 0;font-family:sans-serif;">`;

		// Header
		let headerMoonOverlay = "";
		if (hasMoon && moonIcons[0]) {
			headerMoonOverlay = icons.img(
				moonIcons[0],
				`position:absolute;width:${ch(28)};height:${ch(28)};top:${ch(4)};right:${ch(4)};opacity:0.92;z-index:1;`,
			);
		}
		html += `<table width="100%" style="border-collapse:collapse;margin-bottom:0;">
<tr>
<td style="width:${mainIconCqw}"><div style="position:relative;display:inline-block;width:${mainIconCqw};height:${mainIconCqw};">${icons.img(curIcon, `width:${mainIconCqw};height:${mainIconCqw};display:block;${wmoSvgFilter}`)}${headerMoonOverlay}</div></td>
<td style="padding-left:${c(10)};vertical-align:middle;">
<div style="font-size:${ch(13)};font-weight:600;color:${textColor};margin-bottom:${c(2)};">${widget.locationName}</div>
<div style="font-size:${ch(15)};font-weight:400;color:${subColor};">${curDesc}</div>
${(() => {
	// short-range forecast replaces the summary while precipitation is expected; the line always has
	// the same height, so the widget never changes its size
	const wet = nc && nc.kind !== "dry";
	if (!nc && !curSummary) {
		return "";
	}
	const col = wet ? (isCustom ? textColor : isLight ? "#90caf9" : "#1565c0") : fadeColor;
	return `<div style="font-size:${ch(10)};line-height:1.25;height:1.25em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:${col};${wet ? "font-weight:600;" : ""}margin-top:${c(2)};">${wet ? nc.text : curSummary || "&nbsp;"}</div>`;
})()}
</td>
<td style="text-align:right;vertical-align:middle;padding-right:${c(5)};">
<div style="font-size:${ch(42)};font-weight:300;letter-spacing:${c(-1)};color:${textColor};">${curTemp}<span style="font-size:${ch(18)};vertical-align:top;font-weight:300;margin-left:${c(2)};position:relative;top:${c(6)};">°C</span></div>
</td>
</tr>
</table>`;

		// Details
		const day0PrecipProb = dayData[0][4];
		const day0PrecipMm = Math.round((parseFloat(dayData[0][5]) || 0) * 10) / 10;
		html += `<table width="100%" style="border-collapse:collapse;margin-bottom:${c(12)};font-size:${cd(13)};color:${subColor};">
<tr>
<td width="5%"></td>
<td width="45%" style="text-align:left;padding:${c(1)} 0;">${mdi(MDI.wind, 16, 0, sd)}<span style="margin-left:${c(5)};">${dayData[0][6]} <span style="font-size:${cd(10)};color:${fadeColor};">km/h</span></span></td>
<td width="45%" style="text-align:right;padding:${c(1)} 0;"><span style="margin-right:${c(5)};">${mdi(MDI.rain, 16, 0, sd)}<span style="margin-left:${c(4)};">${day0PrecipProb}<span style="font-size:${cd(10)};color:${fadeColor};"> %</span>&nbsp;&nbsp;${day0PrecipMm}<span style="font-size:${cd(10)};color:${fadeColor};"> mm</span></span></span></td>
<td width="5%"></td>
</tr>
<tr>
<td></td>
<td style="text-align:left;padding:${c(1)} 0;">${mdi(MDI.sun, 16, 0, sd)}<span style="margin-left:${c(5)};">${sunH} <span style="font-size:${cd(10)};color:${fadeColor};">h</span></span></td>
<td style="text-align:right;padding:${c(1)} 0;"><span style="margin-right:${c(5)};font-size:${cd(13)};color:${subColor};">${sunrise ? `↑&thinsp;${sunrise}` : ""}${sunrise && sunset ? "&ensp;" : ""}${sunset ? `↓&thinsp;${sunset}` : ""}</span></td>
<td></td>
</tr>
</table>`;

		// Forecast rows
		const batchSize = 7;
		for (let start = 0; start < days; start += batchSize) {
			const end = Math.min(start + batchSize, days);
			html += `<table width="100%" style="border-collapse:collapse;table-layout:fixed;text-align:center;"><tr>`;
			for (let i = start; i < end; i++) {
				const border = i > start ? `border-left:${c(2)} solid ${divColor};` : "";
				html += `<td style="font-size:${cf(12)};color:${fadeColor};padding-bottom:${c(2)};${border}">${dayData[i][0]}</td>`;
			}
			html += `</tr><tr>`;
			for (let i = start; i < end; i++) {
				const border = i > start ? `border-left:${c(2)} solid ${divColor};` : "";
				let moonOverlay = "";
				if (hasMoon && moonIcons[i]) {
					moonOverlay = icons.img(
						moonIcons[i],
						`position:absolute;width:${cf(22)};height:${cf(22)};top:${cf(-8)};right:${cf(-12)};opacity:0.92;z-index:1;`,
					);
				}
				html += `<td style="padding:0;${border}"><div style="position:relative;display:inline-block;width:${cf(42)};height:${cf(42)};margin:${c(-2)} 0;">${icons.img(dayData[i][1], `width:${cf(42)};height:${cf(42)};display:block;${imgScale}${wmoSvgFilter}`)}${moonOverlay}</div></td>`;
			}
			html += `</tr><tr>`;
			for (let i = start; i < end; i++) {
				const border = i > start ? `border-left:${c(2)} solid ${divColor};` : "";
				html += `<td style="font-size:${cf(14)};font-weight:600;padding-top:${c(2)};color:${textColor};${border}">${dayData[i][2]}<span style="font-size:${cf(10)};font-weight:400;vertical-align:top;margin-left:${c(1)};">°C</span></td>`;
			}
			html += `</tr><tr>`;
			for (let i = start; i < end; i++) {
				const border = i > start ? `border-left:${c(2)} solid ${divColor};` : "";
				html += `<td style="font-size:${cf(11)};color:${fadeColor};padding-top:0;${border}">${dayData[i][3]}<span style="font-size:${cf(8)};vertical-align:top;margin-left:${c(1)};">°C</span></td>`;
			}
			html += `</tr><tr>`;
			for (let i = start; i < end; i++) {
				const border = i > start ? `border-left:${c(2)} solid ${divColor};` : "";
				html += `<td style="font-size:${cf(11)};color:${fadeColor};padding-top:0;${border}">${mdi(MDI.rain, 13, 0, sfv)} ${dayData[i][4]}<span style="font-size:${cf(9)};margin-left:${c(1)};">%</span></td>`;
			}
			html += `</tr></table>`;
		}

		html += widget.showWarnBadge !== false ? this.buildWarningOverlay(activeWarnings, widget.id) : "";
		html += `</div></div>`;
		return icons.style() + html;
	}

	/**
	 * Embeds every distinct icon only once: elements get a CSS class, the image itself is in
	 * one <style> rule. An icon shown 20 times (hourly row, moon phase) is stored once.
	 *
	 * @param {string} prefix - class prefix, unique per widget
	 * @returns {{img: (url: any, style: string) => string, style: () => string}} helper
	 */
	_makeIconClasses(prefix) {
		const classes = new Map();
		return {
			img: (url, style) => {
				if (!url) {
					return `<span style="${style}"></span>`;
				}
				if (!classes.has(url)) {
					classes.set(url, `${prefix}-i${classes.size}`);
				}
				return `<span class="${classes.get(url)}" style="${style}background-size:contain;background-position:center;background-repeat:no-repeat;"></span>`;
			},
			style: () =>
				classes.size
					? `<style>${[...classes].map(([url, cls]) => `.${cls}{background-image:url("${url}");}`).join("")}</style>`
					: "",
		};
	}

	/**
	 * Returns a resolver for icon URLs in widgets. Built-in icons keep their relative path
	 * /adapter/openmeteo-notify/…, which the ioBroker web servers deliver – the browser caches it
	 * and the widget stays small. Custom icons (/files/…) are embedded as data URLs.
	 *
	 * @returns {(url: string) => Promise<string>} resolver
	 */
	_makeIconResolver() {
		const iconCache = new Map();
		return async url => {
			if (!url) {
				return url;
			}
			if (!url.startsWith("/files/")) {
				return url;
			}
			const filePath = url.split("?")[0].replace(`/files/${this.namespace}/`, "");
			if (iconCache.has(filePath)) {
				return iconCache.get(filePath);
			}
			try {
				const raw = await this.readFileAsync(this.namespace, filePath);
				const buf = Buffer.isBuffer(raw)
					? raw
					: raw?.file instanceof Buffer
						? raw.file
						: typeof raw?.file === "string"
							? Buffer.from(raw.file)
							: raw?.data instanceof Buffer
								? raw.data
								: null;
				if (!buf) {
					return url;
				}
				const ext = filePath.split(".").pop()?.toLowerCase();
				const mime = ext === "png" ? "image/png" : ext === "gif" ? "image/gif" : "image/svg+xml";
				const dataUrl = `data:${mime};base64,${buf.toString("base64")}`;
				iconCache.set(filePath, dataUrl);
				return dataUrl;
			} catch {
				return url;
			}
		};
	}

	/**
	 * Chart widget (style of the HA weather-forecast-card), see lib/chart-widget.js
	 *
	 * @param {object} widget - widget config
	 * @param {string} locId - location channel id
	 * @returns {Promise<string>} HTML
	 */
	async buildChartWidgetHtml(widget, locId) {
		const rawLang = (this._systemLang || "en").toLowerCase();
		const lang = I18N_CHART[rawLang] ? rawLang : I18N_CHART[rawLang.split("-")[0]] ? rawLang.split("-")[0] : "en";
		const activeWarnings = await this.getActiveWarnings(locId);
		return buildChartWidget({
			widget,
			locId,
			getVal: this._iconSetGetter(widget, async id => {
				const st = await this.getStateAsync(id);
				return st ? st.val : null;
			}),
			resolveIcon: this._makeIconResolver(),
			config: { ...this.config, iconSet: this._widgetIconSet(widget) },
			lang,
			nowcast: await this.widgetNowcast(widget, locId),
			warningHtml: widget.showWarnBadge !== false ? this.buildWarningOverlay(activeWarnings, widget.id) : "",
		});
	}

	async buildDetailedWidgetHtml(widget, locId) {
		const p = locId;
		const c = x => `${(x / 6).toFixed(2)}cqw`; // reference width 600 px
		const sh = Math.max(0.1, 1 + (widget.scaleHeader ?? 0) * 0.2);
		const sdv = Math.max(0.1, 1 + (widget.scaleDetails ?? 0) * 0.2);
		const sfv = Math.max(0.1, 1 + (widget.scaleForecast ?? 0) * 0.2);

		const isLight = widget.theme === "light";
		const isCustom = widget.theme === "custom";

		let textColor, subColor, fadeColor, divColor, iconColor, bgColor;

		if (isCustom) {
			const textBase = widget.textBase || "#000000";
			bgColor = widget.bgColor && widget.bgColor !== "transparent" ? widget.bgColor : "transparent";
			const hexToRgba = (hex, alpha) => {
				const r = parseInt(hex.slice(1, 3), 16);
				const g = parseInt(hex.slice(3, 5), 16);
				const b = parseInt(hex.slice(5, 7), 16);
				return `rgba(${r},${g},${b},${alpha})`;
			};
			textColor = hexToRgba(textBase, 0.9);
			subColor = hexToRgba(textBase, 0.7);
			fadeColor = hexToRgba(textBase, 0.45);
			divColor = hexToRgba(textBase, 0.15);
			iconColor = hexToRgba(textBase, 0.85);
		} else {
			bgColor = "transparent";
			textColor = isLight ? "rgba(255,255,255,0.93)" : "rgba(0,0,0,0.87)";
			subColor = isLight ? "rgba(255,255,255,0.7)" : "rgba(0,0,0,0.6)";
			fadeColor = isLight ? "rgba(255,255,255,0.45)" : "rgba(0,0,0,0.45)";
			divColor = isLight ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.12)";
			iconColor = isLight ? "rgba(255,255,255,0.85)" : "rgba(0,0,0,0.6)";
		}

		const _iconSet = this._widgetIconSet(widget);
		const isAmcharts = _iconSet.startsWith("amcharts");
		const isBasmilius = _iconSet.startsWith("basmilius");
		const isWmoSvg = _iconSet === "wmo_svg";
		const wmoSvgFilter = isWmoSvg && hasLightText(widget) ? "filter:invert(1);" : "";
		const imgScale = isAmcharts
			? "transform:scale(1.5);transform-origin:center;"
			: isBasmilius
				? "transform:scale(1.05);transform-origin:center;"
				: "";

		const mdi = (path, size = 14, ml = 0, scale = 1) =>
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" style="width:${c(size * scale)};height:${c(size * scale)};vertical-align:middle;fill:${iconColor};flex-shrink:0;${ml ? `margin-left:${c(ml)};` : ""}"><path d="${path}"/></svg>`;

		const MDI = {
			wind: "M4,10A1,1 0 0,1 3,9A1,1 0 0,1 4,8H12A2,2 0 0,0 14,6A2,2 0 0,0 12,4C11.45,4 10.95,4.22 10.59,4.59C10.2,5 9.56,5 9.17,4.59C8.78,4.2 8.78,3.56 9.17,3.17C9.9,2.45 10.9,2 12,2A4,4 0 0,1 16,6A4,4 0 0,1 12,10H4M19,12A1,1 0 0,0 20,11A1,1 0 0,0 19,10C18.72,10 18.47,10.11 18.29,10.29C17.9,10.68 17.27,10.68 16.88,10.29C16.5,9.9 16.5,9.27 16.88,8.88C17.42,8.34 18.17,8 19,8A3,3 0 0,1 22,11A3,3 0 0,1 19,14H5A1,1 0 0,1 4,13A1,1 0 0,1 5,12H19M18,18H4A1,1 0 0,1 3,17A1,1 0 0,1 4,16H18A3,3 0 0,1 21,19A3,3 0 0,1 18,22C17.17,22 16.42,21.66 15.88,21.12C15.5,20.73 15.5,20.1 15.88,19.71C16.27,19.32 16.9,19.32 17.29,19.71C17.47,19.89 17.72,20 18,20A1,1 0 0,0 19,19A1,1 0 0,0 18,18Z",
			humid: "M12,3.25C12,3.25 6,10 6,14C6,17.32 8.69,20 12,20A6,6 0 0,0 18,14C18,10 12,3.25 12,3.25M14.47,9.97L15.53,11.03L9.53,17.03L8.47,15.97M9.75,10A1.25,1.25 0 0,1 11,11.25A1.25,1.25 0 0,1 9.75,12.5A1.25,1.25 0 0,1 8.5,11.25A1.25,1.25 0 0,1 9.75,10M14.25,14.5A1.25,1.25 0 0,1 15.5,15.75A1.25,1.25 0 0,1 14.25,17A1.25,1.25 0 0,1 13,15.75A1.25,1.25 0 0,1 14.25,14.5Z",
			press: "M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M12,4A8,8 0 0,1 20,12C20,14.4 19,16.5 17.3,18C15.9,16.7 14,16 12,16C10,16 8.2,16.7 6.7,18C5,16.5 4,14.4 4,12A8,8 0 0,1 12,4M14,5.89C13.62,5.9 13.26,6.15 13.1,6.54L11.81,9.77L11.71,10C11,10.13 10.41,10.6 10.14,11.26C9.73,12.29 10.23,13.45 11.26,13.86C12.29,14.27 13.45,13.77 13.86,12.74C14.12,12.08 14,11.32 13.57,10.76L13.67,10.5L14.96,7.29L14.97,7.26C15.17,6.75 14.92,6.17 14.41,5.96C14.28,5.91 14.15,5.89 14,5.89M10,6A1,1 0 0,0 9,7A1,1 0 0,0 10,8A1,1 0 0,0 11,7A1,1 0 0,0 10,6M7,9A1,1 0 0,0 6,10A1,1 0 0,0 7,11A1,1 0 0,0 8,10A1,1 0 0,0 7,9M17,9A1,1 0 0,0 16,10A1,1 0 0,0 17,11A1,1 0 0,0 18,10A1,1 0 0,0 17,9Z",
			sun: "M3.55 19.09L4.96 20.5L6.76 18.71L5.34 17.29M12 6C8.69 6 6 8.69 6 12S8.69 18 12 18 18 15.31 18 12C18 8.68 15.31 6 12 6M20 13H23V11H20M17.24 18.71L19.04 20.5L20.45 19.09L18.66 17.29M20.45 5L19.04 3.6L17.24 5.39L18.66 6.81M13 1H11V4H13M6.76 5.39L4.96 3.6L3.55 5L5.34 6.81L6.76 5.39M1 13H4V11H1M13 20H11V23H13",
			rain: "M6,14.03A1,1 0 0,1 7,15.03C7,15.58 6.55,16.03 6,16.03C3.24,16.03 1,13.79 1,11.03C1,8.27 3.24,6.03 6,6.03C7,3.68 9.3,2.03 12,2.03C15.43,2.03 18.24,4.69 18.5,8.06L19,8.03A4,4 0 0,1 23,12.03C23,14.23 21.21,16.03 19,16.03H18C17.45,16.03 17,15.58 17,15.03C17,14.47 17.45,14.03 18,14.03H19A2,2 0 0,0 21,12.03A2,2 0 0,0 19,10.03H17V9.03C17,6.27 14.76,4.03 12,4.03C9.5,4.03 7.45,5.84 7.06,8.21C6.73,8.09 6.37,8.03 6,8.03A3,3 0 0,0 3,11.03A3,3 0 0,0 6,14.03M12,14.15C12.18,14.39 12.37,14.66 12.56,14.94C13,15.56 14,17.03 14,18C14,19.11 13.1,20 12,20A2,2 0 0,1 10,18C10,17.03 11,15.56 11.44,14.94C11.63,14.66 11.82,14.4 12,14.15M12,11.03L11.5,11.59C11.5,11.59 10.65,12.55 9.79,13.81C8.93,15.06 8,16.56 8,18A4,4 0 0,0 12,22A4,4 0 0,0 16,18C16,16.56 15.07,15.06 14.21,13.81C13.35,12.55 12.5,11.59 12.5,11.59",
		};

		const compassToRotation = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
		const windArrow = (dir, size = 14, fsFunc = null) => {
			const deg = compassToRotation[String(dir || "").toUpperCase()] ?? null;
			if (deg === null) {
				return dir ? `<span style="${(fsFunc ?? fsd)(10)}color:${fadeColor};">${dir}</span>` : "";
			}
			return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" style="width:${c(size)};height:${c(size)};vertical-align:middle;display:inline-block;transform:rotate(${deg}deg);fill:${iconColor};"><path d="M12,2L4.5,20.29L5.21,21L12,18L18.79,21L19.5,20.29L12,2Z"/></svg>`;
		};

		const gs = this._iconSetGetter(widget, async id => (await this.getStateAsync(id))?.val ?? "");

		const resolveIcon = this._makeIconResolver();

		// ── Fetch current conditions ─────────────────────────────────────────────
		const [curTemp, curDesc, curIconRaw, curHum, curPress, curSummary, sunH, sunriseRaw, sunsetRaw] =
			await Promise.all([
				gs(`${p}.current.temperature`),
				gs(`${p}.current.description`),
				gs(`${p}.current.icon_url`),
				gs(`${p}.current.humidity`),
				gs(`${p}.current.pressure`),
				gs(`${p}.current.summary`),
				gs(`${p}.day0.sunshine_hours`),
				gs(`${p}.day0.astronomy.sunrise`),
				gs(`${p}.day0.astronomy.sunset`),
			]);
		const curIcon = await resolveIcon(curIconRaw);
		const sunrise = sunriseRaw ? String(sunriseRaw).split("T")[1]?.substring(0, 5) || "" : "";
		const sunset = sunsetRaw ? String(sunsetRaw).split("T")[1]?.substring(0, 5) || "" : "";

		const days = Math.min(widget.days ?? 7, 14, Math.min(Math.max(1, this.config.daysCount ?? 7), 16));

		// ── Fetch daily data ─────────────────────────────────────────────────────
		const dayDataRaw = await Promise.all(
			Array.from({ length: days }, (_, i) =>
				Promise.all([
					gs(`${p}.day${i}.weekday`),
					gs(`${p}.day${i}.icon_url`),
					gs(`${p}.day${i}.temp_max`),
					gs(`${p}.day${i}.temp_min`),
					gs(`${p}.day${i}.precipitation_probability`),
					gs(`${p}.day${i}.precipitation`),
					gs(`${p}.day${i}.windspeed`),
					gs(`${p}.day${i}.winddirection_text`),
				]),
			),
		);
		const dayData = await Promise.all(
			dayDataRaw.map(async row => {
				const icon = await resolveIcon(row[1]);
				return [row[0], icon, row[2], row[3], row[4], row[5], row[6], row[7]];
				//       weekday icon  tMax  tMin  precipProb precipMm wind   windDir
			}),
		);

		// ── Fetch next-N-h hourly data (configurable step, starting from current hour) ──
		const showHourly = (this.config.hourlyDays ?? 3) > 0;
		const hourlyStep = widget.hourlyStep ?? 2;
		const hourlyRange = widget.hourlyRange ?? 20;
		const slotCount = Math.round(hourlyRange / hourlyStep);
		const nowH = new Date().getHours();
		const startH = nowH - (nowH % hourlyStep);
		const slots24 = Array.from({ length: slotCount }, (_, i) => {
			const totalH = startH + i * hourlyStep;
			return { day: Math.floor(totalH / 24), hour: totalH % 24 };
		});
		let hourly24 = [];
		if (showHourly) {
			const raw24 = await Promise.all(
				slots24.map(({ day, hour }) => {
					const hk = `h${String(hour).padStart(2, "0")}`;
					return Promise.all([
						gs(`${p}.day${day}.hourly.${hk}.icon_url`),
						gs(`${p}.day${day}.hourly.${hk}.temperature`),
						gs(`${p}.day${day}.hourly.${hk}.precipitation`),
						gs(`${p}.day${day}.hourly.${hk}.windspeed`),
						gs(`${p}.day${day}.hourly.${hk}.winddirection_text`),
					]);
				}),
			);
			hourly24 = await Promise.all(
				raw24.map(async (s, i) => [await resolveIcon(s[0]), s[1], s[2], s[3], s[4], slots24[i].hour]),
			);
			hourly24 = hourly24.filter(s => s[0]); // skip slots outside hourlyDays range (no icon data)
		}

		// ── Fetch moon phase icons (optional – astronomy may be disabled) ─────────
		const moonIconsRaw = await Promise.all(
			Array.from({ length: days }, (_, i) => gs(`${p}.day${i}.astronomy.moon_phase_icon_url`)),
		);
		const moonIcons = await Promise.all(moonIconsRaw.map(url => resolveIcon(url)));
		const hasMoon = widget.showMoon !== false && moonIcons.some(url => url && url !== "");

		// ── Build HTML ───────────────────────────────────────────────────────────
		const div = (style, content) => `<div style="${style}">${content}</div>`;
		const fsh = s => `font-size:${c(s * sh)};`;
		const fsd = s => `font-size:${c(s * sdv)};`;
		const fsf = s => `font-size:${c(s * sfv)};`;
		const pad = (t, r, b, l) => `padding:${c(t)} ${c(r)} ${c(b)} ${c(l)};`;

		const mainIconSize = c((isAmcharts ? 90 : isBasmilius ? 78 : 70) * sh);

		const nc = await this.widgetNowcast(widget, locId);
		const activeWarnings = await this.getActiveWarnings(locId);
		const icons = this._makeIconClasses(`omd-${String(widget.id).replace(/[^A-Za-z0-9_-]/g, "")}`);
		let html = `<div style="container-type:inline-size;width:100%;">`;
		html += `<div style="position:relative;background:${bgColor};color:${textColor};font-family:sans-serif;${pad(10, 8, 4, 8)}">`;

		// ── Section 1: Current ───────────────────────────────────────────────────
		html += `<table width="100%" style="border-collapse:collapse;margin-bottom:${c(4)};">`;
		html += `<tr>`;
		html += `<td style="width:${mainIconSize};vertical-align:middle;">`;
		html += `<div style="position:relative;display:inline-block;width:${mainIconSize};height:${mainIconSize};">`;
		html += icons.img(
			curIcon,
			`width:${mainIconSize};height:${mainIconSize};display:block;${wmoSvgFilter}${imgScale}`,
		);
		if (hasMoon && moonIcons[0]) {
			html += icons.img(
				moonIcons[0],
				`position:absolute;width:${c(32 * sh)};height:${c(32 * sh)};top:${c(-5 * sh)};right:${c(-6 * sh)};opacity:0.92;z-index:1;`,
			);
		}
		html += `</div>`;
		html += `</td>`;
		html += `<td style="padding-left:${c(10)};vertical-align:middle;">`;
		html += div(`${fsh(14)}font-weight:600;color:${textColor};margin-bottom:${c(2)};`, widget.locationName);
		html += div(`${fsh(16)}color:${subColor};`, curDesc);
		if (nc || curSummary) {
			// short-range forecast replaces the summary while precipitation is expected (fixed line height)
			const wet = nc && nc.kind !== "dry";
			const col = wet ? (isCustom ? textColor : isLight ? "#90caf9" : "#1565c0") : fadeColor;
			html += div(
				`${fsh(12)}line-height:1.25;height:1.25em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:${col};${wet ? "font-weight:600;" : ""}margin-top:${c(2)};`,
				wet ? nc.text : curSummary || "&nbsp;",
			);
		}
		html += `</td>`;
		html += `<td style="text-align:right;vertical-align:middle;padding-right:${c(4)};">`;
		html += `<div style="${fsh(46)}font-weight:300;letter-spacing:${c(-1)};color:${textColor};">${curTemp}<span style="${fsh(18)}vertical-align:top;font-weight:300;margin-left:0;position:relative;top:${c(4)};">°C</span></div>`;
		html += `</td>`;
		html += `</tr>`;
		html += `</table>`;

		// Details row
		const day0PrecipProb = dayData[0][4];
		const day0PrecipMm = Math.round((parseFloat(dayData[0][5]) || 0) * 10) / 10;
		html += `<table width="100%" style="border-collapse:collapse;table-layout:fixed;${fsd(13)}color:${subColor};margin-bottom:${c(5)};">`;
		// Row 1: wind | precipitation
		html += `<tr>`;
		html += `<td width="5%"></td>`;
		html += `<td width="45%" style="text-align:left;${pad(1, 0, 1, 0)}">${mdi(MDI.wind, 14, 0, sdv)}`;
		html += `<span style="margin-left:${c(4)};">${dayData[0][6]} <span style="${fsd(10)}color:${fadeColor};">km/h</span>`;
		if (dayData[0][7]) {
			html += ` ${windArrow(dayData[0][7], 13, fsd)}`;
		}
		html += `</span></td>`;
		html += `<td width="45%" style="text-align:right;${pad(1, 0, 1, 0)};"><span style="margin-right:${c(4)};">${mdi(MDI.rain, 14, 0, sdv)}<span style="margin-left:${c(3)};">${day0PrecipProb}<span style="${fsd(10)}color:${fadeColor};"> %</span>&nbsp;&nbsp;${day0PrecipMm}<span style="${fsd(10)}color:${fadeColor};"> mm</span></span></span></td>`;
		html += `<td width="5%"></td>`;
		html += `</tr>`;
		// Row 2: sunshine | humidity
		html += `<tr>`;
		html += `<td></td>`;
		html += `<td style="text-align:left;${pad(1, 0, 1, 0)}">${mdi(MDI.sun, 14, 0, sdv)}<span style="margin-left:${c(4)};">${sunH} <span style="${fsd(10)}color:${fadeColor};">h</span></span></td>`;
		html += `<td style="text-align:right;${pad(1, 0, 1, 0)};"><span style="margin-right:${c(4)};">${curHum} <span style="${fsd(10)}color:${fadeColor};">%</span></span>${mdi(MDI.humid, 14, 0, sdv)}</td>`;
		html += `<td></td>`;
		html += `</tr>`;
		// Row 3: pressure | sunrise/sunset
		html += `<tr>`;
		html += `<td></td>`;
		html += `<td style="text-align:left;${pad(1, 0, 1, 0)}">${mdi(MDI.press, 14, 0, sdv)}<span style="margin-left:${c(4)};">${curPress} <span style="${fsd(10)}color:${fadeColor};">hPa</span></span></td>`;
		if (sunrise || sunset) {
			html += `<td style="text-align:right;${pad(1, 0, 1, 0)};"><span style="margin-right:${c(4)};${fsd(13)}color:${subColor};">${sunrise ? `↑&thinsp;${sunrise}` : ""}${sunrise && sunset ? "&ensp;" : ""}${sunset ? `↓&thinsp;${sunset}` : ""}</span></td>`;
		} else {
			html += `<td></td>`;
		}
		html += `<td></td>`;
		html += `</tr>`;
		html += `</table>`;

		const lh = "line-height:1;";

		// ── Section 2: Next 24 h (2 h steps) ────────────────────────────────────
		if (showHourly && hourly24.length > 0) {
			// with the short-range forecast the divider becomes a precipitation strip of the same height
			html += nc
				? this.nowcastStrip(
						nc,
						`calc(1px + ${c(2)})`,
						divColor,
						hourly24[0][5] * 60,
						hourly24.length * hourlyStep * 60,
					)
				: `<div style="border-top:1px solid ${divColor};margin-bottom:${c(2)};"></div>`;
			const hIconSz = c((isAmcharts ? 26 : isBasmilius ? 20 : 17) * sfv);
			html += `<table width="100%" style="border-collapse:collapse;table-layout:fixed;">`;
			html += `<tr>${hourly24
				.map((s, j) => {
					const border = j > 0 ? `border-left:1px solid ${divColor};` : "";
					return `<td style="text-align:center;padding:0 0 1px;${border}"><span style="${fsf(8)}${lh}color:${fadeColor};">${String(s[5]).padStart(2, "0")}h</span></td>`;
				})
				.join("")}</tr>`;
			html += `<tr>${hourly24
				.map((s, j) => {
					const border = j > 0 ? `border-left:1px solid ${divColor};` : "";
					return `<td style="text-align:center;padding:0;${border}">${icons.img(s[0], `width:${hIconSz};height:${hIconSz};display:inline-block;${imgScale}${wmoSvgFilter}`)}</td>`;
				})
				.join("")}</tr>`;
			html += `<tr>${hourly24
				.map((s, j) => {
					const border = j > 0 ? `border-left:1px solid ${divColor};` : "";
					return `<td style="text-align:center;padding:0;${border}"><span style="${fsf(10)}${lh}font-weight:600;color:${textColor};">${s[1]}<span style="${fsf(7)}">°C</span></span></td>`;
				})
				.join("")}</tr>`;
			html += `<tr>${hourly24
				.map((s, j) => {
					const border = j > 0 ? `border-left:1px solid ${divColor};` : "";
					const mm = parseFloat(s[2]) || 0;
					const txt =
						mm >= 0.1
							? `<span style="${fsf(8)}${lh}color:${subColor};">${Math.round(mm * 10) / 10}<span style="${fsf(6)}color:${fadeColor};"> mm</span></span>`
							: `<span style="${fsf(8)}${lh}color:${subColor};">0<span style="${fsf(6)}color:${fadeColor};"> mm</span></span>`;
					return `<td style="text-align:center;padding:0;${border}">${txt}</td>`;
				})
				.join("")}</tr>`;
			html += `<tr>${hourly24
				.map((s, j) => {
					const border = j > 0 ? `border-left:1px solid ${divColor};` : "";
					return `<td style="text-align:center;padding:0 0 1px;${border}"><span style="${fsf(8)}${lh}color:${subColor};">${s[3]}<span style="${fsf(6)}color:${fadeColor};"> km/h</span> ${windArrow(s[4], 9, fsf)}</span></td>`;
				})
				.join("")}</tr>`;
			html += `</table>`;
		}

		// ── Section 3: Daily forecast ────────────────────────────────────────────
		html += `<div style="border-top:1px solid ${divColor};margin-bottom:${c(2)};"></div>`;

		const iconSz = c((isAmcharts ? 36 : isBasmilius ? 30 : 26) * sfv);

		// Row helper – no vertical padding, content drives height
		const dRow = (cells, style = "") =>
			`<tr style="${style}">${cells
				.map(
					([content, extra = ""]) =>
						`<td style="text-align:center;vertical-align:middle;padding:0 ${c(1)};${extra}">${content}</td>`,
				)
				.join("")}</tr>`;

		// Split into rows of 7 for 14-day view, single row otherwise
		const chunkSize = days > 7 ? 7 : days;
		for (let g = 0; g < days; g += chunkSize) {
			const dSlice = dayData.slice(g, g + chunkSize);
			const mSlice = moonIcons.slice(g, g + chunkSize);
			if (g > 0) {
				html += `<div style="margin-top:${c(4)};border-top:1px solid ${divColor};margin-bottom:${c(2)};"></div>`;
			}
			html += `<table width="100%" style="border-collapse:collapse;table-layout:fixed;">`;
			// weekday
			html += dRow(
				dSlice.map((d, i) => [
					`<span style="${fsf(10)}${lh}color:${fadeColor};font-weight:${g === 0 && i === 0 ? "700" : "400"};">${d[0]}</span>`,
					i > 0 ? `border-left:1px solid ${divColor};` : "",
				]),
			);
			// icon (with optional moon phase overlay bottom-right)
			html += dRow(
				dSlice.map((d, i) => {
					const moonUrl = hasMoon ? mSlice[i] : null;
					const moonOverlay = moonUrl
						? icons.img(
								moonUrl,
								`position:absolute;width:${c(27 * sfv)};height:${c(27 * sfv)};top:${c(-10 * sfv)};right:${c(-18 * sfv)};opacity:0.92;z-index:1;`,
							)
						: "";
					return [
						`<div style="position:relative;display:inline-block;width:${iconSz};height:${iconSz};">${icons.img(d[1], `width:${iconSz};height:${iconSz};display:block;${imgScale}${wmoSvgFilter}`)}${moonOverlay}</div>`,
						i > 0 ? `border-left:1px solid ${divColor};` : "",
					];
				}),
			);
			// temp max
			html += dRow(
				dSlice.map((d, i) => [
					`<span style="${fsf(12)}${lh}font-weight:600;color:${textColor};">${d[2]}<span style="${fsf(8)}">°C</span></span>`,
					i > 0 ? `border-left:1px solid ${divColor};` : "",
				]),
			);
			// temp min
			html += dRow(
				dSlice.map((d, i) => [
					`<span style="${fsf(10)}${lh}color:${fadeColor};">${d[3]}<span style="${fsf(7)}">°C</span></span>`,
					i > 0 ? `border-left:1px solid ${divColor};` : "",
				]),
			);
			// precip prob
			html += dRow(
				dSlice.map((d, i) => [
					`<span style="${fsf(9)}${lh}color:${subColor};">${mdi(MDI.rain, 10, 0, sfv)} ${d[4]}<span style="${fsf(7)}margin-left:${c(1)};">%</span></span>`,
					i > 0 ? `border-left:1px solid ${divColor};` : "",
				]),
			);
			// precip mm
			html += dRow(
				dSlice.map((d, i) => {
					const mm = parseFloat(d[5]) || 0;
					const txt =
						mm >= 0.1
							? `${Math.round(mm * 10) / 10} <span style="${fsf(7)}color:${fadeColor};">mm</span>`
							: `0 <span style="${fsf(7)}color:${fadeColor};">mm</span>`;
					return [
						`<span style="${fsf(9)}${lh}color:${subColor};">${txt}</span>`,
						i > 0 ? `border-left:1px solid ${divColor};` : "",
					];
				}),
			);
			// wind speed + direction
			html += dRow(
				dSlice.map((d, i) => [
					`<span style="${fsf(9)}${lh}color:${subColor};">${d[6]}<span style="${fsf(7)}color:${fadeColor};"> km/h</span> ${windArrow(d[7], 11, fsf)}</span>`,
					i > 0 ? `border-left:1px solid ${divColor};` : "",
				]),
			);
			html += `</table>`;
		}

		html += widget.showWarnBadge !== false ? this.buildWarningOverlay(activeWarnings, widget.id) : "";
		html += `</div></div>`;
		return icons.style() + html;
	}

	/**
	 * Returns active official warnings for a location from stored datapoints.
	 *
	 * @param {string} locId - Location channel ID
	 * @returns {Promise<Array>} Array of warning objects
	 */
	async getActiveWarnings(locId) {
		if (!this.config.warnOfficial) {
			return [];
		}
		const excludeKeywords = this.config.warnExcludeDisplay
			? (this.config.warnExcludeKeywords || "")
					.split(",")
					.map(k => k.trim().toLowerCase())
					.filter(k => k.length > 0)
			: [];
		const ws = [];
		for (let i = 1; i <= 5; i++) {
			try {
				const act = await this.getStateAsync(`${locId}.warnings.warning_${i}.active`);
				if (!act?.val) {
					break;
				}
				const [hl, desc, st, en, lv, ev] = await Promise.all([
					this.getStateAsync(`${locId}.warnings.warning_${i}.headline`),
					this.getStateAsync(`${locId}.warnings.warning_${i}.description`),
					this.getStateAsync(`${locId}.warnings.warning_${i}.start`),
					this.getStateAsync(`${locId}.warnings.warning_${i}.end`),
					this.getStateAsync(`${locId}.warnings.warning_${i}.level`),
					this.getStateAsync(`${locId}.warnings.warning_${i}.event`),
				]);
				// Ausschluss-Stichwoerter gelten sonst nur fuer Benachrichtigungen; mit
				// warnExcludeDisplay auch fuer Warn-Badge und Bildschirmschoner (die Datenpunkte
				// bleiben vollstaendig). Gleicher Text wie beim Benachrichtigungsfilter.
				if (excludeKeywords.length) {
					const text = `${hl?.val || ""} ${ev?.val || ""}`.toLowerCase();
					if (excludeKeywords.some(k => text.includes(k))) {
						continue;
					}
				}
				ws.push({
					headline: hl?.val || "",
					description: desc?.val || "",
					start: st?.val || "",
					end: en?.val || "",
					level: lv?.val || 0,
				});
			} catch {
				break;
			}
		}
		return ws;
	}

	/**
	 * Builds an absolutely-positioned warning badge + modal overlay for a widget.
	 * Returns empty string if no warnings are active.
	 *
	 * @param {Array} warnings - Active warning objects from getActiveWarnings
	 * @param {string} wid - Widget ID (used for unique DOM IDs)
	 * @returns {string} HTML string
	 */
	buildWarningOverlay(warnings, wid) {
		if (!warnings.length) {
			return "";
		}
		const lang = String(this._systemLang || "en").toLowerCase();
		const title = WARN_TITLE.get(lang) || WARN_TITLE.get(lang.split("-")[0]) || WARN_TITLE.get("en");
		const maxLevel = Math.max(...warnings.map(w => w.level || 0));
		const badgeColor = maxLevel >= 4 ? "#b71c1c" : maxLevel >= 3 ? "#e65100" : "#f9a825";
		const fmtT = iso => {
			if (!iso) {
				return "";
			}
			try {
				const d = new Date(iso);
				return d
					.toLocaleString(lang, {
						day: "2-digit",
						month: "2-digit",
						hour: "2-digit",
						minute: "2-digit",
					})
					.replace(",", "");
			} catch {
				return "";
			}
		};
		const items = warnings
			.map(w => {
				const from = fmtT(w.start);
				const to = fmtT(w.end);
				const time = from ? (to ? `${from} – ${to}` : `${from}`) : "";
				return (
					`<div style="margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid rgba(255,255,255,0.15);">` +
					`<div style="font-weight:700;font-size:13px;margin-bottom:3px;">${w.headline}</div>${
						time ? `<div style="font-size:11px;opacity:0.65;margin-bottom:3px;">⏱ ${time}</div>` : ""
					}${
						w.description
							? `<div style="font-size:11px;opacity:0.85;line-height:1.4;">${w.description}</div>`
							: ""
					}</div>`
				);
			})
			.join("");
		return (
			`<style>@keyframes wb${wid}{0%,100%{opacity:1}50%{opacity:0.25}}</style>` +
			`<div onclick="this.getRootNode().getElementById('wm${wid}').style.display='flex'" style="position:absolute;top:6px;right:6px;background:${badgeColor};color:#fff;border-radius:10px;min-width:20px;height:20px;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;cursor:pointer;animation:wb${wid} 1.2s ease-in-out infinite;z-index:10;padding:0 5px;box-sizing:border-box;gap:3px;">` +
			`<span>⚠</span><span>${warnings.length}</span></div>` +
			`<div id="wm${wid}" onclick="if(event.target===this)this.style.display='none'" style="display:none;position:absolute;inset:0;background:rgba(0,0,0,0.72);z-index:20;align-items:flex-start;justify-content:center;padding:10px;box-sizing:border-box;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;">` +
			`<div style="background:#1c2033;color:#fff;border-radius:8px;padding:14px;width:100%;box-sizing:border-box;">` +
			`<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">` +
			`<span style="font-weight:700;font-size:13px;">⚠ ${title} (${warnings.length})</span>` +
			`<span onclick="this.getRootNode().getElementById('wm${wid}').style.display='none'" style="cursor:pointer;font-size:18px;line-height:1;opacity:0.7;padding:2px 4px;">✕</span>` +
			`</div>${items}</div></div>`
		);
	}

	/**
	 * Deletes widget DPs that are no longer in the config
	 *
	 * @param {Set<string>} validLocationIds - Location IDs still in config
	 * @param {Set<string>} activeWidgetKeys - Widget DP paths still in config
	 */
	async cleanupOrphanedWidgets(validLocationIds, activeWidgetKeys) {
		for (const locId of validLocationIds) {
			let widgetFolder;
			try {
				widgetFolder = await this.getObjectAsync(`${locId}.widget`);
			} catch {
				continue;
			}
			if (!widgetFolder) {
				continue;
			}
			const children = await this.getObjectViewAsync("system", "state", {
				startkey: `${this.namespace}.${locId}.widget.`,
				endkey: `${this.namespace}.${locId}.widget.\u9999`,
			});
			let remaining = 0;
			for (const row of children?.rows || []) {
				const relId = row.id.replace(`${this.namespace}.`, "");
				if (!activeWidgetKeys.has(relId)) {
					try {
						await this.delObjectAsync(relId);
					} catch {
						/* ok */
					}
				} else {
					remaining++;
				}
			}
			if (remaining === 0) {
				try {
					await this.delObjectAsync(`${locId}.widget`);
				} catch {
					/* ok */
				}
			}
		}
	}

	/**
	 * Fetches weather data from Open-Meteo API
	 *
	 * @param {number} lat - Latitude
	 * @param {number} lon - Longitude
	 * @param {number} daysCount - Number of forecast days
	 * @param {string} temperatureUnit - Temperature unit
	 * @param {string} windspeedUnit - Wind speed unit
	 * @param {string} precipitationUnit - Precipitation unit
	 * @param {string} timezone - Timezone string (e.g. "Europe/Berlin" or "auto")
	 * @returns {Promise<object>} Parsed JSON response from Open-Meteo API
	 */
	fetchWeather(lat, lon, daysCount, temperatureUnit, windspeedUnit, precipitationUnit, timezone) {
		return new Promise((resolve, reject) => {
			const url =
				`https://api.open-meteo.com/v1/forecast` +
				`?latitude=${lat}&longitude=${lon}` +
				`&daily=temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min` +
				`,precipitation_sum,precipitation_probability_max,weathercode,windspeed_10m_max,windgusts_10m_max` +
				`,winddirection_10m_dominant,sunrise,sunset,uv_index_max,sunshine_duration` +
				`,rain_sum,snowfall_sum,daylight_duration,shortwave_radiation_sum,et0_fao_evapotranspiration` +
				`,cloud_cover_max,dew_point_2m_mean,relative_humidity_2m_mean,pressure_msl_mean` +
				`,temperature_2m_mean,apparent_temperature_mean,precipitation_hours,uv_index_clear_sky_max,showers_sum` +
				`&hourly=temperature_2m,apparent_temperature,precipitation_probability` +
				`,precipitation,weathercode,windspeed_10m,windgusts_10m,winddirection_10m,cloudcover` +
				`,relative_humidity_2m,dew_point_2m,pressure_msl,visibility,is_day` +
				`,rain,snowfall,snow_depth,snowfall_height,freezing_level_height,uv_index` +
				`,shortwave_radiation,cape,lifted_index,soil_temperature_0cm,global_tilted_irradiance,showers,sunshine_duration` +
				`&current=temperature_2m,apparent_temperature,precipitation,weathercode` +
				`,windspeed_10m,windgusts_10m,winddirection_10m,cloudcover` +
				`,relative_humidity_2m,dew_point_2m,pressure_msl,visibility,is_day` +
				`,rain,snowfall,snow_depth,shortwave_radiation,cape,lifted_index,soil_temperature_0cm,global_tilted_irradiance,uv_index` +
				`,showers` +
				`&timezone=${encodeURIComponent(timezone)}&forecast_days=${daysCount}` +
				`&temperature_unit=${temperatureUnit}` +
				`&windspeed_unit=${windspeedUnit}` +
				`&precipitation_unit=${precipitationUnit}`;

			const req = https.get(url, { timeout: 30000 }, res => {
				let raw = "";
				res.on("data", c => (raw += c));
				res.on("end", () => {
					const { statusCode } = res;
					if (statusCode && statusCode >= 400) {
						let reason = raw;
						try {
							reason = JSON.parse(raw)?.reason || raw;
						} catch {
							/* ignore */
						}
						reject(new Error(`HTTP ${statusCode}: ${reason}`));
						return;
					}
					try {
						resolve(JSON.parse(raw));
					} catch (e) {
						reject(e);
					}
				});
			});
			req.on("timeout", () => {
				req.destroy(new Error("Request timed out"));
			});
			req.on("error", reject);
		});
	}

	/**
	 * Schlanker Abruf nur der "current"-Werte (kein daily/hourly) - fuer den
	 * optionalen schnellen Live-Takt (liveUpdateMinutes), damit ein haeufiger
	 * Refresh (z.B. alle 5 Minuten) nicht jedes Mal die komplette, teure
	 * Tages-/Stundenvorhersage fuer alle Orte neu abrufen/berechnen muss.
	 *
	 * @param {number} lat - Breitengrad
	 * @param {number} lon - Laengengrad
	 * @param {string} temperatureUnit - "celsius" oder "fahrenheit"
	 * @param {string} windspeedUnit - "kmh", "ms", "mph" oder "kn"
	 * @param {string} precipitationUnit - "mm" oder "inch"
	 * @param {string} timezone - Zeitzone, z.B. "Europe/Berlin" oder "auto"
	 * @returns {Promise<object>} Geparste Open-Meteo-Antwort (nur data.current gefuellt)
	 */
	fetchCurrentWeather(lat, lon, temperatureUnit, windspeedUnit, precipitationUnit, timezone) {
		return new Promise((resolve, reject) => {
			const url =
				`https://api.open-meteo.com/v1/forecast` +
				`?latitude=${lat}&longitude=${lon}` +
				`&current=temperature_2m,apparent_temperature,precipitation,weathercode` +
				`,windspeed_10m,windgusts_10m,winddirection_10m,cloudcover` +
				`,relative_humidity_2m,dew_point_2m,pressure_msl,visibility,is_day` +
				`&timezone=${encodeURIComponent(timezone)}` +
				`&temperature_unit=${temperatureUnit}` +
				`&windspeed_unit=${windspeedUnit}` +
				`&precipitation_unit=${precipitationUnit}`;

			const req = https.get(url, { timeout: 15000 }, res => {
				let raw = "";
				res.on("data", c => (raw += c));
				res.on("end", () => {
					const { statusCode } = res;
					if (statusCode && statusCode >= 400) {
						let reason = raw;
						try {
							reason = JSON.parse(raw)?.reason || raw;
						} catch {
							/* ignore */
						}
						reject(new Error(`HTTP ${statusCode}: ${reason}`));
						return;
					}
					try {
						resolve(JSON.parse(raw));
					} catch (e) {
						reject(e);
					}
				});
			});
			req.on("timeout", () => {
				req.destroy(new Error("Request timed out"));
			});
			req.on("error", reject);
		});
	}

	/**
	 * Fetches pollen and air quality data from Open-Meteo Air Quality API
	 *
	 * @param {number} lat - Latitude
	 * @param {number} lon - Longitude
	 * @param {string} timezone - Timezone string (e.g. "Europe/Berlin" or "auto")
	 * @returns {Promise<object>} Parsed JSON response from Open-Meteo Air Quality API
	 */
	fetchAirQuality(lat, lon, timezone) {
		return new Promise((resolve, reject) => {
			const url =
				`https://air-quality-api.open-meteo.com/v1/air-quality` +
				`?latitude=${lat}&longitude=${lon}` +
				`&current=european_aqi,pm10,pm2_5,nitrogen_dioxide,carbon_monoxide,dust,ozone` +
				`&hourly=alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,olive_pollen,ragweed_pollen` +
				`,european_aqi,pm10,pm2_5,nitrogen_dioxide,carbon_monoxide,dust,ozone` +
				`&timezone=${encodeURIComponent(timezone)}&forecast_days=4`;

			const req = https.get(url, { timeout: 30000 }, res => {
				let raw = "";
				res.on("data", c => (raw += c));
				res.on("end", () => {
					const { statusCode } = res;
					if (statusCode && statusCode >= 400) {
						let reason = raw;
						try {
							reason = JSON.parse(raw)?.reason || raw;
						} catch {
							/* ignore */
						}
						reject(new Error(`HTTP ${statusCode}: ${reason}`));
						return;
					}
					try {
						resolve(JSON.parse(raw));
					} catch (e) {
						reject(e);
					}
				});
			});
			req.on("timeout", () => {
				req.destroy(new Error("Request timed out"));
			});
			req.on("error", reject);
		});
	}

	/**
	 * Resolves country code and DWD Warncell-ID for given coordinates via Nominatim.
	 * Result is cached in this._locationInfo to avoid repeated lookups.
	 *
	 * @param {number} lat
	 * @param {number} lon
	 * @returns {Promise<{countryCode: string, warncellId: string|null}>}
	 */
	fetchLocationInfo(lat, lon) {
		const cacheKey = `${lat},${lon}`;
		if (this._locationInfo[cacheKey]) {
			return Promise.resolve(this._locationInfo[cacheKey]);
		}
		return new Promise((resolve, reject) => {
			const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&addressdetails=1&extratags=1&zoom=9`;
			const options = {
				headers: { "User-Agent": "ioBroker.openmeteo-notify/1.0", "accept-language": this._systemLang },
				timeout: 30000,
			};
			const req = https.get(url, options, res => {
				let raw = "";
				res.on("data", c => (raw += c));
				res.on("end", () => {
					try {
						const d = JSON.parse(raw);
						const countryCode = ((d.address || {}).country_code || "").toLowerCase();
						const ags = (d.extratags || {})["de:amtlicher_gemeindeschluessel"];
						const warncellId = ags ? `1${ags.padEnd(8, "0").substring(0, 8)}` : null;
						const info = { countryCode, warncellId };
						this._locationInfo[cacheKey] = info;
						resolve(info);
					} catch (e) {
						reject(e);
					}
				});
			});
			req.on("timeout", () => {
				req.destroy(new Error("Request timed out"));
			});
			req.on("error", reject);
		});
	}

	/**
	 * Fetches active MeteoAlarm warnings for the given coordinates and country.
	 * Uses polygon-based point-in-polygon matching.
	 *
	 * @param {number} lat
	 * @param {number} lon
	 * @param {string} countryCode - ISO 3166-1 alpha-2
	 * @returns {Promise<Array>} Matched warning info objects
	 */
	fetchMeteoAlarmWarnings(lat, lon, countryCode) {
		const countryName = METEOALARM_COUNTRIES[countryCode];
		if (!countryName) {
			return Promise.resolve([]);
		}
		return new Promise((resolve, reject) => {
			const url = `https://feeds.meteoalarm.org/api/v1/warnings/feeds-${countryName}`;
			const options = { headers: { "User-Agent": "ioBroker.openmeteo-notify/1.0" }, timeout: 30000 };
			const req = https.get(url, options, res => {
				let raw = "";
				res.on("data", c => (raw += c));
				res.on("end", () => {
					try {
						const data = JSON.parse(raw);
						const matched = [];
						for (const w of data.warnings || []) {
							for (const info of w.alert.info || []) {
								let hit = false;
								for (const area of info.area || []) {
									for (const poly of area.polygon || []) {
										if (pointInPolygon(lat, lon, poly)) {
											hit = true;
											break;
										}
									}
									if (hit) {
										break;
									}
								}
								if (hit) {
									matched.push(info);
									break; // one info block per alert is enough
								}
							}
						}
						resolve(matched);
					} catch (e) {
						reject(e);
					}
				});
			});
			req.on("timeout", () => {
				req.destroy(new Error("Request timed out"));
			});
			req.on("error", reject);
		});
	}

	/**
	 * Fetches current DWD weather warnings (all of Germany) and returns warnings for the given Warncell-ID.
	 *
	 * @param {string} warncellId
	 * @param category
	 * @param msg
	 * @returns {Promise<Array>} Array of warning objects for the location
	 */
	async _sendNotification(category, msg) {
		const now = Date.now();
		const dedupKey = `${category}|${msg}`;
		const lastTs = this._recentNotifications.get(dedupKey);
		if (lastTs !== undefined && now - lastTs < 120_000) {
			this.log.warn(
				`[dedup] Duplicate notification suppressed (${Math.round((now - lastTs) / 1000)}s ago): ${msg}`,
			);
			return;
		}
		this._recentNotifications.set(dedupKey, now);
		if (this._recentNotifications.size > 500) {
			const cutoff = now - 120_000;
			for (const [k, v] of this._recentNotifications) {
				if (v < cutoff) {
					this._recentNotifications.delete(k);
				}
			}
		}
		this._notifyHistory.unshift({ ts: new Date(now).toISOString(), cat: category, msg });
		if (this._notifyHistory.length > 20) {
			this._notifyHistory.splice(20);
		}
		try {
			await this.setState("internal.notificationHistory", JSON.stringify(this._notifyHistory), true);
		} catch {
			// noop — history is non-critical
		}
		// the ioBroker notification system (notification manager) - on unless switched off, as before
		if (this.config.notifyManager !== false) {
			await this.registerNotification("openmeteo-notify", category, msg);
		}
		await this._sendToMessengers(category, msg);
	}

	/**
	 * Sends a message to the messengers chosen in the settings (in addition to or instead of the notification system)
	 *
	 * @param {string} category notification category
	 * @param {string} msg message
	 */
	async _sendToMessengers(category, msg) {
		for (const row of this.config.messengers || []) {
			if (row && row.instance && row.enabled !== false) {
				await this._sendToMessenger(row, category, msg);
			}
		}
	}

	/**
	 * One messenger, in its own format (see lib/messengers.js)
	 *
	 * @param {import("./lib/messengers").MessengerRow} row row of the messenger table
	 * @param {string} category notification category
	 * @param {string} msg message
	 */
	async _sendToMessenger(row, category, msg) {
		try {
			await sendToMessenger(this, row, { title: "Open-Meteo", text: msg, alert: ALERT_CATEGORIES.has(category) });
		} catch (err) {
			this.log.warn(`Notification to ${row.instance} failed: ${err.message}`);
		}
	}

	/**
	 * Daily weather images: every active row of the table gets its own timer at its time (local time).
	 */
	scheduleDailyImages() {
		(this.config.dailyImages || []).forEach((row, i) => {
			if (row && row.enabled !== false) {
				this._scheduleDailyImage(i);
			}
		});
	}

	/**
	 * Timer of one row; it sets itself up again for the next day after sending.
	 *
	 * @param {number} i index of the row in dailyImages
	 */
	_scheduleDailyImage(i) {
		const row = this._dailyImageRow((this.config.dailyImages || [])[i]);
		const next = nextDailyImageTime(row.time);
		this.log.info(
			`Daily image ${i + 1} (${row.location || "-"}): next one ${next.toLocaleString(this._systemLang === "de" ? "de-DE" : "en-GB")}`,
		);
		this.dailyImageTimeouts[i] = this.setTimeout(async () => {
			this.dailyImageTimeouts[i] = null;
			try {
				await this.sendDailyImage(row, i);
			} catch (err) {
				this.log.warn(`Daily image ${i + 1} failed: ${err.message}`);
			}
			this._scheduleDailyImage(i);
		}, next.getTime() - Date.now());
	}

	/**
	 * The weather icons the daily image needs, as data URLs. Animated sets are drawn by their still
	 * counterpart: a rendered picture shows the first frame only, in which the basmilius rain drops are
	 * still invisible. Custom icons come from the ioBroker file storage.
	 *
	 * @param {{day: Record<string, any>, hours: {weathercode: any, is_day: any}[]}} data from collectDailyData
	 * @param {string} iconSet icon set of the image
	 * @param {string} bg background colour the icons stand on, for the contrast check (analyzeIcon)
	 * @returns {Promise<Map<string, {href: string, fx: string}>>} "code|isDay" → icon and its treatment
	 */
	async _dailyImageIcons(data, iconSet, bg) {
		const still = { basmilius_animated: "basmilius", amcharts_animated: "amcharts_static" };
		const set = still[iconSet] || iconSet;
		const wanted = [[data.day.weathercode, true]];
		for (const h of data.hours) {
			wanted.push([h.weathercode, h.is_day === true || h.is_day === 1 || h.is_day === "1"]);
		}
		const byUrl = new Map();
		const out = new Map();
		for (const [code, isDay] of wanted) {
			if (code === null || code === undefined || code === "") {
				continue;
			}
			const key = `${code}|${isDay ? 1 : 0}`;
			if (out.has(key)) {
				continue;
			}
			const url = this._weatherIconUrl(Number(code), set, isDay);
			if (!byUrl.has(url)) {
				const href = await this._iconDataUrl(url);
				byUrl.set(url, href ? { href, fx: await analyzeIcon(href, bg) } : null);
			}
			if (byUrl.get(url)) {
				out.set(key, byUrl.get(url));
			}
		}
		return out;
	}

	/**
	 * An icon URL of the adapter (/adapter/… = shipped, /files/<ns>/… = file storage) as data URL
	 *
	 * @param {string} url icon URL
	 * @returns {Promise<string|null>} data URL or null when the file is missing
	 */
	async _iconDataUrl(url) {
		const mime = url.endsWith(".png") ? "image/png" : "image/svg+xml";
		try {
			let buf;
			if (url.startsWith("/adapter/openmeteo-notify/")) {
				const file = path.join(__dirname, "admin", url.slice("/adapter/openmeteo-notify/".length));
				buf = fs.existsSync(file) ? fs.readFileSync(file) : null;
			} else {
				const m = /^\/files\/([^/]+)\/(.+)$/.exec(url);
				buf = m ? (await this.readFileAsync(m[1], m[2])).file : null;
			}
			return buf ? `data:${mime};base64,${Buffer.from(buf).toString("base64")}` : null;
		} catch {
			return null;
		}
	}

	/**
	 * Renders today's weather image of the chosen location (else the first one) as PNG.
	 *
	 * @param {ReturnType<Openmeteo["_dailyImageRow"]>} set row of the daily image table
	 * @returns {Promise<{png: Buffer, name: string, lang: string}>} image, location name and language
	 */
	async renderDailyImage(set) {
		const valid = (this.config.locations || []).filter(l => l && normalizeId(l.name || ""));
		// the chosen location, else the first one (also when the chosen one was deleted)
		const loc = valid.find(l => l.name === set.location) || valid[0];
		if (!loc) {
			throw new Error("no location configured");
		}
		const locId = normalizeId(loc.name);
		const data = await collectDailyData(
			async id => {
				const st = await this.getStateAsync(id);
				return st ? st.val : null;
			},
			locId,
			loc.name,
		);
		if (!data.hours.length) {
			this.log.warn('Daily image: no hourly values for today - set "hourly days" to at least 1');
		}
		const rawLang = (this._systemLang || "en").toLowerCase();
		const lang = I18N_CHART[rawLang] ? rawLang : I18N_CHART[rawLang.split("-")[0]] ? rawLang.split("-")[0] : "en";
		const layout = {
			...DEFAULT_LAYOUT,
			theme: set.theme,
			iconSet: WIDGET_ICON_SETS.includes(set.iconSet) ? set.iconSet : "",
		};
		// the icon set of the instance unless the layout names its own
		const iconSet = layout.iconSet || this.config.iconSet || "basmilius";
		const icons = await this._dailyImageIcons(data, iconSet, THEMES[layout.theme].card);
		const svg = buildDailyImageSvg({
			data,
			lang,
			units: {
				temp: this.config.temperatureUnit === "fahrenheit" ? "°F" : "°C",
				wind: { ms: "m/s", mph: "mph", kn: "kn" }[this.config.windspeedUnit] || "km/h",
				precip: this.config.precipitationUnit === "inch" ? "in" : "mm",
			},
			iconHref: (code, isDay) => icons.get(`${code}|${isDay ? 1 : 0}`) || null,
			layout,
		});
		return { png: await renderPng(svg), name: loc.name, lang };
	}

	/**
	 * One row of the daily image table with its defaults
	 *
	 * @param {Record<string, unknown>} [r] row from the settings (or from the settings page for "send now")
	 * @returns {{time: string, location: string, iconSet: string, theme: string, instance: string, user: string, chatId: string}} row
	 */
	_dailyImageRow(r = {}) {
		const v = k => (r[k] === undefined || r[k] === null ? "" : String(r[k]).trim());
		return {
			time: v("time") || "07:00",
			location: v("location"),
			iconSet: v("iconSet"),
			theme: r.theme === "dark" ? "dark" : "light",
			instance: v("instance"),
			user: v("user"),
			chatId: v("chatId"),
		};
	}

	/**
	 * Renders a daily image and sends it to the Telegram instance of its row (empty = the first one installed).
	 *
	 * @param {Record<string, unknown>} r row of the table (saved, or from the settings page for "send now")
	 * @param {number} [i] index of the row, for the file name
	 * @returns {Promise<number>} 1 when it was handed to Telegram
	 */
	async sendDailyImage(r, i = 0) {
		const row = this._dailyImageRow(r);
		const installed = (await listMessengers(this)).map(o => o.value).filter(v => adapterOf(v) === "telegram");
		const instance = row.instance && installed.includes(row.instance) ? row.instance : installed[0];
		if (!instance) {
			throw new Error("the daily image needs the Telegram adapter - no Telegram instance is installed");
		}
		const { png, name, lang } = await this.renderDailyImage(row);
		const dir = utils.getAbsoluteInstanceDataDir(this);
		fs.mkdirSync(dir, { recursive: true });
		// one file per row: rows with the same time must not overwrite each other's picture
		const file = path.join(dir, `daily-image-${Number(i) || 0}.png`);
		fs.writeFileSync(file, png);
		const caption = (I18N_DAILY_IMAGE[lang] || I18N_DAILY_IMAGE.en).caption.replace("{name}", name);
		await MESSENGERS.telegram.sendImage(this, instance, { user: row.user, chatId: row.chatId }, { file, caption });
		this.log.info(`Daily image (${name}) sent to ${instance}`);
		return 1;
	}

	/**
	 * Installed instances of the messengers this adapter supports
	 *
	 * @returns {Promise<{value: string, label: string, fields: string[]}[]>} instances for the selection in the settings
	 */
	async messengerOptions() {
		return listMessengers(this);
	}

	async _loadWarnState() {
		try {
			await this.setObjectNotExistsAsync("internal.warnState", {
				type: "state",
				common: {
					name: "Warning deduplication state",
					type: "string",
					role: "json",
					read: true,
					write: false,
				},
				native: {},
			});
			await this.setObjectNotExistsAsync("internal.notificationHistory", {
				type: "state",
				common: {
					name: "Notification history (last 20)",
					type: "string",
					role: "json",
					read: true,
					write: false,
				},
				native: {},
			});
			const st = await this.getStateAsync("internal.warnState");
			if (st?.val) {
				const parsed = JSON.parse(st.val);
				const now = Date.now();
				for (const [key, val] of Object.entries(parsed)) {
					if (val && typeof val === "object") {
						const endMs = val.end
							? typeof val.end === "number"
								? val.end
								: new Date(val.end).getTime()
							: val.endMs || null;
						if (endMs && endMs < now - 3_600_000) {
							delete parsed[key];
						}
					}
				}
				this.warnState = parsed;
				this.log.debug(`Restored warnState with ${Object.keys(parsed).length} entries`);
			}
			const hist = await this.getStateAsync("internal.notificationHistory");
			if (hist?.val) {
				try {
					this._notifyHistory = JSON.parse(hist.val);
				} catch {
					this._notifyHistory = [];
				}
			}
		} catch (e) {
			this.log.warn(`Could not restore warnState: ${e.message}`);
		}
	}

	async _saveWarnState() {
		try {
			await this.setState("internal.warnState", JSON.stringify(this.warnState), true);
		} catch (e) {
			this.log.warn(`Could not save warnState: ${e.message}`);
		}
	}

	fetchDwdWarnings(warncellId) {
		return new Promise((resolve, reject) => {
			const url = "https://www.dwd.de/DWD/warnungen/warnapp/json/warnings.json";
			const options = { headers: { "User-Agent": "ioBroker.openmeteo-notify/1.0" }, timeout: 30000 };
			const req = https.get(url, options, res => {
				let raw = "";
				res.on("data", c => (raw += c));
				res.on("end", () => {
					try {
						// Strip JSONP wrapper: warnWetter.loadWarnings({...});
						const json = raw.replace(/^warnWetter\.loadWarnings\(/, "").replace(/\);?\s*$/, "");
						const data = JSON.parse(json);
						const combined = [
							...(data.warnings[warncellId] || []),
							...(data.vorabInformation[warncellId] || []),
						];
						// Deduplicate: same event + start rounded to minute = same warning
						const seen = new Set();
						const warnings = combined.filter(w => {
							const k = `${w.event}_${Math.round((w.start || 0) / 60000)}`;
							return seen.has(k) ? false : (seen.add(k), true);
						});
						resolve(warnings);
					} catch (e) {
						reject(e);
					}
				});
			});
			req.on("timeout", () => {
				req.destroy(new Error("Request timed out"));
			});
			req.on("error", reject);
		});
	}

	/**
	 * Writes DWD warning states for a location and sends notifications.
	 *
	 * @param {Array} warnings - Array of DWD warning objects
	 * @param {string} locId - Location channel ID
	 */
	async processDwdWarnings(warnings, locId) {
		const levelTexts = { 1: "Vorinformation", 2: "Warnung", 3: "Markante Warnung", 4: "Extreme Warnung" };
		const prefix = `${locId}.warnings`;
		await this.extendObjectAsync(prefix, {
			type: "channel",
			common: { name: "Official Warnings" },
			native: {},
		});
		await this.setDP(`${prefix}.source`, "DWD", { name: "Source", type: "string", role: "text" });

		const active = warnings.length > 0;
		const maxLevel = active ? Math.max(...warnings.map(w => w.level || 0)) : 0;

		await this.setDP(`${prefix}.active`, active, {
			name: "Warning active",
			type: "boolean",
			role: "indicator.alarm",
		});
		await this.setDP(`${prefix}.count`, warnings.length, {
			name: "Warning count",
			type: "number",
			role: "value",
		});
		await this.setDP(`${prefix}.max_level`, maxLevel, { name: "Max warning level", type: "number", role: "value" });
		await this.setDP(`${prefix}.max_level_text`, levelTexts[maxLevel] || "keine", {
			name: "Max warning level text",
			type: "string",
			role: "text",
		});

		// Write up to 5 individual warning slots
		for (let i = 1; i <= 5; i++) {
			const w = warnings[i - 1] || null;
			const wp = `${prefix}.warning_${i}`;
			await this.setObjectNotExistsAsync(wp, {
				type: "channel",
				common: { name: `Warning ${i}` },
				native: {},
			});
			await this.setDP(`${wp}.active`, !!w, { name: "Active", type: "boolean", role: "indicator.alarm" });
			await this.setDP(`${wp}.level`, w ? w.level || 0 : 0, {
				name: "Warning level",
				type: "number",
				role: "value",
			});
			await this.setDP(`${wp}.level_text`, w ? levelTexts[w.level] || "" : "", {
				name: "Warning level text",
				type: "string",
				role: "text",
			});
			await this.setDP(`${wp}.event`, w ? w.event || "" : "", { name: "Event", type: "string", role: "text" });
			await this.setDP(`${wp}.headline`, w ? w.headline || "" : "", {
				name: "Headline",
				type: "string",
				role: "text",
			});
			await this.setDP(`${wp}.description`, w ? w.description || "" : "", {
				name: "Description",
				type: "string",
				role: "text",
			});
			await this.setDP(`${wp}.instruction`, w ? w.instruction || "" : "", {
				name: "Instruction",
				type: "string",
				role: "text",
			});
			await this.setDP(`${wp}.start`, w ? new Date(w.start).toISOString() : "", {
				name: "Valid from",
				type: "string",
				role: "date",
			});
			await this.setDP(`${wp}.end`, w ? new Date(w.end).toISOString() : "", {
				name: "Valid until",
				type: "string",
				role: "date",
			});
		}

		// Send notifications for new DWD warnings (only if warnOfficial notifications are enabled)
		if (!this.config.warnOfficial) {
			return;
		}
		const minLevel = this.config.warnOfficialMinLevel ?? 2;
		const excludeKeywords = (this.config.warnExcludeKeywords || "")
			.split(",")
			.map(k => k.trim().toLowerCase())
			.filter(k => k.length > 0);
		const warnNotifyLift = !!this.config.warnNotifyLift;
		const activeKeys = new Set();
		const fmtTime = val => {
			if (!val) {
				return null;
			}
			const d = typeof val === "number" ? new Date(val) : new Date(val);
			if (isNaN(d)) {
				return null;
			}
			return d.toLocaleTimeString(undefined, {
				hour: "2-digit",
				minute: "2-digit",
			});
		};
		const timeRangeAndDesc = w => {
			const from = fmtTime(w.start);
			const to = fmtTime(w.end);
			const timeRange = from && to ? ` | ${from}–${to}` : from ? ` | ab ${from}` : "";
			const desc = w.description ? `\n${w.description}` : "";
			return `${timeRange}${desc}`;
		};
		for (const w of warnings) {
			const key = `${locId}_dwd_${w.event}_${w.start}`;
			activeKeys.add(key);
			if (!this.warnState[key]) {
				const text = `${w.headline || ""} ${w.event || ""}`.toLowerCase();
				const excluded = excludeKeywords.some(k => text.includes(k));
				const passes = (w.level || 0) >= minLevel && !excluded;

				// DWD sometimes reissues an ongoing warning with a shifted start (a new
				// key here), which would otherwise look like "old one vanished, brand
				// new one appeared" - a lift + new notification back to back for what's
				// really the same episode. Only merge into the same episode when the new
				// window genuinely overlaps or touches an existing tracked warning of the
				// same event - never just because the event type matches, or two truly
				// separate same-day warnings (e.g. a thunderstorm this morning and an
				// unrelated one tonight) could get merged and one of them lost.
				const continuationKey = passes
					? Object.keys(this.warnState).find(k => {
							if (k === key || activeKeys.has(k) || !k.startsWith(`${locId}_dwd_${w.event}_`)) {
								return false;
							}
							const prev = this.warnState[k];
							return prev?.sent && prev.end != null && w.start != null && w.start <= prev.end;
						})
					: null;

				if (continuationKey) {
					const prev = this.warnState[continuationKey];
					delete this.warnState[continuationKey];
					this.warnState[key] = { headline: w.headline || w.event, sent: true, level: w.level, end: w.end };
					const levelUp = (w.level || 0) > (prev.level || 0);
					const levelText = levelTexts[w.level] || `Stufe ${w.level}`;
					const reason = levelUp ? `jetzt ${levelText}, ` : "";
					const msg = `DWD Aktualisierung für ${locId}: ${w.headline || w.event} (${reason}verschoben/verlängert)${timeRangeAndDesc(w)}`;
					this.log.warn(msg);
					await this._sendNotification("official_warning", msg);
					continue;
				}

				this.warnState[key] = { headline: w.headline || w.event, sent: passes, level: w.level, end: w.end };
				if (passes) {
					const levelText = levelTexts[w.level] || `Stufe ${w.level}`;
					const msg = `DWD ${levelText} für ${locId}: ${w.headline || w.event}${timeRangeAndDesc(w)}`;
					this.log.warn(msg);
					await this._sendNotification("official_warning", msg);
				}
			} else if (
				this.warnState[key].sent &&
				!excludeKeywords.some(k => `${w.headline || ""} ${w.event || ""}`.toLowerCase().includes(k))
			) {
				const prev = this.warnState[key];
				const levelUp = (w.level || 0) > (prev.level || 0);
				const extended = w.end && prev.end && w.end > prev.end;
				if (levelUp || extended) {
					this.warnState[key].level = w.level;
					this.warnState[key].end = w.end;
					const levelText = levelTexts[w.level] || `Stufe ${w.level}`;
					const to = fmtTime(w.end);
					const parts = [];
					if (levelUp) {
						parts.push(`jetzt ${levelText}`);
					}
					if (extended) {
						parts.push(`verlängert bis ${to}`);
					}
					const msg = `DWD Aktualisierung für ${locId}: ${w.headline || w.event} (${parts.join(", ")})`;
					this.log.warn(msg);
					await this._sendNotification("official_warning", msg);
				}
			}
		}
		const liftedHeadlines = new Set();
		for (const key of Object.keys(this.warnState)) {
			if (key.startsWith(`${locId}_dwd_`) && !activeKeys.has(key)) {
				// Keywords may have been added after the warning was announced - an
				// excluded warning must not come back as a "lifted" message either.
				const liftText = `${this.warnState[key].headline || ""} ${key}`.toLowerCase();
				const liftExcluded = excludeKeywords.some(k => liftText.includes(k));
				if (warnNotifyLift && this.warnState[key].sent && !liftExcluded) {
					const headline = this.warnState[key].headline;
					if (!liftedHeadlines.has(headline)) {
						liftedHeadlines.add(headline);
						const msg = `DWD Warnung aufgehoben für ${locId}: ${headline}`;
						this.log.info(msg);
						await this._sendNotification("official_warning", msg);
					}
				}
				delete this.warnState[key];
			}
		}
	}

	/**
	 * Writes MeteoAlarm warning states for a location and sends notifications.
	 *
	 * @param {Array} warnings - Array of matched MeteoAlarm info objects
	 * @param {string} locId - Location channel ID
	 */
	async processMeteoAlarmWarnings(warnings, locId) {
		const prefix = `${locId}.warnings`;
		await this.extendObjectAsync(prefix, {
			type: "channel",
			common: { name: "Official Warnings" },
			native: {},
		});
		await this.setDP(`${prefix}.source`, "MeteoAlarm", { name: "Source", type: "string", role: "text" });

		const active = warnings.length > 0;
		const maxLevel = active ? Math.max(...warnings.map(w => METEOALARM_SEVERITY[w.severity] || 0)) : 0;
		const levelTexts = { 1: "Minor", 2: "Moderate", 3: "Severe", 4: "Extreme" };

		await this.setDP(`${prefix}.active`, active, {
			name: "Warning active",
			type: "boolean",
			role: "indicator.alarm",
		});
		await this.setDP(`${prefix}.count`, warnings.length, {
			name: "Warning count",
			type: "number",
			role: "value",
		});
		await this.setDP(`${prefix}.max_level`, maxLevel, { name: "Max warning level", type: "number", role: "value" });
		await this.setDP(`${prefix}.max_level_text`, levelTexts[maxLevel] || "keine", {
			name: "Max warning level text",
			type: "string",
			role: "text",
		});

		for (let i = 1; i <= 5; i++) {
			const w = warnings[i - 1] || null;
			const wp = `${prefix}.warning_${i}`;
			await this.setObjectNotExistsAsync(wp, { type: "channel", common: { name: `Warning ${i}` }, native: {} });
			const level = w ? METEOALARM_SEVERITY[w.severity] || 0 : 0;
			await this.setDP(`${wp}.active`, !!w, { name: "Active", type: "boolean", role: "indicator.alarm" });
			await this.setDP(`${wp}.level`, level, { name: "Warning level", type: "number", role: "value" });
			await this.setDP(`${wp}.level_text`, w ? w.severity || "" : "", {
				name: "Warning level text",
				type: "string",
				role: "text",
			});
			await this.setDP(`${wp}.event`, w ? w.event || "" : "", { name: "Event", type: "string", role: "text" });
			await this.setDP(`${wp}.headline`, w ? w.headline || "" : "", {
				name: "Headline",
				type: "string",
				role: "text",
			});
			await this.setDP(`${wp}.description`, w ? w.description || "" : "", {
				name: "Description",
				type: "string",
				role: "text",
			});
			await this.setDP(`${wp}.start`, w ? w.onset || "" : "", {
				name: "Valid from",
				type: "string",
				role: "date",
			});
			await this.setDP(`${wp}.end`, w ? w.expires || "" : "", {
				name: "Valid until",
				type: "string",
				role: "date",
			});
		}

		// Send notifications for new MeteoAlarm warnings (only if warnOfficial notifications are enabled)
		if (!this.config.warnOfficial) {
			return;
		}
		const minLevel = this.config.warnOfficialMinLevel ?? 2;
		const excludeKeywords = (this.config.warnExcludeKeywords || "")
			.split(",")
			.map(k => k.trim().toLowerCase())
			.filter(k => k.length > 0);
		const warnNotifyLift = !!this.config.warnNotifyLift;
		const activeKeys = new Set();
		const fmtTime = val => {
			if (!val) {
				return null;
			}
			const d = new Date(val);
			if (isNaN(d)) {
				return null;
			}
			return d.toLocaleTimeString(undefined, {
				hour: "2-digit",
				minute: "2-digit",
			});
		};
		for (const w of warnings) {
			const key = `${locId}_meteoalarm_${w.event}_${w.onset}`;
			activeKeys.add(key);
			if (!this.warnState[key]) {
				const text = `${w.headline || ""} ${w.event || ""}`.toLowerCase();
				const excluded = excludeKeywords.some(k => text.includes(k));
				const passes = (METEOALARM_SEVERITY[w.severity] || 0) >= minLevel && !excluded;
				this.warnState[key] = {
					headline: w.headline || w.event,
					sent: passes,
					severity: w.severity,
					expires: w.expires,
				};
				if (passes) {
					const from = fmtTime(w.onset);
					const to = fmtTime(w.expires);
					const timeRange = from && to ? ` | ${from}–${to}` : from ? ` | ab ${from}` : "";
					const desc = w.description ? `\n${w.description}` : "";
					const msg = `MeteoAlarm ${w.severity} für ${locId}: ${w.headline || w.event}${timeRange}${desc}`;
					this.log.warn(msg);
					await this._sendNotification("official_warning", msg);
				}
			} else if (
				this.warnState[key].sent &&
				!excludeKeywords.some(k => `${w.headline || ""} ${w.event || ""}`.toLowerCase().includes(k))
			) {
				const prev = this.warnState[key];
				const levelUp = (METEOALARM_SEVERITY[w.severity] || 0) > (METEOALARM_SEVERITY[prev.severity] || 0);
				const extended = w.expires && prev.expires && new Date(w.expires) > new Date(prev.expires);
				if (levelUp || extended) {
					this.warnState[key].severity = w.severity;
					this.warnState[key].expires = w.expires;
					const to = fmtTime(w.expires);
					const parts = [];
					if (levelUp) {
						parts.push(`jetzt ${w.severity}`);
					}
					if (extended) {
						parts.push(`verlängert bis ${to}`);
					}
					const msg = `MeteoAlarm Aktualisierung für ${locId}: ${w.headline || w.event} (${parts.join(", ")})`;
					this.log.warn(msg);
					await this._sendNotification("official_warning", msg);
				}
			}
		}
		const liftedHeadlines = new Set();
		for (const key of Object.keys(this.warnState)) {
			if (key.startsWith(`${locId}_meteoalarm_`) && !activeKeys.has(key)) {
				// Keywords may have been added after the warning was announced - an
				// excluded warning must not come back as a "lifted" message either.
				const liftText = `${this.warnState[key].headline || ""} ${key}`.toLowerCase();
				const liftExcluded = excludeKeywords.some(k => liftText.includes(k));
				if (warnNotifyLift && this.warnState[key].sent && !liftExcluded) {
					const headline = this.warnState[key].headline;
					if (!liftedHeadlines.has(headline)) {
						liftedHeadlines.add(headline);
						const msg = `MeteoAlarm Warnung aufgehoben für ${locId}: ${headline}`;
						this.log.info(msg);
						await this._sendNotification("official_warning", msg);
					}
				}
				delete this.warnState[key];
			}
		}
	}

	/**
	 * Like setDP, but only writes when the value actually changed. Used for widget HTML:
	 * every write makes VIS re-render the widget and resets its CSS-only UI state
	 * (selected view/value in the chart widget).
	 *
	 * @param {string} id - state id
	 * @param {any} value - new value
	 * @param {object} common - common part for object creation
	 */
	async setDPChanged(id, value, common) {
		await this.setObjectNotExistsAsync(id, {
			type: "state",
			common: { ...common, read: true, write: false },
			native: {},
		});
		await this.setStateChangedAsync(id, value, true);
	}

	/**
	 * Creates or updates a state
	 *
	 * @param {string} id - State ID
	 * @param {any} value - State value
	 * @param {object} common - State common definition
	 */
	async setDP(id, value, common) {
		await this.setObjectNotExistsAsync(id, {
			type: "state",
			common: { ...common, read: true, write: false },
			native: {},
		});
		await this.setStateAsync(id, value, true);
	}

	/**
	 * Processes weather data and writes all states for one location
	 *
	 * @param {object} data - Raw API response
	 * @param {string} locId - Location channel ID
	 * @param {number} daysCount - Number of days
	 * @param {number} hourlyDays - Number of days with hourly data
	 * @param {object} units - Unit labels { tempUnit, windUnit, precipUnit }
	 * @param {string} iconSet - Icon set to use ("wmo" or "basmilius")
	 * @param loc
	 * @param enableAstronomy
	 * @param enableAstronomyHourly
	 * @param enableAgriculture
	 * @param enableAgricultureHourly
	 * @param enableComfort
	 * @param enableComfortHourly
	 * @param lang
	 */
	async processData(
		data,
		locId,
		daysCount,
		hourlyDays,
		units,
		iconSet,
		loc,
		enableAstronomy,
		enableAstronomyHourly,
		enableAgriculture,
		enableAgricultureHourly,
		enableComfort,
		enableComfortHourly,
		lang,
	) {
		const { tempUnit, windUnit, precipUnit, windspeedUnit } = units;
		const descriptions = I18N_DESCRIPTIONS[lang] || I18N_DESCRIPTIONS.en;
		const weekdays = I18N_WEEKDAYS[lang] || I18N_WEEKDAYS.en;
		const summaryT = I18N_SUMMARY[lang] || I18N_SUMMARY.en;
		const d = data.daily;
		const h = data.hourly;
		const cur = data.current;

		// --- Current weather channel ---
		if (cur) {
			const curCode = cur.weathercode;
			const curIcon = ICONS[curCode] || "🌡️";
			const curDesc = descriptions[curCode] || descriptions[0] || "?";

			await this.setObjectNotExistsAsync(`${locId}.current`, {
				type: "channel",
				common: { name: "Current Weather" },
				native: {},
			});

			await this.setDP(`${locId}.current.temperature`, Math.round(cur.temperature_2m * 10) / 10, {
				name: "Temperature",
				type: "number",
				unit: tempUnit,
				role: "value.temperature",
			});
			await this.setDP(`${locId}.current.feels_like`, Math.round(cur.apparent_temperature * 10) / 10, {
				name: "Feels like",
				type: "number",
				unit: tempUnit,
				role: "value.temperature.feelslike",
			});
			await this.setDP(`${locId}.current.weathercode`, curCode, {
				name: "Weather code",
				type: "number",
				role: "value",
			});
			await this.setDP(`${locId}.current.icon`, curIcon, {
				name: "Icon",
				type: "string",
				role: "weather.icon.name",
			});
			await this.setDP(`${locId}.current.icon_url`, this._weatherIconUrl(curCode, iconSet, cur.is_day === 1), {
				name: "Icon URL",
				type: "string",
				role: "weather.icon",
			});
			await this.setDP(`${locId}.current.description`, curDesc, {
				name: "Description",
				type: "string",
				role: "weather.state",
			});
			await this.setDP(`${locId}.current.windspeed`, cur.windspeed_10m, {
				name: "Wind",
				type: "number",
				unit: windUnit,
				role: "value.speed.wind",
			});
			await this.setDP(`${locId}.current.windgusts`, cur.windgusts_10m, {
				name: "Wind gusts",
				type: "number",
				unit: windUnit,
				role: "value.speed.wind.gust",
			});
			await this.setDP(`${locId}.current.winddirection`, cur.winddirection_10m, {
				name: "Wind direction",
				type: "number",
				unit: "°",
				role: "value.direction.wind",
			});
			await this.setDP(`${locId}.current.winddirection_text`, degreesToCompass(cur.winddirection_10m), {
				name: "Wind direction text",
				type: "string",
				role: "weather.direction.wind",
			});
			await this.setDP(`${locId}.current.winddirection_icon`, degreesToEmoji(cur.winddirection_10m), {
				name: "Wind direction icon",
				type: "string",
				role: "weather.icon.name",
			});
			await this.setDP(`${locId}.current.winddirection_icon_url`, windDirIconUrl(cur.winddirection_10m), {
				name: "Wind direction icon URL",
				type: "string",
				role: "weather.icon",
			});
			const curBeaufort = speedToBeaufort(cur.windspeed_10m, windspeedUnit);
			await this.setDP(`${locId}.current.windbeaufort`, curBeaufort, {
				name: "Wind force Beaufort",
				type: "number",
				role: "value",
			});
			await this.setDP(`${locId}.current.windbeaufort_icon_url`, windBeaufortIconUrl(curBeaufort), {
				name: "Wind force icon URL",
				type: "string",
				role: "weather.icon",
			});
			await this.setDP(`${locId}.current.precipitation`, cur.precipitation, {
				name: "Precipitation",
				type: "number",
				unit: precipUnit,
				role: "value.precipitation.hour",
			});
			await this.setDP(`${locId}.current.cloudcover`, cur.cloudcover, {
				name: "Cloud cover",
				type: "number",
				unit: "%",
				role: "value.clouds",
			});
			await this.setDP(`${locId}.current.humidity`, cur.relative_humidity_2m, {
				name: "Humidity",
				type: "number",
				unit: "%",
				role: "value.humidity",
			});
			await this.setDP(`${locId}.current.dew_point`, Math.round(cur.dew_point_2m * 10) / 10, {
				name: "Dew point",
				type: "number",
				unit: tempUnit,
				role: "value.temperature.dewpoint",
			});
			await this.setDP(`${locId}.current.pressure`, Math.round(cur.pressure_msl * 10) / 10, {
				name: "Pressure",
				type: "number",
				unit: "hPa",
				role: "value.pressure",
			});
			await this.setDP(`${locId}.current.visibility`, cur.visibility, {
				name: "Visibility",
				type: "number",
				unit: "m",
				role: "value.distance.visibility",
			});
			await this.setDP(`${locId}.current.is_day`, cur.is_day === 1, {
				name: "Daytime",
				type: "boolean",
				role: "indicator",
			});
			await this.setDP(`${locId}.current.rain`, cur.rain, {
				name: "Rain",
				type: "number",
				unit: precipUnit,
				role: "value.precipitation.hour",
			});
			if (cur.showers !== undefined) {
				await this.setDP(`${locId}.current.showers`, cur.showers, {
					name: "Showers",
					type: "number",
					unit: precipUnit,
					role: "value.precipitation.hour",
				});
			}
			await this.setDP(`${locId}.current.snowfall`, cur.snowfall, {
				name: "Snowfall",
				type: "number",
				unit: "cm",
				role: "value.snow",
			});
			await this.setDP(`${locId}.current.snow_depth`, Math.round(cur.snow_depth * 100), {
				name: "Snow depth",
				type: "number",
				unit: "cm",
				role: "value.snow",
			});
			const curWindKmh =
				windspeedUnit === "ms"
					? cur.windspeed_10m * 3.6
					: windspeedUnit === "mph"
						? cur.windspeed_10m * 1.60934
						: windspeedUnit === "kn"
							? cur.windspeed_10m * 1.852
							: cur.windspeed_10m;
			const curSummary = generateSummary(
				[
					{
						weathercode: curCode,
						temperature: Math.round(cur.temperature_2m * 10) / 10,
						windspeedKmh: curWindKmh,
						cloudcover: cur.cloudcover,
						precipitation: cur.precipitation,
						snowfall: cur.snowfall,
						is_day: cur.is_day === 1,
						cape: cur.cape,
					},
				],
				lang,
				cur.is_day !== 1,
			);
			await this.setDP(`${locId}.current.summary`, curSummary, {
				name: "Summary",
				type: "string",
				role: "weather.state",
			});

			// WMO-Wettersimulation als HTML-"Wallpaper" pro Ort. Werte werden beim
			// Rendern eingebacken (sofort korrekt) UND als winzige Begleit-JSON-Datei
			// danebengeschrieben, die das HTML selbst per fetch() im selben Ordner
			// nachlaedt (kein REST-API-Adapter, kein voller Seiten-Reload noetig).
			// Als Datenpunkt (role "html") fuer ein VIS-html-Widget: das zeigt eine
			// neue Version beim naechsten Update automatisch an, ohne Reload.
			// Zusaetzlich als Datei fuer den Fall, dass ein Tablet/Browser direkt per
			// URL draufschauen soll.
			try {
				const sunriseToday = d && Array.isArray(d.sunrise) ? d.sunrise[0] : null;
				const sunsetToday = d && Array.isArray(d.sunset) ? d.sunset[0] : null;
				const activeWarnings = await this.getActiveWarnings(locId);
				const wallpaperValues = computeWallpaperValues({
					wmoCode: curCode,
					sunriseIso: sunriseToday,
					sunsetIso: sunsetToday,
					temperature: Math.round(cur.temperature_2m * 10) / 10,
					tempUnit,
					wallpaperConfig: this.config.wallpaper,
					locationName: loc.name,
					windDirDeg: cur.winddirection_10m,
					windSpeedRaw: cur.windspeed_10m,
					windUnit,
					precipAmount: cur.precipitation,
					lat: loc.lat,
					lon: loc.lon,
					warnings: activeWarnings,
					lang: this._systemLang,
					utcOffsetSeconds: data.utc_offset_seconds,
				});
				const dataFilename = `${locId}-data.json`;
				const bgFilename = `${locId}.jpg`;
				await ensureWallpaperBackgroundPhoto(this, locId, bgFilename);
				const wallpaperHtml = buildWallpaperHtml(loc.name, locId, dataFilename, bgFilename, wallpaperValues);
				const wallpaperPath = `wallpapers/${locId}.html`;
				await this.writeFileAsync(this.namespace, wallpaperPath, wallpaperHtml);
				await this.writeFileAsync(
					this.namespace,
					`wallpapers/${dataFilename}`,
					JSON.stringify(wallpaperValues),
				);

				// Alle gefundenen web-Instanzen als Kandidaten anbieten statt blind die
				// erste zu nehmen - nicht jede web-Instanz bedient zwangslaeufig Dateien
				// (z.B. wenn sie fuer ein bestimmtes VIS-Projekt eingerichtet ist), daher
				// muss man ggf. selbst durchprobieren, welche funktioniert.
				// WICHTIG: kein "/files/"-Praefix hier - das ist eine VIS-interne
				// Konvention, die vis.js selbst in die echte URL uebersetzt, wenn sie in
				// einem Widget gebunden ist (z.B. bei den Custom-Icons oben). Direkt per
				// Browser/Tablet aufgerufen (unser Fall hier) gibt es diese Uebersetzung
				// nicht - live gegen die echte Instanz geprueft: "/files/<namespace>/..."
				// gibt 404, "/<namespace>/..." direkt gibt 200.
				const webInstances = this._webApiInstances.filter(i => i.adapterType === "web" && i.baseUrl);
				const wallpaperUrlsByInstance = webInstances.map(i => ({
					instance: i.id.replace(/^system\.adapter\./, "").replace(/\./g, "_"), // "web.0" -> "web_0"
					url: `${i.baseUrl}/${this.namespace}/${wallpaperPath}`,
				}));
				// Eigener DP je gefundener web-Instanz statt eines zusaetzlichen
				// "primaeren" DP (redundant zur ersten Instanz hier) - faellt die erste
				// URL mit 404 aus, probiert man einfach die naechste einzeln durch.
				for (const { instance, url } of wallpaperUrlsByInstance) {
					await this.setDP(`${locId}.current.wallpaper_url_${instance}`, url, {
						name: `Wallpaper HTML - URL ueber ${instance}`,
						type: "string",
						role: "text.url",
					});
				}
				// web instance removed (or old "wallpaper_url" without instance): drop the data point
				const validUrlIds = new Set(
					wallpaperUrlsByInstance.map(
						({ instance }) => `${this.namespace}.${locId}.current.wallpaper_url_${instance}`,
					),
				);
				const urlObjs = await this.getObjectViewAsync("system", "state", {
					startkey: `${this.namespace}.${locId}.current.wallpaper_url`,
					endkey: `${this.namespace}.${locId}.current.wallpaper_url\u9999`,
				});
				for (const row of urlObjs.rows) {
					if (!validUrlIds.has(row.id)) {
						await this.delObjectAsync(row.id.slice(this.namespace.length + 1));
					}
				}
			} catch (e) {
				this.log.warn(`Wallpaper fuer ${locId} konnte nicht geschrieben werden: ${e.message}`);
			}

			if (enableAgriculture) {
				await this.setObjectNotExistsAsync(`${locId}.current.agriculture`, {
					type: "channel",
					common: { name: "Agriculture/Solar Current" },
					native: {},
				});
				await this.setDP(`${locId}.current.agriculture.solar_radiation`, cur.shortwave_radiation, {
					name: "Solar radiation",
					type: "number",
					unit: "W/m²",
					role: "value.radiation",
				});
				await this.setDP(`${locId}.current.agriculture.cape`, cur.cape, {
					name: "Thunderstorm potential (CAPE)",
					type: "number",
					unit: "J/kg",
					role: "value",
				});
				await this.setDP(
					`${locId}.current.agriculture.soil_temp`,
					cur.soil_temperature_0cm != null ? Math.round(cur.soil_temperature_0cm * 10) / 10 : null,
					{
						name: "Soil temperature 0cm",
						type: "number",
						unit: units.tempUnit,
						role: "value.temperature",
					},
				);
			} else {
				try {
					await this.delObjectAsync(`${locId}.current.agriculture`, { recursive: true });
				} catch {
					/* ok */
				}
			}

			if (enableComfort) {
				const isFahrenheit = tempUnit === "°F";
				const curTempC = unitToCelsius(cur.temperature_2m, isFahrenheit ? "fahrenheit" : "celsius");
				const curDpC = unitToCelsius(cur.dew_point_2m, isFahrenheit ? "fahrenheit" : "celsius");
				const curWindKmh = windToKmh(cur.windspeed_10m, windspeedUnit);
				const heatIdx = calcHeatIndex(curTempC, cur.relative_humidity_2m);
				const windch = calcWindchill(curTempC, curWindKmh);
				const humid = calcHumidex(curTempC, curDpC);
				const unitArg = isFahrenheit ? "fahrenheit" : "celsius";
				await this.setObjectNotExistsAsync(`${locId}.current.comfort`, {
					type: "channel",
					common: { name: "Comfort Indices Current" },
					native: {},
				});
				await this.setDP(`${locId}.current.comfort.heat_index`, celsiusToUnit(heatIdx, unitArg), {
					name: "Heat index",
					type: "number",
					unit: tempUnit,
					role: "value.temperature",
				});
				await this.setDP(`${locId}.current.comfort.windchill`, celsiusToUnit(windch, unitArg), {
					name: "Windchill",
					type: "number",
					unit: tempUnit,
					role: "value.temperature",
				});
				await this.setDP(`${locId}.current.comfort.humidex`, celsiusToUnit(humid, unitArg), {
					name: "Humidex",
					type: "number",
					unit: tempUnit,
					role: "value.temperature",
				});
				await this.setDP(`${locId}.current.comfort.humidex_level`, humidexLevel(humid), {
					name: "Humidex level (1–5)",
					type: "number",
					role: "value",
				});
				await this.setDP(
					`${locId}.current.comfort.uv_index`,
					cur.uv_index != null ? Math.round(cur.uv_index * 10) / 10 : null,
					{
						name: "UV index",
						type: "number",
						unit: "UV",
						role: "value.uv",
					},
				);
				await this.setDP(`${locId}.current.comfort.uv_level`, uvLevel(cur.uv_index), {
					name: "UV level",
					type: "string",
					role: "text",
				});
			} else {
				try {
					await this.delObjectAsync(`${locId}.current.comfort`, { recursive: true });
				} catch {
					/* ok */
				}
			}
		}

		// --- Group hourly values by date ---
		if (!this._latestHoursByDate) {
			this._latestHoursByDate = {};
		}
		const hoursByDate = {};
		for (let i = 0; i < h.time.length; i++) {
			const dateKey = h.time[i].substring(0, 10);
			const hour = parseInt(h.time[i].substring(11, 13));
			if (!hoursByDate[dateKey]) {
				hoursByDate[dateKey] = [];
			}
			const rawWind = h.windspeed_10m[i];
			const windKmh =
				windspeedUnit === "ms"
					? rawWind * 3.6
					: windspeedUnit === "mph"
						? rawWind * 1.60934
						: windspeedUnit === "kn"
							? rawWind * 1.852
							: rawWind;
			const rawGust = h.windgusts_10m[i];
			const gustKmh =
				windspeedUnit === "ms"
					? rawGust * 3.6
					: windspeedUnit === "mph"
						? rawGust * 1.60934
						: windspeedUnit === "kn"
							? rawGust * 1.852
							: rawGust;
			hoursByDate[dateKey][hour] = {
				temperature: Math.round(h.temperature_2m[i] * 10) / 10,
				feels_like: Math.round(h.apparent_temperature[i] * 10) / 10,
				precipitation: h.precipitation[i],
				precip_prob: h.precipitation_probability[i],
				windspeed: rawWind,
				windspeedKmh: windKmh,
				gust: rawGust,
				gustKmh,
				winddirection: h.winddirection_10m[i],
				cloudcover: h.cloudcover[i],
				weathercode: h.weathercode[i],
				icon: ICONS[h.weathercode[i]] || "🌡️",
				description: descriptions[h.weathercode[i]] || "?",
				humidity: h.relative_humidity_2m[i],
				dew_point: Math.round(h.dew_point_2m[i] * 10) / 10,
				pressure: Math.round(h.pressure_msl[i] * 10) / 10,
				visibility: h.visibility[i],
				is_day: h.is_day[i] === 1,
				rain: h.rain[i],
				showers: h.showers ? h.showers[i] : null,
				// seconds of sunshine within the hour -> minutes
				sunshine:
					h.sunshine_duration && h.sunshine_duration[i] !== null
						? Math.round(h.sunshine_duration[i] / 60)
						: null,
				snowfall: h.snowfall[i],
				snow_depth: Math.round(h.snow_depth[i] * 100),
				snowfall_height:
					h.snowfall_height && h.snowfall_height[i] !== null ? Math.round(h.snowfall_height[i]) : null,
				freezing_level_height:
					h.freezing_level_height && h.freezing_level_height[i] !== null
						? Math.round(h.freezing_level_height[i])
						: null,
				uv_index: h.uv_index ? Math.round(h.uv_index[i] * 10) / 10 : null,
				solar_radiation: h.shortwave_radiation[i],
				cape: h.cape[i],
				lifted_index: h.lifted_index ? h.lifted_index[i] : null,
				soil_temp: h.soil_temperature_0cm ? Math.round(h.soil_temperature_0cm[i] * 10) / 10 : null,
				irradiance: h.global_tilted_irradiance ? h.global_tilted_irradiance[i] : null,
			};
		}
		this._latestHoursByDate[locId] = hoursByDate;

		const shortParts = [];

		for (let i = 0; i < d.time.length; i++) {
			const date = new Date(d.time[i]);
			const weekday = weekdays[date.getDay()];
			const icon = ICONS[d.weathercode[i]] || "🌡️";
			const desc = descriptions[d.weathercode[i]] || "?";
			const prefix = `${locId}.day${i}`;
			// ioBroker role catalogue only defines forecast suffixes .forecast.0 and .forecast.1
			// For days 2+ we fall back to the base role (no forecast suffix)
			const fc = i <= 1 ? `.forecast.${i}` : "";
			const tempMax = Math.round(d.temperature_2m_max[i] * 10) / 10;
			const tempMin = Math.round(d.temperature_2m_min[i] * 10) / 10;
			const tempMean = Math.round(d.temperature_2m_mean[i] * 10) / 10;
			const feelsMax = Math.round(d.apparent_temperature_max[i] * 10) / 10;
			const feelsMin = Math.round(d.apparent_temperature_min[i] * 10) / 10;
			const feelsMean = Math.round(d.apparent_temperature_mean[i] * 10) / 10;
			const sunH = Math.round(d.sunshine_duration[i] / 360) / 10;
			const daylightH = Math.round(d.daylight_duration[i] / 360) / 10;
			const precipType = precipitationType(d.weathercode[i]);

			await this.extendObjectAsync(prefix, {
				type: "channel",
				common: { name: i === 0 ? "Today" : i === 1 ? "Tomorrow" : `Day ${i}` },
				native: {},
			});

			await this.setDP(`${prefix}.date`, d.time[i], {
				name: "Date",
				type: "string",
				role: i === 0 ? "date" : `date${fc}`,
			});
			await this.setDP(`${prefix}.weekday`, weekday, { name: "Weekday", type: "string", role: "dayofweek" });
			await this.setDP(`${prefix}.icon`, icon, { name: "Icon", type: "string", role: "weather.icon.name" });
			await this.setDP(`${prefix}.icon_url`, this._weatherIconUrl(d.weathercode[i], iconSet, true), {
				name: "Icon URL",
				type: "string",
				// weather.icon.forecast.1 is the only numbered forecast variant in the catalogue
				role: i === 1 ? "weather.icon.forecast.1" : "weather.icon",
			});
			await this.setDP(`${prefix}.description`, desc, {
				name: "Description",
				type: "string",
				role: `weather.state${fc}`,
			});
			{
				const dayLabel =
					i === 0
						? summaryT.today
						: i === 1
							? summaryT.tomorrow
							: i === 2
								? summaryT.day_after_tomorrow
								: weekday;
				const tempStr = tempMin === tempMax ? `${tempMax} ${tempUnit}` : `${tempMin}–${tempMax} ${tempUnit}`;
				const precipSum = d.precipitation_sum[i];
				const precipStr =
					precipSum != null && precipSum >= 0.5 ? `, ${Math.round(precipSum * 10) / 10} ${precipUnit}` : "";
				await this.setDP(`${prefix}.summary`, `${dayLabel}: ${desc}, ${tempStr}${precipStr}`, {
					name: "Summary",
					type: "string",
					role: "weather.state",
				});
			}
			await this.setDP(`${prefix}.temp_max`, tempMax, {
				name: "Temp. max",
				type: "number",
				unit: tempUnit,
				role: `value.temperature.max${fc}`,
			});
			await this.setDP(`${prefix}.temp_min`, tempMin, {
				name: "Temp. min",
				type: "number",
				unit: tempUnit,
				role: `value.temperature.min${fc}`,
			});
			await this.setDP(`${prefix}.feels_like_max`, feelsMax, {
				name: "Feels like max",
				type: "number",
				unit: tempUnit,
				role: "value.temperature.feelslike",
			});
			await this.setDP(`${prefix}.feels_like_min`, feelsMin, {
				name: "Feels like min",
				type: "number",
				unit: tempUnit,
				role: "value.temperature.feelslike",
			});
			await this.setDP(`${prefix}.temp_mean`, tempMean, {
				name: "Temp. mean",
				type: "number",
				unit: tempUnit,
				role: "value.temperature",
			});
			await this.setDP(`${prefix}.feels_like_mean`, feelsMean, {
				name: "Feels like mean",
				type: "number",
				unit: tempUnit,
				role: "value.temperature.feelslike",
			});
			await this.setDP(`${prefix}.weathercode`, d.weathercode[i], {
				name: "Weather code",
				type: "number",
				role: "value",
			});
			await this.setDP(`${prefix}.precipitation_type`, precipType, {
				name: "Precipitation type",
				type: "number",
				role: "value.precipitation.type",
			});
			await this.setDP(`${prefix}.precipitation`, d.precipitation_sum[i], {
				name: "Precipitation",
				type: "number",
				unit: precipUnit,
				role: `value.precipitation${fc}`,
			});
			await this.setDP(`${prefix}.precipitation_probability`, d.precipitation_probability_max[i], {
				name: "Precipitation probability",
				type: "number",
				unit: "%",
				// value.precipitation.forecast.0 / .1 are valid; for days 2+ use the base role
				role: i <= 1 ? `value.precipitation.forecast.${i}` : "value.precipitation.chance",
			});
			await this.setDP(`${prefix}.windspeed`, d.windspeed_10m_max[i], {
				name: "Wind max",
				type: "number",
				unit: windUnit,
				role: `value.speed.wind${fc}`,
			});
			await this.setDP(`${prefix}.windgusts`, d.windgusts_10m_max[i], {
				name: "Wind gusts max",
				type: "number",
				unit: windUnit,
				role: "value.speed.wind.gust",
			});
			await this.setDP(`${prefix}.winddirection`, d.winddirection_10m_dominant[i], {
				name: "Wind direction",
				type: "number",
				unit: "°",
				role: `value.direction.wind${fc}`,
			});
			await this.setDP(`${prefix}.winddirection_text`, degreesToCompass(d.winddirection_10m_dominant[i]), {
				name: "Wind direction text",
				type: "string",
				role: i === 0 ? `weather.direction.wind${fc}` : "weather.direction.wind",
			});
			await this.setDP(`${prefix}.winddirection_icon`, degreesToEmoji(d.winddirection_10m_dominant[i]), {
				name: "Wind direction icon",
				type: "string",
				role: "weather.icon.name",
			});
			await this.setDP(`${prefix}.winddirection_icon_url`, windDirIconUrl(d.winddirection_10m_dominant[i]), {
				name: "Wind direction icon URL",
				type: "string",
				role: "weather.icon",
			});
			const dayBeaufort = speedToBeaufort(d.windspeed_10m_max[i], windspeedUnit);
			await this.setDP(`${prefix}.windbeaufort`, dayBeaufort, {
				name: "Wind force Beaufort",
				type: "number",
				role: "value",
			});
			await this.setDP(`${prefix}.windbeaufort_icon_url`, windBeaufortIconUrl(dayBeaufort), {
				name: "Wind force icon URL",
				type: "string",
				role: "weather.icon",
			});
			if (enableAstronomy) {
				await this.setObjectNotExistsAsync(`${prefix}.astronomy`, {
					type: "channel",
					common: {
						name: i === 0 ? "Astronomy Today" : i === 1 ? "Astronomy Tomorrow" : `Astronomy Day ${i}`,
					},
					native: {},
				});
				await this.setDP(`${prefix}.astronomy.sunrise`, d.sunrise[i], {
					name: "Sunrise",
					type: "string",
					role: "date.sunrise",
				});
				await this.setDP(`${prefix}.astronomy.sunset`, d.sunset[i], {
					name: "Sunset",
					type: "string",
					role: "date.sunset",
				});
			} else {
				try {
					await this.delObjectAsync(`${prefix}.astronomy`, { recursive: true });
				} catch {
					/* ok */
				}
			}
			await this.setDP(`${prefix}.uv_index`, d.uv_index_max[i], {
				name: "UV index",
				type: "number",
				unit: "UV",
				role: "value.uv",
			});
			await this.setDP(`${prefix}.sunshine_hours`, sunH, {
				name: "Sunshine hours",
				type: "number",
				unit: "h",
				role: "value",
			});
			await this.setDP(`${prefix}.daylight_hours`, daylightH, {
				name: "Daylight duration",
				type: "number",
				unit: "h",
				role: "value",
			});
			await this.setDP(`${prefix}.rain`, d.rain_sum[i], {
				name: "Rain",
				type: "number",
				unit: precipUnit,
				role: "value.precipitation",
			});
			await this.setDP(`${prefix}.snowfall`, d.snowfall_sum[i], {
				name: "Snowfall",
				type: "number",
				unit: "cm",
				role: "value.snow",
			});
			{
				{
					const dayHours = (hoursByDate[d.time[i]] || []).filter(Boolean);
					const allHeights = dayHours.map(h => h.snowfall_height).filter(v => v !== null && v !== undefined);
					if (allHeights.length > 0) {
						const wetHeights = dayHours
							.filter(h => h.precipitation > 0)
							.map(h => h.snowfall_height)
							.filter(v => v !== null && v !== undefined);
						await this.setDP(
							`${prefix}.snowfall_height_min`,
							wetHeights.length > 0 ? Math.min(...wetHeights) : null,
							{
								name: "Lowest snowfall level (daily min)",
								type: "number",
								unit: "m",
								role: "value.snowline",
							},
						);
					}
				}
			}
			{
				const dayHours = (hoursByDate[d.time[i]] || []).filter(Boolean);
				const flHeights = dayHours.map(h => h.freezing_level_height).filter(v => v !== null && v !== undefined);
				if (flHeights.length > 0) {
					await this.setDP(`${prefix}.freezing_level_height_min`, Math.min(...flHeights), {
						name: "Lowest freezing level (daily min)",
						type: "number",
						unit: "m",
						role: "value.snowline",
					});
				}
			}
			if (enableAgriculture) {
				await this.setObjectNotExistsAsync(`${prefix}.agriculture`, {
					type: "channel",
					common: {
						name:
							i === 0
								? "Agriculture/Solar Today"
								: i === 1
									? "Agriculture/Solar Tomorrow"
									: `Agriculture/Solar Day ${i}`,
					},
					native: {},
				});
				await this.setDP(
					`${prefix}.agriculture.solar_radiation_sum`,
					Math.round(d.shortwave_radiation_sum[i] * 10) / 10,
					{
						name: "Total solar radiation",
						type: "number",
						unit: "MJ/m²",
						role: "value.radiation",
					},
				);
				await this.setDP(
					`${prefix}.agriculture.evapotranspiration`,
					Math.round(d.et0_fao_evapotranspiration[i] * 10) / 10,
					{
						name: "Evapotranspiration",
						type: "number",
						unit: "mm",
						role: "value",
					},
				);
				const dayHoursForLI = (hoursByDate[d.time[i]] || []).filter(Boolean);
				const liValues = dayHoursForLI.map(hd => hd.lifted_index).filter(v => v != null);
				if (liValues.length > 0) {
					const liMin = Math.round(Math.min(...liValues) * 10) / 10;
					await this.setDP(`${prefix}.agriculture.lifted_index_min`, liMin, {
						name: "Lifted index (min)",
						type: "number",
						unit: "K",
						role: "value",
					});
				}
			} else {
				try {
					await this.delObjectAsync(`${prefix}.agriculture`, { recursive: true });
				} catch {
					/* ok */
				}
			}
			if (enableComfort) {
				const isFahrenheit = tempUnit === "°F";
				const unitArg = isFahrenheit ? "fahrenheit" : "celsius";
				const tMaxC = unitToCelsius(d.temperature_2m_max[i], unitArg);
				const tMinC = unitToCelsius(d.temperature_2m_min[i], unitArg);
				const dpMeanC = unitToCelsius(d.dew_point_2m_mean[i], unitArg);
				const windMaxKmh = windToKmh(d.windspeed_10m_max[i], windspeedUnit);
				const heatIdxMax = calcHeatIndex(tMaxC, d.relative_humidity_2m_mean[i]);
				const windchMin = calcWindchill(tMinC, windMaxKmh);
				const humidMax = calcHumidex(tMaxC, dpMeanC);
				await this.setObjectNotExistsAsync(`${prefix}.comfort`, {
					type: "channel",
					common: {
						name:
							i === 0
								? "Comfort Indices Today"
								: i === 1
									? "Comfort Indices Tomorrow"
									: `Comfort Indices Day ${i}`,
					},
					native: {},
				});
				await this.setDP(`${prefix}.comfort.heat_index_max`, celsiusToUnit(heatIdxMax, unitArg), {
					name: "Heat index max",
					type: "number",
					unit: tempUnit,
					role: "value.temperature",
				});
				await this.setDP(`${prefix}.comfort.windchill_min`, celsiusToUnit(windchMin, unitArg), {
					name: "Wind chill min",
					type: "number",
					unit: tempUnit,
					role: "value.temperature",
				});
				await this.setDP(`${prefix}.comfort.humidex_max`, celsiusToUnit(humidMax, unitArg), {
					name: "Humidex max",
					type: "number",
					unit: tempUnit,
					role: "value.temperature",
				});
				await this.setDP(`${prefix}.comfort.humidex_level`, humidexLevel(humidMax), {
					name: "Humidex level (1–5)",
					type: "number",
					role: "value",
				});
				await this.setDP(`${prefix}.comfort.uv_index_max`, d.uv_index_max[i], {
					name: "UV index max",
					type: "number",
					unit: "UV",
					role: "value.uv",
				});
				await this.setDP(`${prefix}.comfort.uv_level`, uvLevel(d.uv_index_max[i]), {
					name: "UV level",
					type: "string",
					role: "text",
				});
			} else {
				try {
					await this.delObjectAsync(`${prefix}.comfort`, { recursive: true });
				} catch {
					/* ok */
				}
			}
			await this.setDP(`${prefix}.cloud_cover_max`, d.cloud_cover_max[i], {
				name: "Cloud cover max",
				type: "number",
				unit: "%",
				role: "value.clouds",
			});
			await this.setDP(`${prefix}.dew_point_mean`, Math.round(d.dew_point_2m_mean[i] * 10) / 10, {
				name: "Dew point mean",
				type: "number",
				unit: tempUnit,
				role: "value.temperature.dewpoint",
			});
			await this.setDP(`${prefix}.humidity_mean`, d.relative_humidity_2m_mean[i], {
				name: "Humidity mean",
				type: "number",
				unit: "%",
				// No numbered humidity forecast roles exist in the ioBroker catalogue
				role: "value.humidity",
			});
			await this.setDP(`${prefix}.pressure_mean`, Math.round(d.pressure_msl_mean[i] * 10) / 10, {
				name: "Pressure mean",
				type: "number",
				unit: "hPa",
				role: `value.pressure${fc}`,
			});
			await this.setDP(`${prefix}.precipitation_hours`, d.precipitation_hours[i], {
				name: "Precipitation hours",
				type: "number",
				unit: "h",
				role: "value",
			});
			await this.setDP(`${prefix}.showers`, d.showers_sum[i], {
				name: "Showers",
				type: "number",
				unit: precipUnit,
				role: "value.precipitation",
			});
			await this.setDP(`${prefix}.uv_index_clear_sky`, d.uv_index_clear_sky_max[i], {
				name: "UV index (clear sky)",
				type: "number",
				unit: "UV",
				role: "value.uv",
			});

			// Day/night summary texts
			{
				const allHours = (hoursByDate[d.time[i]] || []).filter(Boolean);
				const nextDate = d.time[i + 1];
				const nextHours = nextDate ? (hoursByDate[nextDate] || []).filter(Boolean) : [];
				const dayHours = allHours.filter(hd => hd.is_day);
				// Night = evening hours of this day + early morning hours of next day
				const nightHours = [...allHours.filter(hd => !hd.is_day), ...nextHours.filter(hd => !hd.is_day)];
				const summaryDay = generateSummary(dayHours, lang, false);
				const summaryNight = generateSummary(nightHours, lang, true);
				if (summaryDay) {
					await this.setDP(`${prefix}.summary_day`, summaryDay, {
						name: "Daily summary",
						type: "string",
						role: "weather.state",
					});
				}
				if (summaryNight) {
					await this.setDP(`${prefix}.summary_night`, summaryNight, {
						name: "Nightly summary",
						type: "string",
						role: "weather.state",
					});
				}
				const dayHasThunderstorm = allHours.some(hd => [95, 96, 99].includes(hd.weathercode));
				await this.setDP(`${prefix}.has_thunderstorm`, dayHasThunderstorm, {
					name: "Thunderstorm",
					type: "boolean",
					role: "indicator.alarm",
				});
				const dayHasStorm = allHours.some(hd => speedToBeaufort(hd.gustKmh, "kmh") >= 8);
				await this.setDP(`${prefix}.has_storm`, dayHasStorm, {
					name: "Storm (Bft ≥ 8)",
					type: "boolean",
					role: "indicator.alarm",
				});

				// Day/night split versions of precipitation/thunderstorm probability and wind -
				// same dayHours/nightHours split already used above for summary_day/summary_night.
				const maxProb = hours => (hours.length ? Math.max(...hours.map(hd => hd.precip_prob ?? 0)) : null);
				await this.setDP(`${prefix}.precipitation_probability_day`, maxProb(dayHours), {
					name: "Precipitation probability (day)",
					type: "number",
					unit: "%",
					role: "value.precipitation",
				});
				await this.setDP(`${prefix}.precipitation_probability_night`, maxProb(nightHours), {
					name: "Precipitation probability (night)",
					type: "number",
					unit: "%",
					role: "value.precipitation",
				});

				const thunderProb = hours => {
					const thunderHours = hours.filter(hd => [95, 96, 99].includes(hd.weathercode));
					return thunderHours.length ? Math.max(...thunderHours.map(hd => hd.precip_prob ?? 0)) : 0;
				};
				await this.setDP(`${prefix}.thunderstorm_probability_day`, thunderProb(dayHours), {
					name: "Thunderstorm probability (day)",
					type: "number",
					unit: "%",
					role: "value",
				});
				await this.setDP(`${prefix}.thunderstorm_probability_night`, thunderProb(nightHours), {
					name: "Thunderstorm probability (night)",
					type: "number",
					unit: "%",
					role: "value",
				});

				const maxOf = (hours, field) =>
					hours.length ? Math.max(...hours.map(hd => hd[field]).filter(v => v != null)) : null;
				await this.setDP(`${prefix}.windspeed_day`, maxOf(dayHours, "windspeed"), {
					name: "Wind max (day)",
					type: "number",
					unit: windUnit,
					role: "value.speed.wind",
				});
				await this.setDP(`${prefix}.windspeed_night`, maxOf(nightHours, "windspeed"), {
					name: "Wind max (night)",
					type: "number",
					unit: windUnit,
					role: "value.speed.wind",
				});
				await this.setDP(`${prefix}.windgusts_day`, maxOf(dayHours, "gust"), {
					name: "Wind gusts max (day)",
					type: "number",
					unit: windUnit,
					role: "value.speed.wind.gust",
				});
				await this.setDP(`${prefix}.windgusts_night`, maxOf(nightHours, "gust"), {
					name: "Wind gusts max (night)",
					type: "number",
					unit: windUnit,
					role: "value.speed.wind.gust",
				});

				const sumOf = (hours, field) =>
					hours.length ? Math.round(hours.reduce((sum, hd) => sum + (hd[field] ?? 0), 0) * 10) / 10 : null;
				await this.setDP(`${prefix}.rain_day`, sumOf(dayHours, "rain"), {
					name: "Rain (day)",
					type: "number",
					unit: precipUnit,
					role: "value.precipitation",
				});
				await this.setDP(`${prefix}.rain_night`, sumOf(nightHours, "rain"), {
					name: "Rain (night)",
					type: "number",
					unit: precipUnit,
					role: "value.precipitation",
				});
				await this.setDP(`${prefix}.snowfall_day`, sumOf(dayHours, "snowfall"), {
					name: "Snowfall (day)",
					type: "number",
					unit: "cm",
					role: "value.snow",
				});
				await this.setDP(`${prefix}.snowfall_night`, sumOf(nightHours, "snowfall"), {
					name: "Snowfall (night)",
					type: "number",
					unit: "cm",
					role: "value.snow",
				});
			}

			// Astronomy channel (sun + moon)
			let astroData = null;
			if (enableAstronomy) {
				const moonDate = new Date(`${d.time[i]}T12:00:00`);
				const moonIllum = SunCalc.getMoonIllumination(moonDate);
				const moonTimes = SunCalc.getMoonTimes(moonDate, loc.lat, loc.lon);
				const { text: moonText, idx: moonIdx } = moonPhaseInfo(moonIllum.phase, lang);
				const sunTimes = SunCalc.getTimes(moonDate, loc.lat, loc.lon);
				const solarNoon = sunTimes.solarNoon;
				const sunPos = SunCalc.getPosition(solarNoon, loc.lat, loc.lon);
				const solarNoonStr = `${String(solarNoon.getHours()).padStart(2, "0")}:${String(solarNoon.getMinutes()).padStart(2, "0")}`;
				const solarElevationMax = Math.round(sunPos.altitude * (180 / Math.PI) * 10) / 10;
				astroData = {
					sunrise: d.sunrise[i],
					sunset: d.sunset[i],
					moon_phase_val: Math.round(moonIllum.phase * 100) / 100,
					moon_phase_text: moonText,
					moon_phase_icon_url: `/adapter/openmeteo-notify/icons/moon/${moonIdx}.png`,
					// same format as sunrise/sunset from Open-Meteo: local time of the location "YYYY-MM-DDTHH:MM"
					moonrise: moonTimes.rise
						? localIsoMinute(moonTimes.rise, data.timezone, data.utc_offset_seconds)
						: null,
					moonset: moonTimes.set
						? localIsoMinute(moonTimes.set, data.timezone, data.utc_offset_seconds)
						: null,
					solar_noon: solarNoonStr,
					solar_elevation_max: solarElevationMax,
				};
				await this.setDP(`${prefix}.astronomy.moon_phase_val`, astroData.moon_phase_val, {
					name: "Moon phase (0–1)",
					type: "number",
					role: "value",
				});
				await this.setDP(`${prefix}.astronomy.moon_phase_text`, astroData.moon_phase_text, {
					name: "Moon phase text",
					type: "string",
					role: "weather.state",
				});
				await this.setDP(`${prefix}.astronomy.moon_phase_icon_url`, astroData.moon_phase_icon_url, {
					name: "Moon phase icon URL",
					type: "string",
					role: "weather.icon",
				});
				if (astroData.moonrise) {
					await this.setDP(`${prefix}.astronomy.moonrise`, astroData.moonrise, {
						name: "Moonrise",
						type: "string",
						role: "date.sunrise",
					});
				}
				if (astroData.moonset) {
					await this.setDP(`${prefix}.astronomy.moonset`, astroData.moonset, {
						name: "Moonset",
						type: "string",
						role: "date.sunset",
					});
				}
				await this.setDP(`${prefix}.astronomy.solar_noon`, astroData.solar_noon, {
					name: "Solar noon (time)",
					type: "string",
					role: "date",
				});
				await this.setDP(`${prefix}.astronomy.solar_elevation_max`, astroData.solar_elevation_max, {
					name: "Max. solar elevation angle",
					type: "number",
					unit: "°",
					role: "value",
				});
			}

			// Hourly values (only for days ≤ hourlyDays)
			if (i < hourlyDays) {
				await this.setObjectNotExistsAsync(`${prefix}.hourly`, {
					type: "channel",
					common: {
						name: i === 0 ? "Hourly Today" : i === 1 ? "Hourly Tomorrow" : `Hourly Day ${i}`,
					},
					native: {},
				});

				const hours = hoursByDate[d.time[i]] || [];
				for (let hh = 0; hh < 24; hh++) {
					const hData = hours[hh];
					if (!hData) {
						continue;
					}
					const hKey = `h${String(hh).padStart(2, "0")}`;
					const hPath = `${prefix}.hourly.${hKey}`;

					await this.setObjectNotExistsAsync(hPath, {
						type: "channel",
						common: { name: `${String(hh).padStart(2, "0")}:00` },
						native: {},
					});

					await this.setDP(`${hPath}.temperature`, hData.temperature, {
						name: "Temperature",
						type: "number",
						unit: tempUnit,
						role: "value.temperature",
					});
					await this.setDP(`${hPath}.feels_like`, hData.feels_like, {
						name: "Feels like",
						type: "number",
						unit: tempUnit,
						role: "value.temperature.feelslike",
					});
					await this.setDP(`${hPath}.precipitation`, hData.precipitation, {
						name: "Precipitation",
						type: "number",
						unit: precipUnit,
						role: "value.precipitation.hour",
					});
					await this.setDP(`${hPath}.precip_prob`, hData.precip_prob, {
						name: "Precipitation probability",
						type: "number",
						unit: "%",
						role: "value.precipitation.chance",
					});
					await this.setDP(`${hPath}.windspeed`, hData.windspeed, {
						name: "Wind",
						type: "number",
						unit: windUnit,
						role: "value.speed.wind",
					});
					await this.setDP(`${hPath}.winddirection`, hData.winddirection, {
						name: "Wind direction",
						type: "number",
						unit: "°",
						role: "value.direction.wind",
					});
					await this.setDP(`${hPath}.winddirection_text`, degreesToCompass(hData.winddirection), {
						name: "Wind direction text",
						type: "string",
						role: "weather.direction.wind",
					});
					await this.setDP(`${hPath}.winddirection_icon`, degreesToEmoji(hData.winddirection), {
						name: "Wind direction icon",
						type: "string",
						role: "weather.icon.name",
					});
					await this.setDP(`${hPath}.winddirection_icon_url`, windDirIconUrl(hData.winddirection), {
						name: "Wind direction icon URL",
						type: "string",
						role: "weather.icon",
					});
					const hBeaufort = speedToBeaufort(hData.windspeed, windspeedUnit);
					await this.setDP(`${hPath}.windbeaufort`, hBeaufort, {
						name: "Wind force Beaufort",
						type: "number",
						role: "value",
					});
					await this.setDP(`${hPath}.windbeaufort_icon_url`, windBeaufortIconUrl(hBeaufort), {
						name: "Wind force icon URL",
						type: "string",
						role: "weather.icon",
					});
					await this.setDP(`${hPath}.cloudcover`, hData.cloudcover, {
						name: "Cloud cover",
						type: "number",
						unit: "%",
						role: "value.clouds",
					});
					await this.setDP(`${hPath}.humidity`, hData.humidity, {
						name: "Humidity",
						type: "number",
						unit: "%",
						role: "value.humidity",
					});
					await this.setDP(`${hPath}.dew_point`, hData.dew_point, {
						name: "Dew point",
						type: "number",
						unit: tempUnit,
						role: "value.temperature.dewpoint",
					});
					await this.setDP(`${hPath}.pressure`, hData.pressure, {
						name: "Pressure",
						type: "number",
						unit: "hPa",
						role: "value.pressure",
					});
					await this.setDP(`${hPath}.visibility`, hData.visibility, {
						name: "Visibility",
						type: "number",
						unit: "m",
						role: "value.distance.visibility",
					});
					await this.setDP(`${hPath}.is_day`, hData.is_day, {
						name: "Daytime",
						type: "boolean",
						role: "indicator",
					});
					await this.setDP(`${hPath}.is_thunderstorm`, [95, 96, 99].includes(hData.weathercode), {
						name: "Thunderstorm",
						type: "boolean",
						role: "indicator.alarm",
					});
					await this.setDP(`${hPath}.is_storm`, speedToBeaufort(hData.gustKmh, "kmh") >= 8, {
						name: "Storm (Bft ≥ 8)",
						type: "boolean",
						role: "indicator.alarm",
					});
					await this.setDP(`${hPath}.rain`, hData.rain, {
						name: "Rain",
						type: "number",
						unit: precipUnit,
						role: "value.precipitation.hour",
					});
					if (hData.sunshine !== null && hData.sunshine !== undefined) {
						await this.setDP(`${hPath}.sunshine`, hData.sunshine, {
							name: "Sunshine duration in this hour",
							type: "number",
							unit: "min",
							role: "value",
						});
					}
					if (hData.showers !== null && hData.showers !== undefined) {
						await this.setDP(`${hPath}.showers`, hData.showers, {
							name: "Showers",
							type: "number",
							unit: precipUnit,
							role: "value.precipitation.hour",
						});
					}
					await this.setDP(`${hPath}.snowfall`, hData.snowfall, {
						name: "Snowfall",
						type: "number",
						unit: "cm",
						role: "value.snow",
					});
					await this.setDP(`${hPath}.snow_depth`, hData.snow_depth, {
						name: "Snow depth",
						type: "number",
						unit: "cm",
						role: "value.snow",
					});
					if (hData.snowfall_height !== null && hData.snowfall_height !== undefined) {
						await this.setDP(
							`${hPath}.snowfall_height`,
							hData.precipitation > 0 ? hData.snowfall_height : null,
							{
								name: "Snowfall level",
								type: "number",
								unit: "m",
								role: "value.snowline",
							},
						);
					}
					if (hData.freezing_level_height !== null && hData.freezing_level_height !== undefined) {
						await this.setDP(`${hPath}.freezing_level_height`, hData.freezing_level_height, {
							name: "Freezing level",
							type: "number",
							unit: "m",
							role: "value.snowline",
						});
					}
					if (hData.uv_index !== null && hData.uv_index !== undefined) {
						await this.setDP(`${hPath}.uv_index`, hData.uv_index, {
							name: "UV index",
							type: "number",
							unit: "UV",
							role: "value.uv",
						});
					}
					if (enableAgricultureHourly) {
						await this.setObjectNotExistsAsync(`${hPath}.agriculture`, {
							type: "channel",
							common: { name: "Agriculture/Solar" },
							native: {},
						});
						await this.setDP(`${hPath}.agriculture.solar_radiation`, hData.solar_radiation, {
							name: "Solar radiation",
							type: "number",
							unit: "W/m²",
							role: "value.radiation",
						});
						await this.setDP(`${hPath}.agriculture.cape`, hData.cape, {
							name: "Thunderstorm potential (CAPE)",
							type: "number",
							unit: "J/kg",
							role: "value",
						});
						await this.setDP(`${hPath}.agriculture.soil_temp`, hData.soil_temp, {
							name: "Soil temperature 0cm",
							type: "number",
							unit: tempUnit,
							role: "value.temperature",
						});
						await this.setDP(`${hPath}.agriculture.irradiance`, hData.irradiance, {
							name: "Global tilted irradiance",
							type: "number",
							unit: "W/m²",
							role: "value.radiation",
						});
						if (hData.lifted_index != null) {
							await this.setDP(`${hPath}.agriculture.lifted_index`, hData.lifted_index, {
								name: "Lifted index",
								type: "number",
								unit: "K",
								role: "value",
							});
						}
					} else {
						try {
							await this.delObjectAsync(`${hPath}.agriculture`, { recursive: true });
						} catch {
							/* ok */
						}
					}
					if (enableComfortHourly) {
						const isFahrenheit = tempUnit === "°F";
						const unitArg = isFahrenheit ? "fahrenheit" : "celsius";
						const hTempC = unitToCelsius(hData.temperature, unitArg);
						const hDpC = unitToCelsius(hData.dew_point, unitArg);
						const hWindKmh = windToKmh(hData.windspeed, windspeedUnit);
						const hHeatIdx = calcHeatIndex(hTempC, hData.humidity);
						const hWindch = calcWindchill(hTempC, hWindKmh);
						const hHumid = calcHumidex(hTempC, hDpC);
						await this.setObjectNotExistsAsync(`${hPath}.comfort`, {
							type: "channel",
							common: { name: "Comfort Indices" },
							native: {},
						});
						await this.setDP(`${hPath}.comfort.heat_index`, celsiusToUnit(hHeatIdx, unitArg), {
							name: "Heat index",
							type: "number",
							unit: tempUnit,
							role: "value.temperature",
						});
						await this.setDP(`${hPath}.comfort.windchill`, celsiusToUnit(hWindch, unitArg), {
							name: "Windchill",
							type: "number",
							unit: tempUnit,
							role: "value.temperature",
						});
						await this.setDP(`${hPath}.comfort.humidex`, celsiusToUnit(hHumid, unitArg), {
							name: "Humidex",
							type: "number",
							unit: tempUnit,
							role: "value.temperature",
						});
						await this.setDP(`${hPath}.comfort.humidex_level`, humidexLevel(hHumid), {
							name: "Humidex level (1–5)",
							type: "number",
							role: "value",
						});
						await this.setDP(
							`${hPath}.comfort.uv_index`,
							hData.uv_index != null ? Math.round(hData.uv_index * 10) / 10 : null,
							{
								name: "UV index",
								type: "number",
								unit: "UV",
								role: "value.uv",
							},
						);
						await this.setDP(`${hPath}.comfort.uv_level`, uvLevel(hData.uv_index), {
							name: "UV level",
							type: "string",
							role: "text",
						});
					} else {
						try {
							await this.delObjectAsync(`${hPath}.comfort`, { recursive: true });
						} catch {
							/* ok */
						}
					}
					await this.setDP(`${hPath}.weathercode`, hData.weathercode, {
						name: "Weather code",
						type: "number",
						role: "value",
					});
					await this.setDP(`${hPath}.icon`, hData.icon, {
						name: "Icon",
						type: "string",
						role: "weather.icon.name",
					});
					await this.setDP(
						`${hPath}.icon_url`,
						this._weatherIconUrl(hData.weathercode, iconSet, hData.is_day),
						{
							name: "Icon URL",
							type: "string",
							role: "weather.icon",
						},
					);
					await this.setDP(`${hPath}.description`, hData.description, {
						name: "Description",
						type: "string",
						role: "weather.state",
					});

					// Astronomy: echo daily values into each hourly slot
					if (enableAstronomyHourly && astroData) {
						await this.setObjectNotExistsAsync(`${hPath}.astronomy`, {
							type: "channel",
							common: { name: "Astronomy" },
							native: {},
						});
						await this.setDP(`${hPath}.astronomy.sunrise`, astroData.sunrise, {
							name: "Sunrise",
							type: "string",
							role: "date.sunrise",
						});
						await this.setDP(`${hPath}.astronomy.sunset`, astroData.sunset, {
							name: "Sunset",
							type: "string",
							role: "date.sunset",
						});
						await this.setDP(`${hPath}.astronomy.moon_phase_val`, astroData.moon_phase_val, {
							name: "Moon phase (0–1)",
							type: "number",
							role: "value",
						});
						await this.setDP(`${hPath}.astronomy.moon_phase_text`, astroData.moon_phase_text, {
							name: "Moon phase text",
							type: "string",
							role: "weather.state",
						});
						await this.setDP(`${hPath}.astronomy.moon_phase_icon_url`, astroData.moon_phase_icon_url, {
							name: "Moon phase icon URL",
							type: "string",
							role: "weather.icon",
						});
						if (astroData.moonrise) {
							await this.setDP(`${hPath}.astronomy.moonrise`, astroData.moonrise, {
								name: "Moonrise",
								type: "string",
								role: "date.sunrise",
							});
						}
						if (astroData.moonset) {
							await this.setDP(`${hPath}.astronomy.moonset`, astroData.moonset, {
								name: "Moonset",
								type: "string",
								role: "date.sunset",
							});
						}
					} else if (!enableAstronomyHourly) {
						try {
							await this.delObjectAsync(`${hPath}.astronomy`, { recursive: true });
						} catch {
							/* ok */
						}
					}
				}
			}

			shortParts.push(`${weekday} ${Math.round(tempMax)}° ${icon}`);
		}

		await this.setDP(`${locId}.weather_short`, shortParts.join(" | "), {
			name: "Weather summary",
			type: "string",
			role: "weather.title",
		});
	}

	/**
	 * Removes orphaned states when daysCount or hourlyDays was reduced for a location
	 *
	 * @param {string} locId - Location channel ID
	 * @param {number} daysCount - Current days count
	 * @param {number} hourlyDays - Current hourly days count
	 */
	async cleanupLocation(locId, daysCount, hourlyDays) {
		// Delete entire day channels beyond daysCount (day0..day{daysCount-1} are valid)
		for (let i = daysCount; i <= 15; i++) {
			try {
				await this.delObjectAsync(`${locId}.day${i}`, { recursive: true });
				this.log.debug(`${locId}: day ${i} deleted`);
			} catch {
				// Object didn't exist, ignore
			}
		}
		// Delete only hourly sub-channels for days beyond hourlyDays
		for (let i = hourlyDays; i < daysCount; i++) {
			try {
				await this.delObjectAsync(`${locId}.day${i}.hourly`, { recursive: true });
				this.log.debug(`${locId}: hourly data for day ${i} deleted`);
			} catch {
				// Object didn't exist, ignore
			}
		}
	}

	/**
	 * Processes pollen data and writes datapoints under dayX.pollen and dayX.hourly.hXX.pollen
	 *
	 * @param {object} data - Air quality API response
	 * @param {string} locId - Location ID
	 * @param {number} hourlyDays - Number of days with hourly channels
	 * @param enablePollen
	 * @param enableAirQuality
	 * @param enableAirQualityHourly
	 * @param enablePollenHourly
	 * @param lang
	 */
	async processPollen(
		data,
		locId,
		hourlyDays,
		enablePollen,
		enableAirQuality,
		enableAirQualityHourly,
		enablePollenHourly,
		lang,
	) {
		// --- AQI current data ---
		if (enableAirQuality && data.current) {
			const c = data.current;
			await this.setObjectNotExistsAsync(`${locId}.current.air_quality`, {
				type: "channel",
				common: { name: "Air Quality Current" },
				native: {},
			});
			const aqiFields = [
				{ key: "european_aqi", name: "European air quality index", unit: "" },
				{ key: "pm10", name: "PM10", unit: "µg/m³" },
				{ key: "pm2_5", name: "PM2.5", unit: "µg/m³" },
				{ key: "nitrogen_dioxide", name: "Nitrogen dioxide (NO₂)", unit: "µg/m³" },
				{ key: "carbon_monoxide", name: "Carbon monoxide (CO)", unit: "µg/m³" },
				{ key: "dust", name: "Dust", unit: "µg/m³" },
				{ key: "ozone", name: "Ozone", unit: "µg/m³" },
			];
			for (const f of aqiFields) {
				await this.setDP(`${locId}.current.air_quality.${f.key}`, c[f.key] ?? null, {
					name: f.name,
					type: "number",
					unit: f.unit,
					role: "value",
				});
			}
		} else if (!enableAirQuality) {
			try {
				await this.delObjectAsync(`${locId}.current.air_quality`, { recursive: true });
			} catch {
				/* ok */
			}
		}

		// Clean up pollen channels if pollen is disabled
		if (!enablePollen) {
			try {
				await this.delObjectAsync(`${locId}.current.pollen`, { recursive: true });
			} catch {
				/* ok */
			}
			for (let d = 0; d <= 15; d++) {
				try {
					await this.delObjectAsync(`${locId}.day${d}.pollen`, { recursive: true });
				} catch {
					/* ok */
				}
			}
		}

		// Hourly data needed for daily max calculation and/or hourly display
		if (!enablePollenHourly && !enableAirQualityHourly && !enablePollen && !enableAirQuality) {
			return;
		}

		const h = data.hourly;
		if (!h || !h.time) {
			return;
		}

		const types = [
			{ key: "alder_pollen", name: "Alder" },
			{ key: "birch_pollen", name: "Birch" },
			{ key: "grass_pollen", name: "Grasses" },
			{ key: "mugwort_pollen", name: "Mugwort" },
			{ key: "olive_pollen", name: "Olive" },
			{ key: "ragweed_pollen", name: "Ragweed" },
		];

		const aqHourlyFields = [
			{ key: "european_aqi", name: "European air quality index", unit: "" },
			{ key: "pm10", name: "PM10", unit: "µg/m³" },
			{ key: "pm2_5", name: "PM2.5", unit: "µg/m³" },
			{ key: "nitrogen_dioxide", name: "Nitrogen dioxide (NO₂)", unit: "µg/m³" },
			{ key: "carbon_monoxide", name: "Carbon monoxide (CO)", unit: "µg/m³" },
			{ key: "dust", name: "Dust", unit: "µg/m³" },
			{ key: "ozone", name: "Ozone", unit: "µg/m³" },
		];

		// Group hourly pollen + AQ values by date
		const byDate = {};
		for (let i = 0; i < h.time.length; i++) {
			const dateKey = h.time[i].substring(0, 10);
			const hour = parseInt(h.time[i].substring(11, 13));
			if (!byDate[dateKey]) {
				byDate[dateKey] = { hours: {}, max: {}, aqMax: {} };
			}
			const vals = {};
			for (const { key } of types) {
				const val = h[key] ? h[key][i] : null;
				vals[key] = val;
				if (val != null) {
					byDate[dateKey].max[key] = Math.max(byDate[dateKey].max[key] ?? 0, val);
				}
			}
			const aqVals = {};
			for (const { key } of aqHourlyFields) {
				const aqVal = h[key] ? h[key][i] : null;
				aqVals[key] = aqVal;
				if (aqVal != null) {
					byDate[dateKey].aqMax[key] = Math.max(byDate[dateKey].aqMax[key] ?? 0, aqVal);
				}
			}
			vals._aq = aqVals;
			byDate[dateKey].hours[hour] = vals;
		}

		// Current hour pollen under current.pollen (only if pollen enabled)
		if (enablePollen) {
			const now = new Date();
			const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
			const currentHour = now.getHours();
			const currentHourVals = byDate[todayKey]?.hours[currentHour];
			if (currentHourVals) {
				await this.setObjectNotExistsAsync(`${locId}.current.pollen`, {
					type: "channel",
					common: { name: "Pollen Current" },
					native: {},
				});
				for (const { key, name } of types) {
					const dpKey = key.replace("_pollen", "");
					const val = currentHourVals[key] ?? null;
					await this.setDP(`${locId}.current.pollen.${dpKey}`, val, {
						name,
						type: "number",
						unit: "Grains/m³",
						role: "value",
					});
					await this.setDP(`${locId}.current.pollen.${dpKey}_text`, pollenLevelText(val, key, lang), {
						name: `${name} (Text)`,
						type: "string",
						unit: "",
						role: "text",
					});
				}
			}
		}

		const dates = Object.keys(byDate).sort();
		for (let i = 0; i < dates.length; i++) {
			const dayNum = i;
			const dayData = byDate[dates[i]];

			// Daily max under dayX.pollen (only if pollen enabled)
			if (enablePollen) {
				const pollenPrefix = `${locId}.day${dayNum}.pollen`;
				await this.setObjectNotExistsAsync(pollenPrefix, {
					type: "channel",
					common: {
						name:
							dayNum === 0
								? "Pollen Today (Daily Max)"
								: dayNum === 1
									? "Pollen Tomorrow (Daily Max)"
									: `Pollen Day ${dayNum} (Daily Max)`,
					},
					native: {},
				});
				for (const { key, name } of types) {
					const dpKey = key.replace("_pollen", "");
					const val = dayData.max[key] ?? null;
					await this.setDP(`${pollenPrefix}.${dpKey}`, val, {
						name,
						type: "number",
						unit: "Grains/m³",
						role: "value",
					});
					await this.setDP(`${pollenPrefix}.${dpKey}_text`, pollenLevelText(val, key, lang), {
						name: `${name} (Text)`,
						type: "string",
						unit: "",
						role: "text",
					});
				}
			}

			// Daily max air quality under dayX.air_quality (only if air quality enabled)
			if (enableAirQuality) {
				const aqDayPrefix = `${locId}.day${dayNum}.air_quality`;
				await this.setObjectNotExistsAsync(aqDayPrefix, {
					type: "channel",
					common: {
						name:
							dayNum === 0
								? "Air Quality Today (Daily Max)"
								: dayNum === 1
									? "Air Quality Tomorrow (Daily Max)"
									: `Air Quality Day ${dayNum} (Daily Max)`,
					},
					native: {},
				});
				for (const f of aqHourlyFields) {
					await this.setDP(`${aqDayPrefix}.${f.key}_max`, dayData.aqMax?.[f.key] ?? null, {
						name: `${f.name} (Daily max)`,
						type: "number",
						unit: f.unit,
						role: "value",
					});
				}
			} else {
				try {
					await this.delObjectAsync(`${locId}.day${dayNum}.air_quality`, { recursive: true });
				} catch {
					/* ok */
				}
			}

			// Hourly pollen + AQ under dayX.hourly.hXX.*
			if (i < hourlyDays) {
				for (const [hourStr, vals] of Object.entries(dayData.hours)) {
					const hKey = `h${String(hourStr).padStart(2, "0")}`;
					const hBase = `${locId}.day${dayNum}.hourly.${hKey}`;

					// Pollen hourly
					if (enablePollenHourly) {
						const hPollenPrefix = `${hBase}.pollen`;
						await this.setObjectNotExistsAsync(hPollenPrefix, {
							type: "channel",
							common: { name: "Pollen" },
							native: {},
						});
						for (const { key, name } of types) {
							const dpKey = key.replace("_pollen", "");
							const hVal = vals[key] ?? null;
							await this.setDP(`${hPollenPrefix}.${dpKey}`, hVal, {
								name,
								type: "number",
								unit: "Grains/m³",
								role: "value",
							});
							await this.setDP(`${hPollenPrefix}.${dpKey}_text`, pollenLevelText(hVal, key, lang), {
								name: `${name} (Text)`,
								type: "string",
								unit: "",
								role: "text",
							});
						}
					} else {
						try {
							await this.delObjectAsync(`${hBase}.pollen`, { recursive: true });
						} catch {
							/* ok */
						}
					}

					// Air quality hourly
					if (enableAirQualityHourly) {
						const hAqPrefix = `${hBase}.air_quality`;
						await this.setObjectNotExistsAsync(hAqPrefix, {
							type: "channel",
							common: { name: "Air Quality" },
							native: {},
						});
						for (const f of aqHourlyFields) {
							await this.setDP(`${hAqPrefix}.${f.key}`, vals._aq[f.key] ?? null, {
								name: f.name,
								type: "number",
								unit: f.unit,
								role: "value",
							});
						}
					} else {
						try {
							await this.delObjectAsync(`${hBase}.air_quality`, { recursive: true });
						} catch {
							/* ok */
						}
					}
				}
			} else {
				// Day beyond hourlyDays – clean up
				if (!enablePollenHourly) {
					for (let hh = 0; hh < 24; hh++) {
						const hKey = `h${String(hh).padStart(2, "0")}`;
						try {
							await this.delObjectAsync(`${locId}.day${dayNum}.hourly.${hKey}.pollen`, {
								recursive: true,
							});
						} catch {
							/* ok */
						}
					}
				}
				if (!enableAirQualityHourly) {
					for (let hh = 0; hh < 24; hh++) {
						const hKey = `h${String(hh).padStart(2, "0")}`;
						try {
							await this.delObjectAsync(`${locId}.day${dayNum}.hourly.${hKey}.air_quality`, {
								recursive: true,
							});
						} catch {
							/* ok */
						}
					}
				}
			}
		}

		// Remove old top-level pollen channel if it exists from a previous version
		try {
			await this.delObjectAsync(`${locId}.pollen`, { recursive: true });
		} catch {
			// didn't exist, fine
		}
	}

	/**
	 * Removes top-level location channels that are no longer in config
	 *
	 * @param {Set<string>} validLocationIds - Set of valid location IDs
	 */
	async cleanupOrphanedLocations(validLocationIds) {
		try {
			const allObjects = await this.getAdapterObjectsAsync();
			const namespace = `${this.namespace}.`;

			// Find top-level channels (only one dot beyond the namespace)
			const topLevelIds = new Set();
			for (const fullId of Object.keys(allObjects)) {
				if (!fullId.startsWith(namespace)) {
					continue;
				}
				const relative = fullId.slice(namespace.length);
				// Top-level: no dots in relative path
				if (!relative.includes(".")) {
					topLevelIds.add(relative);
				}
			}

			for (const channelId of topLevelIds) {
				if (channelId === "info") {
					continue;
				}
				if (validLocationIds.has(channelId)) {
					continue;
				}

				try {
					await this.delObjectAsync(channelId, { recursive: true });
					this.log.info(`Stale location channel deleted: ${channelId}`);
				} catch (err) {
					this.log.warn(`Could not delete location channel "${channelId}": ${err.message}`);
				}
			}
		} catch (err) {
			this.log.warn(`Error cleaning up stale location channels: ${err.message}`);
		}
	}

	/**
	 * Is called when adapter shuts down - callback has to be called under any circumstances!
	 *
	 * @param {() => void} callback - Callback function
	 */
	onUnload(callback) {
		try {
			if (this.updateTimeout) {
				this.clearTimeout(this.updateTimeout);
			}
			if (this.warnTimeout) {
				this.clearTimeout(this.warnTimeout);
			}
			if (this.liveUpdateInterval) {
				this.clearInterval(this.liveUpdateInterval);
			}
			if (this.minutelyTimeout) {
				this.clearTimeout(this.minutelyTimeout);
			}
			for (const t of this.dailyImageTimeouts) {
				if (t) {
					this.clearTimeout(t);
				}
			}
			callback();
		} catch (error) {
			this.log.error(`Error during unloading: ${error.message}`);
			callback();
		}
	}
}

if (require.main !== module) {
	// Export the constructor in compact mode
	/**
	 * @param {Partial<utils.AdapterOptions>} [options] - Adapter options
	 */
	module.exports = options => new Openmeteo(options);
} else {
	// otherwise start the instance directly
	new Openmeteo();
}
