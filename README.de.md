![Logo](admin/openmeteo-notify.png)

# ioBroker.openmeteo-notify

[![NPM version](https://img.shields.io/npm/v/iobroker.openmeteo-notify.svg)](https://www.npmjs.com/package/iobroker.openmeteo-notify)
[![Downloads](https://img.shields.io/npm/dm/iobroker.openmeteo-notify.svg)](https://www.npmjs.com/package/iobroker.openmeteo-notify)
![Number of Installations](https://iobroker.live/badges/openmeteo-notify-installed.svg)
![Current version in stable repository](https://iobroker.live/badges/openmeteo-notify-stable.svg)
[![NPM](https://nodei.co/npm/iobroker.openmeteo-notify.png?downloads=true)](https://nodei.co/npm/iobroker.openmeteo-notify/)

**Tests:** ![Test and Release](https://github.com/ipod86/ioBroker.openmeteo-notify/workflows/Test%20and%20Release/badge.svg)

## ioBroker-Adapter für Open-Meteo Wettervorhersagen

Dieser Adapter ruft Wetterdaten von der kostenlosen [Open-Meteo API](https://open-meteo.com) ab und stellt sie als ioBroker-Datenpunkte bereit. Es wird kein API-Schlüssel benötigt. Der Adapter sendet individuelle Benachrichtigungen für konfigurierbare Wetterlagen (Sturm, Gewitter, amtliche Warnungen) und bietet mehrere unabhängig konfigurierbare HTML-Widgets pro Standort.

![Widget-Übersicht](https://raw.githubusercontent.com/ipod86/ioBroker.openmeteo-notify/main/docs/widgets_de.jpg)

![Verfügbare Icon-Sets (animiert)](https://raw.githubusercontent.com/ipod86/ioBroker.openmeteo-notify/main/docs/icon-sets_de.gif)

## Highlights

### Wettermeldungen über den ioBroker Notification Manager
Der Adapter sendet individuelle Benachrichtigungen für konfigurierbare Wetterlagen — Sturmwarnungen, Gewittermeldungen und amtliche Warnungen nationaler Wetterdienste (DWD für Deutschland, MeteoAlarm für Europa). Sie gehen an das **ioBroker-Benachrichtigungssystem** (weitergeleitet vom Benachrichtigungsmanager) und/oder direkt an Messenger: Telegram, E-Mail, Pushover, Pushsafer, Gotify, WhatsApp und Signal (CallMeBot), SMS (gsmsms, seven.io), Discord, MAX, die ioBroker Visu App (iot) und Synology Chat — jeweils im eigenen Format mit den Feldern, die der Messenger braucht (Empfänger, Telefonnummer, Kanal, …). Angeboten werden nur installierte Messenger; jeden anderen erreichst du über den Benachrichtigungsmanager.

### Tägliches Wetterbild
Jeden Morgen zu einer wählbaren Uhrzeit schickt der Adapter ein Bild der heutigen Vorhersage für einen wählbaren Ort an Telegram: Temperaturverlauf über den Tag mit Wettersymbolen, Regenmenge pro Stunde und Regenwahrscheinlichkeit, Höchst- und Tiefstwert, Wind mit Böen, UV-Index, Sonnenstunden, Sonnenauf- und -untergang. Das Bild zeichnet der Adapter selbst (SVG, mit [resvg](https://github.com/yisibl/resvg-js) als WebAssembly in PNG umgewandelt) – ohne Browser, ohne Puppeteer, ohne Kompilieren. Helles oder dunkles Design: Die Wetter-Icons jedes Icon-Sets werden automatisch angepasst (weiße Wolken bekommen auf hellem Design einen weichen Schatten, schwarze Strichsymbole werden auf dunklem invertiert). Einschalten unter *Benachrichtigungen → Tägliches Wetterbild* und dort Ort, Icon-Set, Design, Telegram-Instanz und optional Benutzer oder Chat wählen (ohne Telegram bleibt der Abschnitt ausgegraut); „Jetzt senden“ schickt sofort eins. Die Kurven brauchen Stundenwerte („Tage mit Stundenwerten“ mindestens 1).

### Konfigurierbares HTML-Widget
Der Adapter erzeugt einen fertigen HTML-Datenpunkt (`widget`), der direkt in VIS, vis-2 oder jedem ioBroker-Dashboard eingebettet werden kann — ohne externe Tools oder manuelles CSS. Theme (hell/dunkel), Hintergrundtransparenz, Kartentransparenz, Schriftgröße und Kartenfarbe sind direkt in den Adaptereinstellungen konfigurierbar.

**Variante „Diagramm“:** Neben *einfach* und *detailliert* gibt es ein *Diagramm*-Widget nach dem Vorbild der Home-Assistant-weather-forecast-card:
- aktuelles Wetter mit Details (gefühlte Temperatur, Luftfeuchte, Wind, Luftdruck, Sichtweite, UV, Sonnenauf-/-untergang)
- Tages- und Stundenvorhersage als Diagramm – Tippen auf die Vorhersage wechselt zwischen täglich und stündlich
- über das Zahnrad werden die Diagrammwerte gewählt: Temperatur & Niederschlag, gefühlte Temperatur, Regenwahrscheinlichkeit, Wind & Böen, Luftfeuchtigkeit, Luftdruck, UV-Index
- Windstärke (Beaufort) mit Richtungsanzeige je Spalte
- einstellbar: Startansicht (täglich/stündlich/nur täglich), welche Werte im Menü erscheinen, Details, Windzeile und Mondphase ein/aus
- die Bedienung braucht einen Browser mit CSS `:has()` (Chrome/WebView 105+, Safari 15.4+, Firefox 121+); ältere Browser zeigen die eingestellte Startansicht ohne Umschalten
- reines HTML/CSS ohne JavaScript; angezeigt werden nur Werte, die der Adapter tatsächlich abruft (deaktivierte Datengruppen verschwinden aus Details und Menü)

### Animiertes Wetter-Wallpaper / Screensaver
Der Adapter erzeugt pro Standort ein eigenständiges, animiertes Wetter-Wallpaper — eine Vollbild-Canvas-Animation (Regen, Schnee, Nebel, Blitze, Sonnenglanz, Sterne), gesteuert vom echten aktuellen Wetter statt manueller Regler, ideal als Screensaver für ein wandmontiertes Tablet oder als VIS-/Dashboard-Hintergrund.
- **Echte wetterabhängige Effekte** — Windrichtung/-geschwindigkeit steuern Regen- und Nebeldrift, die Niederschlagsmenge skaliert die Partikelintensität, Sonnen- und Mondposition (sowie Mondphase) folgen echten astronomischen Daten (SunCalc) für den konfigurierten Standort
- **Amtliches Warnungs-Banner** — aktive DWD-/MeteoAlarm-Warnungen werden als konfigurierbares Text-Banner angezeigt, kollidierende Overlay-Elemente weichen automatisch aus
- **Eigenes Hintergrundfoto pro Ort** — mit Standardfoto vorbelegt, jederzeit über Admin → Dateien durch ein eigenes Foto ersetzbar
- **Aktualisiert sich selbst ohne REST-API** — lädt eine kleine Begleit-JSON-Datei aus demselben Ordner nach, kein voller Seiten-Reload nötig
- **Optionales Orte-Karussell** — zwischen mehreren konfigurierten Standorten per Pfeil links/rechts durchblättern
- **Unabhängiges Live-Update-Intervall** — nur aktuelle Werte und das Wallpaper aktualisieren (0/5/10/15/30 Min), getrennt vom normalen Vorhersage-Aktualisierungsintervall
- Konfigurierbar über einen eigenen **Admin-Tab „Wallpaper"** (Position, Farben, Schriftgrößen, Uhr, Warnungen) mit Live-Vorschau, die gängige Bildschirmauflösungen simuliert
- Direkt als URL je Web-Instanz erreichbar (`current.wallpaper_url_<instance>`) — keine VIS-Einbindung nötig

### Widgets (Web-Komponenten) für AURA, vis-2, devices und andere Visualisierungen
Das Wetter-Widget und der Bildschirmschoner gibt es auch als Web-Komponenten (`@iobroker/web-components`). AURA (ab 0.106.0, empfohlen ab 0.112.0), vis-2 (ab 2.20.7), der Geräte-Adapter devices (ab 4.3.0) und jede andere Visualisierung, die Web-Komponenten unterstützt, bieten sie in ihrer Widget-Auswahl an – ohne HTML-Bindung. Ort und Widget werden aus einer Liste des Adapters gewählt (AURA ab 0.113.2, vis-2 ab 2.20.10); ältere Versionen und andere Visualisierungen zeigen stattdessen ein Textfeld für die Objekt-ID. Bereits eingerichtete Widgets laufen unverändert weiter.
- **Open-Meteo Wetter** – entweder ein Widget aus den Adapter-Einstellungen oder direkt in der Visualisierung eingestellt: Ort, Variante (einfach/erweitert/Chart), Tage, Icon-Set, Farben, Größen und Chart-Optionen
- übernimmt auf Wunsch die Textfarbe aus dem Theme der Visualisierung
- passt sich in die Kachel ein, statt zu scrollen
- **Open-Meteo Bildschirmschoner** – die animierte Wetterszene als Kachel oder Vollbild (z. B. eine Ansicht für den Bildschirmschoner von AURA), mit Info-Anzeige, Uhr und Warnungen wie in der Instanz oder eigenen Einstellungen, und optional einem Hintergrundbild aus dem ioBroker-Dateisystem (z. B. `/0_userdata.0/bilder/garten.jpg`)

### Volltextsuche für Adressen
Standorte müssen nicht als reine Koordinaten eingegeben werden. Die Einstellungs-UI bietet eine **freie Adresssuche** — einfach Stadt, Adresse oder Region eingeben, die Koordinaten werden automatisch aufgelöst. Für jeden Standort wird eine OpenStreetMap-Vorschau angezeigt. Mehrere Standorte können parallel konfiguriert werden.

### Bis zu 16 Tage Vorhersage
Je nach gewähltem Wettermodell sind tägliche Vorhersagen für bis zu **16 Tage** verfügbar — deutlich mehr als die typischen 5–7 Tage der meisten Adapter.

### Wetter-Zusammenfassungstexte
Der Adapter erzeugt natürlichsprachige Wetterzusammenfassungen (`current.summary`, `dayX.summary_day`, `dayX.summary_night`) in **11 Sprachen**, unter Verwendung von DWD-Standardschwellenwerten für Temperatur, Wind und Niederschlag, einschließlich CAPE-basiertem Gewitterrisiko.

## Funktionen

- **Kostenlos & kein API-Schlüssel** – Open-Meteo ist eine freie, quelloffene Wetter-API
- **Mehrere Standorte** – beliebig viele Standorte konfigurierbar, jeweils mit Adresssuche und Kartenvorschau
- **Systemstandort als Fallback** – verwendet ioBroker-Systemkoordinaten, wenn kein Standort konfiguriert ist
- **Konfigurierbarer Vorhersagezeitraum** – bis zu 16 Tage täglich, bis zu 16 Tage stündlich
- **Konfigurierbares Aktualisierungsintervall** – 60 Min, 120 Min oder täglich um 01:00 Uhr
- **Einheiten** – Temperatur (°C / °F), Wind (km/h, m/s, mph, kn), Niederschlag (mm / inch)
- **5 Wetter-Icon-Sets** mit Live-Vorschau in den Einstellungen:
  - Meteocons von Bas Milius – statische PNG (Standard)
  - Meteocons von Bas Milius – animierte SVG
  - amCharts Weather Icons – animierte SVG *(Regen/Schnee/Gewitter: keine Tag/Nacht-Variante)*
  - amCharts Weather Icons – statische SVG *(Regen/Schnee/Gewitter: keine Tag/Nacht-Variante)*
  - WMO OGC meteorologische Symbole – PNG
- **Tag/Nacht-Icons** – Meteocons und amCharts wechseln automatisch zur Nacht-Variante basierend auf `is_day`
- **Windrichtung** – Grad, Himmelsrichtungstext (N/NE/E/…), Pfeil-Emoji (⬆️↗️…), SVG-Pfeilicon
- **Windstärke** – Beaufort-Skala (0–12) mit Meteocons Beaufort-Icons
- **`info.lastUpdate`** – Zeitstempel der letzten erfolgreichen Aktualisierung

### Optionale Datengruppen (einzeln schaltbar, je mit „auch stündlich"-Option)

| Gruppe | Standard | Datenpunkte |
|--------|----------|-------------|
| **Luftqualität** | an | european_aqi, PM10, PM2.5, NO₂, CO, Staub, Ozon → `current.air_quality` / `hXX.air_quality` |
| **Astronomie** | an | Sonnenauf/-untergang, Sonnenhöchststand, Mittagszeit, Mondphase, Mondauf/-untergang → `dayX.astronomy` / `hXX.astronomy` |
| **Solar & Klima** | aus | Solarstrahlung, CAPE, Bodentemperatur, Globalstrahlung → `*.agriculture` |
| **Komfortindizes** | aus | Hitzeindex, Windchill, Humidex, UV-Index → `*.comfort` |
| **Pollen** | aus | Erle, Birke, Gräser, Beifuß, Olive, Ambrosia mit Textstufe → `dayX.pollen` / `hXX.pollen` |
| **DWD-Warnungen** | aus | Offizielle Warnungen des Deutschen Wetterdienstes (nur Deutschland) → `standort.warnings.*` |

Wird eine Gruppe deaktiviert, werden die zugehörigen Kanäle beim nächsten Update automatisch gelöscht.

### Amtliche Unwetterwarnungen

Der Adapter integriert amtliche Warnungen nationaler Wetterdienste. Aktivierung über den Schalter **„Amtliche Unwetterwarnungen als Notification senden"**. Der Dienst wird automatisch anhand der Standortkoordinaten ermittelt:

| Land | Dienst | Abdeckung |
|------|--------|-----------|
| Deutschland (DE) | [DWD](https://www.dwd.de) – Deutscher Wetterdienst | Alle Warntypen, 4 Warnstufen |
| EU-Länder | [MeteoAlarm](https://www.meteoalarm.org) | Alle Warntypen, Polygon-basiertes Matching |
| Andere | — | Nicht verfügbar (berechnete Open-Meteo-Warnungen nutzen) |

Warnungen werden unabhängig vom Dienst unter `standort.warnings.*` gespeichert. Ein Datenpunkt `warnings.source` zeigt `"DWD"` oder `"MeteoAlarm"`.

**Ausschluss-Stichwörter** (z. B. `Frost, Nebel`) unterdrücken passende Warnungen als Benachrichtigung. Mit **„Ausgeschlossene Warnungen auch in Widgets und Bildschirmschoner ausblenden“** fehlen sie zusätzlich im Warn-Badge der Widgets und im Banner des Bildschirmschoners; die Datenpunkte enthalten immer alle Warnungen.

## Installation

Adapter über die ioBroker-Admin-Oberfläche installieren (nach „openmeteo-notify" suchen).

## Konfiguration

| Einstellung | Beschreibung | Standard |
|-------------|--------------|----------|
| Standorte | Name + freie Adresssuche oder Koordinaten; OSM-Kartenvorschau | ioBroker-Systemstandort |
| Vorhersagetage | Täglicher Vorhersagezeitraum (1–16) | 7 |
| Stundentage | Tage mit Stundenwerten (0–16) | 3 |
| Temperatureinheit | °C oder °F | °C |
| Windeinheit | km/h, m/s, mph, kn | km/h |
| Niederschlagseinheit | mm oder inch | mm |
| Icon-Set | Wetter-Icon-Set mit Live-Vorschau | Meteocons statisch |
| Aktualisierungsintervall | 60 Min / 120 Min / täglich um 01:00 | 60 Min |
| Widget-Theme | Helles oder dunkles Theme für das HTML-Widget | hell |
| Widget Hintergrund-Transparenz | Hintergrundtransparenz des HTML-Widgets | 100% |
| Widget Karten-Transparenz | Kartentransparenz des HTML-Widgets | 100% |
| Widget Schriftgröße | Schriftgröße im HTML-Widget | 14px |
| Widget Kartenfarbe | Hintergrundfarbe der Karten | #ffffff |
| Kompaktansicht | Kompaktes Layout im HTML-Widget | aus |
| Luftqualität | AQI + Feinstaub aktivieren | an |
| Luftqualität – auch stündlich | Stündliche AQI/PM unter `hXX.air_quality` | aus |
| Astronomie | Sonne & Mond aktivieren | an |
| Astronomie – auch stündlich | Astronomiedaten pro Stundenslot | aus |
| Solar & Klima | Strahlung, CAPE, Bodentemperatur aktivieren | aus |
| Solar & Klima – auch stündlich | Stündliche Agrardaten | aus |
| Komfortindizes | Hitzeindex, Windchill, Humidex, UV-Index aktivieren | aus |
| Komfortindizes – auch stündlich | Stündliche Komfortdaten | aus |
| Pollen | Pollendaten aktivieren (nur Europa) | aus |
| Pollen – auch stündlich | Stündliche Pollen pro Typ | aus |
| DWD-Warnungen | DWD-Daten aktivieren (nur Deutschland) | aus |
| Amtliche Warnungen als Notification | Amtliche Warnungen senden (DE: DWD, EU: MeteoAlarm) | aus |
| Sturmwarnung | Aus Open-Meteo-Vorhersage berechnet, weltweit | aus |
| Gewitterwarnung | Aus Open-Meteo-Vorhersage berechnet, weltweit | aus |
| Vorlaufzeit (Stunden) | Wie viele Stunden im Voraus warnen (Sturm/Gewitter) | 2 |

## Datenpunkte

Der Adapter legt Datenpunkte unter `openmeteo-notify.<instanz>.<standort>` an.

### Aktuelles Wetter (`current`)

| Datenpunkt | Beschreibung | Einheit |
|-----------|--------------|---------|
| `temperature` | Aktuelle Temperatur | °C/°F |
| `feels_like` | Gefühlte Temperatur – kombiniert Hitze, Luftfeuchte und Wind | °C/°F |
| `weathercode` | WMO-Wettercode (0 = klar, 95/99 = Gewitter) – vollständige Tabelle: [WMO 4677](https://open-meteo.com/en/docs#weathercode) | |
| `description` | Lesbare Wetterbeschreibung (11 Sprachen) | |
| `icon` | Wetter-Emoji | |
| `icon_url` | Wetter-Icon-URL (Icon-Set in den Einstellungen wählbar) | |
| `precipitation` | Gesamtniederschlag letzte Stunde | mm/inch |
| `rain` | Regen letzte Stunde | mm/inch |
| `showers` | Schauer (konvektiver Niederschlag) letzte Stunde | mm/inch |
| `snowfall` | Schneefall letzte Stunde | cm |
| `snow_depth` | Aktuelle Schneehöhe am Boden | cm |
| `cloudcover` | Bewölkung | % |
| `humidity` | Relative Luftfeuchtigkeit | % |
| `dew_point` | Taupunkt – Temperatur, bei der die Luft gesättigt ist; nahe an der Lufttemperatur = hohe Luftfeuchte | °C/°F |
| `pressure` | Luftdruck auf Meereshöhe reduziert (MSL) | hPa |
| `visibility` | Horizontale Sichtweite | m |
| `is_day` | `true` zwischen Sonnenauf- und -untergang | boolean |
| `windspeed` | Windgeschwindigkeit (Einheit wählbar: km/h, m/s, mph, kn) | km/h … |
| `windgusts` | Maximale Windböengeschwindigkeit | km/h … |
| `winddirection` | Windrichtung (meteorologisch: Richtung, aus der der Wind kommt) | ° |
| `winddirection_text` | Himmelsrichtungstext | N/NE/… |
| `winddirection_icon` | Himmelsrichtungs-Emoji | ⬆️↗️… |
| `winddirection_icon_url` | Windrichtungs-Pfeilicon-URL | |
| `windbeaufort` | Windstärke nach Beaufort-Skala (0 = Stille, 8 = Sturm, 12 = Orkan) | 0–12 |
| `windbeaufort_icon_url` | Beaufort-Icon-URL | |
| `summary` | Natürlichsprachige Wetterzusammenfassung (11 Sprachen) | |
| `air_quality.*` | AQI, PM10, PM2.5, NO₂, CO, Staub, Ozon *(wenn aktiviert)* | |
| `pollen.*` | Aktuelle Pollen pro Typ *(wenn aktiviert)* | Körner/m³ |
| `agriculture.solar_radiation` | Kurzwellige Solarstrahlung am Boden *(wenn aktiviert)* | W/m² |
| `agriculture.cape` | CAPE – konvektive verfügbare potenzielle Energie: Energie für Gewitterentwicklung; > 500 J/kg = nennenswert, > 2000 J/kg = heftig *(wenn aktiviert)* | J/kg |
| `agriculture.soil_temp` | Bodentemperatur in 0 cm Tiefe *(wenn aktiviert)* | °C/°F |
| `comfort.heat_index` | Hitzeindex (Rothfusz) – wie heiß es sich durch Temperatur und Luftfeuchte anfühlt; nur sinnvoll ≥ 27 °C und ≥ 40 % rF, sonst `null` *(wenn aktiviert)* | °C/°F |
| `comfort.windchill` | Windchill (NWS) – wie kalt es sich durch Wind anfühlt; nur sinnvoll ≤ 10 °C und Wind > 4,8 km/h, sonst `null` *(wenn aktiviert)* | °C/°F |
| `comfort.humidex` | Humidex (kanadische Formel) – kombinierter Hitze-Feuchte-Index; ab 40 unangenehm, ab 46 gefährlich *(wenn aktiviert)* | °C/°F |
| `comfort.humidex_level` | Humidex-Unbehagen-Stufe: 1 = kein Unbehagen (<29) · 2 = leicht (29–34) · 3 = deutlich (35–39) · 4 = stark (40–45) · 5 = gefährlich (≥46) *(wenn aktiviert)* | 1–5 |
| `comfort.uv_index` | UV-Index (0–11+) – Intensität der UV-Strahlung am Boden *(wenn aktiviert)* | |
| `comfort.uv_level` | UV-Schutzstufe (WHO-Skala): `low` (0–2, kein Schutz nötig) · `moderate` (3–5, Sonnenschutz) · `high` (6–7) · `very_high` (8–10) · `extreme` (≥11) *(wenn aktiviert)* | |

### Tagesvorhersage (`day1` … `day16`)

| Datenpunkt | Beschreibung |
|-----------|--------------|
| `date` / `weekday` | Datum / Wochentag |
| `icon` / `icon_url` | Wetter-Icon (Tag/Nacht-Variante) |
| `description` | Wetterbeschreibung |
| `temp_max` / `temp_min` | Temperatur max/min |
| `feels_like_max` / `feels_like_min` | Gefühlte Temperatur max/min |
| `weathercode` | WMO-Wettercode |
| `precipitation` | Niederschlagssumme |
| `rain` / `snowfall` | Regen- / Schneefallsumme |
| `rain_probability` | Niederschlagswahrscheinlichkeit |
| `windspeed` / `windgusts` | Windgeschwindigkeit / Böen max |
| `winddirection` / `_text` / `_icon` / `_icon_url` | Windrichtung |
| `windbeaufort` / `windbeaufort_icon_url` | Beaufort-Skala |
| `uv_index` | Tagesmaximum UV-Index *(mit Wolkeneinfluss)* | |
| `uv_index_clear_sky` | Tagesmaximum UV-Index bei vollständig wolkenlosem Himmel – zeigt das UV-Potenzial unabhängig von Wolken | |
| `sunshine_hours` | Stunden mit direkter Sonneneinstrahlung | h |
| `daylight_hours` | Gesamtstunden zwischen Sonnenauf- und -untergang | h |
| `cloud_cover_max` | Maximale Bewölkung des Tages | % |
| `temp_mean` / `feels_like_mean` | Tagesmitteltemperatur / gefühlte Temperatur | °C/°F |
| `precipitation_hours` | Anzahl der Stunden mit messbarem Niederschlag | h |
| `showers` | Konvektiver (schauertypischer) Niederschlag – kurz und intensiv; getrennt von kontinuierlichem `rain` | mm/inch |
| `snowfall_height_min` | Niedrigste Schneefallgrenze am Tag (0 m = Schnee bis ins Tal) | m ü. M. |
| `freezing_level_height_min` | Niedrigste Höhe der 0-°C-Isothermen am Tag | m ü. M. |
| `dew_point_mean` / `humidity_mean` / `pressure_mean` | Tages-Mittelwerte | |
| `summary_day` / `summary_night` | Tages- / Nacht-Wetterzusammenfassung (11 Sprachen) | |
| `has_storm` / `has_thunderstorm` | Sturm- / Gewitterwarnung für den Tag | boolean |
| `air_quality.european_aqi_max` … `ozone_max` | Tagesmax. AQI, PM10, PM2.5, NO₂, CO, Staub, Ozon *(wenn aktiviert)* | |
| `astronomy.sunrise` / `astronomy.sunset` | Sonnenauf/-untergang *(wenn aktiviert)* | |
| `astronomy.solar_noon` | Zeitpunkt der höchsten Sonnenposition *(wenn aktiviert)* | |
| `astronomy.solar_elevation_max` | Sonnenwinkel über dem Horizont zum Sonnenmittag – 90° = senkrecht, 0° = Horizont *(wenn aktiviert)* | ° |
| `astronomy.moon_phase_val` | Mondphase als Zahl: 0 = Neumond · 0,25 = erstes Viertel · 0,5 = Vollmond · 0,75 = letztes Viertel *(wenn aktiviert)* | 0–1 |
| `astronomy.moon_phase_text` / `_icon_url` | Mondphase als Text / Icon *(wenn aktiviert)* | |
| `astronomy.moonrise` / `astronomy.moonset` | Mondauf/-untergang *(wenn aktiviert)* | |
| `agriculture.solar_radiation_sum` | Gesamte Solarstrahlung des Tages *(wenn aktiviert)* | MJ/m² |
| `agriculture.evapotranspiration` | FAO-56-Referenz-Evapotranspiration (ET₀) – wie viel Wasser Pflanzen und Boden abgeben; für Bewässerungsplanung *(wenn aktiviert)* | mm |
| `agriculture.lifted_index_min` | Tagesminimum Lifted Index – atmosphärische Stabilität: negativ = instabil/Gewitterrisiko, stark negativ (< −6) = heftiges Gewitterrisiko *(wenn aktiviert)* | K |
| `comfort.heat_index_max` | Tagesmaximum Hitzeindex *(wenn aktiviert)* | °C/°F |
| `comfort.windchill_min` | Tagesminimum Windchill *(wenn aktiviert)* | °C/°F |
| `comfort.humidex_max` / `.humidex_level` | Maximum Humidex / Unbehagen-Stufe (1–5, siehe Abschnitt Aktuell) *(wenn aktiviert)* | |
| `comfort.uv_index_max` / `.uv_level` | Maximum UV-Index / Stufe (siehe Abschnitt Aktuell) *(wenn aktiviert)* | |
| `pollen.alder` … `pollen.ragweed` | Tagesmax. Pollen + Textstufe (Keine/Niedrig/Mittel/Hoch) *(wenn aktiviert, Tag 1–4)* | Körner/m³ |

### Stundenwerte (`day1.hourly.h00` … `h23`)

Temperatur, gefühlte Temperatur, Niederschlag, Regen, Schauer, Sonnenscheindauer (Minuten), Schneefall, Schneehöhe, Schneefallgrenze, Regenwahrscheinlichkeit, Bewölkung, Luftfeuchtigkeit, Taupunkt, Luftdruck, Sichtweite, Tag/Nacht, Windgeschwindigkeit, Windrichtung (Text/Emoji/Icon), Beaufort, UV-Index, Gefriergrenze, Wettercode, Icon/Icon-URL, Beschreibung, `is_storm`/`is_thunderstorm`.

Optional pro Stunde (wenn Gruppe aktiviert + „auch stündlich"):

| Kanal | Datenpunkte |
|-------|-------------|
| `hXX.air_quality` | european_aqi, PM10, PM2.5, NO₂, CO, Staub, Ozon |
| `hXX.astronomy` | Sonnenauf/-untergang, Mondphase (val/text/icon), Mondauf/-untergang |
| `hXX.agriculture` | solar_radiation (W/m²), CAPE (J/kg), soil_temp (°C/°F), irradiance = Globalstrahlung auf geneigter Fläche (W/m²), lifted_index (K) |
| `hXX.comfort` | heat_index, windchill, humidex, humidex_level, uv_index, uv_level |
| `hXX.pollen` | Erle … Ambrosia + Textstufe (Keine/Niedrig/Mittel/Hoch) |

### 15-Minuten-Vorhersage (`minutely`, optional)

Einschalten unter *Einstellungen → 15-Minuten-Vorhersage*, mit eigenem Abrufintervall (15/30/60 Min.) und Zeitraum (1–4 Stunden).

| Datenpunkt | Beschreibung | Einheit |
|-----------|-------------|------|
| `minutely.0min` … `225min` | Ein Ordner pro Viertelstunde, benannt nach den Minuten ab jetzt (`0min` = jetzt, `15min`, `30min` …): `time`, `precipitation`, `rain`, `showers`, `snowfall`, `precipitation_probability`, `weathercode`, `temperature`, `windgusts`, `lightning_potential` (nur Deutschland / Mitteleuropa) | |
| `minutely.rain_starts_in` | Minuten bis Niederschlag (ab der Schwelle) einsetzt – 0 = jetzt, leer = nicht im Zeitraum | min |
| `minutely.rain_ends_at` | Uhrzeit, zu der der aktuelle Niederschlag endet – leer, wenn es nicht regnet oder über den Zeitraum hinaus | |
| `minutely.text` | Kurzfristvorhersage als Text in der Systemsprache, z. B. „Regen ab 08:30 (in 45 Min.)“, „Gewitter bis ca. 09:00“; bleibt es im Fenster trocken, wird die Stundenvorhersage genutzt: „Regen ab ca. 15:00“ (bzw. Schnee / Gewitter) oder „Kein Niederschlag in Sicht“ | |

Optionale Benachrichtigung „Niederschlag beginnt bald“ (Vorlaufzeit und Schwelle einstellbar), einmal pro Niederschlagsphase.

Die Widgets zeigen die Kurzfristvorhersage, ohne ihre Größe zu ändern (Option je Widget, standardmäßig an): *einfach* und *detailliert* ersetzen bei erwartetem Niederschlag die Zusammenfassungszeile durch den Text, *detailliert* macht zusätzlich die Trennlinie über der Stundenleiste zu einem Niederschlagsstreifen auf derselben Zeitachse, *Diagramm* zeigt den Text in der Einstellungszeile und bekommt eine dritte Ansicht „15 Min.“ (Tipp aufs Diagramm: Tage → Stunden → 15 Min.).

### Amtliche Warnungen (`warnings`)

| Datenpunkt | Beschreibung |
|-----------|--------------|
| `warnings.source` | Warnquelle: `"DWD"` oder `"MeteoAlarm"` |
| `warnings.active` | Mindestens eine aktive Warnung |
| `warnings.count` | Anzahl aktiver Warnungen |
| `warnings.max_level` | Höchste Warnstufe: 1 = Gering · 2 = Mäßig · 3 = Schwer · 4 = Extrem |
| `warnings.max_level_text` | Warnstufe als Text |
| `warnings.warning_N.active` | Warnslot N aktiv |
| `warnings.warning_N.event` | Ereignistyp |
| `warnings.warning_N.level` / `.level_text` | Warnstufe |
| `warnings.warning_N.headline` | Warnüberschrift |
| `warnings.warning_N.description` | Warntextbeschreibung |
| `warnings.warning_N.start` / `.end` | Gültigkeitszeitraum |

*(Nur wenn „Amtliche Warnungen" aktiviert und ein unterstütztes Land erkannt wird.)*

### Zusammenfassung & Widget

| Datenpunkt | Beschreibung |
|-----------|--------------|
| `current.summary` | Natürlichsprachige Zusammenfassung der aktuellen Bedingungen (11 Sprachen) |
| `dayX.summary_day` | Tages-Wetterzusammenfassung für den Vorhersagetag (11 Sprachen) |
| `dayX.summary_night` | Nacht-Wetterzusammenfassung für den Vorhersagetag (11 Sprachen) |
| `weather_short` | Kurzübersicht aller Vorhersagetage als Text |
| `widget` | Fertiger HTML-Datenpunkt für VIS / vis-2 / Dashboards (konfigurierbares Erscheinungsbild) |
| `info.lastUpdate` | Zeitstempel der letzten erfolgreichen Aktualisierung |

## Icon-Lizenzen

- **Meteocons** von [Bas Milius](https://github.com/basmilius/weather-icons) – MIT-Lizenz
- **amCharts Weather Icons** von [amCharts](https://www.amcharts.com/free-animated-svg-weather-icons/) – [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- **WMO meteorologische Symbole** von [OGC MetOcean DWG](https://github.com/OGCMetOceanDWG/WorldWeatherSymbols) – CC BY 4.0
- Schrift **Roboto** (Wetterbild) von [The Roboto Project Authors](https://github.com/googlefonts/roboto-classic) – [SIL Open Font License 1.1](lib/fonts/OFL.txt)

## Haftungsausschluss

Dieser Adapter verwendet Daten der folgenden Drittanbieter:

- **[Open-Meteo](https://open-meteo.com)** – Wettervorhersagedaten. Name und Logo von Open-Meteo sind Eigentum der jeweiligen Inhaber.
- **[DWD](https://www.dwd.de)** (Deutscher Wetterdienst) – amtliche Wetterwarnungen für Deutschland. Name und Daten des DWD sind Eigentum des Deutschen Wetterdienstes.
- **[MeteoAlarm](https://www.meteoalarm.org)** – amtliche Wetterwarnungen für europäische Länder. Name und Daten von MeteoAlarm sind Eigentum der jeweiligen Inhaber.

Dieser Adapter ist ein unabhängiges Community-Projekt und steht in keiner Verbindung zu den genannten Diensten.

## Changelog

<!--
	Placeholder for the next version (at the beginning of the line):
	### **WORK IN PROGRESS**
-->
### **WORK IN PROGRESS**
* (ipod86) feat: tägliches Wetterbild – jeden Morgen ein Bild der heutigen Vorhersage (Temperaturverlauf, Regen, Höchst-/Tiefstwert, Wind, UV, Sonne) an Telegram, ohne Browser gezeichnet, mit dem Icon-Set der Instanz, helles oder dunkles Design mit automatisch angepassten Icons
* (ipod86) fix: die Einstellungsseite erscheint in allen elf Sprachen (vorher wurden nur Englisch und Deutsch geladen); fehlende Messenger-Texte übersetzt
* (ipod86) fix: ioBroker Visu App (iot): Meldungen gehen nur an die in der Zeile eingetragenen Geräte (die Geräteliste stand an der falschen Stelle, daher bekam jedes Handy sie)

### 0.7.0 (2026-12-02)
* (ipod86) feat: Web-Komponenten – Ort und Widget aus einer Liste wählbar (selectSendTo; AURA ab 0.113.2, vis-2 ab 2.20.10), eingerichtete Widgets laufen weiter

### 0.6.1 (2026-11-18)
* (ipod86) Neu: direkt im eigenen Format zusätzlich an Gotify, SMS (gsmsms, seven.io), Discord, MAX, ioBroker Visu App und Synology Chat; wählbar sind nur unterstützte und installierte Messenger, jeweils mit eigenen Feldern
* (ipod86) Geändert: kein allgemeines Benachrichtigungsformat und keine freie Instanzeingabe mehr – andere Messenger über den Benachrichtigungsmanager

### 0.6.0 (2026-11-18)
* (ipod86) Neu: Benachrichtigungen auch direkt an Messenger (Telegram, E-Mail, Pushover, Pushsafer, WhatsApp/Signal cmb und jeder Adapter, der ioBroker-Benachrichtigungen empfängt); das Benachrichtigungssystem bleibt standardmäßig an und lässt sich abschalten
* (ipod86) feat: Nachrichten `getLocations` und `getWidgets` für die Web-Komponenten (Vorbereitung für Auswahllisten statt Objektbaum)
* (ipod86) chore: Beschreibung und Suchbegriffe nennen die Widgets für vis-2, AURA und andere Visualisierungen

### 0.5.1 (2026-11-12)
* (ipod86) fix: Build-Skript der Web-Komponenten wirft einen Fehler statt process.exit (Repochecker E5050)

### 0.5.0 (2026-11-09)
* (ipod86) chore: verständlicherer Adapter-Titel („Open-Meteo Wetter & Unwetterwarnungen“) und npm-Keywords
* (ipod86) docs: Widget-Übersicht und animierte Icon-Set-Übersicht in der README
* (ipod86) feat: Option, ausgeschlossene amtliche Warnungen auch in Widgets und Bildschirmschoner auszublenden (Datenpunkte unverändert)
* (ipod86) fix: negative Frostschwelle lässt sich in den Einstellungen eingeben
* (ipod86) fix: ausgeschlossene amtliche Warnungen senden keine „aufgehoben“- oder Änderungsmeldungen mehr
* (ipod86) feat: Widgets (Web-Komponenten) für AURA (ab 0.106.0), vis-2 (ab 2.20.7), devices (ab 4.3.0) und andere Visualisierungen – Wetter-Widget und Bildschirmschoner
* (ipod86) feat: eigenes Icon-Set pro Widget (Web-Komponente)
* (ipod86) fix: ein Widget zeigt nie mehr Tage, als die Vorhersage hat (leere zweite Zeile)
* (ipod86) fix: WMO-Symbole hell auf dunklem Hintergrund bei eigener Textfarbe
* (ipod86) fix: Wind-Diagramm zeigte NaN, wenn eine Ansicht keine Böenwerte hat

### 0.4.1 (2026-10-22)
* (ipod86) feat: Kurzfristvorhersage in allen Widgets (Textzeile, Niederschlagsstreifen, Diagramm-Ansicht „15 Min.“) und als `minutely.text` – Widget-Größe unverändert

### 0.4.0 (2026-10-21)
* (ipod86) fix: suncalc 2.1.1 – korrigierte Mondphase, Mondauf-/-untergang jetzt dem lokalen Kalendertag zugeordnet
* (ipod86) feat: optionale 15-Minuten-Vorhersage für die nächsten 1–4 Stunden mit eigenem Intervall und Benachrichtigung „Niederschlag beginnt bald“
* (ipod86) fix: Mondauf-/-untergang in Ortszeit wie Sonnenauf-/-untergang (vorher UTC)
* (ipod86) fix: Wallpaper-URL-Datenpunkte entfernter Web-Instanzen werden gelöscht
* (ipod86) feat: Schauer (konvektiver Niederschlag) auch aktuell und stündlich; Sonnenminuten pro Stunde; Gewitterpotenzial in der 15-Minuten-Vorhersage

### 0.3.1 (2026-10-21)
* (ipod86) fix: deutlich kleinere Widget-Datenpunkte – mitgelieferte Icons werden über ihren Pfad geladen statt als Base64 eingebettet, eigene Icons nur noch einmal eingebettet, kleinere basmilius-/Mond-PNGs (detailliertes Widget z. B. 841 KB → 83 KB)
* (ipod86) fix: Warn-Badge ließ sich nicht öffnen, wenn eine Dashboard-Karte das Widget in einem Shadow DOM anzeigt
* (ipod86) feat: Warnfenster: Überschrift und Zeiten in der Systemsprache, Scrollen bleibt am Handy im Fenster
* (ipod86) feat: Warnband im Bildschirmschoner: gleiche Warnungen zusammengefasst, höchste Stufe zuerst, höchstens 2 Zeilen mit „+N weitere“

### 0.3.0 (2026-10-17)
* (ipod86) feat: neue Widget-Variante „Diagramm“ (Tages-/Stundenvorhersage als Diagramm mit wählbaren Werten)
* (ipod86) fix: Widget-Datenpunkte werden nur noch geschrieben, wenn sich das HTML wirklich geändert hat (kein Neuzeichnen bei jedem Warnungs-Check)

## Lizenz

MIT License

Copyright (c) 2026 ipod86

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
