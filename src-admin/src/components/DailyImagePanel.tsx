import React from "react";
import { Alert, Box, Button, Checkbox, IconButton, MenuItem, TextField, Tooltip, Typography } from "@mui/material";
import { I18n } from "@iobroker/adapter-react-v5";
import { DailyImageRow, OpenMeteoConfig } from "../types";
import { ICON_SETS } from "./IconSetPicker";

const STILL: Record<string, string> = { basmilius_animated: "basmilius", amcharts_animated: "amcharts_static" };
const STILL_SETS = ICON_SETS.filter(s => !STILL[s.value]);

interface Props {
	native: OpenMeteoConfig;
	onChange: (newNative: OpenMeteoConfig) => void;
	/** admin connection, for the Telegram instances and "send now" */
	socket: any;
	/** e.g. openmeteo-notify.0 */
	namespace: string;
}

/** Daily weather images: one row per picture (time, location, look, Telegram recipient) */
const DailyImagePanel: React.FC<Props> = ({ native, onChange, socket, namespace }) => {
	const [result, setResult] = React.useState<{ row: number; ok: boolean; text: string } | null>(null);
	const [busy, setBusy] = React.useState(-1);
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

	const rows: DailyImageRow[] = native.dailyImages || [];
	const noTelegram = telegram !== null && !telegram.length;
	const noHourly = (native.hourlyDays ?? 3) < 1;
	const locations = (native.locations || []).map(l => l.name).filter(Boolean);
	const setRows = (next: DailyImageRow[]): void => onChange({ ...native, dailyImages: next });
	const setRow = (i: number, patch: Partial<DailyImageRow>): void =>
		setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
	const instancesOf = (r: DailyImageRow): string[] => telegram || (r.instance ? [r.instance] : []);
	const instanceOf = (r: DailyImageRow): string => {
		const list = instancesOf(r);
		return r.instance && list.includes(r.instance) ? r.instance : list[0] || "";
	};
	const locationOf = (r: DailyImageRow): string =>
		r.location && locations.includes(r.location) ? r.location : locations[0] || "";

	const add = (): void => {
		// a new row: the next location that has no picture yet, otherwise the first one
		const used = new Set(rows.map(r => locationOf(r)));
		const location = locations.find(l => !used.has(l)) || locations[0] || "";
		setRows([...rows, { enabled: true, time: "07:00", location, iconSet: "", theme: "light" }]);
	};

	const sendNow = (i: number): void => {
		const r = rows[i];
		setResult(null);
		setBusy(i);
		void socket
			// the values on the page, so that a change can be tried before saving
			?.sendTo(namespace, "sendDailyImage", {
				index: i,
				row: { ...r, location: locationOf(r), instance: instanceOf(r) },
			})
			.then((res: { result?: number; error?: string } | undefined) => {
				setResult(
					res?.error
						? { row: i, ok: false, text: res.error }
						: { row: i, ok: true, text: I18n.t("dailyImageSent") },
				);
			})
			.catch((e: Error) => setResult({ row: i, ok: false, text: e.message }))
			.finally(() => setBusy(-1));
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
			{rows.map((r, i) => (
				<Box
					key={i}
					sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}
				>
					<Tooltip title={I18n.t("messengerActive")}>
						<Checkbox
							checked={r.enabled !== false}
							disabled={noTelegram}
							onChange={e => setRow(i, { enabled: e.target.checked })}
						/>
					</Tooltip>
					<TextField
						type="time"
						size="small"
						sx={{ width: 120 }}
						label={I18n.t("dailyImageTime")}
						value={r.time || "07:00"}
						disabled={noTelegram}
						onChange={e => setRow(i, { time: e.target.value || "07:00" })}
						slotProps={{ inputLabel: { shrink: true } }}
					/>
					<TextField
						select
						size="small"
						sx={{ width: 170 }}
						label={I18n.t("location")}
						value={locationOf(r)}
						disabled={noTelegram || !locations.length}
						onChange={e => setRow(i, { location: e.target.value })}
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
						sx={{ width: 230 }}
						label={I18n.t("iconSet")}
						// a picture shows the first frame only - animated sets are drawn as their still counterpart
						value={STILL[r.iconSet || ""] ?? (r.iconSet || "")}
						disabled={noTelegram}
						onChange={e => setRow(i, { iconSet: e.target.value })}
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
						sx={{ width: 120 }}
						label={I18n.t("dailyImageTheme")}
						value={r.theme === "dark" ? "dark" : "light"}
						disabled={noTelegram}
						onChange={e => setRow(i, { theme: e.target.value as "light" | "dark" })}
					>
						<MenuItem value="light">{I18n.t("widgetLight")}</MenuItem>
						<MenuItem value="dark">{I18n.t("widgetDark")}</MenuItem>
					</TextField>
					<TextField
						select
						size="small"
						sx={{ width: 150 }}
						label={I18n.t("dailyImageInstance")}
						value={instanceOf(r)}
						disabled={noTelegram || !instancesOf(r).length}
						onChange={e => setRow(i, { instance: e.target.value })}
					>
						{instancesOf(r).map(x => (
							<MenuItem
								key={x}
								value={x}
							>
								{x}
							</MenuItem>
						))}
					</TextField>
					<TextField
						size="small"
						sx={{ width: 170 }}
						label={I18n.t("mf_telegram_user")}
						value={r.user || ""}
						disabled={noTelegram}
						onChange={e => setRow(i, { user: e.target.value })}
					/>
					<TextField
						size="small"
						sx={{ width: 150 }}
						label={I18n.t("mf_telegram_chatId")}
						value={r.chatId || ""}
						disabled={noTelegram}
						onChange={e => setRow(i, { chatId: e.target.value })}
					/>
					<Button
						variant="outlined"
						size="small"
						disabled={busy !== -1 || noTelegram}
						onClick={() => sendNow(i)}
					>
						{I18n.t("dailyImageSendNow")}
					</Button>
					<Tooltip title={I18n.t("messengerDelete")}>
						<IconButton
							aria-label={I18n.t("messengerDelete")}
							onClick={() => setRows(rows.filter((_r, j) => j !== i))}
						>
							✕
						</IconButton>
					</Tooltip>
					{result && result.row === i && (
						<Alert
							severity={result.ok ? "success" : "error"}
							sx={{ flexBasis: "100%", ml: 6 }}
						>
							{result.text}
						</Alert>
					)}
				</Box>
			))}
			<Box>
				<Button
					variant="outlined"
					disabled={noTelegram}
					onClick={add}
				>
					+ {I18n.t("dailyImageAdd")}
				</Button>
			</Box>
			{noTelegram && <Alert severity="warning">{I18n.t("dailyImageNeedsTelegram")}</Alert>}
			{noHourly && rows.length > 0 && <Alert severity="warning">{I18n.t("dailyImageNoHourly")}</Alert>}
		</Box>
	);
};

export default DailyImagePanel;
