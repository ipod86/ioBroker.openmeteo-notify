/** a messenger instance that gets the notifications directly; which fields it uses: lib/messengers.js */
export interface MessengerRow {
	enabled: boolean;
	instance: string;
	user?: string;
	chatId?: string;
	phone?: string;
	to?: string;
	device?: string;
	channel?: string;
}

export interface Location {
	name: string;
	lat: number;
	lon: number;
}

export type ChartAttr = "temp" | "feels" | "prob" | "wind" | "hum" | "press" | "uv";

export interface Widget {
	id: string;
	locationName: string;
	days: 5 | 7 | 14;
	variant: "simple" | "detailed" | "chart";
	theme: "light" | "dark" | "custom";
	width: number;
	bgColor: string; // hex '#rrggbb' or 'transparent'
	textBase: string; // hex '#rrggbb'
	hourlyRange?: number; // hours to show from now (default 20)
	hourlyStep?: number; // step in hours (default 2)
	scaleHeader?: number; // header section font scale -5..+5 (default 0)
	scaleDetails?: number; // details section font scale -5..+5 (default 0)
	scaleForecast?: number; // forecast section font scale -5..+5 (default 0)
	showWarnBadge?: boolean; // show blinking badge for active official warnings (default true)
	showMoon?: boolean; // show moon phase overlay on forecast icons (default true)
	nowcast?: boolean; // short-range forecast from the 15-minute data (default true)
	chartShowDetails?: boolean; // chart: show details block below the header (default true)
	chartShowWind?: boolean; // chart: show Beaufort wind row (default true)
	chartView?: "daily" | "hourly" | "dailyOnly"; // chart: start view, or daily only (default daily)
	chartAttrs?: ChartAttr[]; // chart: values offered in the menu, first = start value (default all)
}

export interface WallpaperConfig {
	position: "top-left" | "top-right" | "bottom-left" | "bottom-right";
	showLocation: boolean;
	showTemperature: boolean;
	showWindDirection: boolean;
	showWindSpeed: boolean;
	fontSize: number; // px, 10-100
	textColor: string; // hex '#rrggbb'
	bgColor: string; // hex '#rrggbb'
	bgOpacity: number; // %, 0-100
	edgeMargin: number; // px, 0-100 - Abstand der Anzeige vom Bildschirmrand
	warnEnabled: boolean; // amtliche Warnungen als Text-Banner anzeigen
	warnTextColor: string; // hex '#rrggbb'
	warnFontSize: number; // px, 10-100
	carouselEnabled: boolean; // zwischen mehreren Orten durchblaettern (Pfeile links/rechts)
	// Uhrzeit ist ein eigenstaendiges, unabhaengig positionierbares Element (nicht Teil
	// der Info-Anzeige oben) - eigene Position/Farben/Groesse/Randabstand.
	timeEnabled: boolean;
	timePosition: "top-left" | "top-right" | "bottom-left" | "bottom-right";
	timeTextColor: string; // hex '#rrggbb'
	timeBgColor: string; // hex '#rrggbb'
	timeBgOpacity: number; // %, 0-100
	timeFontSize: number; // px, 10-100
	timeEdgeMargin: number; // px, 0-100
}

export interface OpenMeteoConfig {
	locations: Location[];
	daysCount: number;
	hourlyDays: number;
	temperatureUnit: "celsius" | "fahrenheit";
	windspeedUnit: "kmh" | "ms" | "mph" | "kn";
	precipitationUnit: "mm" | "inch";
	iconSet: "wmo" | "basmilius" | "basmilius_animated" | "amcharts_animated" | "amcharts_static" | "custom";
	updateInterval: number;
	liveUpdateMinutes: number; // 0 = deaktiviert; schneller Takt fuer nur current.* + Wallpaper
	minutelyEnabled: boolean; // 15-Minuten-Vorhersage (minutely_15)
	minutelyInterval: number; // 15 | 30 | 60 Minuten
	minutelyHours: number; // 1-4 Stunden
	minutelyNotify: boolean;
	minutelyNotifyLead: number; // Minuten
	minutelyNotifyThreshold: number; // mm pro 15 Minuten
	enableAirQuality: boolean;
	enableAirQualityHourly: boolean;
	enableAstronomy: boolean;
	enableAstronomyHourly: boolean;
	enableAgriculture: boolean;
	enableAgricultureHourly: boolean;
	enablePollen: boolean;
	enablePollenHourly: boolean;
	enableComfort: boolean;
	enableComfortHourly: boolean;
	warnOfficialFetch: boolean;
	warnOfficial: boolean;
	/** send to the ioBroker notification system (notification manager); missing = on */
	notifyManager?: boolean;
	/** messengers that get the notifications directly */
	messengers?: MessengerRow[];
	/** daily weather image to the picture-capable messengers (Telegram) */
	dailyImageEnabled?: boolean;
	/** local time of the daily image, "HH:MM" */
	dailyImageTime?: string;
	/** light or dark picture; the weather icons are adapted automatically */
	dailyImageTheme?: "light" | "dark";
	/** location name of the daily image; empty or unknown = the first location */
	dailyImageLocation?: string;
	/** icon set of the daily image; empty = the icon set of the instance */
	dailyImageIconSet?: string;
	/** Telegram instance of the daily image; empty = the first one installed */
	dailyImageInstance?: string;
	/** Telegram user or chat of the daily image; empty = everyone who talked to the bot */
	dailyImageUser?: string;
	dailyImageChatId?: string;
	warnOfficialMinLevel: number;
	warnExcludeKeywords: string;
	warnExcludeDisplay: boolean;
	warnIntervalMinutes: number;
	warnNotifyLift: boolean;
	widgets: Widget[];
	warnStorm: boolean;
	warnStormBft: number;
	warnThunderstorm: boolean;
	warnFrost: boolean;
	warnFrostThreshold: number;
	warnLeadHours: number;
	wallpaper: WallpaperConfig;
}
