"use strict";

/**
 * Daily weather image ("Morgenbild"): an SVG of today's forecast - temperature curve over the day,
 * precipitation amount and probability, high/low and a few details - rasterised to PNG with
 * resvg (WebAssembly, no browser, no native build) so that it can be sent as a photo.
 *
 * The picture is described by a layout: a list of sections drawn from top to bottom. Today the
 * adapter always uses DEFAULT_LAYOUT; the sections, their order and their options are meant to
 * become configurable in the settings later on, so every section reads its options from its own
 * layout entry and new options must have a default here.
 */

const fs = require("node:fs");
const path = require("node:path");
const { I18N_CHART, I18N_DAILY_IMAGE } = require("./i18n");

const FONT_DIR = path.join(__dirname, "fonts");
const FONT = "Roboto";

/**
 * The layout of the picture. width: px; theme: light | dark; iconSet: weather icon set of the picture
 * ("" = the icon set of the instance); sections: drawn from top to bottom, each with its own options.
 */
const DEFAULT_LAYOUT = {
	width: 1080,
	theme: "light",
	iconSet: "",
	sections: [
		{ type: "header" },
		{ type: "temperature", step: 3, icons: true },
		{ type: "precipitation", step: 3 },
		{ type: "details", items: ["wind", "uv", "sunshine", "sun"] },
	],
};

const THEMES = {
	light: {
		bg: "#f3f5f8",
		card: "#ffffff",
		text: "#1d2330",
		sub: "#6b7280",
		grid: "#e5e8ee",
		temp: "#ff8a00",
		tempFill: "#ff8a00",
		bar: "#2f80ed",
		prob: "#7aa9f0",
	},
	dark: {
		bg: "#14171c",
		card: "#1f242c",
		text: "#eef1f5",
		sub: "#9aa3af",
		grid: "#2e3540",
		temp: "#ffa033",
		tempFill: "#ffa033",
		bar: "#4c95f5",
		prob: "#8db8f5",
	},
};

const PAD = 40; // outer padding
const GAP = 28; // gap between the cards

/** @param {unknown} v value of a state */
const has = v => v !== null && v !== undefined && v !== "" && !(typeof v === "number" && Number.isNaN(v));
/** @param {string} s text for SVG */
const esc = s =>
	String(s ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

/**
 * Number formatted for the language
 *
 * @param {any} v value
 * @param {string} lang language
 * @param {number} [digits] maximum fraction digits
 */
function fmt(v, lang, digits = 0) {
	return Number(v).toLocaleString(lang === "zh-cn" ? "zh-CN" : lang, {
		maximumFractionDigits: digits,
		minimumFractionDigits: 0,
	});
}

/**
 * Catmull-Rom → cubic Bézier, the smooth line of the chart widget
 *
 * @param {number[][]} pts points [x, y]
 */
function smoothPath(pts) {
	let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
	for (let i = 0; i < pts.length - 1; i++) {
		const p0 = pts[i - 1] || pts[i];
		const p1 = pts[i];
		const p2 = pts[i + 1];
		const p3 = pts[i + 2] || p2;
		const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
		const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
		d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
	}
	return d;
}

/**
 * Reads everything the image needs for one location from the adapter's own states.
 *
 * @param {(id: string) => Promise<any>} getVal state value or null
 * @param {string} locId location channel, e.g. "hilchenbach"
 * @param {string} locName display name of the location
 * @returns {Promise<object>} data for buildDailyImageSvg
 */
async function collectDailyData(getVal, locId, locName) {
	const d = `${locId}.day0`;
	const day = {};
	for (const k of [
		"date",
		"weekday",
		"weathercode",
		"description",
		"temp_max",
		"temp_min",
		"precipitation",
		"precipitation_probability",
		"windspeed",
		"windgusts",
		"winddirection_text",
		"uv_index",
		"sunshine_hours",
		"astronomy.sunrise",
		"astronomy.sunset",
	]) {
		day[k] = await getVal(`${d}.${k}`);
	}
	const hours = [];
	for (let h = 0; h < 24; h++) {
		const p = `${d}.hourly.h${String(h).padStart(2, "0")}`;
		const temperature = await getVal(`${p}.temperature`);
		if (!has(temperature)) {
			continue;
		}
		hours.push({
			h,
			temperature: Number(temperature),
			precipitation: Number((await getVal(`${p}.precipitation`)) ?? 0),
			precip_prob: Number((await getVal(`${p}.precip_prob`)) ?? 0),
			weathercode: await getVal(`${p}.weathercode`),
			is_day: await getVal(`${p}.is_day`),
		});
	}
	return { name: locName, day, hours };
}

/** Shared drawing context of one image */
class Ctx {
	/**
	 * @param {object} o options
	 * @param {Layout} o.layout layout
	 * @param {object} o.data from collectDailyData
	 * @param {string} o.lang language
	 * @param {{temp: string, wind: string, precip: string}} o.units units
	 * @param {(code: any, isDay: boolean) => IconRef|null} o.iconHref weather code → icon (see analyzeIcon)
	 */
	constructor(o) {
		this.layout = o.layout;
		this.data = o.data;
		this.lang = o.lang;
		this.units = o.units;
		this.iconHref = o.iconHref;
		this.t = THEMES[o.layout.theme] || THEMES.light;
		this.W = o.layout.width;
		this.inner = this.W - 2 * PAD;
		const L = I18N_DAILY_IMAGE[o.lang] || I18N_DAILY_IMAGE.en;
		const C = I18N_CHART[o.lang] || I18N_CHART.en;
		this.L = { ...C, ...L };
	}

	/**
	 * @param {number} x x
	 * @param {number} y baseline
	 * @param {string} str text (escaped here)
	 * @param {object} [o] options
	 * @param {number} [o.size] font size
	 * @param {number} [o.weight] font weight
	 * @param {string} [o.color] color
	 * @param {"start"|"middle"|"end"} [o.anchor] text-anchor
	 */
	text(x, y, str, o = {}) {
		return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${FONT}" font-size="${o.size || 30}" font-weight="${o.weight || 400}" fill="${o.color || this.t.text}" text-anchor="${o.anchor || "start"}">${esc(str)}</text>`;
	}

	/**
	 * A card (rounded rectangle) with an optional title line
	 *
	 * @param {number} y top
	 * @param {number} h height
	 * @param {string} [title] title
	 * @param {string} [right] text right-aligned in the title line
	 */
	card(y, h, title, right) {
		let s = `<rect x="${PAD}" y="${y}" width="${this.inner}" height="${h}" rx="28" fill="${this.t.card}"/>`;
		if (title) {
			s += this.text(PAD + 32, y + 52, title, { size: 30, weight: 700 });
		}
		if (right) {
			s += this.text(PAD + this.inner - 32, y + 52, right, { size: 28, color: this.t.sub, anchor: "end" });
		}
		return s;
	}

	/**
	 * A weather icon
	 *
	 * @param {number} x left
	 * @param {number} y top
	 * @param {number} size width and height
	 * @param {IconRef} ic icon: data URL, or {href, fx} with the contrast treatment of analyzeIcon
	 */
	icon(x, y, size, ic) {
		const { href, fx } = typeof ic === "string" ? { href: ic, fx: "" } : ic;
		const f = fx === "invert" ? ' filter="url(#inv)"' : fx === "halo" ? ' filter="url(#halo)"' : "";
		return `<image x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${size}" height="${size}" href="${href}"${f}/>`;
	}

	/**
	 * degrees with unit symbol
	 *
	 * @param {any} v value
	 * @param {number} [digits] fraction digits
	 */
	deg(v, digits = 0) {
		return `${fmt(v, this.lang, digits)}°`;
	}
}

/**
 * Sections: each one draws itself at y and returns its SVG and height. Unknown or empty
 * sections return height 0 and are left out.
 *
 */
const SECTIONS = {
	header(ctx, y) {
		const { day, name } = ctx.data;
		const t = ctx.t;
		const h = 300;
		let s = "";
		const date = has(day.date) ? new Date(`${day.date}T12:00:00`) : new Date();
		const dateStr = date.toLocaleDateString(ctx.lang === "zh-cn" ? "zh-CN" : ctx.lang, {
			weekday: "long",
			day: "numeric",
			month: "long",
		});
		s += ctx.text(PAD + 8, y + 64, name, { size: 56, weight: 700 });
		s += ctx.text(PAD + 8, y + 112, dateStr, { size: 34, color: t.sub });
		if (has(day.temp_max)) {
			s += `<text x="${PAD + 4}" y="${y + 236}" font-family="${FONT}" fill="${t.text}"><tspan font-size="128" font-weight="700">${esc(ctx.deg(day.temp_max))}</tspan>`;
			if (has(day.temp_min)) {
				s += `<tspan font-size="64" fill="${t.sub}" dx="16">/ ${esc(ctx.deg(day.temp_min))}</tspan>`;
			}
			s += `</text>`;
		}
		if (has(day.description)) {
			s += ctx.text(PAD + 8, y + 286, day.description, { size: 36, color: t.sub });
		}
		const href = has(day.weathercode) ? ctx.iconHref(day.weathercode, true) : null;
		if (href) {
			const size = 260;
			s += ctx.icon(PAD + ctx.inner - size, y + 10, size, href);
		}
		return { svg: s, h };
	},

	temperature(ctx, y, opt) {
		const hours = ctx.data.hours;
		if (hours.length < 2) {
			return { svg: "", h: 0 };
		}
		const t = ctx.t;
		const step = opt.step || 3;
		const showIcons = opt.icons !== false;
		const iconSize = 84;
		const top = y + 70 + (showIcons ? iconSize : 0);
		const chartH = 230;
		const h = top - y + chartH + 70;
		const x0 = PAD + 50;
		const x1 = PAD + ctx.inner - 50;
		const xOf = hr => x0 + ((x1 - x0) * hr) / 23;
		const temps = hours.map(o => o.temperature);
		// a flat day shows tenths, otherwise every label would read the same
		const digits = Math.max(...temps) - Math.min(...temps) < 5 ? 1 : 0;
		let min = Math.min(...temps);
		let max = Math.max(...temps);
		const span = Math.max(max - min, 4);
		min = (min + max) / 2 - span / 2;
		max = min + span;
		const labelRoom = 46; // value labels above the line
		const yOf = v => top + labelRoom + (1 - (v - min) / span) * (chartH - labelRoom - 10);
		const pts = hours.map(o => [xOf(o.h), yOf(o.temperature)]);
		const line = smoothPath(pts);
		const base = top + chartH;

		let s = ctx.card(
			y,
			h,
			ctx.L.temp,
			`${ctx.deg(Math.min(...temps), digits)} – ${ctx.deg(Math.max(...temps), digits)}`,
		);
		s += `<defs><linearGradient id="tf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${t.tempFill}" stop-opacity="0.35"/><stop offset="1" stop-color="${t.tempFill}" stop-opacity="0"/></linearGradient></defs>`;
		s += `<path d="${line} L${pts[pts.length - 1][0].toFixed(1)},${base} L${pts[0][0].toFixed(1)},${base} Z" fill="url(#tf)"/>`;
		s += `<path d="${line}" fill="none" stroke="${t.temp}" stroke-width="6" stroke-linecap="round"/>`;
		s += `<line x1="${x0 - 30}" y1="${base}" x2="${x1 + 30}" y2="${base}" stroke="${t.grid}" stroke-width="2"/>`;
		for (const o of hours) {
			if (o.h % step !== 0) {
				continue;
			}
			const [px, py] = [xOf(o.h), yOf(o.temperature)];
			s += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="8" fill="${t.card}" stroke="${t.temp}" stroke-width="4"/>`;
			s += ctx.text(px, py - 20, ctx.deg(o.temperature, digits), { size: 28, weight: 700, anchor: "middle" });
			s += ctx.text(px, base + 40, `${String(o.h).padStart(2, "0")}:00`, {
				size: 24,
				color: t.sub,
				anchor: "middle",
			});
			const href =
				showIcons && has(o.weathercode)
					? ctx.iconHref(o.weathercode, o.is_day === true || o.is_day === 1 || o.is_day === "1")
					: null;
			if (href) {
				s += ctx.icon(px - iconSize / 2, y + 66, iconSize, href);
			}
		}
		return { svg: s, h };
	},

	precipitation(ctx, y, opt) {
		const hours = ctx.data.hours;
		if (hours.length < 2) {
			return { svg: "", h: 0 };
		}
		const t = ctx.t;
		const step = opt.step || 3;
		const { day } = ctx.data;
		const top = y + 90;
		const chartH = 200;
		const h = top - y + chartH + 70;
		const x0 = PAD + 50;
		const x1 = PAD + ctx.inner - 50;
		const slot = (x1 - x0) / 23;
		const xOf = hr => x0 + slot * hr;
		const base = top + chartH;
		const maxMm = Math.max(...hours.map(o => o.precipitation), 2);
		const total = has(day.precipitation)
			? Number(day.precipitation)
			: hours.reduce((a, o) => a + o.precipitation, 0);
		const maxProb = Math.max(...hours.map(o => o.precip_prob));
		const right = `${fmt(total, ctx.lang, 1)} ${ctx.units.precip} · ${fmt(maxProb, ctx.lang)} %`;

		let s = ctx.card(y, h, ctx.L.precipitation, right);
		// grid lines for 50 / 100 % of the probability
		for (const f of [0.5, 1]) {
			const gy = base - f * (chartH - 20);
			s += `<line x1="${x0 - 30}" y1="${gy.toFixed(1)}" x2="${x1 + 30}" y2="${gy.toFixed(1)}" stroke="${t.grid}" stroke-width="2" stroke-dasharray="6 8"/>`;
			s += ctx.text(x1 + 34, gy + 8, `${f * 100}%`, { size: 20, color: t.sub, anchor: "end" });
		}
		const barW = slot * 0.62;
		for (const o of hours) {
			if (o.precipitation > 0) {
				const bh = Math.max(4, (o.precipitation / maxMm) * (chartH - 50));
				s += `<rect x="${(xOf(o.h) - barW / 2).toFixed(1)}" y="${(base - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="${t.bar}"/>`;
			}
		}
		const pts = hours.map(o => [xOf(o.h), base - (o.precip_prob / 100) * (chartH - 20)]);
		s += `<path d="${smoothPath(pts)}" fill="none" stroke="${t.prob}" stroke-width="4" stroke-dasharray="10 8" stroke-linecap="round"/>`;
		s += `<line x1="${x0 - 30}" y1="${base}" x2="${x1 + 30}" y2="${base}" stroke="${t.grid}" stroke-width="2"/>`;
		for (const o of hours) {
			if (o.h % step !== 0) {
				continue;
			}
			s += ctx.text(xOf(o.h), base + 40, `${String(o.h).padStart(2, "0")}:00`, {
				size: 24,
				color: t.sub,
				anchor: "middle",
			});
		}
		// legend
		const ly = y + 52;
		const lx = PAD + 32 + 230;
		s += `<rect x="${lx}" y="${ly - 20}" width="22" height="22" rx="4" fill="${t.bar}"/>`;
		s += ctx.text(lx + 30, ly, ctx.units.precip, { size: 24, color: t.sub });
		s += `<line x1="${lx + 90}" y1="${ly - 9}" x2="${lx + 126}" y2="${ly - 9}" stroke="${t.prob}" stroke-width="4" stroke-dasharray="10 6"/>`;
		s += ctx.text(lx + 134, ly, "%", { size: 24, color: t.sub });
		return { svg: s, h };
	},

	details(ctx, y, opt) {
		const { day } = ctx.data;
		const L = ctx.L;
		const all = {
			wind: has(day.windspeed)
				? {
						label: L.wind,
						value: `${fmt(day.windspeed, ctx.lang)} ${ctx.units.wind}`,
						sub: [
							has(day.winddirection_text) ? day.winddirection_text : "",
							has(day.windgusts) ? `${L.gusts} ${fmt(day.windgusts, ctx.lang)}` : "",
						]
							.filter(Boolean)
							.join(" · "),
					}
				: null,
			uv: has(day.uv_index) ? { label: L.uv, value: fmt(day.uv_index, ctx.lang, 1), sub: "" } : null,
			sunshine: has(day.sunshine_hours)
				? { label: L.sunshine, value: `${fmt(day.sunshine_hours, ctx.lang, 1)} h`, sub: "" }
				: null,
			sun:
				has(day["astronomy.sunrise"]) && has(day["astronomy.sunset"])
					? {
							label: L.sun,
							value: `${String(day["astronomy.sunrise"]).split("T")[1]?.substring(0, 5) || ""}`,
							sub: `– ${String(day["astronomy.sunset"]).split("T")[1]?.substring(0, 5) || ""}`,
						}
					: null,
		};
		const items = (opt.items || []).map(k => all[k]).filter(Boolean);
		if (!items.length) {
			return { svg: "", h: 0 };
		}
		const h = 170;
		const gap = 20;
		const w = (ctx.inner - gap * (items.length - 1)) / items.length;
		let s = "";
		items.forEach((it, i) => {
			const x = PAD + i * (w + gap);
			s += `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" rx="24" fill="${ctx.t.card}"/>`;
			const cx = x + w / 2;
			s += ctx.text(cx, y + 46, it.label, { size: 24, color: ctx.t.sub, anchor: "middle" });
			s += ctx.text(cx, y + 104, it.value, { size: 40, weight: 700, anchor: "middle" });
			if (it.sub) {
				s += ctx.text(cx, y + 144, it.sub, { size: 24, color: ctx.t.sub, anchor: "middle" });
			}
		});
		return { svg: s, h };
	},
};

/**
 * The SVG of the daily image.
 *
 * @param {object} o options
 * @param {object} o.data from collectDailyData
 * @param {string} o.lang language (de, en, …)
 * @param {{temp: string, wind: string, precip: string}} o.units unit symbols
 * @param {(code: any, isDay: boolean) => IconRef|null} o.iconHref weather code → icon (see analyzeIcon)
 * @param {Partial<Layout>} [o.layout] layout, missing parts from DEFAULT_LAYOUT
 * @returns {string} SVG document
 */
function buildDailyImageSvg(o) {
	const layout = { ...DEFAULT_LAYOUT, ...(o.layout || {}) };
	const ctx = new Ctx({ ...o, layout });
	let y = PAD;
	let body = "";
	for (const sec of layout.sections) {
		const fn = SECTIONS[sec.type];
		if (!fn) {
			continue;
		}
		const r = fn(ctx, y, sec);
		if (r.h > 0) {
			body += r.svg;
			y += r.h + GAP;
		}
	}
	const H = Math.round(y - GAP + PAD);
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${ctx.W}" height="${H}" viewBox="0 0 ${ctx.W} ${H}"><defs><filter id="inv"><feColorMatrix type="matrix" values="-1 0 0 0 1 0 -1 0 0 1 0 0 -1 0 1 0 0 0 1 0"/></filter><filter id="halo" x="-25%" y="-25%" width="150%" height="150%"><feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="${ctx.t.text}" flood-opacity="0.5"/></filter></defs><rect width="${ctx.W}" height="${H}" fill="${ctx.t.bg}"/>${body}</svg>`;
}

let wasmReady = null;
let fontBuffers = null;

/**
 * resvg (WebAssembly), loaded and initialised on first use only
 *
 * @returns {Promise<any>} the resvg module
 */
async function loadResvg() {
	const resvg = require("@resvg/resvg-wasm");
	if (!wasmReady) {
		const wasm = fs.readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm"));
		wasmReady = resvg.initWasm(wasm).catch(err => {
			// initWasm may only run once per process - a second call after a successful one throws
			if (!/already/i.test(String(err && err.message))) {
				wasmReady = null;
				throw err;
			}
		});
	}
	await wasmReady;
	return resvg;
}

/**
 * SVG → PNG with resvg
 *
 * @param {string} svg SVG document
 * @returns {Promise<Buffer>} PNG
 */
async function renderPng(svg) {
	const resvg = await loadResvg();
	if (!fontBuffers) {
		fontBuffers = ["Roboto-Regular.ttf", "Roboto-Bold.ttf"].map(
			f => new Uint8Array(fs.readFileSync(path.join(FONT_DIR, f))),
		);
	}
	const r = new resvg.Resvg(svg, {
		font: { fontBuffers, defaultFontFamily: FONT, loadSystemFonts: false },
	});
	const png = r.render().asPng();
	r.free();
	return Buffer.from(png);
}

/**
 * When the daily image is due next: today at "HH:MM" local time, or tomorrow if that has passed
 * (or is less than a second away). An invalid time counts as 07:00.
 *
 * @param {string} [time] "HH:MM"
 * @param {Date} [now] reference time (tests)
 * @returns {Date} next point in time
 */
function nextDailyImageTime(time, now = new Date()) {
	const m = /^(\d{1,2}):(\d{2})$/.exec(String(time || "").trim());
	const hh = m ? Math.min(23, Number(m[1])) : 7;
	const mm = m ? Math.min(59, Number(m[2])) : 0;
	const next = new Date(now.getTime());
	next.setHours(hh, mm, 0, 0);
	if (next.getTime() <= now.getTime() + 1000) {
		next.setDate(next.getDate() + 1);
		// again after the date change: on the day of a clock change the hour may have shifted
		next.setHours(hh, mm, 0, 0);
	}
	return next;
}

/**
 * Relative luminance (WCAG) of an sRGB color
 *
 * @param {number} r red 0-255
 * @param {number} g green 0-255
 * @param {number} b blue 0-255
 */
function luminance(r, g, b) {
	const c = v => {
		const x = v / 255;
		return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}

/**
 * How an icon has to be drawn so that it can be seen on the background of a theme. The icon is
 * rendered small and every visible pixel is compared with the background:
 * - most of it stands out → as it is ("")
 * - most of it does not, the icon is darker than the background and has no colour (black line art
 *   such as the WMO symbols on the dark theme) → "invert"
 * - otherwise (white clouds on the light theme, dark colourful icons on the dark one) → "halo",
 *   a soft shadow in the text colour of the theme that keeps the colours of the icon - inverting
 *   would turn white clouds brown
 * Works the same for every icon set, the custom icons of the user included.
 *
 * @param {string} href icon as data URL
 * @param {string} bg background colour "#rrggbb"
 * @returns {Promise<""|"invert"|"halo">} treatment
 */
async function analyzeIcon(href, bg) {
	const resvg = await loadResvg();
	const S = 48;
	const r = new resvg.Resvg(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><image width="${S}" height="${S}" href="${href}"/></svg>`,
	);
	const img = r.render();
	const px = img.pixels;
	img.free();
	r.free();
	const bgL = luminance(parseInt(bg.slice(1, 3), 16), parseInt(bg.slice(3, 5), 16), parseInt(bg.slice(5, 7), 16));
	let visible = 0;
	let low = 0;
	let sat = 0;
	let lum = 0;
	for (let i = 0; i < px.length; i += 4) {
		const a = px[i + 3];
		if (a < 128) {
			continue;
		}
		// pixels are premultiplied with alpha
		const [cr, cg, cb] = [px[i], px[i + 1], px[i + 2]].map(v => Math.min(255, (v * 255) / a));
		visible++;
		const L = luminance(cr, cg, cb);
		const ratio = (Math.max(L, bgL) + 0.05) / (Math.min(L, bgL) + 0.05);
		if (ratio < 1.6) {
			low++;
		}
		sat += (Math.max(cr, cg, cb) - Math.min(cr, cg, cb)) / 255;
		lum += L;
	}
	if (!visible || low / visible < 0.35) {
		return "";
	}
	return sat / visible < 0.12 && lum / visible < 0.3 && bgL < 0.3 ? "invert" : "halo";
}

module.exports = {
	DEFAULT_LAYOUT,
	THEMES,
	SECTIONS,
	collectDailyData,
	buildDailyImageSvg,
	renderPng,
	analyzeIcon,
	nextDailyImageTime,
};
