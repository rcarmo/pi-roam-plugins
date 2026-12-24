// React views for `rcarmo.portainer`:
// - `PortainerEndpointMake`: staged API key + pre-make Test connection form for `rcarmo.portainer.endpoint`.
// - `PortainerEndpointStatus` & `PortainerEndpointSettings`: `Edit` vs `Use` read-only settings, `pi.secrets` API key management, and Test connection.
// - `PortainerEndpointView` & `PortainerSidePane`: live Portainer dashboard (environments, Compose stacks, containers, filters, and disk usage).

import { Button, Dropdown, IconButton, SegmentedControl, Stack, Text } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	CheckRow,
	ErrorLine,
	type Held,
	type MakeProps,
	type MakeState,
	NotAvailable,
	RefreshIcon,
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
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type EndpointId,
	EndpointKind,
	extractPortainerHostLabel,
	messages,
	type PortainerConnectionTestResult,
	type PortainerContainerFilter,
	PortainerDefaultFilterPreference,
	PortainerDraft,
	type PortainerEndpointInput,
	type PortainerEndpointSummary,
	type PortainerOverview,
	parsePortainerApiKeyInput,
	type SecretHandle,
	tryNormalizePortainerBaseUrl,
} from "./contract.ts";
import { PortainerIcon } from "./icon.tsx";
import styles from "./portainer.module.css";

export const SUMMARY_READ = ["summary"] as const;
const EMPTY_READ = [] as const;

const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

function formatBytesCompact(bytes: number | null | undefined): string {
	if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "–";
	const units = ["B", "KiB", "MiB", "GiB", "TiB"];
	let val = bytes;
	let idx = 0;
	while (val >= 1024 && idx < units.length - 1) {
		val /= 1024;
		idx += 1;
	}
	return `${val >= 100 || idx === 0 ? intFmt.format(val) : val.toFixed(1)} ${units[idx]}`;
}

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
	const testAction = useAction();

	const [hostInput, setHostInput] = useState(prefill?.baseUrl ?? "");
	const [secretInput, setSecretInput] = useState("");
	const [allowInsecureTls, setAllowInsecureTls] = useState(prefill?.allowInsecureTls ?? false);
	const [readOnly, setReadOnly] = useState(prefill?.readOnly ?? true);
	const [allowDestructive, setAllowDestructive] = useState(prefill?.allowDestructive ?? false);

	const [staged, setStaged] = useState<{
		readonly handle: SecretHandle;
		readonly keyHint: string;
	} | null>(null);
	const [testResult, setTestResult] = useState<PortainerConnectionTestResult | null>(null);
	const [saveAnyway, setSaveAnyway] = useState(false);
	const ticketRef = useRef(0);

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

	const invalidateDraftTest = () => {
		ticketRef.current += 1;
		if (staged && draftClient)
			void draftClient.dropKey({ keyHandle: staged.handle }, BACKGROUND_CONTEXT).catch(() => undefined);
		setStaged(null);
		setTestResult(null);
		setSaveAnyway(false);
	};

	const handleTestConnection = () => {
		if (!draftClient || !normalizedUrl || (!staged && !parsedCandidate)) return;
		const ticket = ++ticketRef.current;
		setSaveAnyway(false);
		void testAction.run(async (ctx) => {
			let next = staged;
			if (next === null) {
				if (!parsedCandidate) return;
				const { keyHandle, keyHint } = await draftClient.stageKey({ secret: parsedCandidate.apiKey }, ctx);
				next = { handle: keyHandle, keyHint };
			}
			if (ticket !== ticketRef.current) {
				if (!staged) await draftClient.dropKey({ keyHandle: next.handle }, ctx);
				return;
			}
			setStaged(next);
			const probe = await draftClient.testDraft(
				{
					baseUrl: normalizedUrl,
					allowInsecureTls,
					keyHandle: next.handle,
				},
				ctx,
			);
			if (ticket !== ticketRef.current) return;
			setTestResult(probe);
		});
	};

	useMakeState(onState, (): MakeState<PortainerEndpointInput> => {
		if (draftHold.kind === "loading" || testAction.pending) {
			return { kind: "waiting", name: proposedName };
		}
		if (!normalizedUrl) {
			return { kind: "missing", line: t("makeMissingUrl"), name: proposedName };
		}
		if (!staged && !secretInput.trim()) {
			return { kind: "missing", line: t("makeMissingSecret"), name: proposedName };
		}
		if (staged && (testResult?.ok === true || saveAnyway)) {
			return {
				kind: "ready",
				name: proposedName,
				input: {
					baseUrl: normalizedUrl,
					allowInsecureTls,
					readOnly,
					allowDestructive,
					keyHandle: staged.handle,
				},
			};
		}
		return { kind: "missing", line: t("makeTestFirst"), name: proposedName };
	}, [
		draftHold.kind,
		testAction.pending,
		normalizedUrl,
		proposedName,
		staged,
		secretInput,
		testResult,
		saveAnyway,
		allowInsecureTls,
		readOnly,
		allowDestructive,
		t,
	]);

	const busy = blocked || testAction.pending;

	return (
		<div className={styles.settingsWrap} data-portainer-make="">
			<div className={styles.fieldGrid}>
				<label className={styles.fieldLabel}>
					<span>{t("hostOrUrlLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						data-portainer-input="make-url"
						disabled={busy}
						onChange={(e) => {
							setHostInput(e.target.value);
							invalidateDraftTest();
						}}
						placeholder={t("hostOrUrlPlaceholder")}
						value={hostInput}
					/>
				</label>
				<label className={styles.fieldLabel}>
					<span>{t("apiKeyLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						data-portainer-input="make-secret"
						disabled={busy}
						onChange={(e) => {
							setSecretInput(e.target.value);
							invalidateDraftTest();
						}}
						placeholder={t("apiKeyPlaceholder")}
						type="password"
						value={secretInput}
					/>
				</label>
			</div>

			{normalizedUrl ? (
				<p className={styles.urlPreview} data-portainer-normalized-url="">
					{normalizedUrl}
				</p>
			) : null}

			<RowList>
				<CheckRow
					checked={allowInsecureTls}
					data={{ "data-portainer-make-insecure-tls": "" }}
					description={t("allowInsecureTlsDescription")}
					disabled={busy}
					label={t("allowInsecureTlsLabel")}
					onChange={(next) => {
						setAllowInsecureTls(next);
						invalidateDraftTest();
					}}
				/>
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
				{staged && testResult && !testResult.ok && !saveAnyway ? (
					<span data-portainer-save-anyway="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={busy}
							hierarchy="tertiary"
							onClick={() => setSaveAnyway(true)}
							type="button"
						>
							{t("saveAnywayButton")}
						</Button>
					</span>
				) : null}
				<span data-portainer-make-test="" style={{ display: "contents" }}>
					<Button
						density="compact"
						disabled={busy || !draftClient || !normalizedUrl || (!staged && !parsedCandidate)}
						hierarchy="secondary"
						onClick={handleTestConnection}
						type="button"
					>
						{testAction.pending ? t("testingConnection") : t("testConnectionButton")}
					</Button>
				</span>
			</div>

			<ErrorLine text={testAction.error} />

			{testResult ? (
				<p
					className={testResult.ok ? styles.noticeOk : styles.noticeErr}
					data-portainer-test-result={testResult.ok ? "ok" : "error"}
				>
					{testResult.ok
						? `Connected (${testResult.latencyMs} ms)${testResult.portainerVersion ? ` · Portainer ${testResult.portainerVersion}` : ""} · ${testResult.environmentCount} env · ${testResult.containerCount} container${testResult.containerCount === 1 ? "" : "s"}`
						: `Connection test failed — ${testResult.error ?? "unreachable"}`}
				</p>
			) : null}
		</div>
	);
}

// ── 2. Settings face (`Use` read-only vs `Edit` configuration & `pi.secrets`) ─

export function PortainerEndpointSettings({
	held,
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
	const testAction = useAction(editing);

	const [baseUrlInput, setBaseUrlInput] = useState(config?.baseUrl ?? summary.baseUrlHost);
	const [allowInsecureTls, setAllowInsecureTls] = useState(config?.allowInsecureTls ?? summary.allowInsecureTls);
	const [dirtyConn, setDirtyConn] = useState(false);

	// Ephemeral write-only secret input (immediately cleared after sealing in `pi.secrets`).
	const [secretInput, setSecretInput] = useState("");
	const [notice, setNotice] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);

	useEffect(() => {
		if (!config || dirtyConn) return;
		setBaseUrlInput(config.baseUrl);
		setAllowInsecureTls(config.allowInsecureTls);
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
					<ValueRow label={t("allowInsecureTlsLabel")} value={summary.allowInsecureTls ? "On" : "Off"} />
					<ValueRow label={t("readOnlyModeLabel")} value={summary.readOnly ? "On" : "Off"} />
					<ValueRow
						label={t("allowDestructiveLabel")}
						value={summary.allowDestructive && !summary.readOnly ? "On" : "Off"}
					/>
				</RowList>
			</Stack>
		);
	}

	const busy = connAction.pending || keyAction.pending || safetyAction.pending || testAction.pending;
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
					allowInsecureTls,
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

	const handleTestConnection = () => {
		setNotice(null);
		void testAction.run(async (ctx) => {
			const res = await editing.testConnection({}, ctx);
			if (res.ok) {
				setNotice({
					ok: true,
					text: `Connected (${res.latencyMs} ms)${res.portainerVersion ? ` · Portainer ${res.portainerVersion}` : ""} · ${res.environmentCount} env · ${res.containerCount} container${res.containerCount === 1 ? "" : "s"}`,
				});
			} else {
				setNotice({
					ok: false,
					text: `Connection test failed — ${res.error ?? "unreachable"}`,
				});
			}
		});
	};

	return (
		<div className={styles.settingsWrap} data-portainer-settings="editable">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-portainer-settings-summary="">
					<span aria-hidden="true" className={styles.dot} data-state={summary.status.state} />
					{config.keyConfigured ? (config.keyHint ?? t("keyStored")) : t("keyMissing")}
				</span>

				<div className={styles.headTools}>
					<span data-portainer-test-connection="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={busy || !config.keyConfigured}
							hierarchy="secondary"
							onClick={handleTestConnection}
							type="button"
						>
							{testAction.pending ? t("testingConnection") : t("testConnectionButton")}
						</Button>
					</span>
				</div>
			</header>

			{notice ? (
				<p
					className={notice.ok ? styles.noticeOk : styles.noticeErr}
					data-portainer-settings-notice={notice.ok ? "ok" : "error"}
				>
					{notice.text}
				</p>
			) : null}

			<ErrorLine text={connAction.error ?? keyAction.error ?? safetyAction.error ?? testAction.error} />

			{/* 1. Connection URL & TLS policy */}
			<form className={styles.section} onSubmit={handleSaveConnection}>
				<h3 className={styles.sectionHeading}>
					<span>{t("connectionHeading")}</span>
					<span className={styles.mutedBadge}>{extractPortainerHostLabel(config.baseUrl)}</span>
				</h3>
				<label className={styles.fieldLabel}>
					<span>{t("hostOrUrlLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						data-portainer-input="settings-url"
						disabled={busy}
						onChange={(e) => {
							setBaseUrlInput(e.target.value);
							setDirtyConn(true);
						}}
						placeholder={t("hostOrUrlPlaceholder")}
						value={baseUrlInput}
					/>
				</label>
				{previewNormalizedUrl ? <p className={styles.urlPreview}>{previewNormalizedUrl}</p> : null}
				{destinationChanging ? <RowNote>{t("keyRequiredForNewOrigin")}</RowNote> : null}
				<RowList>
					<CheckRow
						checked={allowInsecureTls}
						data={{ "data-portainer-settings-insecure-tls": "" }}
						description={t("allowInsecureTlsDescription")}
						disabled={busy}
						label={t("allowInsecureTlsLabel")}
						onChange={(next) => {
							setAllowInsecureTls(next);
							setDirtyConn(true);
						}}
					/>
				</RowList>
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
				<label className={styles.fieldLabel}>
					<span>{t("apiKeyLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						data-portainer-input="settings-secret"
						disabled={busy}
						onChange={(e) => setSecretInput(e.target.value)}
						placeholder={
							config.keyConfigured ? "•••••••• (enter new API key to replace)" : t("apiKeyPlaceholder")
						}
						type="password"
						value={secretInput}
					/>
				</label>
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

// ── 3. Live Dashboard (`EndpointView` & `PortainerSidePane`) ─────────────────

function TargetPicker<Value extends string>({
	items,
	label,
	onChange,
	value,
}: {
	readonly items: readonly { readonly value: Value; readonly label: string }[];
	readonly label: string;
	readonly onChange: (value: Value) => void;
	readonly value: Value;
}) {
	return (
		<Dropdown.Root<Value> items={items} onValueChange={(next) => next !== null && onChange(next)} value={value}>
			<Dropdown.Trigger aria-label={label} className={styles.targetPicker} density="compact">
				<Dropdown.Value />
				<Dropdown.Icon />
			</Dropdown.Trigger>
			<Dropdown.Portal>
				<Dropdown.Positioner>
					<Dropdown.Popup>
						<Dropdown.List>
							{items.map((item) => (
								<Dropdown.Item key={item.value} value={item.value}>
									<Dropdown.ItemText>{item.label}</Dropdown.ItemText>
									<Dropdown.ItemIndicator />
								</Dropdown.Item>
							))}
						</Dropdown.List>
					</Dropdown.Popup>
				</Dropdown.Positioner>
			</Dropdown.Portal>
		</Dropdown.Root>
	);
}

export function PortainerEndpointDashboard({
	workspace,
	thing,
	held,
	compact = false,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: EndpointId;
	readonly held: Held<typeof EndpointKind.contract, typeof SUMMARY_READ>;
	readonly compact?: boolean;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { summary } = held.data;
	const useAccess = held.can.use;
	const canEdit = held.can.edit !== undefined;

	const [prefFilter, setPrefFilter] = usePreference(PortainerDefaultFilterPreference);
	const [localFilter, setLocalFilter] = useState<PortainerContainerFilter | null>(null);
	const filterAction = useAction();
	const containerFilter = localFilter ?? prefFilter;

	const [selectedEnvId, setSelectedEnvId] = useState<number | undefined>(undefined);
	const [containerQuery, setContainerQuery] = useState("");
	const [overview, setOverview] = useState<PortainerOverview | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const overviewGeneration = useRef(0);

	const loadOverview = useCallback(
		async (refresh: boolean, envId: number | undefined) => {
			if (!useAccess || !summary.keyConfigured) return;
			const generation = ++overviewGeneration.current;
			setBusy(true);
			setError(undefined);
			try {
				const next = await useAccess.overview(
					{
						refresh,
						...(envId !== undefined ? { environmentId: envId } : {}),
					},
					BACKGROUND_CONTEXT,
				);
				if (generation === overviewGeneration.current) setOverview(next);
			} catch (err) {
				if (generation === overviewGeneration.current) {
					setError(err instanceof Error ? err.message : String(err));
				}
			} finally {
				if (generation === overviewGeneration.current) setBusy(false);
			}
		},
		[useAccess, summary.keyConfigured],
	);

	useEffect(() => {
		if (summary.keyConfigured) {
			void loadOverview(false, selectedEnvId);
		} else {
			setOverview(null);
			setBusy(false);
		}
		return () => {
			overviewGeneration.current += 1;
		};
	}, [selectedEnvId, summary.keyConfigured, loadOverview]);

	const envMap = useMemo(() => {
		const map = new Map<number, string>();
		for (const env of overview?.environments ?? []) {
			map.set(env.id, env.name);
		}
		return map;
	}, [overview]);

	const filteredContainers = useMemo(() => {
		const list = overview?.containers ?? [];
		const q = containerQuery.trim().toLowerCase();
		return list.filter((c) => {
			if (containerFilter === "running" && c.state !== "running") return false;
			if (containerFilter === "standalone" && c.stack !== null) return false;
			if (!q) return true;
			return (
				c.name.toLowerCase().includes(q) ||
				c.shortId.toLowerCase().includes(q) ||
				c.image.toLowerCase().includes(q) ||
				(c.stack?.toLowerCase().includes(q) ?? false) ||
				c.ports.toLowerCase().includes(q)
			);
		});
	}, [overview, containerFilter, containerQuery]);

	const activeSummary = overview?.summary ?? summary;
	const settingsHref = links.href({ kind: "thing", workspace, thing }, { kind: "settings" });
	const environments = overview?.environments ?? [];
	const currentEnvValue = String(overview?.selectedEnvironmentId ?? environments[0]?.id ?? "");

	return (
		<section aria-label={t("viewTitle")} className={styles.view} data-portainer-dashboard={compact ? "pane" : "main"}>
			<header className={styles.bar}>
				<span className={styles.summaryText} data-portainer-dashboard-summary="">
					<PortainerIcon size={16} />
					<span aria-hidden="true" className={styles.dot} data-state={activeSummary.status.state} />
					<span>{activeSummary.baseUrlHost || t("kindTitle")}</span>
					{activeSummary.readOnly ? <span className={styles.kindPill}>read-only</span> : null}
				</span>

				<div className={styles.headTools}>
					{environments.length > 1 ? (
						<span data-portainer-env-picker="" style={{ display: "contents" }}>
							<TargetPicker
								items={environments.map((env) => ({
									label: `${env.name} (#${env.id})`,
									value: String(env.id),
								}))}
								label={t("environmentPickerLabel")}
								onChange={(next) => {
									const parsed = Number.parseInt(next, 10);
									if (Number.isFinite(parsed) && parsed > 0) {
										setSelectedEnvId(parsed);
									}
								}}
								value={currentEnvValue}
							/>
						</span>
					) : null}

					{canEdit ? (
						<IconButton
							aria-label={t("commandOpenSettings")}
							density="compact"
							hierarchy="tertiary"
							onClick={() => links.open({ kind: "thing", workspace, thing }, { kind: "settings" })}
							title={t("commandOpenSettings")}
						>
							<SettingsIcon />
						</IconButton>
					) : null}

					<span data-portainer-refresh="" style={{ display: "contents" }}>
						<IconButton
							aria-label={t("refreshButton")}
							density="compact"
							disabled={busy || !useAccess || !summary.keyConfigured}
							hierarchy="tertiary"
							onClick={() => void loadOverview(true, selectedEnvId)}
							title={t("refreshButton")}
						>
							<RefreshIcon />
						</IconButton>
					</span>
				</div>
			</header>

			<ErrorLine text={error ?? filterAction.error} />
			{overview?.warnings.length ? <RowNote>{overview.warnings.join(" ")}</RowNote> : null}

			{!summary.keyConfigured ? (
				<div className={styles.emptyBox} data-portainer-unconfigured="">
					<p className={styles.emptyText}>{t("statusUnconfigured")}</p>
					{canEdit ? (
						<RowList>
							<ValueRow href={settingsHref} label={t("credentialsHeading")} value={t("sealKeyButton")} />
						</RowList>
					) : null}
				</div>
			) : (
				<div className={styles.scrollBody}>
					{/* KPI strip */}
					<div className={styles.kpiGrid} data-portainer-kpis="">
						<div className={styles.kpiCard}>
							<span className={styles.kpiLabel}>Instance</span>
							<span className={styles.kpiValue}>
								{activeSummary.status.portainerVersion
									? `v${activeSummary.status.portainerVersion}`
									: activeSummary.status.state === "connected"
										? t("statusConnected")
										: t("statusUnknown")}
							</span>
							<span className={styles.kpiSub}>
								{activeSummary.status.onlineEnvironmentCount}/{activeSummary.status.environmentCount}{" "}
								environments up
							</span>
						</div>
						<div className={styles.kpiCard}>
							<span className={styles.kpiLabel}>{t("containersHeading")}</span>
							<span className={styles.kpiValue}>
								{activeSummary.status.runningContainerCount}/{activeSummary.status.containerCount}
							</span>
							<span className={styles.kpiSub}>running</span>
						</div>
						<div className={styles.kpiCard}>
							<span className={styles.kpiLabel}>{t("stacksHeading")}</span>
							<span className={styles.kpiValue}>
								{activeSummary.status.activeStackCount}/{activeSummary.status.stackCount}
							</span>
							<span className={styles.kpiSub}>active</span>
						</div>
						<div className={styles.kpiCard}>
							<span className={styles.kpiLabel}>Images &amp; volumes</span>
							<span className={styles.kpiValue}>
								{activeSummary.status.imageCount} · {activeSummary.status.volumeCount}
							</span>
							<span className={styles.kpiSub}>
								{overview?.diskUsage
									? `${formatBytesCompact(overview.diskUsage.imagesSizeBytes + overview.diskUsage.volumesSizeBytes)} disk`
									: "images · volumes"}
							</span>
						</div>
					</div>

					{/* Environments */}
					<div className={styles.section}>
						<h3 className={styles.sectionHeading}>
							<span>{t("environmentsHeading")}</span>
							<span className={styles.mutedBadge}>{environments.length}</span>
						</h3>
						{environments.length === 0 ? (
							<p className={styles.emptyText}>{busy ? t("loading") : t("emptyEnvironments")}</p>
						) : (
							<ul className={styles.list} data-portainer-environments="">
								{environments.map((env) => (
									<li className={styles.itemRow} data-portainer-env={env.id} key={env.id}>
										<div className={styles.itemHead}>
											<span className={styles.itemPrimary}>
												<span aria-hidden="true" className={styles.dot} data-state={env.status} />
												<span>{env.name}</span>
												{env.dockerVersion ? (
													<span className={styles.kindPill}>docker {env.dockerVersion}</span>
												) : null}
												<span className={styles.mutedBadge}>#{env.id}</span>
											</span>
											<span className={styles.mutedBadge}>{env.status}</span>
										</div>
										<div className={styles.itemMeta}>
											{env.totalCpu !== null ? <span>{env.totalCpu} CPU</span> : null}
											{env.totalMemBytes !== null ? (
												<span>· {formatBytesCompact(env.totalMemBytes)} RAM</span>
											) : null}
											<span>
												· {env.runningContainerCount} running, {env.stoppedContainerCount} stopped
											</span>
											{env.url ? <span>· {env.url}</span> : null}
										</div>
									</li>
								))}
							</ul>
						)}
					</div>

					{/* Compose Stacks */}
					<div className={styles.section}>
						<h3 className={styles.sectionHeading}>
							<span>{t("stacksHeading")}</span>
							<span className={styles.mutedBadge}>{overview?.stacks.length ?? 0}</span>
						</h3>
						{!overview || overview.stacks.length === 0 ? (
							<p className={styles.emptyText}>{busy ? t("loading") : t("emptyStacks")}</p>
						) : (
							<ul className={styles.list} data-portainer-stacks="">
								{overview.stacks.map((stack) => (
									<li className={styles.itemRow} data-portainer-stack={stack.id} key={stack.id}>
										<div className={styles.itemHead}>
											<span className={styles.itemPrimary}>
												<span aria-hidden="true" className={styles.dot} data-state={stack.status} />
												<span>{stack.name}</span>
												<span className={styles.kindPill}>{stack.kind}</span>
												<span className={styles.mutedBadge}>#{stack.id}</span>
											</span>
											<span className={styles.mutedBadge}>
												{envMap.get(stack.endpointId) ??
													(stack.endpointId > 0 ? `#${stack.endpointId}` : "")}
											</span>
										</div>
									</li>
								))}
							</ul>
						)}
					</div>

					{/* Containers */}
					<div className={styles.section}>
						<h3 className={styles.sectionHeading}>
							<span>{t("containersHeading")}</span>
							<span className={styles.mutedBadge}>{filteredContainers.length}</span>
						</h3>
						<div className={styles.filterRow}>
							<SegmentedControl.Root<PortainerContainerFilter>
								aria-label={t("defaultFilterLabel")}
								data-portainer-container-filter=""
								density="compact"
								disabled={filterAction.pending}
								onValueChange={([next]) => {
									if (!next) return;
									setLocalFilter(next);
									void filterAction.run((ctx) => setPrefFilter(next, ctx)).then(() => setLocalFilter(null));
								}}
								value={[containerFilter]}
							>
								<SegmentedControl.Item data-portainer-filter="all" value="all">
									{t("filterAll")}
								</SegmentedControl.Item>
								<SegmentedControl.Item data-portainer-filter="running" value="running">
									{t("filterRunning")}
								</SegmentedControl.Item>
								<SegmentedControl.Item data-portainer-filter="standalone" value="standalone">
									{t("filterStandalone")}
								</SegmentedControl.Item>
							</SegmentedControl.Root>
							<input
								aria-label={t("searchContainersPlaceholder")}
								className={styles.searchInput}
								data-portainer-container-search=""
								onChange={(e) => setContainerQuery(e.target.value)}
								placeholder={t("searchContainersPlaceholder")}
								value={containerQuery}
							/>
						</div>

						{filteredContainers.length === 0 ? (
							<p className={styles.emptyText}>{busy ? t("loading") : t("emptyContainers")}</p>
						) : (
							<ul className={styles.list} data-portainer-containers="">
								{filteredContainers.map((c) => (
									<li className={styles.itemRow} data-portainer-container={c.name} key={c.id}>
										<div className={styles.itemHead}>
											<span className={styles.itemPrimary}>
												<span aria-hidden="true" className={styles.dot} data-state={c.state} />
												<span>{c.name}</span>
												<span className={styles.kindPill}>
													{c.stack ? `stack:${c.stack}` : "standalone"}
												</span>
												<span className={styles.mutedBadge}>#{c.shortId}</span>
											</span>
											<span className={styles.mutedBadge}>{c.state}</span>
										</div>
										<div className={styles.itemMeta}>
											<span>{c.image}</span>
											{c.status ? <span>· {c.status}</span> : null}
											{c.ports ? <span>· {c.ports}</span> : null}
										</div>
									</li>
								))}
							</ul>
						)}
					</div>
				</div>
			)}
		</section>
	);
}

/** Main Thing view (`?view=rcarmo.portainer.endpoint`). */
export function PortainerEndpointView({
	workspace,
	thing,
	held,
}: ThingViewProps<typeof EndpointKind, typeof SUMMARY_READ>) {
	return <PortainerEndpointDashboard held={held} key={thing} thing={thing} workspace={workspace} />;
}

function SelectedEndpointPaneBody({
	session,
	endpointId,
}: {
	readonly session: WorkspaceId;
	readonly endpointId: EndpointId;
}) {
	const { t } = useMessages(messages);
	const hold = useThing(EndpointKind, session, endpointId, SUMMARY_READ);

	if (hold.kind === "loading") {
		return <RowNote>{t("loading")}</RowNote>;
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
	return <PortainerEndpointDashboard compact held={hold.held} thing={endpointId} workspace={session} />;
}

/** Session side-pane (`~side/rcarmo.portainer.pane`) displaying inherited or local Portainer endpoints. */
export function PortainerSidePane({ session }: SidePartProps<ConversationKey | undefined>) {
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
				<RowNote>{t("loading")}</RowNote>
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
					<span className={styles.summaryText}>
						<PortainerIcon size={16} />
						<span>{t("paneTitle")}</span>
					</span>
					<div className={styles.headTools}>
						<IconButton
							aria-label={t("commandOpenSettings")}
							density="compact"
							hierarchy="tertiary"
							onClick={() => openModalRoute(MeModalRoute, ["portainer"])}
							title={t("commandOpenSettings")}
						>
							<SettingsIcon />
						</IconButton>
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
			<SelectedEndpointPaneBody endpointId={activeId} key={activeId} session={session} />
		</div>
	);
}
