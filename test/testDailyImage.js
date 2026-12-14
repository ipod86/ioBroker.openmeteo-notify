"use strict";
const { describe, it } = require("mocha");
const { expect } = require("chai");
const { MESSENGERS } = require("../lib/messengers");
const fs = require("node:fs");
const path = require("node:path");
const {
	DEFAULT_LAYOUT,
	THEMES,
	collectDailyData,
	buildDailyImageSvg,
	renderPng,
	analyzeIcon,
	nextDailyImageTime,
} = require("../lib/daily-image");

const UNITS = { temp: "°C", wind: "km/h", precip: "mm" };

/** States of one day as the adapter writes them */
function states(withHours = true) {
	const st = {
		"x.day0.date": "2026-12-14",
		"x.day0.weathercode": 61,
		"x.day0.description": "Leichter Regen",
		"x.day0.temp_max": 6.1,
		"x.day0.temp_min": 4.8,
		"x.day0.precipitation": 5.9,
		"x.day0.windspeed": 11.9,
		"x.day0.windgusts": 25.2,
		"x.day0.winddirection_text": "SW",
		"x.day0.uv_index": 0.3,
		"x.day0.sunshine_hours": 0,
		"x.day0.astronomy.sunrise": "2026-12-14T08:23",
		"x.day0.astronomy.sunset": "2026-12-14T16:20",
	};
	if (withHours) {
		for (let h = 0; h < 24; h++) {
			const p = `x.day0.hourly.h${String(h).padStart(2, "0")}`;
			st[`${p}.temperature`] = 5 + Math.sin(h / 4);
			st[`${p}.precipitation`] = h % 5 === 0 ? 0.6 : 0;
			st[`${p}.precip_prob`] = (h * 4) % 100;
			st[`${p}.weathercode`] = 61;
			st[`${p}.is_day`] = h > 8 && h < 17;
		}
	}
	return async id => (id in st ? st[id] : null);
}

describe("daily weather image", () => {
	it("collects today's values and the 24 hours", async () => {
		const d = await collectDailyData(states(), "x", "Testort");
		expect(d.name).to.equal("Testort");
		expect(d.day.temp_max).to.equal(6.1);
		expect(d.hours).to.have.length(24);
		expect(d.hours[0]).to.include({ h: 0, precipitation: 0.6 });
	});

	it("draws every section of the default layout", async () => {
		const data = await collectDailyData(states(), "x", "Testort");
		const svg = buildDailyImageSvg({ data, lang: "de", units: UNITS, iconHref: () => "data:image/png;base64,AA" });
		expect(svg).to.match(/^<svg /);
		expect(svg).to.include("Testort");
		expect(svg).to.include("Temperatur");
		expect(svg).to.include("Niederschlag");
		expect(svg).to.include("Böen 25");
		expect(svg).to.include("08:23");
		expect(DEFAULT_LAYOUT.sections.map(s => s.type)).to.deep.equal([
			"header",
			"temperature",
			"precipitation",
			"details",
		]);
	});

	it("leaves the charts out without hourly values and escapes names", async () => {
		const data = await collectDailyData(states(false), "x", "A & <B>");
		const svg = buildDailyImageSvg({ data, lang: "en", units: UNITS, iconHref: () => null });
		expect(svg).to.include("A &amp; &lt;B&gt;");
		expect(svg).not.to.include("Precipitation");
		expect(svg).not.to.include("<image");
	});

	it("follows the sections of a layout", async () => {
		const data = await collectDailyData(states(), "x", "Testort");
		const svg = buildDailyImageSvg({
			data,
			lang: "en",
			units: UNITS,
			iconHref: () => null,
			layout: { theme: "dark", sections: [{ type: "details", items: ["uv"] }, { type: "unknown" }] },
		});
		expect(svg).to.include("UV index");
		expect(svg).not.to.include("Testort");
		expect(svg).to.include("#14171c");
	});

	it("draws each icon with its contrast treatment", async () => {
		const data = await collectDailyData(states(), "x", "Testort");
		const plain = buildDailyImageSvg({
			data,
			lang: "de",
			units: UNITS,
			iconHref: () => "data:image/svg+xml;base64,AA",
		});
		expect(plain.match(/<image /g)).to.have.length(9); // header + every 3rd hour
		expect(plain).not.to.include('filter="url(#');
		const fx = buildDailyImageSvg({
			data,
			lang: "de",
			units: UNITS,
			iconHref: (_c, isDay) => ({ href: "data:image/svg+xml;base64,AA", fx: isDay ? "halo" : "invert" }),
		});
		expect(fx).to.include('filter="url(#halo)"');
		expect(fx).to.include('filter="url(#inv)"');
		expect(DEFAULT_LAYOUT.iconSet).to.equal("");
	});

	it("finds the icons that need help to be seen on a theme", async function () {
		this.timeout(20000);
		const href = f =>
			`data:image/${f.endsWith("png") ? "png" : "svg+xml"};base64,${fs.readFileSync(path.join(__dirname, "../admin/icons", f)).toString("base64")}`;
		const cloud = href("basmilius/wmo_03.png"); // white cloud
		const wmo = href("wmo_svg/wmo_61.svg"); // black line art
		const sun = href("basmilius/wmo_00.png"); // yellow sun
		expect(await analyzeIcon(cloud, THEMES.light.card)).to.equal("halo");
		expect(await analyzeIcon(cloud, THEMES.dark.card)).to.equal("");
		expect(await analyzeIcon(wmo, THEMES.dark.card)).to.equal("invert");
		expect(await analyzeIcon(wmo, THEMES.light.card)).to.equal("");
		expect(await analyzeIcon(sun, THEMES.light.card)).to.equal("");
		expect(await analyzeIcon(sun, THEMES.dark.card)).to.equal("");
	});

	it("renders a PNG without a browser", async function () {
		this.timeout(20000);
		const data = await collectDailyData(states(), "x", "Testort");
		const png = await renderPng(buildDailyImageSvg({ data, lang: "de", units: UNITS, iconHref: () => null }));
		expect(png.subarray(1, 4).toString()).to.equal("PNG");
		expect(png.readUInt32BE(16)).to.equal(DEFAULT_LAYOUT.width);
		// a second image in the same process (WebAssembly is initialised only once)
		const again = await renderPng('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
		expect(again.readUInt32BE(16)).to.equal(10);
	});

	it("is due today at the set time, or tomorrow once it has passed", () => {
		const at = (d, h, m) => new Date(2026, 11, d, h, m, 0, 0).getTime();
		expect(nextDailyImageTime("07:00", new Date(2026, 11, 14, 6, 30)).getTime()).to.equal(at(14, 7, 0));
		expect(nextDailyImageTime("07:00", new Date(2026, 11, 14, 7, 0)).getTime()).to.equal(at(15, 7, 0));
		expect(nextDailyImageTime("07:00", new Date(2026, 11, 14, 22, 0)).getTime()).to.equal(at(15, 7, 0));
		expect(nextDailyImageTime("7:05", new Date(2026, 11, 31, 8, 0)).getTime()).to.equal(
			new Date(2027, 0, 1, 7, 5).getTime(),
		);
		expect(nextDailyImageTime("quatsch", new Date(2026, 11, 14, 5, 0)).getTime()).to.equal(at(14, 7, 0));
		// day of the clock change (Europe: last Sunday of March / October)
		const spring = nextDailyImageTime("07:00", new Date(2027, 2, 27, 9, 0));
		expect([spring.getDate(), spring.getHours(), spring.getMinutes()]).to.deep.equal([28, 7, 0]);
		const autumn = nextDailyImageTime("07:00", new Date(2026, 9, 24, 9, 0));
		expect([autumn.getDate(), autumn.getHours(), autumn.getMinutes()]).to.deep.equal([25, 7, 0]);
	});

	it("sends the picture to Telegram as a photo with caption", () => {
		const calls = [];
		const host = { sendTo: (inst, cmd, msg) => calls.push({ inst, cmd, msg }) };
		MESSENGERS.telegram.sendImage(host, "telegram.0", { user: "David" }, { file: "/tmp/a.png", caption: "Hi" });
		expect(calls[0]).to.deep.equal({
			inst: "telegram.0",
			cmd: "send",
			msg: { text: "/tmp/a.png", type: "photo", caption: "Hi", user: "David" },
		});
	});
});
