// React views for `rcarmo.proxmox`:
// - `ProxmoxClusterMake`: staged secret + pre-make Test Connection form for `rcarmo.proxmox.cluster`.
// - `ProxmoxClusterStatus` & `ProxmoxClusterSettings`: `Edit` vs `Use` read-only settings, `pi.secrets` token management, and Test Connection.
// - `ProxmoxClusterView` & `ProxmoxSidePane`: live cluster dashboard and resource history.

import { Button, Field, Input, Stack, Text } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type WorkspaceId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	CheckRow,
	ErrorLine,
	type Held,
	type MakeProps,
	type MakeState,
	NotAvailable,
	RowHeading,
	RowList,
	RowNote,
	SettingsIcon,
	type ThingSettingsProps,
	type ThingViewProps,
	useAction,
	useHeld,
	useLinks,
	useMakeState,
	useMe,
	useMessages,
	useThing,
	useThings,
	useWatch,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { MetricCell, MetricGrid } from "../../shared/metric-grid/metric-grid.tsx";
import { PaneReadCache, pendingOnly } from "../../shared/pane-read-cache/cache.ts";
import { DashboardAction } from "../../shared/resource-dashboard/dashboard-action.tsx";
import { refreshInterval } from "../../shared/resource-dashboard/refresh.ts";
import { useDashboardRefresh } from "../../shared/resource-dashboard/refresh.web.ts";
import { RefreshAction } from "../../shared/resource-dashboard/refresh-action.tsx";
import resourceStyles from "../../shared/resource-dashboard/resource-dashboard.module.css";
import { useDashboardSend } from "../../shared/resource-dashboard/resource-send.tsx";
import { useDashboardLayout } from "../../shared/resource-dashboard/view-layout.web.ts";
import { ConnectionPreferencesAction } from "../../shared/saved-connection/preferences.web.tsx";
import { useStagedCredential } from "../../shared/saved-connection/staged-credential.web.ts";
import type { SendTarget } from "../../shared/send-to-agent/send-to-agent.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import {
	type ClusterId,
	ClusterKind,
	extractProxmoxHostLabel,
	messages,
	ProxmoxAutoRefreshPreference,
	type ProxmoxClusterInput,
	type ProxmoxClusterOverview,
	type ProxmoxClusterSummary,
	ProxmoxDashboardPreference,
	ProxmoxDefaultTimeframePreference,
	ProxmoxDraft,
	ProxmoxRefreshMinutesPreference,
	parseProxmoxTokenInput,
	type SecretHandle,
	tryNormalizeProxmoxBaseUrl,
	validateProxmoxTokenId,
} from "./contract.ts";
import { GuestConsole } from "./guest-console.web.tsx";
import { EnrolProxmoxGuest } from "./guest-machine.web.tsx";
import { ProxmoxIcon } from "./icon.tsx";
import { GuestMachineLink } from "./machine-link.web.tsx";
import styles from "./proxmox.module.css";
import { Age, Resources } from "./resources.tsx";

export const SUMMARY_READ = ["summary"] as const;
const EMPTY_READ = [] as const;

function formatHealthLine(
	summary: ProxmoxClusterSummary,
	labels: {
		readonly unconfigured: string;
		readonly error: string;
		readonly connected: string;
		readonly unknown: string;
	},
): string {
	if (!summary.tokenConfigured || summary.status.state === "unconfigured") {
		return labels.unconfigured;
	}
	if (summary.status.state === "error") {
		return summary.status.lastError ? `${labels.error} — ${summary.status.lastError}` : labels.error;
	}
	if (summary.status.state === "connected") {
		const parts: string[] = [
			summary.status.pveVersion ? `PVE ${summary.status.pveVersion}` : labels.connected,
			`${summary.status.onlineNodeCount}/${summary.status.nodeCount} nodes`,
			`${summary.status.runningVmCount + summary.status.runningLxcCount}/${summary.status.vmCount + summary.status.lxcCount} running`,
		];
		return parts.join(" · ");
	}
	return labels.unknown;
}

/** One-line status rendered beneath a Proxmox cluster Thing's title in Settings. */
export function ProxmoxClusterStatus({ held }: ThingSettingsProps<typeof ClusterKind, typeof SUMMARY_READ>) {
	const { t } = useMessages(messages);
	const { summary } = held.data;
	return (
		<Text data-proxmox-status={summary.status.state}>
			<span aria-hidden="true" className={styles.dot} data-state={summary.status.state} />
			{formatHealthLine(summary, {
				unconfigured: t("statusUnconfigured"),
				error: t("statusError"),
				connected: t("statusConnected"),
				unknown: t("statusUnknown"),
			})}
		</Text>
	);
}

// ── 1. Make form (`Settings -> Things -> + New -> Proxmox cluster`) ──────────

export function ProxmoxClusterMake({ onState, blocked, prefill }: MakeProps<ProxmoxClusterInput>) {
	const { t } = useMessages(messages);
	const draftHold = useHeld(ProxmoxDraft, {}, EMPTY_READ);
	const draftClient = draftHold.kind === "ready" ? draftHold.held.plain : undefined;
	const stageAction = useAction();

	const [hostInput, setHostInput] = useState(prefill?.baseUrl ?? "");
	const [tokenIdInput, setTokenIdInput] = useState(prefill?.tokenId ?? "");
	const [secretInput, setSecretInput] = useState("");
	const [readOnly, setReadOnly] = useState(prefill?.readOnly ?? true);
	const [allowDestructive, setAllowDestructive] = useState(prefill?.allowDestructive ?? false);

	const staging = useStagedCredential<{
		readonly handle: SecretHandle;
		readonly tokenId: string;
		readonly tokenHint: string;
	}>();
	const staged = staging.value;

	const normalizedUrl = useMemo(() => tryNormalizeProxmoxBaseUrl(hostInput), [hostInput]);
	const proposedName = useMemo(() => {
		if (!normalizedUrl) return "";
		try {
			return new URL(normalizedUrl).hostname;
		} catch {
			return "";
		}
	}, [normalizedUrl]);

	const parsedCandidate = useMemo(() => {
		if (!secretInput.trim()) {
			try {
				return tokenIdInput.trim() ? { tokenId: validateProxmoxTokenId(tokenIdInput), secret: "" } : null;
			} catch {
				return null;
			}
		}
		try {
			return parseProxmoxTokenInput(tokenIdInput, secretInput);
		} catch {
			return null;
		}
	}, [tokenIdInput, secretInput]);

	const stageCredential = () => {
		if (!draftClient || !normalizedUrl || staged || !parsedCandidate?.secret) return;
		const ticket = staging.begin();
		void stageAction.run(async (ctx) => {
			const { tokenHandle, tokenId, tokenHint } = await draftClient.stageToken(
				{ tokenId: parsedCandidate.tokenId, secret: parsedCandidate.secret },
				ctx,
			);
			if (
				staging.finish(ticket, { handle: tokenHandle, tokenId, tokenHint }, () => {
					void draftClient.dropToken({ tokenHandle }, BACKGROUND_CONTEXT).catch(() => undefined);
				})
			) {
				setSecretInput("");
				if (!tokenIdInput.trim()) setTokenIdInput(tokenId);
			}
		});
	};

	useMakeState(onState, (): MakeState<ProxmoxClusterInput> => {
		if (draftHold.kind === "loading" || stageAction.pending) {
			return { kind: "waiting", name: proposedName };
		}
		if (!normalizedUrl) {
			return { kind: "missing", line: t("makeMissingUrl"), name: proposedName };
		}
		const effectiveTokenId = staged?.tokenId ?? parsedCandidate?.tokenId ?? "";
		if (!effectiveTokenId) {
			return { kind: "missing", line: t("makeMissingTokenId"), name: proposedName };
		}
		if (!staged && !secretInput.trim()) {
			return { kind: "missing", line: t("makeMissingSecret"), name: proposedName };
		}
		if (staged) {
			return {
				kind: "ready",
				name: proposedName,
				input: {
					baseUrl: normalizedUrl,
					tokenId: staged.tokenId,
					readOnly,
					allowDestructive,
					tokenHandle: staged.handle,
				},
			};
		}
		return { kind: "missing", line: t("makeStageFirst"), name: proposedName };
	}, [
		draftHold.kind,
		stageAction.pending,
		normalizedUrl,
		proposedName,
		staged,
		parsedCandidate,
		secretInput,
		readOnly,
		allowDestructive,
		t,
	]);

	const busy = blocked || stageAction.pending;

	return (
		<div className={styles.settingsWrap} data-proxmox-make="">
			<RowNote>{t("makeConnectionNext")}</RowNote>
			<div className={styles.fieldGrid}>
				<Field.Root disabled={busy}>
					<Field.Label>{t("hostOrUrlLabel")}</Field.Label>
					<Input
						autoComplete="off"
						data-proxmox-input="make-url"
						onValueChange={(next) => {
							setHostInput(next);
							staging.reset();
						}}
						placeholder={t("hostOrUrlPlaceholder")}
						value={hostInput}
					/>
				</Field.Root>
				<Field.Root disabled={busy}>
					<Field.Label>{t("tokenIdLabel")}</Field.Label>
					<Input
						autoComplete="off"
						data-proxmox-input="make-token-id"
						onValueChange={(next) => {
							setTokenIdInput(next);
							staging.reset();
						}}
						placeholder={t("tokenIdPlaceholder")}
						value={tokenIdInput}
					/>
				</Field.Root>
				<Field.Root disabled={busy}>
					<Field.Label>{t("tokenSecretLabel")}</Field.Label>
					<Input
						autoComplete="off"
						data-proxmox-input="make-secret"
						onValueChange={(next) => {
							setSecretInput(next);
							staging.reset();
						}}
						placeholder={t("tokenSecretPlaceholder")}
						type="password"
						value={secretInput}
					/>
				</Field.Root>
			</div>

			{normalizedUrl ? (
				<p className={styles.urlPreview} data-proxmox-normalized-url="">
					{normalizedUrl}
				</p>
			) : null}

			<RowList>
				<CheckRow
					checked={readOnly}
					data={{ "data-proxmox-make-readonly": "" }}
					description={t("readOnlyModeDescription")}
					disabled={busy}
					label={t("readOnlyModeLabel")}
					onChange={setReadOnly}
				/>
				<CheckRow
					checked={allowDestructive}
					data={{ "data-proxmox-make-destructive": "" }}
					description={t("allowDestructiveDescription")}
					disabled={busy || readOnly}
					label={t("allowDestructiveLabel")}
					onChange={setAllowDestructive}
				/>
			</RowList>

			<div className={styles.rowActions}>
				<Button
					density="compact"
					disabled={busy || !draftClient || !normalizedUrl || Boolean(staged) || !parsedCandidate?.secret}
					hierarchy="secondary"
					pending={stageAction.pending}
					onClick={stageCredential}
					type="button"
				>
					{t("stageCredentialButton")}
				</Button>
			</div>
			{staged && <RowNote>{t("credentialStaged", staged.tokenHint)}</RowNote>}
			<ErrorLine text={stageAction.error} />
		</div>
	);
}

// ── 2. Settings face (`Use` read-only vs `Edit` configuration & `pi.secrets`) ─

export function ProxmoxClusterSettings({
	held,
	workspace,
	thing,
	readOnly: viewReadOnly,
}: ThingSettingsProps<typeof ClusterKind, typeof SUMMARY_READ>) {
	const { t } = useMessages(messages);
	const { summary } = held.data;
	const editing = held.can.edit;
	const config = useWatch(editing?.config);
	const canEdit = !viewReadOnly && editing !== undefined;

	const draftHold = useHeld(ProxmoxDraft, canEdit ? {} : undefined, EMPTY_READ);
	const draftClient = draftHold.kind === "ready" ? draftHold.held.plain : undefined;

	const connAction = useAction(editing);
	const tokenAction = useAction(editing);
	const safetyAction = useAction(editing);

	const [baseUrlInput, setBaseUrlInput] = useState(config?.baseUrl ?? summary.baseUrlHost);
	const [tokenIdInput, setTokenIdInput] = useState(config?.tokenId ?? summary.tokenId);
	const [dirtyConn, setDirtyConn] = useState(false);

	// Ephemeral write-only secret input (immediately cleared after sealing in `pi.secrets`).
	const [secretInput, setSecretInput] = useState("");
	const [notice, setNotice] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);

	useEffect(() => {
		if (!config || dirtyConn) return;
		setBaseUrlInput(config.baseUrl);
		setTokenIdInput(config.tokenId);
	}, [config, dirtyConn]);

	if (!canEdit || !config) {
		return (
			<Stack data-proxmox-settings="readonly" gap="small">
				<RowHeading>{t("connectionHeading")}</RowHeading>
				<RowList>
					<ValueRow
						data={{ "data-proxmox-readonly-host": "" }}
						label={t("hostOrUrlLabel")}
						value={summary.baseUrlHost || "–"}
					/>
					<ValueRow
						data={{ "data-proxmox-readonly-token-id": "" }}
						label={t("tokenIdLabel")}
						value={summary.tokenId || "–"}
					/>
					<ValueRow
						data={{ "data-proxmox-readonly-token-status": "" }}
						label={t("credentialsHeading")}
						value={summary.tokenConfigured ? (summary.tokenHint ?? t("tokenStored")) : t("tokenMissing")}
					/>
					<ValueRow label={t("connectionSkipVerification")} value={summary.allowInsecureTls ? "On" : "Off"} />
					<ValueRow label={t("readOnlyModeLabel")} value={summary.readOnly ? "On" : "Off"} />
					<ValueRow
						label={t("allowDestructiveLabel")}
						value={summary.allowDestructive && !summary.readOnly ? "On" : "Off"}
					/>
				</RowList>
			</Stack>
		);
	}

	const busy = connAction.pending || tokenAction.pending || safetyAction.pending;
	const previewNormalizedUrl = tryNormalizeProxmoxBaseUrl(baseUrlInput);
	const originChanging =
		previewNormalizedUrl !== null && config.tokenConfigured && previewNormalizedUrl !== config.baseUrl;

	const handleSaveConnection = (e: FormEvent) => {
		e.preventDefault();
		setNotice(null);
		void connAction.run(async (ctx) => {
			let stagedHandle: SecretHandle | undefined;
			let effectiveTokenId = tokenIdInput.trim();
			if (secretInput.trim()) {
				if (!draftClient) throw new Error("Secret staging service is not ready yet.");
				const staged = await draftClient.stageToken(
					{
						...(effectiveTokenId ? { tokenId: effectiveTokenId } : {}),
						secret: secretInput.trim(),
					},
					ctx,
				);
				stagedHandle = staged.tokenHandle;
				effectiveTokenId = staged.tokenId;
				setSecretInput("");
			}
			await editing.setConnection(
				{
					baseUrl: baseUrlInput.trim(),
					tokenId: effectiveTokenId,
					...(stagedHandle !== undefined ? { tokenHandle: stagedHandle } : {}),
				},
				ctx,
			);
			setDirtyConn(false);
			setNotice({ ok: true, text: t("savedConnectionNotice") });
		});
	};

	const handleSealToken = (e: FormEvent) => {
		e.preventDefault();
		if (!secretInput.trim() || !draftClient) return;
		setNotice(null);
		void tokenAction.run(async (ctx) => {
			const staged = await draftClient.stageToken(
				{
					...(tokenIdInput.trim() ? { tokenId: tokenIdInput.trim() } : {}),
					secret: secretInput.trim(),
				},
				ctx,
			);
			await editing.setToken(
				{
					tokenId: staged.tokenId,
					tokenHandle: staged.tokenHandle,
				},
				ctx,
			);
			setTokenIdInput(staged.tokenId);
			setSecretInput("");
			setNotice({ ok: true, text: t("sealedTokenNotice") });
		});
	};

	const handleClearToken = () => {
		setNotice(null);
		void tokenAction.run(async (ctx) => {
			await editing.clearToken({}, ctx);
			setNotice({ ok: true, text: t("clearedTokenNotice") });
		});
	};

	return (
		<div className={styles.settingsWrap} data-proxmox-settings="editable">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-proxmox-settings-summary="">
					<span aria-hidden="true" className={styles.dot} data-state={summary.status.state} />
					{config.tokenConfigured ? (config.tokenHint ?? t("tokenStored")) : t("tokenMissing")}
				</span>

				<ConnectionPreferencesAction
					section="proxmox"
					kind={ClusterKind}
					workspace={workspace}
					thing={thing}
					label={t("connectionPreferences")}
					disabled={busy}
				/>
			</header>

			{notice ? (
				<p
					className={notice.ok ? styles.noticeOk : styles.noticeErr}
					data-proxmox-settings-notice={notice.ok ? "ok" : "error"}
				>
					{notice.text}
				</p>
			) : null}

			<ErrorLine text={connAction.error ?? tokenAction.error ?? safetyAction.error} />

			{/* 1. Connection URL and token ID */}
			<form className={styles.section} onSubmit={handleSaveConnection}>
				<h3 className={styles.sectionHeading}>
					<span>{t("connectionHeading")}</span>
					<span className={styles.mutedBadge}>{extractProxmoxHostLabel(config.baseUrl)}</span>
				</h3>
				<div className={styles.fieldGrid}>
					<Field.Root disabled={busy}>
						<Field.Label>{t("hostOrUrlLabel")}</Field.Label>
						<Input
							autoComplete="off"
							data-proxmox-input="settings-url"
							onValueChange={(next) => {
								setBaseUrlInput(next);
								setDirtyConn(true);
							}}
							placeholder={t("hostOrUrlPlaceholder")}
							value={baseUrlInput}
						/>
					</Field.Root>
					<Field.Root disabled={busy}>
						<Field.Label>{t("tokenIdLabel")}</Field.Label>
						<Input
							autoComplete="off"
							data-proxmox-input="settings-token-id"
							onValueChange={(next) => {
								setTokenIdInput(next);
								setDirtyConn(true);
							}}
							placeholder={t("tokenIdPlaceholder")}
							value={tokenIdInput}
						/>
					</Field.Root>
				</div>
				{previewNormalizedUrl ? <p className={styles.urlPreview}>{previewNormalizedUrl}</p> : null}
				{originChanging ? <RowNote>{t("tokenRequiredForNewOrigin")}</RowNote> : null}

				<div className={styles.rowActions}>
					<span data-proxmox-save-connection="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={busy || !baseUrlInput.trim() || !tokenIdInput.trim()}
							hierarchy="secondary"
							type="submit"
						>
							{t("saveConnectionButton")}
						</Button>
					</span>
				</div>
			</form>

			{/* 2. `pi.secrets` API token management */}
			<form className={styles.section} onSubmit={handleSealToken}>
				<h3 className={styles.sectionHeading}>
					<span>{t("credentialsHeading")}</span>
					{config.tokenHint ? (
						<span className={styles.hintBadge} data-proxmox-token-hint="">
							{config.tokenHint}
						</span>
					) : (
						<span className={styles.warnBadge}>{t("tokenMissing")}</span>
					)}
				</h3>
				<Field.Root disabled={busy}>
					<Field.Label>{t("tokenSecretLabel")}</Field.Label>
					<Input
						autoComplete="off"
						data-proxmox-input="settings-secret"
						onValueChange={(next) => setSecretInput(next)}
						placeholder={config.tokenConfigured ? t("replaceTokenPlaceholder") : t("tokenSecretPlaceholder")}
						type="password"
						value={secretInput}
					/>
				</Field.Root>
				<div className={styles.rowActions}>
					{config.tokenConfigured ? (
						<span data-proxmox-clear-token="" style={{ display: "contents" }}>
							<Button
								density="compact"
								disabled={busy}
								hierarchy="tertiary"
								onClick={handleClearToken}
								type="button"
							>
								{t("clearTokenButton")}
							</Button>
						</span>
					) : null}
					<span data-proxmox-seal-token="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={busy || !draftClient || !secretInput.trim()}
							hierarchy="secondary"
							type="submit"
						>
							{config.tokenConfigured ? t("replaceTokenButton") : t("sealTokenButton")}
						</Button>
					</span>
				</div>
			</form>

			{/* 3. Workflow guardrails (`readOnly`, `allowDestructive`) */}
			<div className={styles.section}>
				<h3 className={styles.sectionHeading}>
					<span>{t("safetyHeading")}</span>
				</h3>
				<RowList>
					<CheckRow
						checked={config.readOnly}
						data={{ "data-proxmox-settings-readonly": "" }}
						description={t("readOnlyModeDescription")}
						disabled={busy}
						label={t("readOnlyModeLabel")}
						onChange={(next) => void safetyAction.run((ctx) => editing.setSafety({ readOnly: next }, ctx))}
					/>
					<CheckRow
						checked={config.allowDestructive}
						data={{ "data-proxmox-settings-destructive": "" }}
						description={t("allowDestructiveDescription")}
						disabled={busy || config.readOnly}
						label={t("allowDestructiveLabel")}
						onChange={(next) =>
							void safetyAction.run((ctx) => editing.setSafety({ allowDestructive: next }, ctx))
						}
					/>
				</RowList>
			</div>
		</div>
	);
}

// ── 3. Live Cluster Dashboard (`ClusterView` & `ProxmoxSidePane`) ────────────

const overviewReads = new PaneReadCache<ProxmoxClusterOverview>(0);

export function ProxmoxClusterDashboard({
	workspace,
	thing,
	held,
	compact = false,
	sendTarget,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: ClusterId;
	readonly held: Held<typeof ClusterKind.contract, typeof SUMMARY_READ>;
	readonly compact?: boolean;
	readonly sendTarget?: SendTarget;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { summary } = held.data;
	const useAccess = held.can.use;
	const canEdit = held.can.edit !== undefined;
	const me = useMe();
	const machineLinkEdit = me?.kind === "person" ? held.can.edit : undefined;
	const readinessEdit = me?.kind === "person" && me.owner ? held.can.edit : undefined;
	const readinessSource = useWatch(readinessEdit?.guestReadinessSource);

	const layout = useDashboardLayout(
		ProxmoxDashboardPreference,
		thing,
		Boolean(useAccess && summary.tokenConfigured),
		t("viewLayoutUnavailable"),
	);
	const [refreshMinutes] = usePreference(ProxmoxRefreshMinutesPreference);
	const [autoRefresh] = usePreference(ProxmoxAutoRefreshPreference);
	const [timeframe] = usePreference(ProxmoxDefaultTimeframePreference);
	const interval = refreshInterval(timeframe, refreshMinutes);
	const panel = useRef<HTMLElement>(null);
	const request = useRef<AbortController | null>(null);
	const [inventory, setInventory] = useState<{
		access: NonNullable<typeof useAccess>;
		overview: ProxmoxClusterOverview;
		sourceRevision: typeof readinessSource;
	} | null>(null);
	// Never render inventory from a superseded source, even before effect cleanup runs.
	const overview =
		inventory && inventory.access === useAccess && inventory.sourceRevision === readinessSource
			? inventory.overview
			: null;
	const [historyRefresh, setHistoryRefresh] = useState(0);
	const [readinessRefresh, setReadinessRefresh] = useState(0);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

	const loadOverview = useCallback(
		async (refresh: boolean) => {
			if (!useAccess || !summary.tokenConfigured || request.current) return;
			const running = new AbortController();
			request.current = running;
			setReadinessRefresh((r) => r + 1);
			setBusy(true);
			setError(undefined);
			try {
				const next = await overviewReads.consume(
					useAccess,
					JSON.stringify([thing, refresh, readinessSource !== undefined, readinessSource]),
					(signal) => useAccess.overview({ refresh }, withAbortSignal(signal, BACKGROUND_CONTEXT)),
					pendingOnly,
					running.signal,
				);
				if (running.signal.aborted || request.current !== running) return;
				setInventory({ access: useAccess, overview: next, sourceRevision: readinessSource });
				if (refresh) setHistoryRefresh((r) => r + 1);
			} catch (err) {
				if (!running.signal.aborted) setError(err instanceof Error ? err.message : String(err));
			} finally {
				if (request.current === running) {
					request.current = null;
					setBusy(false);
				}
			}
		},
		[useAccess, summary.tokenConfigured, thing, readinessSource],
	);

	useEffect(() => {
		setInventory(null);
		setBusy(false);
		setError(undefined);
		void loadOverview(false);
		return () => {
			request.current?.abort();
			request.current = null;
		};
	}, [loadOverview]);

	useDashboardRefresh({
		interval,
		panel,
		busy,
		enabled: Boolean(autoRefresh && useAccess && summary.tokenConfigured),
		refresh: () => {
			void loadOverview(true);
		},
	});

	const activeSummary = overview?.summary ?? summary;
	const status = activeSummary.status;
	const statusLabel = t(
		(
			{
				connected: "statusConnected",
				error: "statusError",
				unconfigured: "statusUnconfigured",
				unknown: "statusUnknown",
			} as const
		)[status.state],
	);
	// Unchecked and failed summaries carry placeholder zero counts.
	const hasCounts = !!overview && status.state === "connected";
	const missingCount = busy ? t("metricLoading") : t("metricUnknown");
	const version = status.pveVersion ? `v${status.pveVersion}` : t("metricVersionUnknown");
	const clusterName =
		status.clusterName ??
		(status.pveVersion ? `PVE ${status.pveVersion}` : hasCounts ? t("metricStandalone") : statusLabel);
	const clusterDetail = hasCounts
		? status.quorum === null
			? version
			: t(status.quorum ? "metricQuorate" : "metricNoQuorum", version)
		: undefined;
	const settingsHref = links.href({ kind: "thing", workspace, thing }, { kind: "settings" });
	// Use the header KPI readings, not names, node/guest records, or cluster configuration.
	const sendContext =
		useAccess && summary.tokenConfigured && hasCounts && !busy && !error
			? [
					t(
						"sendClusterCounts",
						`${status.onlineNodeCount}/${status.nodeCount}`,
						`${status.runningVmCount}/${status.vmCount}`,
						`${status.runningLxcCount}/${status.lxcCount}`,
					),
					status.quorum === null ? null : t(status.quorum ? "sendQuorum" : "sendNoQuorum"),
				]
					.filter(Boolean)
					.join("\n")
			: null;

	const { summaryButton, reference } = useDashboardSend({
		target: sendTarget,
		source: t("paneTitle"),
		t,
		scope: t("sendScope", thing),
		summary: sendContext,
		available: Boolean(useAccess && summary.tokenConfigured && overview && !busy && !error),
	});

	return (
		<section
			ref={panel}
			aria-label={t("viewTitle")}
			className={compact ? `${styles.view} ${resourceStyles.compact}` : styles.view}
			data-proxmox-dashboard={compact ? "pane" : "main"}
		>
			<header className={styles.bar}>
				<span className={`${styles.summaryText} ${styles.dashboardSummary}`} data-proxmox-dashboard-summary="">
					<span className={styles.dashboardIdentity}>
						<ProxmoxIcon size={16} />
						<span>{activeSummary.baseUrlHost || t("kindTitle")}</span>
					</span>
					<span>
						<span aria-hidden="true" className={styles.dot} data-state={error ? "error" : status.state} />
						{error ? t("refreshFailed") : busy ? t("refreshing") : statusLabel}
					</span>
					{overview && status.checkedAt !== null ? (
						<Age key={status.checkedAt} at={status.checkedAt} staleAfterSeconds={interval / 1000} />
					) : null}
					{summary.readOnly ? <span className={styles.kindPill}>{t("readOnlyBadge")}</span> : null}
				</span>

				<div className={styles.headTools}>
					{summaryButton}
					<span data-proxmox-refresh="" style={{ display: "contents" }}>
						<RefreshAction
							label={t("refreshButton")}
							onClick={() => {
								void loadOverview(true);
							}}
							busy={busy}
							disabled={!useAccess || !summary.tokenConfigured}
						/>
					</span>
					{canEdit ? (
						<DashboardAction
							label={t("commandOpenSettings")}
							onClick={() => links.open({ kind: "thing", workspace, thing }, { kind: "settings" })}
						>
							<SettingsIcon />
						</DashboardAction>
					) : null}
				</div>
			</header>

			<ErrorLine text={error} />
			<ErrorLine text={layout.error} />

			{!summary.tokenConfigured ? (
				<div className={styles.emptyBox} data-proxmox-unconfigured="">
					<p className={styles.emptyText}>{t("statusUnconfigured")}</p>
					{canEdit ? (
						<RowList>
							<ValueRow href={settingsHref} label={t("credentialsHeading")} value={t("sealTokenButton")} />
						</RowList>
					) : null}
				</div>
			) : (
				<div className={styles.scrollBody}>
					<MetricGrid data={{ "data-proxmox-kpis": "" }}>
						<MetricCell label={t("metricCluster")} value={clusterName} detail={clusterDetail} />
						<MetricCell
							label={t("nodesHeading")}
							value={hasCounts ? `${status.onlineNodeCount}/${status.nodeCount}` : missingCount}
							detail={hasCounts ? t("metricOnline") : undefined}
						/>
						<MetricCell
							label={t("metricQemu")}
							value={hasCounts ? `${status.runningVmCount}/${status.vmCount}` : missingCount}
							detail={hasCounts ? t("metricRunning") : undefined}
						/>
						<MetricCell
							label={t("filterLxc")}
							value={hasCounts ? `${status.runningLxcCount}/${status.lxcCount}` : missingCount}
							detail={hasCounts ? t("metricRunning") : undefined}
						/>
					</MetricGrid>

					{error && !overview ? (
						<p className={styles.emptyText}>{t("noInventory")}</p>
					) : useAccess ? (
						<Resources
							reference={reference}
							layout={layout}
							overview={overview}
							busy={busy}
							access={useAccess}
							refresh={historyRefresh}
							guestControls={
								readinessEdit && readinessSource !== undefined && overview
									? (guest) => {
											const selected = {
												type: guest.type,
												vmid: guest.vmid,
												name: guest.name,
												node: guest.node,
											};
											const key = JSON.stringify([
												readinessSource,
												me?.kind === "person" ? me.person : "",
												workspace,
												thing,
												selected,
											]);
											const consoleAllowed =
												overview.summary.tokenConfigured &&
												!overview.summary.readOnly &&
												overview.summary.allowDestructive;
											return (
												<>
													{consoleAllowed && guest.type === "qemu" && guest.status === "running" && (
														<EnrolProxmoxGuest
															key={`enrol:${key}`}
															workspace={workspace}
															source={thing}
															guest={{ ...selected, type: "qemu" }}
															busy={busy}
														/>
													)}
													{consoleAllowed && guest.status === "running" && (
														<GuestConsole
															access={readinessEdit}
															busy={busy}
															guest={selected}
															sourceRevision={readinessSource}
															key={`console:${key}`}
														/>
													)}
												</>
											);
										}
									: undefined
							}
							machineLink={
								machineLinkEdit &&
								((guest, render) => (
									<GuestMachineLink
										access={machineLinkEdit}
										busy={busy}
										refresh={readinessRefresh}
										readiness={readinessEdit ? readinessSource : undefined}
										render={render}
										guest={{ type: guest.type, vmid: guest.vmid, name: guest.name, node: guest.node }}
										key={JSON.stringify([
											me?.kind === "person" ? me.person : "",
											workspace,
											thing,
											guest.type,
											guest.vmid,
											guest.node,
											guest.name,
											readinessSource,
										])}
										workspace={workspace}
									/>
								))
							}
						/>
					) : null}
				</div>
			)}
		</section>
	);
}

/** Main Thing view (`?view=rcarmo.proxmox.cluster`). */
export function ProxmoxClusterView({
	workspace,
	thing,
	held,
}: ThingViewProps<typeof ClusterKind, typeof SUMMARY_READ>) {
	return <ProxmoxClusterDashboard held={held} key={thing} thing={thing} workspace={workspace} />;
}

function SelectedClusterPaneBody({
	sendTarget,
	clusterId,
}: {
	readonly sendTarget: SendTarget;
	readonly clusterId: ClusterId;
}) {
	const { t } = useMessages(messages);
	const hold = useThing(ClusterKind, sendTarget.session, clusterId, SUMMARY_READ);

	if (hold.kind === "loading") {
		return <LoadingStatus label={t("loading")} />;
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.emptyBox}>
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return <ErrorLine text={hold.error} />;
	}
	return (
		<ProxmoxClusterDashboard
			compact
			held={hold.held}
			sendTarget={sendTarget}
			thing={clusterId}
			workspace={sendTarget.session}
		/>
	);
}

/** Session side-pane (`~side/rcarmo.proxmox.pane`) displaying inherited or local Proxmox clusters. */
export function ProxmoxSidePane({ session, conversation }: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const listHold = useThings(session, { kind: ClusterKind });
	const [selectedClusterId, setSelectedClusterId] = useState<ClusterId | null>(null);

	const usableRows = useMemo(() => {
		if (listHold.kind !== "ready") return [];
		return listHold.rows.filter((row) => !row.hidden && row.ticks.includes("use"));
	}, [listHold]);

	const activeId: ClusterId | null = useMemo(() => {
		if (usableRows.length === 0) return null;
		if (selectedClusterId && usableRows.some((r) => r.thing === selectedClusterId)) {
			return selectedClusterId;
		}
		return usableRows[usableRows.length - 1]!.thing as ClusterId;
	}, [usableRows, selectedClusterId]);

	if (listHold.kind === "loading") {
		return (
			<div className={styles.view} data-proxmox-pane="loading">
				<LoadingStatus label={t("loading")} />
			</div>
		);
	}
	if (listHold.kind === "unavailable") {
		return (
			<div className={styles.view} data-proxmox-pane="unavailable">
				<NotAvailable />
				<RowNote>{listHold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (listHold.kind === "failed") {
		return (
			<div className={styles.view} data-proxmox-pane="failed">
				<ErrorLine text={listHold.error} />
			</div>
		);
	}

	if (usableRows.length === 0 || activeId === null) {
		return (
			<div className={styles.view} data-proxmox-pane="empty">
				<header className={styles.bar}>
					<div className={styles.headTools}>
						<DashboardAction
							label={t("commandOpenSettings")}
							onClick={() => openModalRoute(MeModalRoute, ["proxmox"])}
						>
							<SettingsIcon />
						</DashboardAction>
					</div>
				</header>
				<div className={styles.emptyBox}>
					<p className={styles.emptyText}>{t("noSessionClusters")}</p>
					<p className={styles.emptyText}>{t("noSessionClustersHint")}</p>
				</div>
			</div>
		);
	}

	return (
		<div className={styles.view} data-proxmox-pane="ready">
			{usableRows.length > 1 ? (
				<div className={styles.filterRow} data-proxmox-cluster-switcher="">
					<TargetPicker
						items={usableRows.map((row) => ({ label: row.name, value: row.thing as ClusterId }))}
						label={t("kindTitle")}
						onChange={setSelectedClusterId}
						value={activeId}
					/>
				</div>
			) : null}
			<SelectedClusterPaneBody clusterId={activeId} key={activeId} sendTarget={{ session, conversation }} />
		</div>
	);
}
