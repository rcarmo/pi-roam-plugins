// React views for `rcarmo.proxmox`:
// - `ProxmoxClusterMake`: staged secret + pre-make Test Connection form for `rcarmo.proxmox.cluster`.
// - `ProxmoxClusterStatus` & `ProxmoxClusterSettings`: `Edit` vs `Use` read-only settings, `pi.secrets` token management, and Test Connection.
// - `ProxmoxClusterView` & `ProxmoxSidePane`: live cluster dashboard and node CPU history.

import { Button, Dropdown, IconButton, SegmentedControl, Stack, Text } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type Access,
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
	type ClusterId,
	ClusterKind,
	extractProxmoxHostLabel,
	extractProxmoxOrigin,
	messages,
	type ProxmoxClusterInput,
	type ProxmoxClusterOverview,
	type ProxmoxClusterSummary,
	type ProxmoxConnectionTestResult,
	ProxmoxDefaultTimeframePreference,
	ProxmoxDraft,
	type ProxmoxNodeSummary,
	type ProxmoxTimeframe,
	type ProxmoxWorkflowResult,
	parseProxmoxTokenInput,
	type SecretHandle,
	tryNormalizeProxmoxBaseUrl,
	validateProxmoxTokenId,
} from "./contract.ts";
import { ProxmoxIcon } from "./icon.tsx";
import styles from "./proxmox.module.css";

export const SUMMARY_READ = ["summary"] as const;
const EMPTY_READ = [] as const;

const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const pctFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const ratioFmt = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

function formatBytesCompact(bytes: number | null): string {
	if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return "–";
	const units = ["B", "KiB", "MiB", "GiB", "TiB"];
	let val = bytes;
	let idx = 0;
	while (val >= 1024 && idx < units.length - 1) {
		val /= 1024;
		idx += 1;
	}
	return `${val >= 100 || idx === 0 ? intFmt.format(val) : val.toFixed(1)} ${units[idx]}`;
}

function formatUptime(seconds: number | null): string {
	if (seconds === null || seconds <= 0) return "–";
	const days = Math.floor(seconds / 86_400);
	const hours = Math.floor((seconds % 86_400) / 3600);
	const mins = Math.floor((seconds % 3600) / 60);
	if (days > 0) return `${days}d ${hours}h`;
	if (hours > 0) return `${hours}h ${mins}m`;
	return `${Math.max(1, mins)}m`;
}

function meterLevel(pct: number): "ok" | "warn" | "high" {
	if (pct >= 88) return "high";
	if (pct >= 72) return "warn";
	return "ok";
}

function UsageBar({ usedRatio }: { readonly usedRatio: number | null }) {
	if (usedRatio === null || !Number.isFinite(usedRatio)) return null;
	const pct = Math.max(0, Math.min(100, usedRatio * 100));
	return (
		<span aria-hidden="true" className={styles.meterTrack}>
			<span className={styles.meterFill} data-level={meterLevel(pct)} style={{ width: `${pct.toFixed(1)}%` }} />
		</span>
	);
}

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
	const testAction = useAction();

	const [hostInput, setHostInput] = useState(prefill?.baseUrl ?? "");
	const [tokenIdInput, setTokenIdInput] = useState(prefill?.tokenId ?? "");
	const [secretInput, setSecretInput] = useState("");
	const [allowInsecureTls, setAllowInsecureTls] = useState(prefill?.allowInsecureTls ?? false);
	const [readOnly, setReadOnly] = useState(prefill?.readOnly ?? true);
	const [allowDestructive, setAllowDestructive] = useState(prefill?.allowDestructive ?? false);

	const [staged, setStaged] = useState<{
		readonly handle: SecretHandle;
		readonly tokenId: string;
		readonly tokenHint: string;
	} | null>(null);
	const [testResult, setTestResult] = useState<ProxmoxConnectionTestResult | null>(null);
	const [saveAnyway, setSaveAnyway] = useState(false);
	const ticketRef = useRef(0);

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

	const invalidateDraftTest = () => {
		ticketRef.current += 1;
		setStaged(null);
		setTestResult(null);
		setSaveAnyway(false);
	};

	const handleTestConnection = () => {
		if (!draftClient || !normalizedUrl || !parsedCandidate?.secret) return;
		const ticket = ++ticketRef.current;
		setSaveAnyway(false);
		void testAction.run(async (ctx) => {
			const stagedRes = await draftClient.stageToken(
				{
					tokenId: parsedCandidate.tokenId,
					secret: parsedCandidate.secret,
				},
				ctx,
			);
			if (ticket !== ticketRef.current) return;
			setStaged({
				handle: stagedRes.tokenHandle,
				tokenId: stagedRes.tokenId,
				tokenHint: stagedRes.tokenHint,
			});
			if (!tokenIdInput.trim()) {
				setTokenIdInput(stagedRes.tokenId);
			}
			const probe = await draftClient.testDraft(
				{
					baseUrl: normalizedUrl,
					tokenId: stagedRes.tokenId,
					allowInsecureTls,
					tokenHandle: stagedRes.tokenHandle,
				},
				ctx,
			);
			if (ticket !== ticketRef.current) return;
			setTestResult(probe);
		});
	};

	useMakeState(onState, (): MakeState<ProxmoxClusterInput> => {
		if (draftHold.kind === "loading" || testAction.pending) {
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
		if (staged && (testResult?.ok === true || saveAnyway)) {
			return {
				kind: "ready",
				name: proposedName,
				input: {
					baseUrl: normalizedUrl,
					tokenId: staged.tokenId,
					allowInsecureTls,
					readOnly,
					allowDestructive,
					tokenHandle: staged.handle,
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
		parsedCandidate,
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
		<div className={styles.settingsWrap} data-proxmox-make="">
			<div className={styles.fieldGrid}>
				<label className={styles.fieldLabel}>
					<span>{t("hostOrUrlLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						data-proxmox-input="make-url"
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
					<span>{t("tokenIdLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						data-proxmox-input="make-token-id"
						disabled={busy}
						onChange={(e) => {
							setTokenIdInput(e.target.value);
							invalidateDraftTest();
						}}
						placeholder={t("tokenIdPlaceholder")}
						value={tokenIdInput}
					/>
				</label>
				<label className={styles.fieldLabel}>
					<span>{t("tokenSecretLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						data-proxmox-input="make-secret"
						disabled={busy}
						onChange={(e) => {
							setSecretInput(e.target.value);
							invalidateDraftTest();
						}}
						placeholder={t("tokenSecretPlaceholder")}
						type="password"
						value={secretInput}
					/>
				</label>
			</div>

			{normalizedUrl ? (
				<p className={styles.urlPreview} data-proxmox-normalized-url="">
					{normalizedUrl}
				</p>
			) : null}

			<RowList>
				<CheckRow
					checked={allowInsecureTls}
					data={{ "data-proxmox-make-insecure-tls": "" }}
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
				{staged && testResult && !testResult.ok && !saveAnyway ? (
					<span data-proxmox-save-anyway="" style={{ display: "contents" }}>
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
				<span data-proxmox-make-test="" style={{ display: "contents" }}>
					<Button
						density="compact"
						disabled={busy || !draftClient || !normalizedUrl || !parsedCandidate?.secret}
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
					data-proxmox-test-result={testResult.ok ? "ok" : "error"}
				>
					{testResult.ok
						? `Connected (${testResult.latencyMs} ms)${testResult.pveVersion ? ` · PVE ${testResult.pveVersion}` : ""} · ${testResult.nodeCount} node${testResult.nodeCount === 1 ? "" : "s"} · ${testResult.guestCount} guest${testResult.guestCount === 1 ? "" : "s"}`
						: `Connection test failed — ${testResult.error ?? "unreachable"}`}
				</p>
			) : null}
		</div>
	);
}

// ── 2. Settings face (`Use` read-only vs `Edit` configuration & `pi.secrets`) ─

export function ProxmoxClusterSettings({
	held,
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
	const testAction = useAction(editing);

	const [baseUrlInput, setBaseUrlInput] = useState(config?.baseUrl ?? summary.baseUrlHost);
	const [tokenIdInput, setTokenIdInput] = useState(config?.tokenId ?? summary.tokenId);
	const [allowInsecureTls, setAllowInsecureTls] = useState(config?.allowInsecureTls ?? summary.allowInsecureTls);
	const [dirtyConn, setDirtyConn] = useState(false);

	// Ephemeral write-only secret input (immediately cleared after sealing in `pi.secrets`).
	const [secretInput, setSecretInput] = useState("");
	const [notice, setNotice] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);

	useEffect(() => {
		if (!config || dirtyConn) return;
		setBaseUrlInput(config.baseUrl);
		setTokenIdInput(config.tokenId);
		setAllowInsecureTls(config.allowInsecureTls);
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

	const busy = connAction.pending || tokenAction.pending || safetyAction.pending || testAction.pending;
	const previewNormalizedUrl = tryNormalizeProxmoxBaseUrl(baseUrlInput);
	const originChanging =
		previewNormalizedUrl !== null &&
		config.tokenConfigured &&
		extractProxmoxOrigin(previewNormalizedUrl) !== config.origin;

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
					allowInsecureTls,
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

	const handleTestConnection = () => {
		setNotice(null);
		void testAction.run(async (ctx) => {
			const res = await editing.testConnection({}, ctx);
			if (res.ok) {
				setNotice({
					ok: true,
					text: `Connected (${res.latencyMs} ms)${res.pveVersion ? ` · PVE ${res.pveVersion}` : ""} · ${res.nodeCount} node${res.nodeCount === 1 ? "" : "s"} · ${res.guestCount} guest${res.guestCount === 1 ? "" : "s"}`,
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
		<div className={styles.settingsWrap} data-proxmox-settings="editable">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-proxmox-settings-summary="">
					<span aria-hidden="true" className={styles.dot} data-state={summary.status.state} />
					{config.tokenConfigured ? (config.tokenHint ?? t("tokenStored")) : t("tokenMissing")}
				</span>

				<div className={styles.headTools}>
					<span data-proxmox-test-connection="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={busy || !config.tokenConfigured}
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
					data-proxmox-settings-notice={notice.ok ? "ok" : "error"}
				>
					{notice.text}
				</p>
			) : null}

			<ErrorLine text={connAction.error ?? tokenAction.error ?? safetyAction.error ?? testAction.error} />

			{/* 1. Connection URL, Token ID & TLS policy */}
			<form className={styles.section} onSubmit={handleSaveConnection}>
				<h3 className={styles.sectionHeading}>
					<span>{t("connectionHeading")}</span>
					<span className={styles.mutedBadge}>{extractProxmoxHostLabel(config.baseUrl)}</span>
				</h3>
				<div className={styles.fieldGrid}>
					<label className={styles.fieldLabel}>
						<span>{t("hostOrUrlLabel")}</span>
						<input
							autoComplete="off"
							className={styles.input}
							data-proxmox-input="settings-url"
							disabled={busy}
							onChange={(e) => {
								setBaseUrlInput(e.target.value);
								setDirtyConn(true);
							}}
							placeholder={t("hostOrUrlPlaceholder")}
							value={baseUrlInput}
						/>
					</label>
					<label className={styles.fieldLabel}>
						<span>{t("tokenIdLabel")}</span>
						<input
							autoComplete="off"
							className={styles.input}
							data-proxmox-input="settings-token-id"
							disabled={busy}
							onChange={(e) => {
								setTokenIdInput(e.target.value);
								setDirtyConn(true);
							}}
							placeholder={t("tokenIdPlaceholder")}
							value={tokenIdInput}
						/>
					</label>
				</div>
				{previewNormalizedUrl ? <p className={styles.urlPreview}>{previewNormalizedUrl}</p> : null}
				{originChanging ? <RowNote>{t("tokenRequiredForNewOrigin")}</RowNote> : null}
				<RowList>
					<CheckRow
						checked={allowInsecureTls}
						data={{ "data-proxmox-settings-insecure-tls": "" }}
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
				<label className={styles.fieldLabel}>
					<span>{t("tokenSecretLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						data-proxmox-input="settings-secret"
						disabled={busy}
						onChange={(e) => setSecretInput(e.target.value)}
						placeholder={
							config.tokenConfigured ? "•••••••• (enter new secret to replace)" : t("tokenSecretPlaceholder")
						}
						type="password"
						value={secretInput}
					/>
				</label>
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

type ClusterUse = Access<typeof ClusterKind.contract, "use">;
type CpuStats = { readonly mean: number; readonly highest: number };

function summarizeCpu(result: ProxmoxWorkflowResult["result"]): CpuStats | null {
	if (!result || typeof result !== "object" || !("points" in result) || !Array.isArray(result.points)) {
		return null;
	}
	let sum = 0;
	let highest = 0;
	let count = 0;
	for (const point of result.points) {
		if (!point || typeof point !== "object" || !("cpu" in point)) continue;
		const ratio = point.cpu;
		if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) continue;
		sum += ratio;
		highest = Math.max(highest, ratio);
		count += 1;
	}
	return count > 0 ? { mean: sum / count, highest } : null;
}

function NodeCpuReading({
	access,
	node,
	timeframe,
}: {
	readonly access: ClusterUse;
	readonly node: string;
	readonly timeframe: ProxmoxTimeframe;
}) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(access);
	const [reading, setReading] = useState<
		{ readonly kind: "done"; readonly stats: CpuStats | null } | { readonly kind: "failed"; readonly error: string }
	>();

	useEffect(() => {
		let current = true;
		void overlap((ctx) =>
			access.workflow({ workflow: "metrics.node", node, timeframe, cf: "AVERAGE", metric: "cpu" }, ctx),
		).then((res) => {
			if (current) setReading(res.kind === "done" ? { kind: "done", stats: summarizeCpu(res.value.result) } : res);
		});
		return () => {
			current = false;
		};
	}, [access, node, timeframe, overlap]);

	if (reading?.kind === "failed") {
		return <ErrorLine text={t("cpuHistoryFailed", reading.error)} />;
	}
	return (
		<output className={styles.historyReading}>
			{reading === undefined
				? t("cpuHistoryLoading")
				: reading.stats === null
					? t("cpuHistoryEmpty")
					: t("cpuHistoryReading", ratioFmt.format(reading.stats.mean), ratioFmt.format(reading.stats.highest))}
		</output>
	);
}

function NodeCpuHistory({
	access,
	nodes,
	refresh,
}: {
	readonly access: ClusterUse;
	readonly nodes: readonly ProxmoxNodeSummary[];
	readonly refresh: number;
}) {
	const { t } = useMessages(messages);
	const [prefTimeframe, setPrefTimeframe] = usePreference(ProxmoxDefaultTimeframePreference);
	const [localTimeframe, setLocalTimeframe] = useState<ProxmoxTimeframe | null>(null);
	const [selectedNode, setSelectedNode] = useState<string>();
	const tfAction = useAction();
	const timeframe = localTimeframe ?? prefTimeframe;
	const onlineNodes = nodes.filter((node) => node.status === "online");
	const node = onlineNodes.find((node) => node.node === selectedNode)?.node ?? onlineNodes[0]?.node;

	return (
		<div className={styles.history} data-proxmox-cpu-history="">
			<h4 className={styles.sectionHeading}>{t("cpuHistoryHeading")}</h4>
			{node === undefined ? (
				<p className={styles.emptyText}>{t("cpuHistoryNoOnlineNodes")}</p>
			) : (
				<>
					<div className={styles.filterRow}>
						{onlineNodes.length > 1 ? (
							<TargetPicker
								items={onlineNodes.map(({ node }) => ({ label: node, value: node }))}
								label={t("cpuHistoryNodeLabel")}
								onChange={setSelectedNode}
								value={node}
							/>
						) : (
							<span className={styles.itemPrimary}>{node}</span>
						)}
						<SegmentedControl.Root<ProxmoxTimeframe>
							aria-label={t("cpuHistoryTimeframeLabel")}
							data-proxmox-timeframe=""
							density="compact"
							disabled={tfAction.pending}
							onValueChange={([next]) => {
								if (!next) return;
								setLocalTimeframe(next);
								void tfAction.run((ctx) => setPrefTimeframe(next, ctx)).then(() => setLocalTimeframe(null));
							}}
							value={[timeframe]}
						>
							<SegmentedControl.Item data-proxmox-tf="hour" value="hour">
								{t("timeframeHour")}
							</SegmentedControl.Item>
							<SegmentedControl.Item data-proxmox-tf="day" value="day">
								{t("timeframeDay")}
							</SegmentedControl.Item>
							<SegmentedControl.Item data-proxmox-tf="week" value="week">
								{t("timeframeWeek")}
							</SegmentedControl.Item>
						</SegmentedControl.Root>
					</div>
					<ErrorLine text={tfAction.error} />
					<NodeCpuReading
						access={access}
						key={JSON.stringify([node, timeframe, refresh])}
						node={node}
						timeframe={timeframe}
					/>
				</>
			)}
		</div>
	);
}

export function ProxmoxClusterDashboard({
	workspace,
	thing,
	held,
	compact = false,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: ClusterId;
	readonly held: Held<typeof ClusterKind.contract, typeof SUMMARY_READ>;
	readonly compact?: boolean;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { summary } = held.data;
	const useAccess = held.can.use;
	const canEdit = held.can.edit !== undefined;

	const [guestTypeFilter, setGuestTypeFilter] = useState<"all" | "qemu" | "lxc">("all");
	const [guestQuery, setGuestQuery] = useState("");
	const [overview, setOverview] = useState<ProxmoxClusterOverview | null>(null);
	const [historyRefresh, setHistoryRefresh] = useState(0);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

	const loadOverview = useCallback(
		async (refresh: boolean) => {
			if (!useAccess || !summary.tokenConfigured) return;
			setBusy(true);
			setError(undefined);
			try {
				const next = await useAccess.overview({ refresh }, BACKGROUND_CONTEXT);
				setOverview(next);
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				setBusy(false);
			}
		},
		[useAccess, summary.tokenConfigured],
	);

	useEffect(() => {
		void thing;
		setOverview(null);
		if (summary.tokenConfigured) {
			void loadOverview(false);
		}
	}, [thing, summary.tokenConfigured, loadOverview]);

	const filteredGuests = useMemo(() => {
		const list = overview?.guests ?? [];
		const q = guestQuery.trim().toLowerCase();
		return list.filter((g) => {
			if (guestTypeFilter !== "all" && g.type !== guestTypeFilter) return false;
			if (!q) return true;
			return (
				String(g.vmid).includes(q) ||
				g.name.toLowerCase().includes(q) ||
				g.node.toLowerCase().includes(q) ||
				(g.tags?.toLowerCase().includes(q) ?? false)
			);
		});
	}, [overview, guestTypeFilter, guestQuery]);

	const activeSummary = overview?.summary ?? summary;
	const settingsHref = links.href({ kind: "thing", workspace, thing }, { kind: "settings" });

	return (
		<section aria-label={t("viewTitle")} className={styles.view} data-proxmox-dashboard={compact ? "pane" : "main"}>
			<header className={styles.bar}>
				<span className={styles.summaryText} data-proxmox-dashboard-summary="">
					<ProxmoxIcon size={16} />
					<span aria-hidden="true" className={styles.dot} data-state={activeSummary.status.state} />
					<span>{activeSummary.baseUrlHost || t("kindTitle")}</span>
					{activeSummary.readOnly ? <span className={styles.kindPill}>read-only</span> : null}
				</span>

				<div className={styles.headTools}>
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

					<span data-proxmox-refresh="" style={{ display: "contents" }}>
						<IconButton
							aria-label={t("refreshButton")}
							density="compact"
							disabled={busy || !useAccess || !summary.tokenConfigured}
							hierarchy="tertiary"
							onClick={() => {
								setHistoryRefresh((revision) => revision + 1);
								void loadOverview(true);
							}}
							title={t("refreshButton")}
						>
							<RefreshIcon />
						</IconButton>
					</span>
				</div>
			</header>

			<ErrorLine text={error} />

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
					{/* KPI strip */}
					<div className={styles.kpiGrid} data-proxmox-kpis="">
						<div className={styles.kpiCard}>
							<span className={styles.kpiLabel}>Cluster</span>
							<span className={styles.kpiValue}>
								{activeSummary.status.clusterName ??
									(activeSummary.status.pveVersion ? `PVE ${activeSummary.status.pveVersion}` : "Standalone")}
							</span>
							<span className={styles.kpiSub}>
								{activeSummary.status.pveVersion ? `v${activeSummary.status.pveVersion}` : t("statusUnknown")}
								{activeSummary.status.quorum !== null
									? activeSummary.status.quorum
										? " · quorate"
										: " · no quorum"
									: ""}
							</span>
						</div>
						<div className={styles.kpiCard}>
							<span className={styles.kpiLabel}>{t("nodesHeading")}</span>
							<span className={styles.kpiValue}>
								{activeSummary.status.onlineNodeCount}/{activeSummary.status.nodeCount}
							</span>
							<span className={styles.kpiSub}>online</span>
						</div>
						<div className={styles.kpiCard}>
							<span className={styles.kpiLabel}>QEMU VMs</span>
							<span className={styles.kpiValue}>
								{activeSummary.status.runningVmCount}/{activeSummary.status.vmCount}
							</span>
							<span className={styles.kpiSub}>running</span>
						</div>
						<div className={styles.kpiCard}>
							<span className={styles.kpiLabel}>LXC</span>
							<span className={styles.kpiValue}>
								{activeSummary.status.runningLxcCount}/{activeSummary.status.lxcCount}
							</span>
							<span className={styles.kpiSub}>running</span>
						</div>
					</div>

					{/* Nodes */}
					<div className={styles.section}>
						<h3 className={styles.sectionHeading}>
							<span>{t("nodesHeading")}</span>
							<span className={styles.mutedBadge}>{overview?.nodes.length ?? 0}</span>
						</h3>
						{!overview || overview.nodes.length === 0 ? (
							<p className={styles.emptyText}>{busy ? t("loading") : t("emptyNodes")}</p>
						) : (
							<ul className={styles.list} data-proxmox-nodes="">
								{overview.nodes.map((n) => {
									const memRatio =
										n.memBytes !== null && n.maxMemBytes && n.maxMemBytes > 0
											? n.memBytes / n.maxMemBytes
											: null;
									return (
										<li className={styles.itemRow} data-proxmox-node={n.node} key={n.node}>
											<div className={styles.itemHead}>
												<span className={styles.itemPrimary}>
													<span aria-hidden="true" className={styles.dot} data-state={n.status} />
													{n.node}
												</span>
												<span className={styles.mutedBadge}>{formatUptime(n.uptimeSeconds)}</span>
											</div>
											<div className={styles.itemMeta}>
												<span>
													CPU {n.cpuRatio !== null ? `${pctFmt.format(n.cpuRatio * 100)}%` : "–"}
													{n.maxCpu ? ` (${n.maxCpu}c)` : ""}
												</span>
												<UsageBar usedRatio={n.cpuRatio} />
												<span>
													RAM {formatBytesCompact(n.memBytes)} / {formatBytesCompact(n.maxMemBytes)}
												</span>
												<UsageBar usedRatio={memRatio} />
											</div>
										</li>
									);
								})}
							</ul>
						)}
						{overview && useAccess ? (
							<NodeCpuHistory access={useAccess} nodes={overview.nodes} refresh={historyRefresh} />
						) : null}
					</div>

					{/* Guests (QEMU VMs & LXC containers) */}
					<div className={styles.section}>
						<h3 className={styles.sectionHeading}>
							<span>{t("guestsHeading")}</span>
							<span className={styles.mutedBadge}>{filteredGuests.length}</span>
						</h3>
						<div className={styles.filterRow}>
							<SegmentedControl.Root<"all" | "qemu" | "lxc">
								aria-label={t("guestsHeading")}
								density="compact"
								onValueChange={([next]) => {
									if (next) setGuestTypeFilter(next);
								}}
								value={[guestTypeFilter]}
							>
								<SegmentedControl.Item data-proxmox-guest-filter="all" value="all">
									{t("filterAll")}
								</SegmentedControl.Item>
								<SegmentedControl.Item data-proxmox-guest-filter="qemu" value="qemu">
									{t("filterQemu")}
								</SegmentedControl.Item>
								<SegmentedControl.Item data-proxmox-guest-filter="lxc" value="lxc">
									{t("filterLxc")}
								</SegmentedControl.Item>
							</SegmentedControl.Root>
							<input
								aria-label={t("searchGuestsPlaceholder")}
								className={styles.searchInput}
								data-proxmox-guest-search=""
								onChange={(e) => setGuestQuery(e.target.value)}
								placeholder={t("searchGuestsPlaceholder")}
								value={guestQuery}
							/>
						</div>

						{filteredGuests.length === 0 ? (
							<p className={styles.emptyText}>{busy ? t("loading") : t("emptyGuests")}</p>
						) : (
							<ul className={styles.list} data-proxmox-guests="">
								{filteredGuests.map((g) => {
									const memRatio =
										g.memBytes !== null && g.maxMemBytes && g.maxMemBytes > 0
											? g.memBytes / g.maxMemBytes
											: null;
									return (
										<li className={styles.itemRow} data-proxmox-guest={g.vmid} key={`${g.type}-${g.vmid}`}>
											<div className={styles.itemHead}>
												<span className={styles.itemPrimary}>
													<span aria-hidden="true" className={styles.dot} data-state={g.status} />
													<span>{g.name}</span>
													<span className={styles.kindPill}>{g.type}</span>
													<span className={styles.mutedBadge}>#{g.vmid}</span>
													{g.template ? <span className={styles.kindPill}>template</span> : null}
												</span>
												<span className={styles.mutedBadge}>{g.node}</span>
											</div>
											<div className={styles.itemMeta}>
												<span>{g.status}</span>
												{g.cpuRatio !== null ? <span>· CPU {pctFmt.format(g.cpuRatio * 100)}%</span> : null}
												{g.maxMemBytes ? (
													<span>
														· RAM {formatBytesCompact(g.memBytes)} / {formatBytesCompact(g.maxMemBytes)}
													</span>
												) : null}
												<UsageBar usedRatio={memRatio} />
												{g.uptimeSeconds ? <span>· up {formatUptime(g.uptimeSeconds)}</span> : null}
												{g.tags ? <span>· {g.tags}</span> : null}
											</div>
										</li>
									);
								})}
							</ul>
						)}
					</div>

					{/* Storages */}
					<div className={styles.section}>
						<h3 className={styles.sectionHeading}>
							<span>{t("storagesHeading")}</span>
							<span className={styles.mutedBadge}>{overview?.storages.length ?? 0}</span>
						</h3>
						{!overview || overview.storages.length === 0 ? (
							<p className={styles.emptyText}>{busy ? t("loading") : t("emptyStorages")}</p>
						) : (
							<ul className={styles.list} data-proxmox-storages="">
								{overview.storages.map((s) => {
									const diskRatio =
										s.diskBytes !== null && s.maxDiskBytes && s.maxDiskBytes > 0
											? s.diskBytes / s.maxDiskBytes
											: null;
									return (
										<li className={styles.itemRow} data-proxmox-storage={s.id} key={s.id}>
											<div className={styles.itemHead}>
												<span className={styles.itemPrimary}>
													<span aria-hidden="true" className={styles.dot} data-state={s.status} />
													<span>{s.storage}</span>
													{s.plugintype ? <span className={styles.kindPill}>{s.plugintype}</span> : null}
													{s.shared ? <span className={styles.kindPill}>shared</span> : null}
												</span>
												<span className={styles.mutedBadge}>{s.node ?? "cluster"}</span>
											</div>
											<div className={styles.itemMeta}>
												<span>
													{formatBytesCompact(s.diskBytes)} / {formatBytesCompact(s.maxDiskBytes)}
												</span>
												<UsageBar usedRatio={diskRatio} />
												{s.content ? <span>· {s.content}</span> : null}
											</div>
										</li>
									);
								})}
							</ul>
						)}
					</div>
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
	session,
	clusterId,
}: {
	readonly session: WorkspaceId;
	readonly clusterId: ClusterId;
}) {
	const { t } = useMessages(messages);
	const hold = useThing(ClusterKind, session, clusterId, SUMMARY_READ);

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
	return <ProxmoxClusterDashboard compact held={hold.held} thing={clusterId} workspace={session} />;
}

/** Session side-pane (`~side/rcarmo.proxmox.pane`) displaying inherited or local Proxmox clusters. */
export function ProxmoxSidePane({ session }: SidePartProps<ConversationKey | undefined>) {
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
				<RowNote>{t("loading")}</RowNote>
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
					<span className={styles.summaryText}>
						<ProxmoxIcon size={16} />
						<span>{t("paneTitle")}</span>
					</span>
					<div className={styles.headTools}>
						<IconButton
							aria-label={t("commandOpenSettings")}
							density="compact"
							hierarchy="tertiary"
							onClick={() => openModalRoute(MeModalRoute, ["proxmox"])}
							title={t("commandOpenSettings")}
						>
							<SettingsIcon />
						</IconButton>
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
			<SelectedClusterPaneBody clusterId={activeId} key={activeId} session={session} />
		</div>
	);
}
