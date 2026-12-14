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
	const hasTelegram = (native.messengers || []).some(
		r => r.enabled !== false && /^telegram\.\d+$/.test(r.instance || ""),
	);
	const noHourly = (native.hourlyDays ?? 3) < 1;
	const locations = (native.locations || []).map(l => l.name).filter(Boolean);
	// a picture shows the first frame only - animated sets are drawn as their still counterpart anyway
	const iconSet = STILL[native.dailyImageIconSet || ""] ?? (native.dailyImageIconSet || "");

	const sendNow = (): void => {
		setResult(null);
		setBusy(true);
		void socket
			?.sendTo(namespace, "sendDailyImage", {})
			.then((res: { result?: number; error?: string } | undefined) => {
				setResult(
					res?.error
						? { ok: false, text: res.error }
						: { ok: true, text: I18n.t("dailyImageSent", String(res?.result ?? 0)) },
				);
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
					disabled={!enabled}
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
					disabled={!enabled || !locations.length}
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
					disabled={!enabled}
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
					disabled={!enabled}
					onChange={e => onChange({ ...native, dailyImageTheme: e.target.value as "light" | "dark" })}
				>
					<MenuItem value="light">{I18n.t("widgetLight")}</MenuItem>
					<MenuItem value="dark">{I18n.t("widgetDark")}</MenuItem>
				</TextField>
				<Button
					variant="outlined"
					disabled={busy || !hasTelegram}
					onClick={sendNow}
				>
					{I18n.t("dailyImageSendNow")}
				</Button>
			</Box>
			{!hasTelegram && <Alert severity="info">{I18n.t("dailyImageNoMessenger")}</Alert>}
			{noHourly && <Alert severity="warning">{I18n.t("dailyImageNoHourly")}</Alert>}
			{result && <Alert severity={result.ok ? "success" : "error"}>{result.text}</Alert>}
		</Box>
	);
};

export default DailyImagePanel;
