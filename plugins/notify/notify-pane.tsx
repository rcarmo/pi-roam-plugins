// Read-only `NotifySidePane` notification viewer (`~side/rcarmo.notify.pane`) and owner-only
// `NotifySettingsPanel` rendered exclusively inside `Your preferences -> Notify` (`?modal=pi.chrome.me/notify`).

import { Button, IconButton } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	CheckRow,
	ErrorLine,
	type Held,
	NotAvailable,
	RefreshIcon,
	RowList,
	RowNote,
	SettingsIcon,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { NotifyAdmin, type NotifyDeliveryRecord, type NotifyPublicStatus } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./notify.module.css";

const REVISION_READ = ["revision"] as const;

const timeFmt = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

function formatDeliveryStatus(status: NotifyDeliveryRecord["status"]): string {
	switch (status) {
		case "sent":
			return "sent";
		case "suppressed_quiet_hours":
			return "quiet hours";
		case "skipped_unconfigured":
			return "unconfigured";
		case "skipped_disabled_trigger":
			return "trigger off";
		case "failed":
			return "failed";
	}
}

/**
 * Pure read-only notification viewer for `~side/rcarmo.notify.pane`.
 * All channel credentials, trigger toggles, Markdown stripping, and quiet-hour settings live in `Your preferences -> Notify`.
 */
export function NotifySidePane(_props: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const hold = useHeld(NotifyAdmin, {}, REVISION_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.view} data-notify-pane="loading">
				<RowNote>{t("loading")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.view} data-notify-pane="unavailable">
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.view} data-notify-pane="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return <NotifyViewerPanel client={hold.held.plain} revision={hold.held.data.revision} />;
}

export function NotifyViewerPanel({
	client,
	revision,
}: {
	readonly client: Held<typeof NotifyAdmin, typeof REVISION_READ>["plain"];
	readonly revision: number;
}) {
	const { t } = useMessages(messages);
	const [status, setStatus] = useState<NotifyPublicStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

	const load = useCallback(async () => {
		setBusy(true);
		setError(undefined);
		try {
			const next = await client.status({}, BACKGROUND_CONTEXT);
			setStatus(next);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	}, [client]);

	useEffect(() => {
		void revision;
		void load();
	}, [load, revision]);

	const configuredCount = (status?.pushoverConfigured ? 1 : 0) + (status?.webhookConfigured ? 1 : 0);
	const deliveryCount = status?.recentDeliveries.length ?? 0;
	const viewerSummary = status
		? `${deliveryCount} notification${deliveryCount === 1 ? "" : "s"} · ${configuredCount} channel${configuredCount === 1 ? "" : "s"} active`
		: "…";

	return (
		<section aria-label={t("paneTitle")} className={styles.view} data-notify-pane="ready">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-notify-viewer-summary="">
					{viewerSummary}
				</span>

				<div className={styles.headTools}>
					<span data-notify-open-settings="" style={{ display: "contents" }}>
						<IconButton
							aria-label={t("commandOpenSettings")}
							density="compact"
							hierarchy="tertiary"
							onClick={() => openModalRoute(MeModalRoute, ["notify"])}
							title={t("commandOpenSettings")}
						>
							<SettingsIcon />
						</IconButton>
					</span>
					<span data-notify-refresh="" style={{ display: "contents" }}>
						<IconButton
							aria-label={t("refreshButton")}
							density="compact"
							disabled={busy}
							hierarchy="tertiary"
							onClick={() => void load()}
							title={t("refreshButton")}
						>
							<RefreshIcon />
						</IconButton>
					</span>
				</div>
			</header>

			<ErrorLine text={error} />

			<div className={styles.scrollBody}>
				{!status || status.recentDeliveries.length === 0 ? (
					<div className={styles.emptyBox} data-notify-empty="">
						<p className={styles.empty}>{t("emptyDeliveries")}</p>
						{status && configuredCount === 0 ? (
							<p className={styles.empty}>{t("emptyUnconfiguredHint")}</p>
						) : null}
					</div>
				) : (
					<ul className={styles.list} data-notify-deliveries="">
						{status.recentDeliveries.map((d) => {
							const cls =
								d.status === "sent"
									? styles.statusOk
									: d.status === "failed"
										? styles.statusErr
										: styles.statusWarn;
							return (
								<li
									className={styles.deliveryRow}
									data-delivery-status={d.status}
									data-notify-delivery=""
									key={d.id}
								>
									<div className={styles.deliveryHead}>
										<span>
											<span className={styles.deliveryTitle}>{d.title}</span> ·{" "}
											<span className={cls}>{formatDeliveryStatus(d.status)}</span>
										</span>
										<span>{timeFmt.format(d.timestampMs)}</span>
									</div>
									<div className={styles.deliveryMeta}>
										<span>{d.trigger}</span>
										{d.priority !== "normal" ? <span>· {d.priority}</span> : null}
										{d.channels.length > 0 ? <span>· {d.channels.join(", ")}</span> : null}
									</div>
									<span className={styles.deliveryMessage}>{d.message}</span>
									{d.error ? <span className={styles.deliveryError}>{d.error}</span> : null}
								</li>
							);
						})}
					</ul>
				)}
			</div>
		</section>
	);
}

/**
 * Owner-only notification configuration panel rendered exclusively in `Your preferences -> Notify`.
 */
export function NotifySettingsPanel() {
	const { t } = useMessages(messages);
	const hold = useHeld(NotifyAdmin, {}, REVISION_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.settingsWrap} data-notify-settings-panel="loading">
				<RowNote>{t("loadingSettings")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.settingsWrap} data-notify-settings-panel="unavailable">
				<RowNote>{hold.why ?? t("settingsUnavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.settingsWrap} data-notify-settings-panel="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return <NotifyConnectedSettings client={hold.held.plain} revision={hold.held.data.revision} />;
}

export function NotifyConnectedSettings({
	client,
	revision,
}: {
	readonly client: Held<typeof NotifyAdmin, typeof REVISION_READ>["plain"];
	readonly revision: number;
}) {
	const { t } = useMessages(messages);
	const [status, setStatus] = useState<NotifyPublicStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const [testFeedback, setTestFeedback] = useState<string | null>(null);

	// Ephemeral write-only credential inputs (cleared immediately after sealing!)
	const [appToken, setAppToken] = useState("");
	const [userKey, setUserKey] = useState("");
	const [pushoverDevice, setPushoverDevice] = useState("");
	const [webhookUrl, setWebhookUrl] = useState("");
	const [signingSecret, setSigningSecret] = useState("");

	const [quietStart, setQuietStart] = useState("23:00");
	const [quietEnd, setQuietEnd] = useState("07:00");
	const [quietTz, setQuietTz] = useState("UTC");

	const load = useCallback(async () => {
		setBusy(true);
		setError(undefined);
		try {
			const next = await client.status({}, BACKGROUND_CONTEXT);
			setStatus(next);
			setQuietStart(next.quietHours.start);
			setQuietEnd(next.quietHours.end);
			setQuietTz(next.quietHours.timezone);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	}, [client]);

	useEffect(() => {
		void revision;
		void load();
	}, [load, revision]);

	const handleSavePushover = async (e: FormEvent) => {
		e.preventDefault();
		if (!appToken.trim() || !userKey.trim()) return;
		setBusy(true);
		setError(undefined);
		setTestFeedback(null);
		try {
			const next = await client.configure(
				{
					pushover: {
						appToken: appToken.trim(),
						userKey: userKey.trim(),
						...(pushoverDevice.trim() ? { device: pushoverDevice.trim() } : {}),
					},
				},
				BACKGROUND_CONTEXT,
			);
			setAppToken("");
			setUserKey("");
			setPushoverDevice("");
			setStatus(next);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const handleSaveWebhook = async (e: FormEvent) => {
		e.preventDefault();
		if (!webhookUrl.trim()) return;
		setBusy(true);
		setError(undefined);
		setTestFeedback(null);
		try {
			const next = await client.configure(
				{
					webhook: {
						url: webhookUrl.trim(),
						...(signingSecret.trim() ? { signingSecret: signingSecret.trim() } : {}),
					},
				},
				BACKGROUND_CONTEXT,
			);
			setWebhookUrl("");
			setSigningSecret("");
			setStatus(next);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const handleSendTest = async () => {
		setBusy(true);
		setError(undefined);
		setTestFeedback(null);
		try {
			const res = await client.sendTest({}, BACKGROUND_CONTEXT);
			setStatus(res.status);
			const channelSummary = res.delivery.channels.length > 0 ? ` (${res.delivery.channels.join(", ")})` : "";
			setTestFeedback(
				res.delivery.status === "sent"
					? `Test notification sent${channelSummary}.`
					: `Test notification ${formatDeliveryStatus(res.delivery.status)}${res.delivery.error ? ` — ${res.delivery.error}` : "."}`,
			);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const updateTrigger = async (patch: Partial<NotifyPublicStatus["triggers"]>) => {
		if (!status) return;
		setBusy(true);
		setError(undefined);
		try {
			const next = await client.configure({ triggers: { ...status.triggers, ...patch } }, BACKGROUND_CONTEXT);
			setStatus(next);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const updateStripMarkdown = async (stripMarkdown: boolean) => {
		setBusy(true);
		setError(undefined);
		try {
			const next = await client.configure({ stripMarkdown }, BACKGROUND_CONTEXT);
			setStatus(next);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const saveQuietHours = async (enabled: boolean) => {
		setBusy(true);
		setError(undefined);
		try {
			const next = await client.configure(
				{
					quietHours: {
						enabled,
						start: quietStart.trim() || "23:00",
						end: quietEnd.trim() || "07:00",
						timezone: quietTz.trim() || "UTC",
					},
				},
				BACKGROUND_CONTEXT,
			);
			setStatus(next);
			setQuietStart(next.quietHours.start);
			setQuietEnd(next.quietHours.end);
			setQuietTz(next.quietHours.timezone);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const configuredCount = (status?.pushoverConfigured ? 1 : 0) + (status?.webhookConfigured ? 1 : 0);
	const quietDirty =
		status !== null &&
		(quietStart.trim() !== status.quietHours.start ||
			quietEnd.trim() !== status.quietHours.end ||
			quietTz.trim() !== status.quietHours.timezone);

	return (
		<div className={styles.settingsWrap} data-notify-settings-panel="ready">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-notify-summary="">
					{status ? `${configuredCount} channel${configuredCount === 1 ? "" : "s"} sealed` : "…"}
				</span>

				<div className={styles.headTools}>
					<IconButton
						aria-label={t("refreshButton")}
						density="compact"
						disabled={busy}
						hierarchy="tertiary"
						onClick={() => void load()}
						title={t("refreshButton")}
					>
						<RefreshIcon />
					</IconButton>
					<span data-notify-test="" style={{ display: "contents" }}>
						<Button density="compact" disabled={busy} hierarchy="secondary" onClick={() => void handleSendTest()}>
							{t("testButton")}
						</Button>
					</span>
				</div>
			</header>

			{testFeedback ? (
				<p className={styles.testResult} data-notify-test-result="">
					{testFeedback}
				</p>
			) : null}

			<ErrorLine text={error} />

			{/* 1. Pushover channel */}
			<form className={styles.section} onSubmit={(e) => void handleSavePushover(e)}>
				<h3 className={styles.sectionHeading}>
					<span>Pushover (pi.secrets)</span>
					{status?.pushoverHint ? (
						<span className={styles.hintBadge} data-notify-pushover-hint="">
							{status.pushoverHint}
						</span>
					) : null}
				</h3>
				<div className={styles.fieldGrid}>
					<label className={styles.fieldLabel}>
						<span>App token</span>
						<input
							autoComplete="off"
							className={styles.input}
							data-notify-input="pushover-token"
							onChange={(e) => setAppToken(e.target.value)}
							placeholder="azGDORePK8gMaC0Q…"
							type="password"
							value={appToken}
						/>
					</label>
					<label className={styles.fieldLabel}>
						<span>User key</span>
						<input
							autoComplete="off"
							className={styles.input}
							data-notify-input="pushover-user"
							onChange={(e) => setUserKey(e.target.value)}
							placeholder="uQiRzpo4DXghDmr9…"
							type="password"
							value={userKey}
						/>
					</label>
					<label className={styles.fieldLabel}>
						<span>Device (optional)</span>
						<input
							autoComplete="off"
							className={styles.input}
							data-notify-input="pushover-device"
							onChange={(e) => setPushoverDevice(e.target.value)}
							placeholder="iphone"
							value={pushoverDevice}
						/>
					</label>
				</div>
				<div className={styles.rowActions}>
					{status?.pushoverConfigured ? (
						<Button
							className={styles.quiet}
							density="compact"
							disabled={busy}
							hierarchy="tertiary"
							onClick={() => void client.configure({ pushover: null }, BACKGROUND_CONTEXT).then(setStatus)}
							type="button"
						>
							{t("clearPushoverButton")}
						</Button>
					) : null}
					<span data-notify-save-pushover="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={busy || !appToken.trim() || !userKey.trim()}
							hierarchy="secondary"
							type="submit"
						>
							Seal Pushover
						</Button>
					</span>
				</div>
			</form>

			{/* 2. HTTPS Web Push / Webhook channel */}
			<form className={styles.section} onSubmit={(e) => void handleSaveWebhook(e)}>
				<h3 className={styles.sectionHeading}>
					<span>HTTPS Web Push / webhook (pi.secrets)</span>
					{status?.webhookHostHint ? (
						<span className={styles.hintBadge} data-notify-webhook-hint="">
							{status.webhookHostHint}
						</span>
					) : null}
				</h3>
				<div className={styles.fieldGrid}>
					<label className={styles.fieldLabel}>
						<span>HTTPS endpoint URL</span>
						<input
							className={styles.input}
							data-notify-input="webhook-url"
							onChange={(e) => setWebhookUrl(e.target.value)}
							placeholder="https://notify.example.com/hook"
							value={webhookUrl}
						/>
					</label>
					<label className={styles.fieldLabel}>
						<span>HMAC signing secret (optional)</span>
						<input
							autoComplete="off"
							className={styles.input}
							data-notify-input="webhook-secret"
							onChange={(e) => setSigningSecret(e.target.value)}
							placeholder="whsec_…"
							type="password"
							value={signingSecret}
						/>
					</label>
				</div>
				<div className={styles.rowActions}>
					{status?.webhookConfigured ? (
						<Button
							className={styles.quiet}
							density="compact"
							disabled={busy}
							hierarchy="tertiary"
							onClick={() => void client.configure({ webhook: null }, BACKGROUND_CONTEXT).then(setStatus)}
							type="button"
						>
							{t("clearWebhookButton")}
						</Button>
					) : null}
					<span data-notify-save-webhook="" style={{ display: "contents" }}>
						<Button density="compact" disabled={busy || !webhookUrl.trim()} hierarchy="secondary" type="submit">
							Seal endpoint
						</Button>
					</span>
				</div>
			</form>

			{/* 3. Trigger rules, Markdown stripping & quiet hours */}
			{status ? (
				<>
					<div className={styles.section}>
						<RowList>
							<CheckRow
								checked={status.triggers.onFailed}
								data={{ "data-notify-trigger-failed": "" }}
								disabled={busy}
								label={t("triggerFailedLabel")}
								onChange={(next) => void updateTrigger({ onFailed: next })}
							/>
							<CheckRow
								checked={status.triggers.onNeedsYou}
								data={{ "data-notify-trigger-needs-you": "" }}
								disabled={busy}
								label={t("triggerNeedsYouLabel")}
								onChange={(next) => void updateTrigger({ onNeedsYou: next })}
							/>
							<CheckRow
								checked={status.triggers.onCompleted}
								data={{ "data-notify-trigger-completed": "" }}
								disabled={busy}
								label={t("triggerCompletedLabel")}
								onChange={(next) => void updateTrigger({ onCompleted: next })}
							/>
							<CheckRow
								checked={status.stripMarkdown}
								data={{ "data-notify-strip-markdown": "" }}
								description={t("stripMarkdownDescription")}
								disabled={busy}
								label={t("stripMarkdownLabel")}
								onChange={(next) => void updateStripMarkdown(next)}
							/>
						</RowList>
					</div>

					<form
						className={styles.section}
						onSubmit={(e) => {
							e.preventDefault();
							void saveQuietHours(status.quietHours.enabled);
						}}
					>
						<RowList>
							<CheckRow
								checked={status.quietHours.enabled}
								data={{ "data-notify-quiet-enabled": "" }}
								description={`${status.quietHours.start}–${status.quietHours.end} (${status.quietHours.timezone}) — high-priority alerts still deliver.`}
								disabled={busy}
								label={t("quietHoursLabel")}
								onChange={(next) => void saveQuietHours(next)}
							/>
						</RowList>
						<div className={styles.fieldGrid}>
							<label className={styles.fieldLabel}>
								<span>Start (HH:MM)</span>
								<input
									className={styles.input}
									data-notify-input="quiet-start"
									disabled={busy}
									onChange={(e) => setQuietStart(e.target.value)}
									placeholder="23:00"
									value={quietStart}
								/>
							</label>
							<label className={styles.fieldLabel}>
								<span>End (HH:MM)</span>
								<input
									className={styles.input}
									data-notify-input="quiet-end"
									disabled={busy}
									onChange={(e) => setQuietEnd(e.target.value)}
									placeholder="07:00"
									value={quietEnd}
								/>
							</label>
							<label className={styles.fieldLabel}>
								<span>Timezone</span>
								<input
									className={styles.input}
									data-notify-input="quiet-tz"
									disabled={busy}
									onChange={(e) => setQuietTz(e.target.value)}
									placeholder="UTC"
									value={quietTz}
								/>
							</label>
						</div>
						{quietDirty ? (
							<div className={styles.rowActions}>
								<span data-notify-save-quiet="" style={{ display: "contents" }}>
									<Button density="compact" disabled={busy} hierarchy="secondary" type="submit">
										{t("saveQuietButton")}
									</Button>
								</span>
							</div>
						) : null}
					</form>
				</>
			) : null}
		</div>
	);
}
