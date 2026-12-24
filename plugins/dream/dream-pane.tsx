// Read-only `DreamSidePane` FTS5 recall & run viewer (`~side/rcarmo.dream.pane`) with compact Markdown / Plaintext toggle,
// and owner-only `DreamSettingsPanel` rendered exclusively inside `Your preferences -> Dream` (`?modal=pi.chrome.me/dream`).

import {
	imageLinks,
	Markdown,
	type MarkdownComponents,
	type MarkdownHeadingProps,
	type MarkdownRootComponentProps,
} from "@earendil-works/elanor-markdown/react";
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
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import {
	DEFAULT_DREAM_PROMPT,
	type DreamChunkCitation,
	type DreamLogFormat,
	DreamLogFormatPreference,
	type DreamModelUsage,
	DreamService,
	type DreamStatus,
	type DreamSynthesizerConfig,
} from "./contract.ts";
import styles from "./dream.module.css";
import { messages } from "./messages.ts";

const REVISION_READ = ["revision"] as const;
const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

const timeFmt = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

const HEADING_TAG = { 1: "h4", 2: "h4", 3: "h5", 4: "h5", 5: "h6", 6: "h6" } as const;

function CompactDreamHeading({ depth, children }: MarkdownHeadingProps) {
	const Tag = HEADING_TAG[depth];
	return (
		<Tag className={styles.mdHeading} data-dream-md-heading={depth} dir="auto">
			{children}
		</Tag>
	);
}

function CompactDreamRoot({ onCopy, children }: MarkdownRootComponentProps) {
	return (
		<div className={styles.mdRoot} onCopy={onCopy}>
			{children}
		</div>
	);
}

const DREAM_MARKDOWN_COMPONENTS: Partial<MarkdownComponents> = {
	...imageLinks,
	root: CompactDreamRoot,
	heading: CompactDreamHeading,
};

function formatTime(ms: number | null): string {
	if (ms === null || !Number.isFinite(ms)) return "Never";
	return timeFmt.format(ms);
}

function formatModelUsageBadge(usage: DreamModelUsage): string {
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
 * Read-only FTS5 Markdown recall & consolidation viewer for `~side/rcarmo.dream.pane`.
 * All schedule, notes directory, model synthesis, and rebuild/run controls live in `Your preferences -> Dream`.
 */
export function DreamSidePane(_props: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const hold = useHeld(DreamService, {}, REVISION_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.view} data-dream-pane="loading">
				<RowNote>{t("loading")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.view} data-dream-pane="unavailable">
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.view} data-dream-pane="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return <DreamViewerPanel client={hold.held.plain} revision={hold.held.data.revision} />;
}

export function DreamViewerPanel({
	client,
	revision,
}: {
	readonly client: Held<typeof DreamService, typeof REVISION_READ>["plain"];
	readonly revision: number;
}) {
	const { t } = useMessages(messages);
	const [prefFormat, setPrefFormat] = usePreference(DreamLogFormatPreference);
	const [localFormat, setLocalFormat] = useState<DreamLogFormat | null>(null);
	const formatAction = useAction();
	const format = localFormat ?? prefFormat;

	const [status, setStatus] = useState<DreamStatus | null>(null);
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<readonly DreamChunkCitation[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

	const selectFormat = (next: DreamLogFormat) => {
		setLocalFormat(next);
		void formatAction
			.overlap((ctx) => setPrefFormat(next, ctx))
			.then((res) => {
				if (res.kind === "done") setLocalFormat(null);
			});
	};

	const loadStatus = useCallback(async () => {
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
		void loadStatus();
	}, [loadStatus, revision]);

	const handleSearch = async (e: FormEvent) => {
		e.preventDefault();
		if (!query.trim()) {
			setResults(null);
			return;
		}
		setBusy(true);
		setError(undefined);
		try {
			const res = await client.queryNotes({ query: query.trim(), limit: 12 }, BACKGROUND_CONTEXT);
			setResults(res.results);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<section aria-label={t("paneTitle")} className={styles.view} data-dream-pane="ready">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-dream-coverage="">
					{status ? `${status.filesIndexed} files · ${status.chunksIndexed} chunks` : "…"}
				</span>

				<div className={styles.headTools}>
					<fieldset
						aria-label={t("formatSwitchLabel")}
						className={styles.formatSwitch}
						data-dream-format-switch=""
					>
						<button
							aria-pressed={format === "markdown"}
							className={styles.formatOption}
							data-dream-format="markdown"
							onClick={() => selectFormat("markdown")}
							type="button"
						>
							{t("formatMarkdown")}
						</button>
						<button
							aria-pressed={format === "plain"}
							className={styles.formatOption}
							data-dream-format="plain"
							onClick={() => selectFormat("plain")}
							type="button"
						>
							{t("formatPlain")}
						</button>
					</fieldset>

					<span data-dream-open-settings="" style={{ display: "contents" }}>
						<IconButton
							aria-label={t("commandOpenSettings")}
							density="compact"
							hierarchy="tertiary"
							onClick={() => openModalRoute(MeModalRoute, ["dream"])}
							title={t("commandOpenSettings")}
						>
							<SettingsIcon />
						</IconButton>
					</span>
					<span data-dream-refresh="" style={{ display: "contents" }}>
						<IconButton
							aria-label={t("refreshButton")}
							density="compact"
							disabled={busy}
							hierarchy="tertiary"
							onClick={() => void loadStatus()}
							title={t("refreshButton")}
						>
							<RefreshIcon />
						</IconButton>
					</span>
				</div>
			</header>

			<ErrorLine text={error} />

			<div className={styles.scrollBody}>
				<form className={styles.searchForm} onSubmit={(e) => void handleSearch(e)}>
					<input
						className={styles.input}
						data-dream-search-input=""
						onChange={(e) => setQuery(e.target.value)}
						placeholder={t("searchPlaceholder")}
						value={query}
					/>
					<span data-dream-search-submit="" style={{ display: "contents" }}>
						<Button density="compact" disabled={busy} hierarchy="secondary" type="submit">
							{t("searchButton")}
						</Button>
					</span>
				</form>

				{results !== null ? (
					results.length === 0 ? (
						<p className={styles.empty}>{t("emptyResults")}</p>
					) : (
						<ul className={styles.list} data-dream-results="">
							{results.map((hit) => (
								<li className={styles.chunkRow} data-dream-chunk={hit.chunkId} key={hit.chunkId}>
									<div className={styles.chunkCite}>
										<span className={styles.chunkTitle}>
											{hit.path}:L{hit.startLine}–L{hit.endLine}
										</span>
										<span>rev {hit.sourceRevision}</span>
									</div>
									{format === "markdown" ? (
										<div data-dream-body="markdown">
											<Markdown breaks components={DREAM_MARKDOWN_COMPONENTS} text={hit.text} />
										</div>
									) : (
										<div className={styles.chunkPlain} data-dream-body="plain">
											{hit.text}
										</div>
									)}
								</li>
							))}
						</ul>
					)
				) : null}

				<div>
					<h3 className={styles.sectionHeading}>{t("runsHeading")}</h3>
					{!status || status.recentRuns.length === 0 ? (
						<p className={styles.empty}>{t("emptyRuns")}</p>
					) : (
						<ul className={styles.list} data-dream-runs="">
							{status.recentRuns.map((run) => {
								const cls =
									run.status === "consolidated"
										? styles.statusOk
										: run.status === "failed"
											? styles.statusErr
											: styles.statusWarn;
								return (
									<li className={styles.runRow} key={run.runId}>
										<span>
											<span className={cls}>{run.status}</span> · {run.signalsProcessed} signals ·{" "}
											{run.chunksIndexed} chunks
											{run.synthesized
												? run.dreamTokens && run.dreamTokens > 0
													? ` · synthesized (${intFmt.format(run.dreamTokens)} tok)`
													: " · synthesized"
												: ""}
										</span>
										<span>{formatTime(run.startedAtMs)}</span>
									</li>
								);
							})}
						</ul>
					)}
				</div>
			</div>
		</section>
	);
}

/**
 * Owner-only Dream configuration & consolidation management panel rendered exclusively in `Your preferences -> Dream`.
 */
export function DreamSettingsPanel() {
	const { t } = useMessages(messages);
	const hold = useHeld(DreamService, {}, REVISION_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.settingsWrap} data-dream-settings-panel="loading">
				<RowNote>{t("loadingSettings")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.settingsWrap} data-dream-settings-panel="unavailable">
				<RowNote>{hold.why ?? t("settingsUnavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.settingsWrap} data-dream-settings-panel="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return <DreamConnectedSettings client={hold.held.plain} revision={hold.held.data.revision} />;
}

export function DreamConnectedSettings({
	client,
	revision,
}: {
	readonly client: Held<typeof DreamService, typeof REVISION_READ>["plain"];
	readonly revision: number;
}) {
	const { t } = useMessages(messages);
	const [status, setStatus] = useState<DreamStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const [actionFeedback, setActionFeedback] = useState<string | null>(null);

	const [notesDir, setNotesDir] = useState("");
	const [autoCron, setAutoCron] = useState("0 3 * * *");
	const [storageEdited, setStorageEdited] = useState(false);

	const [dreamPrompt, setDreamPrompt] = useState(DEFAULT_DREAM_PROMPT);
	const [promptEdited, setPromptEdited] = useState(false);

	const offeredModels = useSessionModels(status?.piWorkspace, "new");
	const models = offeredModels.kind === "ready" ? offeredModels.rows : undefined;

	const loadStatus = useCallback(async () => {
		setBusy(true);
		setError(undefined);
		try {
			const next = await client.status({}, BACKGROUND_CONTEXT);
			setStatus(next);
			if (!storageEdited) {
				setNotesDir(next.notesDir);
				setAutoCron(next.autoDreamCron);
			}
			setDreamPrompt((prev) => (promptEdited ? prev : next.synthesizer.prompt));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	}, [client, promptEdited, storageEdited]);

	useEffect(() => {
		void revision;
		void loadStatus();
	}, [loadStatus, revision]);

	const handleRebuild = async () => {
		setBusy(true);
		setError(undefined);
		setActionFeedback(null);
		try {
			const next = await client.rebuildIndex({}, BACKGROUND_CONTEXT);
			setStatus(next);
			setActionFeedback(`Rebuilt FTS5 index (${next.filesIndexed} files · ${next.chunksIndexed} chunks).`);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const handleRunDream = async () => {
		setBusy(true);
		setError(undefined);
		setActionFeedback(null);
		try {
			const out = await client.runDream({ days: 7, force: true, trigger: "manual" }, BACKGROUND_CONTEXT);
			setStatus(out.status);
			setActionFeedback(
				out.run.status === "consolidated"
					? `Consolidated ${out.run.signalsProcessed} signal${out.run.signalsProcessed === 1 ? "" : "s"} into ${out.run.journalPath ?? "journal"} (${out.status.chunksIndexed} chunks).`
					: `Dream run ${out.run.status}.`,
			);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const handleToggleAuto = async (next: boolean) => {
		setBusy(true);
		setError(undefined);
		try {
			const updated = await client.configure({ autoDreamEnabled: next }, BACKGROUND_CONTEXT);
			setStatus(updated);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const handleSaveStorage = async (e: FormEvent) => {
		e.preventDefault();
		if (!notesDir.trim() || !autoCron.trim()) return;
		setBusy(true);
		setError(undefined);
		setActionFeedback(null);
		try {
			const updated = await client.configure(
				{
					notesDir: notesDir.trim(),
					autoDreamCron: autoCron.trim(),
				},
				BACKGROUND_CONTEXT,
			);
			setStatus(updated);
			setNotesDir(updated.notesDir);
			setAutoCron(updated.autoDreamCron);
			setStorageEdited(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const updateSynthesizer = async (patch: Partial<DreamSynthesizerConfig>) => {
		if (!status) return;
		setBusy(true);
		setError(undefined);
		try {
			const merged: DreamSynthesizerConfig = {
				...status.synthesizer,
				...patch,
				prompt: (patch.prompt ?? dreamPrompt).trim() || DEFAULT_DREAM_PROMPT,
			};
			const updated = await client.configure({ synthesizer: merged }, BACKGROUND_CONTEXT);
			setStatus(updated);
			setDreamPrompt(updated.synthesizer.prompt);
			setPromptEdited(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const storageDirty =
		status !== null && (notesDir.trim() !== status.notesDir || autoCron.trim() !== status.autoDreamCron);
	const promptDirty = status !== null && dreamPrompt.trim() !== status.synthesizer.prompt;
	const promptDiffersFromDefault = dreamPrompt.trim() !== DEFAULT_DREAM_PROMPT;

	return (
		<div className={styles.settingsWrap} data-dream-settings-panel="ready">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-dream-summary="">
					{status
						? `${status.filesIndexed} files · ${status.chunksIndexed} chunks · ${status.pendingSignals} pending`
						: "…"}
				</span>

				<div className={styles.headTools}>
					<IconButton
						aria-label={t("refreshButton")}
						density="compact"
						disabled={busy}
						hierarchy="tertiary"
						onClick={() => void loadStatus()}
						title={t("refreshButton")}
					>
						<RefreshIcon />
					</IconButton>
					<span data-dream-rebuild="" style={{ display: "contents" }}>
						<Button
							className={styles.quiet}
							density="compact"
							disabled={busy}
							hierarchy="tertiary"
							onClick={() => void handleRebuild()}
						>
							{t("rebuildButton")}
						</Button>
					</span>
					<span data-dream-run="" style={{ display: "contents" }}>
						<Button density="compact" disabled={busy} hierarchy="secondary" onClick={() => void handleRunDream()}>
							{t("runDreamButton")}
						</Button>
					</span>
				</div>
			</header>

			{actionFeedback ? (
				<p className={styles.actionFeedback} data-dream-action-result="">
					{actionFeedback}
				</p>
			) : null}

			<ErrorLine text={error} />

			{status ? (
				<>
					{/* 1. Optional model-backed Dream synthesis (visually unified with Notify summarizer) */}
					<form
						className={styles.section}
						data-dream-synthesizer-section=""
						onSubmit={(e) => {
							e.preventDefault();
							void updateSynthesizer({ prompt: dreamPrompt });
						}}
					>
						<h3 className={styles.sectionHeading}>
							<span>{t("synthesizerHeading")}</span>
							<span className={styles.mutedBadge} data-dream-model-usage="">
								{formatModelUsageBadge(status.synthesizerUsage)}
							</span>
						</h3>
						<RowList data={{ "data-dream-synthesizer-rows": "" }}>
							<CheckRow
								checked={status.synthesizer.enabled}
								data={{ "data-dream-synthesizer-enabled": "" }}
								description={t("synthesizerEnableDescription")}
								disabled={busy}
								label={t("synthesizerEnableLabel")}
								onChange={(next) => void updateSynthesizer({ enabled: next })}
							/>
							<ModelPicker
								models={models}
								onChange={(choice) => void updateSynthesizer({ model: choice })}
								onNone={() => void updateSynthesizer({ model: null })}
								value={status.synthesizer.model}
								variant="rows"
							/>
						</RowList>
						<label className={styles.fieldLabel}>
							<span>{t("synthesizerPromptLabel")}</span>
							<textarea
								className={styles.textarea}
								data-dream-input="dream-prompt"
								disabled={busy}
								maxLength={4000}
								onChange={(e) => {
									setDreamPrompt(e.target.value);
									setPromptEdited(true);
								}}
								rows={3}
								value={dreamPrompt}
							/>
						</label>
						{promptDiffersFromDefault || promptDirty ? (
							<div className={styles.rowActions}>
								{promptDiffersFromDefault ? (
									<span data-dream-reset-prompt="" style={{ display: "contents" }}>
										<Button
											className={styles.quiet}
											density="compact"
											disabled={busy}
											hierarchy="tertiary"
											onClick={() => void updateSynthesizer({ prompt: DEFAULT_DREAM_PROMPT })}
											type="button"
										>
											{t("resetPromptButton")}
										</Button>
									</span>
								) : null}
								{promptDirty ? (
									<span data-dream-save-prompt="" style={{ display: "contents" }}>
										<Button
											density="compact"
											disabled={busy || !dreamPrompt.trim()}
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

					{/* 2. Notes storage & AutoDream schedule */}
					<form className={styles.section} onSubmit={(e) => void handleSaveStorage(e)}>
						<h3 className={styles.sectionHeading}>
							<span>{t("storageHeading")}</span>
							<span className={styles.mutedBadge}>Last Dream: {formatTime(status.lastDreamAtMs)}</span>
						</h3>
						<RowList>
							<CheckRow
								checked={status.autoDreamEnabled}
								data={{ "data-dream-auto-checkbox": "" }}
								description={t("autoDreamDescription")}
								disabled={busy}
								label={t("autoDreamLabel")}
								onChange={(next) => void handleToggleAuto(next)}
							/>
						</RowList>
						<div className={styles.fieldGrid}>
							<label className={styles.fieldLabel}>
								<span>{t("notesDirLabel")}</span>
								<input
									className={styles.input}
									data-dream-input="notes-dir"
									disabled={busy}
									onChange={(e) => {
										setNotesDir(e.target.value);
										setStorageEdited(true);
									}}
									value={notesDir}
								/>
							</label>
							<label className={styles.fieldLabel}>
								<span>{t("autoCronLabel")}</span>
								<input
									className={styles.input}
									data-dream-input="auto-cron"
									disabled={busy}
									onChange={(e) => {
										setAutoCron(e.target.value);
										setStorageEdited(true);
									}}
									placeholder="0 3 * * *"
									value={autoCron}
								/>
							</label>
						</div>
						{storageDirty ? (
							<div className={styles.rowActions}>
								<span data-dream-save-config="" style={{ display: "contents" }}>
									<Button
										density="compact"
										disabled={busy || !notesDir.trim() || !autoCron.trim()}
										hierarchy="secondary"
										type="submit"
									>
										{t("saveStorageButton")}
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
