import React from "react";
import { Alert, Box, Button, FormControlLabel, MenuItem, Switch, TextField, Typography } from "@mui/material";
import { I18n } from "@iobroker/adapter-react-v5";
import { OpenMeteoConfig } from "../types";
import { ICON_SETS } from "./IconSetPicker";

const STILL: Record<string, string> = { basmilius_animated: "basmilius", amcharts_animated: "amcharts_static" };
const STILL_SETS = ICON_SETS.filter(s => !STILL[s.value]);

interface Props {
	native: OpenMeteoConfig;
	onChange: (newNative: OpenMeteoConfig) => void;
	/** admin connection, for "send now" */
	socket: any;
	/** e.g. openmeteo-notify.0 */
	namespace: string;
}

/** Daily weather image: a picture of today's forecast sent every morning to the picture-capable messengers */
const DailyImagePanel: React.FC<Props> = ({ native, onChange, socket, namespace }) => {
	const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);
	const [busy, setBusy] = React.useState(false);
	const enabled = !!native.dailyImageEnabled;
	const time = native.dailyImageTime || "07:00";
	// installed Telegram instances (from the running adapter); null = not known yet
	const [telegram, setTelegram] = React.useState<string[] | null>(null);
	React.useEffect(() => {
		let gone = false;
		void socket
			?.sendTo(namespace, "getMessengers", {})
			.then((res: { value: string }[] | undefined) => {
				if (!gone && Array.isArray(res)) {
					setTelegram(res.map(o => o.value).filter(v => /^telegram\.\d+$/.test(v)));
				}
			})
			.catch(() => {
				/* the adapter does not run: the list stays unknown */
			});
		return () => {
			gone = true;
		};
	}, [socket, namespace]);
	const noTelegram = telegram !== null && !telegram.length;
	const instances = telegram || (native.dailyImageInstance ? [native.dailyImageInstance] : []);
	const instance =
		native.dailyImageInstance && instances.includes(native.dailyImageInstance)
			? native.dailyImageInstance
			: instances[0] || "";
	const off = !enabled || noTelegram;
	const noHourly = (native.hourlyDays ?? 3) < 1;
	const locations = (native.locations || []).map(l => l.name).filter(Boolean);
	// a picture shows the first frame only - animated sets are drawn as their still counterpart anyway
	const iconSet = STILL[native.dailyImageIconSet || ""] ?? (native.dailyImageIconSet || "");

	const sendNow = (): void => {
		setResult(null);
		setBusy(true);
		void socket
			?.sendTo(namespace, "sendDailyImage", {
				// the values on the page, so that a change can be tried before saving
				dailyImageLocation: native.dailyImageLocation,
				dailyImageIconSet: native.dailyImageIconSet,
				dailyImageTheme: native.dailyImageTheme,
				dailyImageInstance: instance,
				dailyImageUser: native.dailyImageUser,
				dailyImageChatId: native.dailyImageChatId,
			})
			.then((res: { result?: number; error?: string } | undefined) => {
				setResult(res?.error ? { ok: false, text: res.error } : { ok: true, text: I18n.t("dailyImageSent") });
			})
			.catch((e: Error) => setResult({ ok: false, text: e.message }))
			.finally(() => setBusy(false));
	};

	return (
		<Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
			<Typography variant="h6">{I18n.t("dailyImageHeader")}</Typography>
			<Typography
				variant="body2"
				color="text.secondary"
			>
				{I18n.t("dailyImageIntro")}
			</Typography>
			<Box sx={{ display: "flex", gap: 2, alignItems: "center", flexWrap: "wrap" }}>
				<FormControlLabel
					control={
						<Switch
							checked={enabled}
							disabled={noTelegram}
							onChange={e => onChange({ ...native, dailyImageEnabled: e.target.checked })}
						/>
					}
					label={I18n.t("dailyImageEnabled")}
				/>
				<TextField
					type="time"
					size="small"
					sx={{ width: 140 }}
					label={I18n.t("dailyImageTime")}
					value={time}
					disabled={off}
					onChange={e => onChange({ ...native, dailyImageTime: e.target.value || "07:00" })}
					slotProps={{ inputLabel: { shrink: true } }}
				/>
				<TextField
					select
					size="small"
					sx={{ width: 200 }}
					label={I18n.t("location")}
					value={
						locations.includes(native.dailyImageLocation || "")
							? native.dailyImageLocation
							: locations[0] || ""
					}
					disabled={off || !locations.length}
					onChange={e => onChange({ ...native, dailyImageLocation: e.target.value })}
				>
					{locations.map(n => (
						<MenuItem
							key={n}
							value={n}
						>
							{n}
						</MenuItem>
					))}
				</TextField>
				<TextField
					select
					size="small"
					sx={{ width: 260 }}
					label={I18n.t("iconSet")}
					value={iconSet}
					disabled={off}
					onChange={e => onChange({ ...native, dailyImageIconSet: e.target.value })}
				>
					<MenuItem value="">{I18n.t("dailyImageIconSetInstance")}</MenuItem>
					{STILL_SETS.map(s => (
						<MenuItem
							key={s.value}
							value={s.value}
						>
							{s.label}
						</MenuItem>
					))}
				</TextField>
				<TextField
					select
					size="small"
					sx={{ width: 160 }}
					label={I18n.t("dailyImageTheme")}
					value={native.dailyImageTheme === "dark" ? "dark" : "light"}
					disabled={off}
					onChange={e => onChange({ ...native, dailyImageTheme: e.target.value as "light" | "dark" })}
				>
					<MenuItem value="light">{I18n.t("widgetLight")}</MenuItem>
					<MenuItem value="dark">{I18n.t("widgetDark")}</MenuItem>
				</TextField>
			</Box>
			<Box sx={{ display: "flex", gap: 2, alignItems: "center", flexWrap: "wrap" }}>
				<TextField
					select
					size="small"
					sx={{ width: 200 }}
					label={I18n.t("dailyImageInstance")}
					value={instance}
					disabled={off || !instances.length}
					onChange={e => onChange({ ...native, dailyImageInstance: e.target.value })}
				>
					{instances.map(i => (
						<MenuItem
							key={i}
							value={i}
						>
							{i}
						</MenuItem>
					))}
				</TextField>
				<TextField
					size="small"
					sx={{ width: 200 }}
					label={I18n.t("mf_telegram_user")}
					value={native.dailyImageUser || ""}
					disabled={off}
					onChange={e => onChange({ ...native, dailyImageUser: e.target.value })}
				/>
				<TextField
					size="small"
					sx={{ width: 180 }}
					label={I18n.t("mf_telegram_chatId")}
					value={native.dailyImageChatId || ""}
					disabled={off}
					onChange={e => onChange({ ...native, dailyImageChatId: e.target.value })}
				/>
				<Button
					variant="outlined"
					disabled={busy || off}
					onClick={sendNow}
				>
					{I18n.t("dailyImageSendNow")}
				</Button>
			</Box>
			{noTelegram && <Alert severity="warning">{I18n.t("dailyImageNeedsTelegram")}</Alert>}
			{noHourly && <Alert severity="warning">{I18n.t("dailyImageNoHourly")}</Alert>}
			{result && <Alert severity={result.ok ? "success" : "error"}>{result.text}</Alert>}
		</Box>
	);
};

export default DailyImagePanel;
