// Read-only `NotifySidePane` notification viewer (`~side/rcarmo.notify.pane`) with compact Markdown / Plaintext toggle,
// and owner-only `NotifySettingsPanel` rendered exclusively inside `Your preferences -> Notify` (`?modal=pi.chrome.me/notify`).

import { Button, EmptyState, Field, IconButton, Input, SegmentedControl, TextArea } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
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
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { PaneReadCache } from "../../shared/pane-read-cache/cache.ts";
import { RefreshAction } from "../../shared/resource-dashboard/refresh-action.tsx";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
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
const deliveryReads = new PaneReadCache<NotifyPublicStatus>(8);
type ViewerScope = "all" | "session";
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
export function NotifySidePane({ session, conversation }: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const hold = useHeld(NotifyAdmin, {}, REVISION_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.view} data-notify-pane="loading">
				<LoadingStatus label={t("loading")} />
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

	return (
		<NotifyViewerPanel
			client={hold.held.plain}
			key={`${session}/${conversation}`}
			revision={hold.held.data.revision}
			sendTarget={{ session, conversation }}
		/>
	);
}

export function NotifyViewerPanel({
	client,
	revision,
	sendTarget,
}: {
	readonly client: Held<typeof NotifyAdmin, typeof REVISION_READ>["plain"];
	readonly revision: number;
	readonly sendTarget?: SendTarget | undefined;
}) {
	const { t } = useMessages(messages);
	const [prefFormat, setPrefFormat] = usePreference(NotifyLogFormatPreference);
	const [formatPick, setFormatPick] = useState<{ value: NotifyLogFormat; saved: boolean }>();
	const formatAction = useAction();
	// Keep the newest choice visible through overlapping writes, and local to this pane if it was refused.
	const format =
		formatPick !== undefined && (!formatPick.saved || formatAction.pending) ? formatPick.value : prefFormat;

	const [scope, setScope] = useState<ViewerScope>("all");
	const session = scope === "session" ? sendTarget?.session : undefined;
	const [snapshot, setSnapshot] = useState<{ session: typeof session; value: NotifyPublicStatus } | null>(null);
	const [selectedId, setSelectedId] = useState("");
	const loadId = useRef(0);
	const loadAbort = useRef<AbortController | null>(null);
	const status = snapshot && snapshot.session === session ? snapshot.value : null;
	const delivery = session && selectedId ? status?.recentDeliveries.find((row) => row.id === selectedId) : undefined;
	const [busy, setBusy] = useState(true);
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

	const load = useCallback(
		async (force = false) => {
			loadAbort.current?.abort();
			const request = new AbortController();
			loadAbort.current = request;
			const id = ++loadId.current;
			setBusy(true);
			setError(undefined);
			try {
				const next = await deliveryReads.consume(
					client,
					JSON.stringify([session, revision]),
					(signal) =>
						client.status(session === undefined ? {} : { session }, withAbortSignal(signal, BACKGROUND_CONTEXT)),
					{ expiresAt: (at) => at + 10_000, force },
					request.signal,
				);
				if (id !== loadId.current) return;
				setSnapshot({ session, value: next });
				setSelectedId((before) => (next.recentDeliveries.some((row) => row.id === before) ? before : ""));
			} catch (err) {
				if (id === loadId.current) setError(err instanceof Error ? err.message : String(err));
			} finally {
				if (id === loadId.current) setBusy(false);
			}
		},
		[client, revision, session],
	);

	useEffect(() => {
		// A strict-mode remount or immediate scope change can invalidate this read before it starts.
		const pending = loadId.current;
		queueMicrotask(() => {
			if (pending === loadId.current) void load();
		});
		return () => {
			loadId.current++;
			loadAbort.current?.abort();
		};
	}, [load]);

	const sendContext = (): string | null => {
		if (!delivery || busy || error !== undefined) return null;
		// These are transport kinds, not configured hosts or destinations. Never forward title/body/error text.
		const channels = delivery.channels.filter((channel) => channel === "pushover" || channel === "webhook");
		return t(
			"sendDeliveryContext",
			timeFmt.format(delivery.timestampMs),
			formatDeliveryStatus(delivery.status),
			delivery.trigger,
			delivery.priority,
			channels.join(", ") || t("noDeliveryChannel"),
		);
	};

	const configuredCount = (status?.pushoverConfigured ? 1 : 0) + (status?.webhookConfigured ? 1 : 0);
	const deliveryCount = status?.recentDeliveries.length ?? 0;
	const viewerSummary = status ? t("viewerSummary", deliveryCount, configuredCount) : "…";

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

					<span data-notify-refresh="" style={{ display: "contents" }}>
						<RefreshAction label={t("refreshButton")} onClick={() => void load(true)} busy={busy} />
					</span>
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
				</div>
			</header>

			<ErrorLine text={error} />

			<div className={styles.scrollBody}>
				{sendTarget ? (
					<div className={styles.deliveryTools}>
						<SegmentedControl.Root<ViewerScope>
							aria-label={t("deliveryScope")}
							density="compact"
							onValueChange={([next]) => {
								if (!next || next === scope) return;
								loadId.current++;
								setBusy(true);
								setSnapshot(null);
								setSelectedId("");
								setScope(next);
							}}
							value={[scope]}
						>
							<SegmentedControl.Item value="all">{t("scopeAllDeliveries")}</SegmentedControl.Item>
							<SegmentedControl.Item value="session">{t("scopeSessionDeliveries")}</SegmentedControl.Item>
						</SegmentedControl.Root>
						{session && status && status.recentDeliveries.length > 0 ? (
							<div className={styles.deliveryTools}>
								<TargetPicker
									items={[
										{ value: "", label: t("noDelivery") },
										...status.recentDeliveries.map((row) => ({
											value: row.id,
											label: t("deliveryOption", row.title, timeFmt.format(row.timestampMs)),
										})),
									]}
									label={t("pickDelivery")}
									onChange={setSelectedId}
									value={delivery?.id ?? ""}
								/>
								{delivery ? (
									<SendToAgent
										compact
										context={sendContext}
										disabled={busy || error !== undefined}
										key={selectedId}
										source={t("paneTitle")}
										t={t}
										target={sendTarget}
									/>
								) : null}
							</div>
						) : null}
					</div>
				) : null}
				{status === null ? (
					error === undefined ? (
						<LoadingStatus label={t("loading")} />
					) : null
				) : status.recentDeliveries.length === 0 ? (
					<EmptyState.Root data-notify-empty="">
						<EmptyState.Body>
							<EmptyState.Copy>
								<EmptyState.Description>{t("emptyDeliveries")}</EmptyState.Description>
								{configuredCount === 0 ? (
									<EmptyState.Description>{t("emptyUnconfiguredHint")}</EmptyState.Description>
								) : null}
							</EmptyState.Copy>
						</EmptyState.Body>
					</EmptyState.Root>
				) : (
					<ul className={styles.list} data-notify-deliveries="" data-selectable="">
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
				<LoadingStatus label={t("loadingSettings")} />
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
		if (busy || !appToken.trim() || !userKey.trim()) return;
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
		if (busy || !webhookUrl.trim()) return;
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
		if (busy || !status) return;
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
		if (busy) return;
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
					<span>{t("pushoverHeading")}</span>
					{status?.pushoverHint ? (
						<span className={styles.hintBadge} data-notify-pushover-hint="">
							{status.pushoverHint}
						</span>
					) : null}
				</h3>
				<div className={styles.fieldGrid}>
					<Field.Root disabled={busy}>
						<Field.Label>{t("pushoverTokenLabel")}</Field.Label>
						<Input
							autoComplete="off"
							data-notify-input="pushover-token"
							onValueChange={setAppToken}
							type="password"
							value={appToken}
						/>
					</Field.Root>
					<Field.Root disabled={busy}>
						<Field.Label>{t("pushoverUserLabel")}</Field.Label>
						<Input
							autoComplete="off"
							data-notify-input="pushover-user"
							onValueChange={setUserKey}
							type="password"
							value={userKey}
						/>
					</Field.Root>
					<Field.Root disabled={busy}>
						<Field.Label>{t("pushoverDeviceLabel")}</Field.Label>
						<Input
							autoComplete="off"
							data-notify-input="pushover-device"
							onValueChange={setPushoverDevice}
							placeholder="iphone"
							value={pushoverDevice}
						/>
					</Field.Root>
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
							{t("savePushoverButton")}
						</Button>
					</span>
				</div>
			</form>

			{/* 2. HTTPS Web Push / Webhook channel */}
			<form className={styles.section} onSubmit={(e) => void handleSaveWebhook(e)}>
				<h3 className={styles.sectionHeading}>
					<span>{t("webhookHeading")}</span>
					{status?.webhookHostHint ? (
						<span className={styles.hintBadge} data-notify-webhook-hint="">
							{status.webhookHostHint}
						</span>
					) : null}
				</h3>
				<div className={styles.fieldGrid}>
					<Field.Root disabled={busy}>
						<Field.Label>{t("webhookUrlLabel")}</Field.Label>
						<Input
							data-notify-input="webhook-url"
							inputMode="url"
							onValueChange={setWebhookUrl}
							placeholder="https://notify.example.invalid/hook"
							value={webhookUrl}
						/>
					</Field.Root>
					<Field.Root disabled={busy}>
						<Field.Label>{t("webhookSecretLabel")}</Field.Label>
						<Input
							autoComplete="off"
							data-notify-input="webhook-secret"
							onValueChange={setSigningSecret}
							type="password"
							value={signingSecret}
						/>
					</Field.Root>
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
							{t("saveWebhookButton")}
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
							if (summarizerPrompt.trim()) void updateSummarizer({ prompt: summarizerPrompt });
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
								onChange={busy ? undefined : (choice) => void updateSummarizer({ model: choice })}
								onNone={busy ? undefined : () => void updateSummarizer({ model: null })}
								value={status.summarizer.model}
								variant="rows"
							/>
						</RowList>
						<Field.Root disabled={busy}>
							<Field.Label>{t("summarizerPromptLabel")}</Field.Label>
							<TextArea
								data-notify-input="summarizer-prompt"
								maxLength={4000}
								onValueChange={(next) => {
									setSummarizerPrompt(next);
									setPromptEdited(true);
								}}
								rows={3}
								value={summarizerPrompt}
							/>
						</Field.Root>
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
								description={t(
									"quietHoursDescription",
									status.quietHours.start,
									status.quietHours.end,
									status.quietHours.timezone,
								)}
								disabled={busy}
								label={t("quietHoursLabel")}
								onChange={(next) => void saveQuietHours(next)}
							/>
						</RowList>
						<div className={styles.fieldGrid}>
							<Field.Root disabled={busy}>
								<Field.Label>{t("quietStartLabel")}</Field.Label>
								<Input
									data-notify-input="quiet-start"
									onValueChange={setQuietStart}
									placeholder="23:00"
									value={quietStart}
								/>
							</Field.Root>
							<Field.Root disabled={busy}>
								<Field.Label>{t("quietEndLabel")}</Field.Label>
								<Input
									data-notify-input="quiet-end"
									onValueChange={setQuietEnd}
									placeholder="07:00"
									value={quietEnd}
								/>
							</Field.Root>
							<Field.Root disabled={busy}>
								<Field.Label>{t("quietTimezoneLabel")}</Field.Label>
								<Input
									data-notify-input="quiet-tz"
									onValueChange={setQuietTz}
									placeholder="UTC"
									value={quietTz}
								/>
							</Field.Root>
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
