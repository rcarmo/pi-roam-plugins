// React views for `rcarmo.portainer`:
// - `PortainerEndpointMake`: staged API key + pre-make Test connection form for `rcarmo.portainer.endpoint`.
// - `PortainerEndpointStatus` & `PortainerEndpointSettings`: `Edit` vs `Use` read-only settings, `pi.secrets` API key management, and Test connection.
// - `PortainerEndpointView` & `PortainerSidePane`: live Portainer dashboard (environments, Compose stacks, containers, filters, and disk usage).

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
	useMessages,
	useThing,
	useThings,
	useWatch,
	useWorkspace,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { MetricCell, MetricGrid } from "../../shared/metric-grid/metric-grid.tsx";
import { PaneReadCache, pendingOnly } from "../../shared/pane-read-cache/cache.ts";
import { DashboardAction } from "../../shared/resource-dashboard/dashboard-action.tsx";
import { Freshness } from "../../shared/resource-dashboard/freshness.tsx";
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
	type EndpointId,
	EndpointKind,
	extractPortainerHostLabel,
	messages,
	PortainerAutoRefreshPreference,
	PortainerDashboardPreference,
	PortainerDraft,
	type PortainerEndpointInput,
	type PortainerEndpointSummary,
	type PortainerOverview,
	PortainerRefreshMinutesPreference,
	PortainerRefreshScalePreference,
	parsePortainerApiKeyInput,
	type SecretHandle,
	tryNormalizePortainerBaseUrl,
} from "./contract.ts";
import { HostCards, HostResources } from "./host-resources.tsx";
import { PortainerIcon } from "./icon.tsx";
import { type MachineStart, PortainerMachineAdd } from "./machine.web.tsx";
import { ContainerMachine, PORTAINER_MACHINE_RELEASED } from "./machine-contract.ts";
import { machineSourceProblems } from "./machine-source.ts";
import styles from "./portainer.module.css";

export const SUMMARY_READ = ["summary"] as const;
export const DASHBOARD_READ = ["summary", "connectionStamp"] as const;
const EMPTY_READ = [] as const;

function formatHealthLine(
	summary: PortainerEndpointSummary,
	labels: { unconfigured: string; error: string; connected: string; unknown: string },
): string {
	if (!summary.keyConfigured || summary.status.state === "unconfigured") {
		return labels.unconfigured;
	}
	if (summary.status.state === "error") {
		return summary.status.lastError ? `${labels.error}: ${summary.status.lastError}` : labels.error;
	}
	if (summary.status.state === "connected") {
		const parts: string[] = [];
		if (summary.status.portainerVersion) {
			parts.push(`Portainer ${summary.status.portainerVersion}`);
		} else {
			parts.push(labels.connected);
		}
		parts.push(`${summary.status.onlineEnvironmentCount}/${summary.status.environmentCount} env`);
		parts.push(`${summary.status.runningContainerCount}/${summary.status.containerCount} containers`);
		return parts.join(" · ");
	}
	return labels.unknown;
}

export function PortainerEndpointStatus({ held }: ThingSettingsProps<typeof EndpointKind, typeof SUMMARY_READ>) {
	const { t } = useMessages(messages);
	const { summary } = held.data;
	return (
		<Text data-portainer-status={summary.status.state}>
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

// ── 1. Make form (`Settings -> Things -> + New -> Portainer endpoint`) ───────

export function PortainerEndpointMake({ onState, blocked, prefill }: MakeProps<PortainerEndpointInput>) {
	const { t } = useMessages(messages);
	const draftHold = useHeld(PortainerDraft, {}, EMPTY_READ);
	const draftClient = draftHold.kind === "ready" ? draftHold.held.plain : undefined;
	const stageAction = useAction();

	const [hostInput, setHostInput] = useState(prefill?.baseUrl ?? "");
	const [secretInput, setSecretInput] = useState("");
	const [readOnly, setReadOnly] = useState(prefill?.readOnly ?? true);
	const [allowDestructive, setAllowDestructive] = useState(prefill?.allowDestructive ?? false);

	const staging = useStagedCredential<{ readonly handle: SecretHandle; readonly keyHint: string }>();
	const staged = staging.value;

	const normalizedUrl = useMemo(() => tryNormalizePortainerBaseUrl(hostInput), [hostInput]);
	const proposedName = useMemo(() => {
		if (!normalizedUrl) return "";
		try {
			return new URL(normalizedUrl).hostname;
		} catch {
			return "";
		}
	}, [normalizedUrl]);

	const parsedCandidate = useMemo(() => {
		if (!secretInput.trim()) return null;
		try {
			return parsePortainerApiKeyInput(secretInput);
		} catch {
			return null;
		}
	}, [secretInput]);

	const stageCredential = () => {
		if (!draftClient || !normalizedUrl || staged || !parsedCandidate) return;
		const ticket = staging.begin();
		void stageAction.run(async (ctx) => {
			const { keyHandle, keyHint } = await draftClient.stageKey({ secret: parsedCandidate.apiKey }, ctx);
			if (
				staging.finish(ticket, { handle: keyHandle, keyHint }, () => {
					void draftClient.dropKey({ keyHandle }, BACKGROUND_CONTEXT).catch(() => undefined);
				})
			) {
				setSecretInput("");
			}
		});
	};

	useMakeState(onState, (): MakeState<PortainerEndpointInput> => {
		if (draftHold.kind === "loading" || stageAction.pending) {
			return { kind: "waiting", name: proposedName };
		}
		if (!normalizedUrl) {
			return { kind: "missing", line: t("makeMissingUrl"), name: proposedName };
		}
		if (!staged && !secretInput.trim()) {
			return { kind: "missing", line: t("makeMissingSecret"), name: proposedName };
		}
		if (!staged && !parsedCandidate) {
			return { kind: "missing", line: t("makeInvalidKey"), name: proposedName };
		}
		if (staged) {
			return {
				kind: "ready",
				name: proposedName,
				input: {
					baseUrl: normalizedUrl,
					readOnly,
					allowDestructive,
					keyHandle: staged.handle,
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
		<div className={styles.settingsWrap} data-portainer-make="">
			<RowNote>{t("makeConnectionNext")}</RowNote>
			<RowNote>{t("setupLead")}</RowNote>
			<div className={styles.fieldGrid}>
				<Field.Root disabled={busy}>
					<Field.Label>{t("hostOrUrlLabel")}</Field.Label>
					<Input
						autoComplete="off"
						data-portainer-input="make-url"
						onValueChange={(next) => {
							setHostInput(next);
							staging.reset();
						}}
						placeholder={t("hostOrUrlPlaceholder")}
						value={hostInput}
					/>
					{normalizedUrl ? (
						<Field.Description className={styles.urlPreview} data-portainer-normalized-url="">
							{normalizedUrl}
						</Field.Description>
					) : null}
				</Field.Root>
				<Field.Root disabled={busy}>
					<Field.Label>{t("apiKeyLabel")}</Field.Label>
					<Input
						autoComplete="off"
						data-portainer-input="make-secret"
						onValueChange={(next) => {
							setSecretInput(next);
							staging.reset();
						}}
						placeholder={t("apiKeyPlaceholder")}
						type="password"
						value={secretInput}
					/>
				</Field.Root>
			</div>

			<RowList>
				<CheckRow
					checked={readOnly}
					data={{ "data-portainer-make-readonly": "" }}
					description={t("readOnlyModeDescription")}
					disabled={busy}
					label={t("readOnlyModeLabel")}
					onChange={setReadOnly}
				/>
				<CheckRow
					checked={allowDestructive}
					data={{ "data-portainer-make-destructive": "" }}
					description={t("allowDestructiveDescription")}
					disabled={busy || readOnly}
					label={t("allowDestructiveLabel")}
					onChange={setAllowDestructive}
				/>
			</RowList>

			<div className={styles.rowActions}>
				<Button
					density="compact"
					disabled={busy || !draftClient || !normalizedUrl || Boolean(staged) || !parsedCandidate}
					hierarchy="secondary"
					pending={stageAction.pending}
					onClick={stageCredential}
					type="button"
				>
					{t("stageCredentialButton")}
				</Button>
			</div>
			{staged && <RowNote>{t("credentialStaged", staged.keyHint)}</RowNote>}
			<ErrorLine text={stageAction.error} />
		</div>
	);
}

// ── 2. Settings face (`Use` read-only vs `Edit` configuration & `pi.secrets`) ─

export function PortainerEndpointSettings({
	held,
	workspace,
	thing,
	readOnly: viewReadOnly,
}: ThingSettingsProps<typeof EndpointKind, typeof SUMMARY_READ>) {
	const { t } = useMessages(messages);
	const { summary } = held.data;
	const editing = held.can.edit;
	const config = useWatch(editing?.config);
	const canEdit = !viewReadOnly && editing !== undefined;

	const draftHold = useHeld(PortainerDraft, canEdit ? {} : undefined, EMPTY_READ);
	const draftClient = draftHold.kind === "ready" ? draftHold.held.plain : undefined;

	const connAction = useAction(editing);
	const keyAction = useAction(editing);
	const safetyAction = useAction(editing);

	const [baseUrlInput, setBaseUrlInput] = useState(config?.baseUrl ?? summary.baseUrlHost);
	const [dirtyConn, setDirtyConn] = useState(false);

	// Ephemeral write-only secret input (immediately cleared after sealing in `pi.secrets`).
	const [secretInput, setSecretInput] = useState("");
	const [notice, setNotice] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);

	useEffect(() => {
		if (!config || dirtyConn) return;
		setBaseUrlInput(config.baseUrl);
	}, [config, dirtyConn]);

	if (!canEdit || !config) {
		return (
			<Stack data-portainer-settings="readonly" gap="small">
				<RowHeading>{t("connectionHeading")}</RowHeading>
				<RowList>
					<ValueRow
						data={{ "data-portainer-readonly-host": "" }}
						label={t("hostOrUrlLabel")}
						value={summary.baseUrlHost || "–"}
					/>
					<ValueRow
						data={{ "data-portainer-readonly-key-status": "" }}
						label={t("credentialsHeading")}
						value={summary.keyConfigured ? (summary.keyHint ?? t("keyStored")) : t("keyMissing")}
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

	const busy = connAction.pending || keyAction.pending || safetyAction.pending;
	const previewNormalizedUrl = tryNormalizePortainerBaseUrl(baseUrlInput);
	const destinationChanging =
		previewNormalizedUrl !== null && config.keyConfigured && previewNormalizedUrl !== config.baseUrl;

	const handleSaveConnection = (e: FormEvent) => {
		e.preventDefault();
		setNotice(null);
		void connAction.run(async (ctx) => {
			let stagedHandle: SecretHandle | undefined;
			if (secretInput.trim()) {
				if (!draftClient) throw new Error("Secret staging service is not ready yet.");
				const staged = await draftClient.stageKey({ secret: secretInput.trim() }, ctx);
				stagedHandle = staged.keyHandle;
				setSecretInput("");
			}
			await editing.setConnection(
				{
					baseUrl: baseUrlInput.trim(),
					...(stagedHandle !== undefined ? { keyHandle: stagedHandle } : {}),
				},
				ctx,
			);
			setDirtyConn(false);
			setNotice({ ok: true, text: t("savedConnectionNotice") });
		});
	};

	const handleSealKey = (e: FormEvent) => {
		e.preventDefault();
		if (!secretInput.trim() || !draftClient) return;
		setNotice(null);
		void keyAction.run(async (ctx) => {
			const staged = await draftClient.stageKey({ secret: secretInput.trim() }, ctx);
			await editing.setApiKey({ keyHandle: staged.keyHandle }, ctx);
			setSecretInput("");
			setNotice({ ok: true, text: t("sealedKeyNotice") });
		});
	};

	const handleClearKey = () => {
		setNotice(null);
		void keyAction.run(async (ctx) => {
			await editing.clearApiKey({}, ctx);
			setNotice({ ok: true, text: t("clearedKeyNotice") });
		});
	};

	return (
		<div className={styles.settingsWrap} data-portainer-settings="editable">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-portainer-settings-summary="">
					<span aria-hidden="true" className={styles.dot} data-state={summary.status.state} />
					{config.keyConfigured ? (config.keyHint ?? t("keyStored")) : t("keyMissing")}
				</span>

				<ConnectionPreferencesAction
					section="portainer"
					kind={EndpointKind}
					workspace={workspace}
					thing={thing}
					label={t("connectionPreferences")}
					disabled={busy}
				/>
			</header>

			{notice ? (
				<p
					className={notice.ok ? styles.noticeOk : styles.noticeErr}
					data-portainer-settings-notice={notice.ok ? "ok" : "error"}
				>
					{notice.text}
				</p>
			) : null}

			<ErrorLine text={connAction.error ?? keyAction.error ?? safetyAction.error} />

			{/* 1. Connection URL */}
			<form className={styles.section} onSubmit={handleSaveConnection}>
				<h3 className={styles.sectionHeading}>
					<span>{t("connectionHeading")}</span>
					<span className={styles.mutedBadge}>{extractPortainerHostLabel(config.baseUrl)}</span>
				</h3>
				<Field.Root disabled={busy}>
					<Field.Label>{t("hostOrUrlLabel")}</Field.Label>
					<Input
						autoComplete="off"
						data-portainer-input="settings-url"
						onValueChange={(next) => {
							setBaseUrlInput(next);
							setDirtyConn(true);
						}}
						placeholder={t("hostOrUrlPlaceholder")}
						value={baseUrlInput}
					/>
				</Field.Root>
				{previewNormalizedUrl ? <p className={styles.urlPreview}>{previewNormalizedUrl}</p> : null}
				{destinationChanging ? <RowNote>{t("keyRequiredForNewOrigin")}</RowNote> : null}

				<div className={styles.rowActions}>
					<span data-portainer-save-connection="" style={{ display: "contents" }}>
						<Button density="compact" disabled={busy || !baseUrlInput.trim()} hierarchy="secondary" type="submit">
							{t("saveConnectionButton")}
						</Button>
					</span>
				</div>
			</form>

			{/* 2. `pi.secrets` API key management */}
			<form className={styles.section} onSubmit={handleSealKey}>
				<h3 className={styles.sectionHeading}>
					<span>{t("credentialsHeading")}</span>
					{config.keyHint ? (
						<span className={styles.hintBadge} data-portainer-key-hint="">
							{config.keyHint}
						</span>
					) : (
						<span className={styles.warnBadge}>{t("keyMissing")}</span>
					)}
				</h3>
				<Field.Root disabled={busy}>
					<Field.Label>{t("apiKeyLabel")}</Field.Label>
					<Input
						autoComplete="off"
						data-portainer-input="settings-secret"
						onValueChange={(next) => setSecretInput(next)}
						placeholder={config.keyConfigured ? t("replaceKeyPlaceholder") : t("apiKeyPlaceholder")}
						type="password"
						value={secretInput}
					/>
				</Field.Root>
				<div className={styles.rowActions}>
					{config.keyConfigured ? (
						<span data-portainer-clear-key="" style={{ display: "contents" }}>
							<Button
								density="compact"
								disabled={busy}
								hierarchy="tertiary"
								onClick={handleClearKey}
								type="button"
							>
								{t("clearKeyButton")}
							</Button>
						</span>
					) : null}
					<span data-portainer-seal-key="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={busy || !secretInput.trim() || !draftClient}
							hierarchy="secondary"
							type="submit"
						>
							{config.keyConfigured ? t("replaceKeyButton") : t("sealKeyButton")}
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
						data={{ "data-portainer-settings-readonly": "" }}
						description={t("readOnlyModeDescription")}
						disabled={busy}
						label={t("readOnlyModeLabel")}
						onChange={(next) => void safetyAction.run((ctx) => editing.setSafety({ readOnly: next }, ctx))}
					/>
					<CheckRow
						checked={config.allowDestructive}
						data={{ "data-portainer-settings-destructive": "" }}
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

const overviewReads = new PaneReadCache<PortainerOverview>(0);

// ── 3. Live Dashboard (`EndpointView` & `PortainerSidePane`) ─────────────────

export function PortainerEndpointDashboard({
	workspace,
	thing,
	held,
	compact = false,
	sendTarget,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: EndpointId;
	readonly held: Held<typeof EndpointKind.contract, typeof DASHBOARD_READ>;
	readonly compact?: boolean;
	readonly sendTarget?: SendTarget;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { summary, connectionStamp } = held.data;
	const access = held.can.use;
	const canEdit = held.can.edit !== undefined;
	const destination = useWorkspace(workspace, EMPTY_READ);
	const can = destination.kind === "ready" ? destination.held.can : undefined;
	const makes = useWatch(can?.present?.makes);
	const canOpenMachine =
		PORTAINER_MACHINE_RELEASED &&
		canEdit &&
		can?.make !== undefined &&
		makes?.includes(ContainerMachine.name) === true &&
		machineSourceProblems(summary).length === 0;
	const [machineStart, setMachineStart] = useState<MachineStart>();
	const showMachine = canOpenMachine && machineStart?.workspace === workspace && machineStart.source === thing;
	useEffect(() => {
		if (!showMachine) setMachineStart(undefined);
	}, [showMachine]);
	const openMachine = (environment: number, container?: string) => {
		if (canOpenMachine)
			setMachineStart({ workspace, source: thing, environment, ...(container ? { container } : {}) });
	};
	const layout = useDashboardLayout(
		PortainerDashboardPreference,
		thing,
		Boolean(access && summary.keyConfigured),
		t("viewLayoutUnavailable"),
	);
	const [refreshMinutes] = usePreference(PortainerRefreshMinutesPreference);
	const [autoRefresh] = usePreference(PortainerAutoRefreshPreference);
	const [scale] = usePreference(PortainerRefreshScalePreference);
	const interval = refreshInterval(scale, refreshMinutes);
	const panel = useRef<HTMLElement>(null);
	const detailsId = useId();
	const [selected, setSelected] = useState<number>();
	const connectionKey = JSON.stringify([
		thing,
		summary.baseUrlHost,
		summary.keyConfigured,
		summary.allowInsecureTls,
		summary.keyHint,
		connectionStamp,
	]);
	const [loadedOverview, setOverview] = useState<{ connectionKey: string; overview: PortainerOverview } | null>(null);
	const overview = loadedOverview?.connectionKey === connectionKey ? loadedOverview.overview : null;
	const [refresh, setRefresh] = useState(0);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const request = useRef<AbortController | null>(null);

	const loadOverview = useCallback(
		async (force: boolean, host?: number) => {
			if (!access || !summary.keyConfigured) return;
			if (force && request.current) return;
			request.current?.abort();
			const running = new AbortController();
			request.current = running;
			setBusy(true);
			setError(undefined);
			try {
				const next = await overviewReads.consume(
					access,
					JSON.stringify([connectionKey, host, force]),
					(signal) =>
						access.overview(
							{ refresh: force, ...(host === undefined ? {} : { environmentId: host }) },
							withAbortSignal(signal, BACKGROUND_CONTEXT),
						),
					pendingOnly,
					running.signal,
				);
				if (running.signal.aborted) return;
				setSelected(next.selectedEnvironmentId ?? undefined);
				setOverview({ connectionKey, overview: next });
				if (force) setRefresh((n) => n + 1);
			} catch (err) {
				if (!running.signal.aborted) setError(err instanceof Error ? err.message : String(err));
			} finally {
				if (request.current === running) {
					request.current = null;
					setBusy(false);
				}
			}
		},
		[access, connectionKey, summary.keyConfigured],
	);

	useEffect(() => {
		setSelected(undefined);
		setOverview(null);
		setBusy(false);
		setError(undefined);
		void loadOverview(false);
		return () => {
			request.current?.abort();
			request.current = null;
		};
	}, [loadOverview]);

	const refreshActive = () => {
		void loadOverview(true, selected);
	};
	useDashboardRefresh({
		interval,
		panel,
		busy,
		enabled: Boolean(autoRefresh && access && summary.keyConfigured),
		refresh: refreshActive,
	});
	const selectHost = (id: number) => {
		if (id === selected && !error) return;
		setSelected(id);
		void loadOverview(false, id);
	};

	const activeSummary = overview?.summary ?? summary;
	// A failure published by another view still marks this retained sample as stale.
	const status = summary.status.state === "error" ? summary.status : activeSummary.status;
	const loading = !overview && !error;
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
	const environments = overview?.environments ?? [];
	const host = environments.find((env) => env.id === selected);
	const hostOverview = overview?.selectedEnvironmentId === selected ? overview : null;
	const settingsHref = links.href({ kind: "thing", workspace, thing }, { kind: "settings" });
	// Only the selected, loaded host's visible readings; never copy endpoint/host names or inventory payloads.
	const sendContext =
		access && summary.keyConfigured && !busy && !error && host && hostOverview
			? [
					t("sendHostStatus", host.id, t(host.status)),
					(host.containerCountsKnown ?? Boolean(host.runningContainerCount || host.stoppedContainerCount))
						? t("hostContainers", host.runningContainerCount, host.stoppedContainerCount)
						: null,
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
		available: Boolean(access && summary.keyConfigured && overview && !busy && !error),
	});

	return (
		<section
			ref={panel}
			aria-label={t("viewTitle")}
			className={compact ? `${styles.view} ${resourceStyles.compact}` : styles.view}
			data-portainer-dashboard={compact ? "pane" : "main"}
		>
			<header className={styles.bar}>
				<span className={`${styles.summaryText} ${styles.dashboardSummary}`} data-portainer-dashboard-summary="">
					<span className={styles.dashboardIdentity}>
						<PortainerIcon size={16} />
						<span>{activeSummary.baseUrlHost || t("kindTitle")}</span>
					</span>
					<span>
						<span
							aria-hidden="true"
							className={styles.dot}
							data-state={
								error ? "error" : access && summary.keyConfigured && loading ? "unknown" : status.state
							}
						/>
						{error
							? t("refreshFailed")
							: busy || (access && summary.keyConfigured && loading)
								? t(host && !hostOverview ? "loadingHost" : "refreshing")
								: statusLabel}
					</span>
					{overview && status.checkedAt !== null ? (
						<Freshness
							at={status.checkedAt}
							staleAfterSeconds={interval / 1000}
							label={(age, stale) => t(stale ? "staleAge" : "sampleAge", age)}
						/>
					) : null}
					{activeSummary.readOnly ? <span className={styles.kindPill}>{t("readOnlyBadge")}</span> : null}
				</span>
				<div className={styles.headTools}>
					{summaryButton}
					<span data-portainer-refresh="" style={{ display: "contents" }}>
						<RefreshAction
							label={t("refreshButton")}
							onClick={refreshActive}
							busy={busy}
							disabled={!access || !summary.keyConfigured}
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
			{!summary.keyConfigured ? (
				<div className={styles.emptyBox} data-portainer-unconfigured="">
					<p className={styles.emptyText}>{t("statusUnconfigured")}</p>
					{canEdit ? (
						<RowList>
							<ValueRow href={settingsHref} label={t("credentialsHeading")} value={t("sealKeyButton")} />
						</RowList>
					) : null}
				</div>
			) : access ? (
				<div className={styles.scrollBody}>
					<MetricGrid data={{ "data-portainer-kpis": "" }}>
						<MetricCell
							label={t("metricInstance")}
							value={
								error
									? t("statusError")
									: loading
										? t("metricLoading")
										: status.portainerVersion
											? `v${status.portainerVersion}`
											: statusLabel
							}
						/>
						<MetricCell
							label={t("hostsHeading")}
							value={
								overview
									? `${environments.filter((env) => env.status === "online").length}/${environments.length}`
									: t(loading ? "metricLoading" : "metricUnknown")
							}
							detail={overview ? t("online") : undefined}
						/>
					</MetricGrid>
					{error && !overview ? (
						<p className={styles.emptyText}>{t("noInventory")}</p>
					) : (
						<HostCards
							reference={reference}
							layout={layout.section("hosts")}
							environments={environments}
							selected={selected}
							loading={loading}
							onSelect={selectHost}
							detailId={detailsId}
							onCreateSandbox={canOpenMachine ? openMachine : undefined}
						/>
					)}
					<section
						id={detailsId}
						className={styles.hostDetails}
						hidden={!host}
						aria-label={host ? t("hostDetails", host.name) : undefined}
					>
						{host ? (
							<>
								<div className={styles.itemHead}>
									<h3 className={styles.sectionHeading}>{t("hostDetails", host.name)}</h3>
									{environments.length > 1 ? (
										<span data-portainer-env-picker="">
											<TargetPicker
												items={environments.map((env) => ({
													label: `${env.name} (#${env.id})`,
													value: String(env.id),
												}))}
												label={t("environmentPickerLabel")}
												onChange={(next) => selectHost(Number(next))}
												value={String(host.id)}
											/>
										</span>
									) : null}
								</div>
								{hostOverview ? (
									<HostResources
										reference={reference}
										layout={layout}
										key={host.id}
										overview={hostOverview}
										host={host}
										access={access}
										refresh={refresh}
										onEnrol={canOpenMachine ? (container) => openMachine(host.id, container) : undefined}
									/>
								) : busy ? (
									<LoadingStatus className={styles.emptyText} label={t("loadingHost")} />
								) : (
									<output className={styles.emptyText}>{t("noHostDetail")}</output>
								)}
							</>
						) : null}
					</section>
				</div>
			) : (
				<RowNote>{t("unavailable")}</RowNote>
			)}
			{showMachine && machineStart && (
				<PortainerMachineAdd start={machineStart} onClose={() => setMachineStart(undefined)} />
			)}
		</section>
	);
}

/** Main Thing view (`?view=rcarmo.portainer.endpoint`). */
export function PortainerEndpointView({
	workspace,
	thing,
	held,
}: ThingViewProps<typeof EndpointKind, typeof DASHBOARD_READ>) {
	return <PortainerEndpointDashboard held={held} key={thing} thing={thing} workspace={workspace} />;
}

function SelectedEndpointPaneBody({
	sendTarget,
	endpointId,
}: {
	readonly sendTarget: SendTarget;
	readonly endpointId: EndpointId;
}) {
	const { t } = useMessages(messages);
	const hold = useThing(EndpointKind, sendTarget.session, endpointId, DASHBOARD_READ);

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
		<PortainerEndpointDashboard
			compact
			held={hold.held}
			sendTarget={sendTarget}
			thing={endpointId}
			workspace={sendTarget.session}
		/>
	);
}

/** Session side-pane (`~side/rcarmo.portainer.pane`) displaying inherited or local Portainer endpoints. */
export function PortainerSidePane({ session, conversation }: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const listHold = useThings(session, { kind: EndpointKind });
	const [selectedEndpointId, setSelectedEndpointId] = useState<EndpointId | null>(null);

	const usableRows = useMemo(() => {
		if (listHold.kind !== "ready") return [];
		return listHold.rows.filter((row) => !row.hidden && row.ticks.includes("use"));
	}, [listHold]);

	const activeId: EndpointId | null = useMemo(() => {
		if (usableRows.length === 0) return null;
		if (selectedEndpointId && usableRows.some((r) => r.thing === selectedEndpointId)) {
			return selectedEndpointId;
		}
		return usableRows[usableRows.length - 1]!.thing as EndpointId;
	}, [usableRows, selectedEndpointId]);

	if (listHold.kind === "loading") {
		return (
			<div className={styles.view} data-portainer-pane="loading">
				<LoadingStatus label={t("loading")} />
			</div>
		);
	}
	if (listHold.kind === "unavailable") {
		return (
			<div className={styles.view} data-portainer-pane="unavailable">
				<NotAvailable />
				<RowNote>{listHold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (listHold.kind === "failed") {
		return (
			<div className={styles.view} data-portainer-pane="failed">
				<ErrorLine text={listHold.error} />
			</div>
		);
	}

	if (usableRows.length === 0 || activeId === null) {
		return (
			<div className={styles.view} data-portainer-pane="empty">
				<header className={styles.bar}>
					<div className={styles.headTools}>
						<DashboardAction
							label={t("commandOpenSettings")}
							onClick={() => openModalRoute(MeModalRoute, ["portainer"])}
						>
							<SettingsIcon />
						</DashboardAction>
					</div>
				</header>
				<div className={styles.emptyBox}>
					<p className={styles.emptyText}>{t("noSessionEndpoints")}</p>
					<p className={styles.emptyText}>{t("noSessionEndpointsHint")}</p>
				</div>
			</div>
		);
	}

	return (
		<div className={styles.view} data-portainer-pane="ready">
			{usableRows.length > 1 ? (
				<div className={styles.filterRow} data-portainer-endpoint-switcher="">
					<TargetPicker
						items={usableRows.map((row) => ({ label: row.name, value: row.thing as EndpointId }))}
						label={t("instancePickerLabel")}
						onChange={setSelectedEndpointId}
						value={activeId}
					/>
				</div>
			) : null}
			<SelectedEndpointPaneBody endpointId={activeId} key={activeId} sendTarget={{ session, conversation }} />
		</div>
	);
}
