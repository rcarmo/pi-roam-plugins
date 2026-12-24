// Web facet for `rcarmo.telemetry`: contributes the Graphite / VictoriaMetrics Telemetry session split pane
// (`SessionParts`) with `This instance` vs `All instances` weekly queries, plus `Your preferences -> Telemetry`.

import { Button, IconButton, Stack } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, contribute, defineFacet, Translations, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	CheckRow,
	type Command,
	command,
	DockToRightIcon,
	ErrorLine,
	type Held,
	pageHold,
	RefreshIcon,
	RowHeading,
	RowList,
	RowNote,
	SettingsIcon,
	useAction,
	useCommand,
	useHeld,
	useMe,
	useMessages,
	usePageSlot,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	type SidePartProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { WeeklyCachingChart, WeeklyTokenChart } from "./charts.tsx";
import {
	DEFAULT_CARBON_PORT,
	DEFAULT_INTERVAL_MINUTES,
	DEFAULT_METRIC_PREFIX,
	DEFAULT_QUERY_PORT,
	TelemetryAdmin,
	type TelemetryConfig,
	TelemetryPanePreference,
	type TelemetryQueryScope,
	type TelemetryStatus,
	type TelemetryWeekly,
	telemetryMetricPrefix,
} from "./contract.ts";
import { TelemetryPane, TelemetryScopeSlot } from "./contract.web.ts";
import { TelemetryIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { telemetryPlugin } from "./plugin.ts";
import styles from "./telemetry.module.css";

const STATUS_READ = ["status"] as const;
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

export const OpenTelemetryPaneCommand: Command = {
	id: telemetryPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: TelemetryIcon,
};

export const OpenTelemetryCommand: Command = {
	id: telemetryPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: SettingsIcon,
};

let activePaneOpener: (() => void) | undefined;
const paneOpenerListeners = new Set<() => void>();

function setSessionPaneOpener(fn: (() => void) | undefined): void {
	activePaneOpener = fn;
	for (const listener of paneOpenerListeners) listener();
}

function useSessionPaneOpener(): (() => void) | undefined {
	const [opener, setOpener] = useState<(() => void) | undefined>(() => activePaneOpener);
	useEffect(() => {
		const sync = () => setOpener(() => activePaneOpener);
		paneOpenerListeners.add(sync);
		sync();
		return () => {
			paneOpenerListeners.delete(sync);
		};
	}, []);
	return opener;
}

function makeTelemetrySidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: TelemetryPane,
		title: messages.message("paneTitle"),
		icon: TelemetryIcon,
		component: TelemetrySidePane,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: TelemetrySessionCommands } : {}),
	});
}

const TELEMETRY_MENU_PARTS: readonly SessionPart[] = [makeTelemetrySidePart(true)];
const TELEMETRY_HIDDEN_PARTS: readonly SessionPart[] = [makeTelemetrySidePart(false)];

export default defineFacet((host, self) => {
	let setMenuInParts: ((inMenu: boolean) => void) | undefined;
	contribute(host, telemetryPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(TELEMETRY_MENU_PARTS);
		setMenuInParts = (inMenu) => partsCell.set(inMenu ? TELEMETRY_MENU_PARTS : TELEMETRY_HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	self.contribute(Translations, messages.translations);
	pageHold(self, () => <TelemetryPageHold onMenuChange={(inMenu) => setMenuInParts?.(inMenu)} />);
	command(self, OpenTelemetryPaneCommand);
	command(self, OpenTelemetryCommand);

	preferenceSection(self, {
		name: "telemetry",
		title: messages.message("sectionTitle"),
		icon: TelemetryIcon,
		component: TelemetryPreferenceSection,
	});
});

function TelemetryPageHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const me = useMe();
	const [paneEnabled] = usePreference(TelemetryPanePreference);
	const signedIn = me?.kind === "person";
	const isOwner = me?.kind === "person" && me.owner;
	useCommand(OpenTelemetryCommand, signedIn ? () => openModalRoute(MeModalRoute, ["telemetry"]) : undefined);

	useLayoutEffect(() => {
		onMenuChange(Boolean(isOwner && paneEnabled));
	}, [isOwner, onMenuChange, paneEnabled]);

	return null;
}

function TelemetrySessionCommands({ open }: SideCommandsProps<undefined>) {
	const me = useMe();
	const isOwner = me?.kind === "person" && me.owner;
	useCommand(OpenTelemetryPaneCommand, isOwner ? () => open() : undefined);

	useEffect(() => {
		if (!isOwner) return;
		const handler = () => open();
		setSessionPaneOpener(handler);
		return () => {
			if (activePaneOpener === handler) setSessionPaneOpener(undefined);
		};
	}, [isOwner, open]);

	return null;
}

export function TelemetrySidePane(_props?: Partial<SidePartProps<undefined>>) {
	const { t } = useMessages(messages);
	const me = useMe();
	const isOwner = me?.kind === "person" && me.owner;
	const hold = useHeld(TelemetryAdmin, isOwner ? {} : undefined, STATUS_READ);

	if (!isOwner || hold.kind === "unavailable") {
		return (
			<div className={styles.pane} data-telemetry-pane="unavailable">
				<div className={styles.paneInner}>
					<RowNote>{t("ownerOnly")}</RowNote>
				</div>
			</div>
		);
	}

	if (hold.kind === "loading") {
		return (
			<div className={styles.pane} data-telemetry-pane="loading">
				<div className={styles.paneInner}>
					<RowNote>{t("sectionNote")}</RowNote>
				</div>
			</div>
		);
	}

	if (hold.kind === "failed") {
		return (
			<div className={styles.pane} data-telemetry-pane="failed">
				<div className={styles.paneInner}>
					<ErrorLine text={hold.error} />
				</div>
			</div>
		);
	}

	return <TelemetryChartsView held={hold.held} status={hold.held.data.status} />;
}

export function TelemetryChartsView({
	held,
	status,
}: {
	readonly held: Held<typeof TelemetryAdmin, typeof STATUS_READ>;
	readonly status: TelemetryStatus;
}) {
	const { t } = useMessages(messages);
	const [scope, setScope] = usePageSlot(TelemetryScopeSlot);
	const [weekly, setWeekly] = useState<TelemetryWeekly | null>(null);
	const [loading, setLoading] = useState(false);
	const [queryError, setQueryError] = useState<string | null>(null);
	const inflightRef = useRef<AbortController | null>(null);

	const runQuery = useCallback(
		(targetScope: TelemetryQueryScope, _triggerKey?: string) => {
			inflightRef.current?.abort();
			const controller = new AbortController();
			inflightRef.current = controller;
			setLoading(true);
			setQueryError(null);
			void held.plain
				.queryWeekly({ scope: targetScope }, withAbortSignal(controller.signal, BACKGROUND_CONTEXT))
				.then(
					(result) => {
						if (controller.signal.aborted) return;
						setWeekly(result);
						setLoading(false);
					},
					(err: unknown) => {
						if (controller.signal.aborted) return;
						setQueryError(err instanceof Error ? err.message : String(err));
						setLoading(false);
					},
				);
		},
		[held.plain],
	);

	// Query when the pane mounts, when scope changes, or when host/queryPort/prefix/instance/lastSuccess updates.
	const querySignature = `${status.config.host}|${status.config.queryPort}|${status.config.prefix}|${status.config.instance}|${status.lastSuccess ?? ""}`;
	useEffect(() => {
		runQuery(scope, querySignature);
		return () => {
			inflightRef.current?.abort();
		};
	}, [querySignature, runQuery, scope]);

	const backendLabel =
		weekly?.backend === "victoriametrics"
			? `VictoriaMetrics · ${status.config.host}:${status.config.queryPort}`
			: weekly?.backend === "graphite"
				? `Graphite · ${status.config.host}:${status.config.queryPort}`
				: status.config.host
					? `${status.config.host}:${status.config.queryPort}`
					: "Host not configured";

	return (
		<div aria-busy={loading} className={styles.pane} data-telemetry-pane="ready">
			<div className={styles.paneInner}>
				<header className={styles.paneHeader}>
					<div className={styles.paneTitleGroup}>
						<div className={styles.paneTitleRow}>
							<h2 className={styles.paneTitle}>{t("paneTitle")}</h2>
							<span className={styles.paneMeta} data-telemetry-backend="">
								{backendLabel}
							</span>
						</div>
					</div>
					<div className={styles.paneControls}>
						<fieldset aria-label="Instance scope" className={styles.scopeSwitch} style={{ margin: 0 }}>
							<button
								aria-pressed={scope === "instance"}
								className={styles.scopeOption}
								data-telemetry-scope="instance"
								onClick={() => setScope("instance")}
								title={`${status.config.prefix}.${status.config.instance}`}
								type="button"
							>
								{t("scopeThisInstance")}
							</button>
							<button
								aria-pressed={scope === "all"}
								className={styles.scopeOption}
								data-telemetry-scope="all"
								onClick={() => setScope("all")}
								type="button"
							>
								{t("scopeAllInstances")}
							</button>
						</fieldset>
						<div className={styles.paneActions}>
							<IconButton
								aria-label={t("openSettingsAction")}
								data-telemetry-open-settings=""
								density="compact"
								hierarchy="tertiary"
								onClick={() => openModalRoute(MeModalRoute, ["telemetry"])}
								title={t("openSettingsAction")}
							>
								<SettingsIcon />
							</IconButton>
							<IconButton
								aria-label={t("refreshAction")}
								data-telemetry-refresh-weekly=""
								density="compact"
								disabled={loading}
								hierarchy="tertiary"
								onClick={() => runQuery(scope)}
								title={t("refreshAction")}
							>
								<RefreshIcon />
							</IconButton>
						</div>
					</div>
				</header>

				{queryError ? <ErrorLine text={queryError} /> : null}

				{!status.config.host && (!weekly || weekly.backend === "unconfigured") ? (
					<div className={styles.unconfiguredCard} data-telemetry-unconfigured="">
						<h3 className={styles.chartTitle}>{t("unconfiguredTitle")}</h3>
						<RowNote>{t("unconfiguredNote")}</RowNote>
						<Button
							data-telemetry-configure=""
							hierarchy="primary"
							onClick={() => openModalRoute(MeModalRoute, ["telemetry"])}
							type="button"
						>
							{t("configureButton")}
						</Button>
					</div>
				) : weekly ? (
					<>
						<WeeklyTokenChart weekly={weekly} />
						<WeeklyCachingChart weekly={weekly} />

						<footer className={styles.paneFootnotes}>
							<p className={styles.footnote}>{t("gapFootnote")}</p>
							<p className={styles.footnote}>{t("accountingFootnote")}</p>
						</footer>
					</>
				) : null}
			</div>
		</div>
	);
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${intFmt.format(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function TelemetryPreferenceSection() {
	const { t } = useMessages(messages);
	const hold = useHeld(TelemetryAdmin, {}, STATUS_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.section} data-telemetry-settings="loading">
				<RowNote>{t("sectionNote")}</RowNote>
			</div>
		);
	}

	if (hold.kind === "unavailable") {
		return (
			<div className={styles.section} data-telemetry-settings="unavailable">
				<RowNote>{t("ownerOnly")}</RowNote>
			</div>
		);
	}

	if (hold.kind === "failed") {
		return (
			<div className={styles.section} data-telemetry-settings="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return <TelemetrySettingsForm held={hold.held} status={hold.held.data.status} />;
}

function TelemetrySettingsForm({
	held,
	status,
}: {
	readonly held: Held<typeof TelemetryAdmin, typeof STATUS_READ>;
	readonly status: TelemetryStatus;
}) {
	const { t } = useMessages(messages);
	const openPane = useSessionPaneOpener();
	const [paneEnabled, setPaneEnabled] = usePreference(TelemetryPanePreference);
	const paneAction = useAction();
	const saveAction = useAction(held);
	const testAction = useAction(held);
	const flushAction = useAction(held);
	const discardAction = useAction(held);

	const [enabled, setEnabled] = useState(status.config.enabled);
	const [host, setHost] = useState(status.config.host);
	const [port, setPort] = useState(String(status.config.port || DEFAULT_CARBON_PORT));
	const [queryPort, setQueryPort] = useState(String(status.config.queryPort || DEFAULT_QUERY_PORT));
	const [prefix, setPrefix] = useState(status.config.prefix || DEFAULT_METRIC_PREFIX);
	const [instance, setInstance] = useState(status.config.instance);
	const [intervalMinutes, setIntervalMinutes] = useState(
		String(status.config.intervalMinutes || DEFAULT_INTERVAL_MINUTES),
	);
	const [dirty, setDirty] = useState(false);
	const [confirmingDiscard, setConfirmingDiscard] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);

	useEffect(() => {
		if (dirty) return;
		setEnabled(status.config.enabled);
		setHost(status.config.host);
		setPort(String(status.config.port));
		setQueryPort(String(status.config.queryPort));
		setPrefix(status.config.prefix);
		setInstance(status.config.instance);
		setIntervalMinutes(String(status.config.intervalMinutes));
	}, [dirty, status.config]);

	const draftConfig = (): TelemetryConfig => ({
		enabled,
		host: host.trim(),
		port: Number(port),
		queryPort: Number(queryPort),
		prefix: prefix.trim(),
		instance: instance.trim(),
		intervalMinutes: Number(intervalMinutes),
	});

	const previewPrefix = `${telemetryMetricPrefix({
		prefix: prefix.trim() || DEFAULT_METRIC_PREFIX,
		instance: instance.trim() || "piroam",
	})}.<provider>.<model>`;

	const busy = saveAction.pending || testAction.pending || flushAction.pending || discardAction.pending;
	const hasQueuedWork = status.pendingSeries > 0 || status.queuedBatches > 0;

	const handleSave = (event: FormEvent) => {
		event.preventDefault();
		setNotice(null);
		void saveAction.run(async (ctx) => {
			await held.plain.configure(draftConfig(), ctx);
			setDirty(false);
			setNotice(t("savedNotice"));
		});
	};

	const handleTest = () => {
		setNotice(null);
		void testAction.run(async (ctx) => {
			const res = await held.plain.test(draftConfig(), ctx);
			setNotice(res.queryBackend === "graphite" ? t("testedGraphiteNotice") : t("testedVmNotice"));
		});
	};

	const handleFlush = () => {
		setNotice(null);
		void flushAction.run(async (ctx) => {
			const res = await held.plain.flushNow({}, ctx);
			setNotice(res.flushedBatches > 0 ? t("flushedNotice") : t("flushedEmptyNotice"));
		});
	};

	const handleDiscard = () => {
		setNotice(null);
		void discardAction.run(async (ctx) => {
			await held.plain.discard({ confirmed: true }, ctx);
			setConfirmingDiscard(false);
			setNotice(t("discardedNotice"));
		});
	};

	const activeError =
		paneAction.error ?? saveAction.error ?? testAction.error ?? flushAction.error ?? discardAction.error ?? undefined;

	return (
		<form className={styles.section} data-telemetry-settings="ready" onSubmit={handleSave}>
			<RowNote>{t("sectionNote")}</RowNote>

			{openPane && paneEnabled ? (
				<div className={styles.buttonRow}>
					<Button data-telemetry-open-pane="" hierarchy="secondary" onClick={openPane} type="button">
						<DockToRightIcon />
						{t("openPaneAction")}
					</Button>
				</div>
			) : null}

			<RowList>
				<CheckRow
					checked={paneEnabled}
					data={{ "data-telemetry-pane-checkbox": "" }}
					description={t("enablePaneNote")}
					disabled={paneAction.pending}
					label={t("enablePaneLabel")}
					onChange={(next) => void paneAction.run((ctx) => setPaneEnabled(next, ctx))}
				/>
				<CheckRow
					checked={enabled}
					data={{ "data-telemetry-enable-checkbox": "" }}
					description={t("enableNote")}
					disabled={busy}
					label={t("enableLabel")}
					onChange={(next) => {
						setEnabled(next);
						setDirty(true);
						setNotice(null);
					}}
				/>
			</RowList>

			<div className={styles.formGrid}>
				<label className={`${styles.field} ${styles.fieldWide}`}>
					<span className={styles.label}>{t("hostLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						disabled={busy}
						maxLength={253}
						name="host"
						onChange={(e) => {
							setHost(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						placeholder={t("hostPlaceholder")}
						type="text"
						value={host}
					/>
				</label>

				<label className={styles.field}>
					<span className={styles.label}>{t("portLabel")}</span>
					<input
						className={styles.input}
						disabled={busy}
						max={65535}
						min={1}
						name="port"
						onChange={(e) => {
							setPort(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						required
						type="number"
						value={port}
					/>
				</label>

				<label className={styles.field}>
					<span className={styles.label}>{t("queryPortLabel")}</span>
					<input
						className={styles.input}
						disabled={busy}
						max={65535}
						min={1}
						name="queryPort"
						onChange={(e) => {
							setQueryPort(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						required
						type="number"
						value={queryPort}
					/>
				</label>

				<label className={styles.field}>
					<span className={styles.label}>{t("intervalLabel")}</span>
					<input
						className={styles.input}
						disabled={busy}
						max={60}
						min={1}
						name="intervalMinutes"
						onChange={(e) => {
							setIntervalMinutes(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						required
						type="number"
						value={intervalMinutes}
					/>
				</label>

				<label className={styles.field}>
					<span className={styles.label}>{t("prefixLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						disabled={busy}
						maxLength={64}
						name="prefix"
						onChange={(e) => {
							setPrefix(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						required
						type="text"
						value={prefix}
					/>
				</label>

				<label className={styles.field}>
					<span className={styles.label}>{t("instanceLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						disabled={busy}
						maxLength={80}
						name="instance"
						onChange={(e) => {
							setInstance(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						required
						type="text"
						value={instance}
					/>
				</label>
			</div>

			<div className={styles.previewBox}>
				<span className={styles.label}>{t("previewLabel")}</span>
				<code className={styles.codePath} data-telemetry-preview="">
					{previewPrefix}
				</code>
			</div>

			<RowNote>{t("securityNote")}</RowNote>

			{activeError ? <ErrorLine text={activeError} /> : null}
			{status.lastError && !activeError ? <ErrorLine text={status.lastError} /> : null}
			{notice ? (
				<output className={styles.notice} data-telemetry-notice="">
					{notice}
				</output>
			) : null}

			<div className={styles.buttonRow}>
				<Button
					data-telemetry-save=""
					disabled={busy}
					hierarchy="primary"
					pending={saveAction.pending}
					type="submit"
				>
					{t("saveAction")}
				</Button>
				<Button
					data-telemetry-test=""
					disabled={busy}
					hierarchy="secondary"
					onClick={handleTest}
					pending={testAction.pending}
					type="button"
				>
					{t("testAction")}
				</Button>
				<Button
					data-telemetry-flush=""
					disabled={busy || !status.config.host}
					hierarchy="secondary"
					onClick={handleFlush}
					pending={flushAction.pending}
					type="button"
				>
					{t("flushAction")}
				</Button>
			</div>

			<Stack gap="xSmall">
				<RowHeading>{t("statusHeading")}</RowHeading>
				<RowList>
					<ValueRow
						label={t("stateLabel")}
						value={status.config.enabled ? t("statusEnabled") : t("statusDisabled")}
					/>
					<ValueRow label={t("pendingSeriesLabel")} value={intFmt.format(status.pendingSeries)} />
					<ValueRow
						label={t("queuedBatchesLabel")}
						value={`${intFmt.format(status.queuedBatches)} (${formatBytes(status.queuedBytes)})`}
					/>
					<ValueRow label={t("droppedBatchesLabel")} value={intFmt.format(status.droppedBatches)} />
					<ValueRow
						label={t("lastDeliveryLabel")}
						value={status.lastSuccess ? dateFmt.format(new Date(status.lastSuccess)) : t("lastDeliveryNever")}
					/>
				</RowList>
				<RowNote>{t("retentionNote")}</RowNote>
			</Stack>

			{hasQueuedWork ? (
				<div className={styles.buttonRow}>
					{confirmingDiscard ? (
						<>
							<Button
								data-telemetry-confirm-discard=""
								disabled={busy}
								hierarchy="secondary"
								onClick={handleDiscard}
								pending={discardAction.pending}
								semantic="negative"
								type="button"
							>
								{t("confirmDiscardAction")}
							</Button>
							<Button
								data-telemetry-cancel-discard=""
								disabled={busy}
								hierarchy="secondary"
								onClick={() => setConfirmingDiscard(false)}
								type="button"
							>
								{t("cancelDiscardAction")}
							</Button>
						</>
					) : (
						<Button
							data-telemetry-discard=""
							disabled={busy}
							hierarchy="secondary"
							onClick={() => setConfirmingDiscard(true)}
							type="button"
						>
							{t("discardAction")}
						</Button>
					)}
				</div>
			) : null}
		</form>
	);
}
