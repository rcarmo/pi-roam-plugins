// Read-only `NotifySidePane` notification viewer (`~side/rcarmo.notify.pane`) with compact Markdown / Plaintext toggle,
// and owner-only `NotifySettingsPanel` rendered exclusively inside `Your preferences -> Notify` (`?modal=pi.chrome.me/notify`).

import { Button, IconButton, SegmentedControl } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	CheckRow,
	ConfirmSheet,
	ErrorLine,
	type Held,
	NotAvailable,
	RefreshIcon,
	RowList,
	RowNote,
	SettingsIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { CompactMarkdown } from "../../shared/compact-markdown/compact-markdown.tsx";
import {
	DEFAULT_NOTIFY_SUMMARIZER_PROMPT,
	NotifyAdmin,
	type NotifyDeliveryRecord,
	type NotifyLogFormat,
	NotifyLogFormatPreference,
	type NotifyPublicStatus,
	type NotifySummarizerConfig,
	type NotifySummarizerUsage,
} from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./notify.module.css";

const REVISION_READ = ["revision"] as const;
const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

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

function formatSummarizerUsageBadge(usage: NotifySummarizerUsage): string {
	if (usage.calls === 0 && usage.totalTokens === 0) return "0 tokens";
	const parts = [
		`${intFmt.format(usage.calls)} call${usage.calls === 1 ? "" : "s"}`,
		`${intFmt.format(usage.totalTokens)} token${usage.totalTokens === 1 ? "" : "s"}`,
	];
	if (usage.costUSD > 0) {
		parts.push(`$${usage.costUSD < 0.01 ? usage.costUSD.toFixed(4) : usage.costUSD.toFixed(2)}`);
	}
	return parts.join(" · ");
}

/**
 * Pure read-only notification viewer for `~side/rcarmo.notify.pane`.
 * All channel credentials, summarizer settings, trigger toggles, Markdown stripping, quiet hours, and log clearing live in `Your preferences -> Notify`.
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
	const [prefFormat, setPrefFormat] = usePreference(NotifyLogFormatPreference);
	const [formatPick, setFormatPick] = useState<{ value: NotifyLogFormat; saved: boolean }>();
	const formatAction = useAction();
	// Keep the newest choice visible through overlapping writes, and local to this pane if it was refused.
	const format =
		formatPick !== undefined && (!formatPick.saved || formatAction.pending) ? formatPick.value : prefFormat;

	const [status, setStatus] = useState<NotifyPublicStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

	const selectFormat = (next: NotifyLogFormat) => {
		const pick = { value: next, saved: false };
		setFormatPick(pick);
		void formatAction
			.overlap((ctx) => setPrefFormat(next, ctx))
			.then((res) => {
				if (res.kind === "done") setFormatPick((latest) => (latest === pick ? { ...pick, saved: true } : latest));
			});
	};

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
					<SegmentedControl.Root<NotifyLogFormat>
						aria-label={t("formatSwitchLabel")}
						data-notify-format-switch=""
						density="compact"
						onValueChange={([next]) => {
							if (next) selectFormat(next);
						}}
						value={[format]}
					>
						<SegmentedControl.Item data-notify-format="markdown" value="markdown">
							{t("formatMarkdown")}
						</SegmentedControl.Item>
						<SegmentedControl.Item data-notify-format="plain" value="plain">
							{t("formatPlain")}
						</SegmentedControl.Item>
					</SegmentedControl.Root>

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
										{d.summarized ? (
											<span>
												{d.summarizerTokens && d.summarizerTokens > 0
													? `· summarized (${intFmt.format(d.summarizerTokens)} tok)`
													: "· summarized"}
											</span>
										) : null}
									</div>
									{format === "markdown" ? (
										<div data-notify-body="markdown">
											<CompactMarkdown text={d.message} />
										</div>
									) : (
										<div className={styles.deliveryMessage} data-notify-body="plain">
											{d.message}
										</div>
									)}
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
	const [settingsBusy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const [testFeedback, setTestFeedback] = useState<string | null>(null);
	const [confirmClearLog, setConfirmClearLog] = useState(false);
	const [clearingLog, setClearingLog] = useState(false);
	const busy = settingsBusy || clearingLog;
	const logHeading = useRef<HTMLHeadingElement>(null);
	const focusEmptyLog = useRef(false);

	// Ephemeral write-only credential inputs (cleared immediately after sealing!)
	const [appToken, setAppToken] = useState("");
	const [userKey, setUserKey] = useState("");
	const [pushoverDevice, setPushoverDevice] = useState("");
	const [webhookUrl, setWebhookUrl] = useState("");
	const [signingSecret, setSigningSecret] = useState("");

	const [quietStart, setQuietStart] = useState("23:00");
	const [quietEnd, setQuietEnd] = useState("07:00");
	const [quietTz, setQuietTz] = useState("UTC");

	const [summarizerPrompt, setSummarizerPrompt] = useState(DEFAULT_NOTIFY_SUMMARIZER_PROMPT);
	const [promptEdited, setPromptEdited] = useState(false);

	const offeredModels = useSessionModels(status?.piWorkspace, "new");
	const models = offeredModels.kind === "ready" ? offeredModels.rows : undefined;

	const load = useCallback(async () => {
		setBusy(true);
		setError(undefined);
		try {
			const next = await client.status({}, BACKGROUND_CONTEXT);
			setStatus(next);
			setQuietStart(next.quietHours.start);
			setQuietEnd(next.quietHours.end);
			setQuietTz(next.quietHours.timezone);
			setSummarizerPrompt((prev) => (promptEdited ? prev : next.summarizer.prompt));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	}, [client, promptEdited]);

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

	const handleClearLog = async (ctx: Context) => {
		setClearingLog(true);
		try {
			const next = await client.clearDeliveries({}, ctx);
			if (ctx.abortSignal?.aborted) return;
			setStatus(next);
			setError(undefined);
			setTestFeedback(t("clearedLogNotice"));
			focusEmptyLog.current = next.recentDeliveries.length === 0;
		} finally {
			setClearingLog(false);
		}
	};

	const closeClearLog = () => {
		setConfirmClearLog(false);
		if (focusEmptyLog.current) {
			focusEmptyLog.current = false;
			// The sheet must release focus first; its trigger is now disabled.
			requestAnimationFrame(() => logHeading.current?.focus());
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

	const updateSummarizer = async (patch: Partial<NotifySummarizerConfig>) => {
		if (!status) return;
		setBusy(true);
		setError(undefined);
		try {
			const merged: NotifySummarizerConfig = {
				...status.summarizer,
				...patch,
				prompt: (patch.prompt ?? summarizerPrompt).trim() || DEFAULT_NOTIFY_SUMMARIZER_PROMPT,
			};
			const next = await client.configure({ summarizer: merged }, BACKGROUND_CONTEXT);
			setStatus(next);
			setSummarizerPrompt(next.summarizer.prompt);
			setPromptEdited(false);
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
	const logCount = status?.recentDeliveries.length ?? 0;
	const quietDirty =
		status !== null &&
		(quietStart.trim() !== status.quietHours.start ||
			quietEnd.trim() !== status.quietHours.end ||
			quietTz.trim() !== status.quietHours.timezone);
	const promptDirty = status !== null && summarizerPrompt.trim() !== status.summarizer.prompt;
	const promptDiffersFromDefault = summarizerPrompt.trim() !== DEFAULT_NOTIFY_SUMMARIZER_PROMPT;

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

			{/* 3. Optional model-backed notification summarizer, triggers, Markdown stripping, quiet hours & 30-day log */}
			{status ? (
				<>
					<form
						className={styles.section}
						data-notify-summarizer-section=""
						onSubmit={(e) => {
							e.preventDefault();
							void updateSummarizer({ prompt: summarizerPrompt });
						}}
					>
						<h3 className={styles.sectionHeading}>
							<span>{t("summarizerHeading")}</span>
							<span className={styles.mutedBadge} data-notify-summarizer-usage="">
								{formatSummarizerUsageBadge(status.summarizerUsage)}
							</span>
						</h3>
						<RowList data={{ "data-notify-summarizer-rows": "" }}>
							<CheckRow
								checked={status.summarizer.enabled}
								data={{ "data-notify-summarizer-enabled": "" }}
								description={t("summarizerEnableDescription")}
								disabled={busy}
								label={t("summarizerEnableLabel")}
								onChange={(next) => void updateSummarizer({ enabled: next })}
							/>
							<ModelPicker
								models={models}
								onChange={(choice) => void updateSummarizer({ model: choice })}
								onNone={() => void updateSummarizer({ model: null })}
								value={status.summarizer.model}
								variant="rows"
							/>
						</RowList>
						<label className={styles.fieldLabel}>
							<span>{t("summarizerPromptLabel")}</span>
							<textarea
								className={styles.textarea}
								data-notify-input="summarizer-prompt"
								disabled={busy}
								maxLength={4000}
								onChange={(e) => {
									setSummarizerPrompt(e.target.value);
									setPromptEdited(true);
								}}
								rows={3}
								value={summarizerPrompt}
							/>
						</label>
						{promptDiffersFromDefault || promptDirty ? (
							<div className={styles.rowActions}>
								{promptDiffersFromDefault ? (
									<span data-notify-reset-prompt="" style={{ display: "contents" }}>
										<Button
											className={styles.quiet}
											density="compact"
											disabled={busy}
											hierarchy="tertiary"
											onClick={() => void updateSummarizer({ prompt: DEFAULT_NOTIFY_SUMMARIZER_PROMPT })}
											type="button"
										>
											{t("resetPromptButton")}
										</Button>
									</span>
								) : null}
								{promptDirty ? (
									<span data-notify-save-prompt="" style={{ display: "contents" }}>
										<Button
											density="compact"
											disabled={busy || !summarizerPrompt.trim()}
											hierarchy="secondary"
											type="submit"
										>
											{t("savePromptButton")}
										</Button>
									</span>
								) : null}
							</div>
						) : null}
					</form>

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

					<div className={styles.section}>
						<h3 className={styles.sectionHeading} ref={logHeading} tabIndex={-1}>
							<span>{t("clearLogHeading")}</span>
							<span className={styles.mutedBadge} data-notify-log-count="">
								{`${logCount} stored`}
							</span>
						</h3>
						<RowNote>{t("clearLogNote")}</RowNote>
						<div className={styles.rowActions}>
							<span data-notify-clear-log="" style={{ display: "contents" }}>
								<Button
									aria-haspopup="dialog"
									density="compact"
									disabled={busy || logCount === 0}
									hierarchy="secondary"
									onClick={() => setConfirmClearLog(true)}
									semantic="negative"
									type="button"
								>
									{t("clearLogButton")}
								</Button>
							</span>
						</div>
					</div>
				</>
			) : null}
			{confirmClearLog ? (
				<ConfirmSheet
					act={t("clearLogConfirm")}
					onClose={closeClearLog}
					onConfirm={handleClearLog}
					text={t("clearLogConsequence")}
					title={t("clearLogQuestion")}
				/>
			) : null}
		</div>
	);
}
