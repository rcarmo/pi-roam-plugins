// Read-only `DreamSidePane` FTS5 recall & run viewer (`~side/rcarmo.dream.pane`) with compact Markdown / Plaintext toggle,
// and owner-only `DreamSettingsPanel` rendered exclusively inside `Your preferences -> Dream` (`?modal=pi.chrome.me/dream`).

import { Button, Field, IconButton, Input, SegmentedControl, TextArea } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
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
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { CompactMarkdown } from "../../shared/compact-markdown/compact-markdown.tsx";
import { DraftSearch } from "../../shared/draft-keys/draft-search.tsx";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { PaneReadCache, pendingOnly } from "../../shared/pane-read-cache/cache.ts";
import { RefreshAction } from "../../shared/resource-dashboard/refresh-action.tsx";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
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
const statusReads = new PaneReadCache<DreamStatus>(4);
const searchReads = new PaneReadCache<{ results: readonly DreamChunkCitation[] }>(0);
const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

const timeFmt = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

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
export function DreamSidePane({ session, conversation }: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const hold = useHeld(DreamService, {}, REVISION_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.view} data-dream-pane="loading">
				<LoadingStatus label={t("loading")} />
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

	return (
		<DreamViewerPanel
			client={hold.held.plain}
			key={`${session}/${conversation}`}
			revision={hold.held.data.revision}
			sendTarget={{ session, conversation }}
		/>
	);
}

export function DreamViewerPanel({
	client,
	revision,
	sendTarget,
}: {
	readonly client: Held<typeof DreamService, typeof REVISION_READ>["plain"];
	readonly revision: number;
	readonly sendTarget?: SendTarget | undefined;
}) {
	const { t } = useMessages(messages);
	const [prefFormat, setPrefFormat] = usePreference(DreamLogFormatPreference);
	const [formatPick, setFormatPick] = useState<{ value: DreamLogFormat; saved: boolean }>();
	const formatAction = useAction();
	// Keep the newest choice visible through overlapping writes, and local to this pane if it was refused.
	const format =
		formatPick !== undefined && (!formatPick.saved || formatAction.pending) ? formatPick.value : prefFormat;

	const [status, setStatus] = useState<DreamStatus | null>(null);
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<readonly DreamChunkCitation[] | null>(null);
	const [selectedChunk, setSelectedChunk] = useState("");
	const excerpt = results?.find((hit) => hit.chunkId === selectedChunk);
	const citation = (hit: DreamChunkCitation) => `${hit.path}:L${hit.startLine}–L${hit.endLine}`;
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const [searching, setSearching] = useState(false);
	const [searchError, setSearchError] = useState<string | undefined>(undefined);
	const canClear = query !== "" || results !== null || searchError !== undefined;

	const selectFormat = (next: DreamLogFormat) => {
		const pick = { value: next, saved: false };
		setFormatPick(pick);
		void formatAction
			.overlap((ctx) => setPrefFormat(next, ctx))
			.then((res) => {
				if (res.kind === "done") setFormatPick((latest) => (latest === pick ? { ...pick, saved: true } : latest));
			});
	};

	const statusAbort = useRef<AbortController | null>(null);
	const searchAbort = useRef<AbortController | null>(null);
	const loadStatus = useCallback(
		async (force = false) => {
			statusAbort.current?.abort();
			const request = new AbortController();
			statusAbort.current = request;
			setBusy(true);
			setError(undefined);
			try {
				const next = await statusReads.consume(
					client,
					String(revision),
					(signal) => client.status({}, withAbortSignal(signal, BACKGROUND_CONTEXT)),
					{ expiresAt: (at) => at + 10_000, force },
					request.signal,
				);
				if (!request.signal.aborted) setStatus(next);
			} catch (err) {
				if (!request.signal.aborted) setError(err instanceof Error ? err.message : String(err));
			} finally {
				if (!request.signal.aborted) setBusy(false);
			}
		},
		[client, revision],
	);

	useEffect(() => {
		void loadStatus();
		return () => statusAbort.current?.abort();
	}, [loadStatus]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: retire searches when their admitted client changes.
	useEffect(() => () => searchAbort.current?.abort(), [client]);

	const clearSearch = () => {
		if (searching) return;
		setQuery("");
		setSelectedChunk("");
		setResults(null);
		setSearchError(undefined);
	};

	const handleSearch = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		if (busy || searching) return;
		const searchQuery = query.trim();
		setSelectedChunk("");
		setSearchError(undefined);
		if (!searchQuery) {
			setResults(null);
			return;
		}
		setSearching(true);
		searchAbort.current?.abort();
		const request = new AbortController();
		searchAbort.current = request;
		try {
			const res = await searchReads.consume(
				client,
				JSON.stringify([searchQuery, revision]),
				(signal) =>
					client.queryNotes({ query: searchQuery, limit: 12 }, withAbortSignal(signal, BACKGROUND_CONTEXT)),
				pendingOnly,
				request.signal,
			);
			if (!request.signal.aborted) setResults(res.results);
		} catch (err) {
			if (!request.signal.aborted) setSearchError(err instanceof Error ? err.message : String(err));
		} finally {
			if (!request.signal.aborted) setSearching(false);
		}
	};

	return (
		<section aria-label={t("paneTitle")} className={styles.view} data-dream-pane="ready">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-dream-coverage="">
					{status ? t("indexCoverage", status.filesIndexed, status.chunksIndexed) : "…"}
				</span>

				<div className={styles.headTools}>
					<SegmentedControl.Root<DreamLogFormat>
						aria-label={t("formatSwitchLabel")}
						data-dream-format-switch=""
						density="compact"
						onValueChange={([next]) => {
							if (next) selectFormat(next);
						}}
						value={[format]}
					>
						<SegmentedControl.Item data-dream-format="markdown" value="markdown">
							{t("formatMarkdown")}
						</SegmentedControl.Item>
						<SegmentedControl.Item data-dream-format="plain" value="plain">
							{t("formatPlain")}
						</SegmentedControl.Item>
					</SegmentedControl.Root>

					<span data-dream-refresh="" style={{ display: "contents" }}>
						<RefreshAction
							label={t("refreshButton")}
							onClick={() => void loadStatus(true)}
							busy={busy}
							disabled={searching}
						/>
					</span>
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
				</div>
			</header>

			<ErrorLine text={searchError ?? error} />

			<div className={styles.scrollBody}>
				<form className={styles.searchForm} onSubmit={(e) => void handleSearch(e)}>
					<DraftSearch
						aria-label={t("searchLabel")}
						data-dream-search-input=""
						density="compact"
						clearLabel={t("clearSearchButton")}
						clearDisabled={searching}
						onClear={canClear ? clearSearch : undefined}
						onValueChange={setQuery}
						placeholder={t("searchPlaceholder")}
						rootClassName={styles.searchInput}
						value={query}
					/>
					<span data-dream-search-submit="" style={{ display: "contents" }}>
						<Button density="compact" disabled={busy} hierarchy="secondary" pending={searching} type="submit">
							{t("searchButton")}
						</Button>
					</span>
				</form>

				{sendTarget && results && results.length > 0 && !searching && searchError === undefined ? (
					<div className={styles.excerptTools}>
						<TargetPicker
							items={[
								{ value: "", label: t("noExcerpt") },
								...results.map((hit) => ({ value: hit.chunkId, label: citation(hit) })),
							]}
							label={t("pickExcerpt")}
							onChange={setSelectedChunk}
							value={excerpt?.chunkId ?? ""}
						/>
						{excerpt ? (
							<SendToAgent
								compact
								context={() => t("sendExcerpt", citation(excerpt), excerpt.sourceRevision, excerpt.text)}
								key={selectedChunk}
								source={t("paneTitle")}
								t={t}
								target={sendTarget}
							/>
						) : null}
					</div>
				) : null}

				{results !== null ? (
					results.length === 0 ? (
						searching || searchError !== undefined ? null : (
							<p className={styles.empty}>{t("emptyResults")}</p>
						)
					) : (
						<ul className={styles.list} data-dream-results="" data-selectable="">
							{results.map((hit) => (
								<li className={styles.chunkRow} data-dream-chunk={hit.chunkId} key={hit.chunkId}>
									<div className={styles.chunkCite}>
										<span className={styles.chunkTitle}>{citation(hit)}</span>
										<span>rev {hit.sourceRevision}</span>
									</div>
									{format === "markdown" ? (
										<div data-dream-body="markdown">
											<CompactMarkdown text={hit.text} />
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
					{status === null ? (
						error === undefined ? (
							<LoadingStatus label={t("loading")} />
						) : null
					) : status.recentRuns.length === 0 ? (
						<p className={styles.empty}>{t("emptyRuns")}</p>
					) : (
						<ul className={styles.list} data-dream-runs="" data-selectable={results?.length ? undefined : ""}>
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
				<LoadingStatus label={t("loadingSettings")} />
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
			setActionFeedback(t("indexRebuilt", next.filesIndexed, next.chunksIndexed));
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
		if (!notesDir.trim()) return;
		setBusy(true);
		setError(undefined);
		setActionFeedback(null);
		try {
			const updated = await client.configure(
				{
					notesDir: notesDir.trim(),
				},
				BACKGROUND_CONTEXT,
			);
			setStatus(updated);
			setNotesDir(updated.notesDir);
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

	const storageDirty = status !== null && (status.storageNeedsReview || notesDir.trim() !== status.notesDir);
	const promptDirty = status !== null && dreamPrompt.trim() !== status.synthesizer.prompt;
	const promptDiffersFromDefault = dreamPrompt.trim() !== DEFAULT_DREAM_PROMPT;

	return (
		<div className={styles.settingsWrap} data-dream-settings-panel="ready">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-dream-summary="">
					{status ? t("indexStatus", status.filesIndexed, status.chunksIndexed, status.pendingSignals) : "…"}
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
							disabled={busy || status?.storageNeedsReview}
							hierarchy="tertiary"
							onClick={() => void handleRebuild()}
						>
							{t("rebuildButton")}
						</Button>
					</span>
					<span data-dream-run="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={busy || status?.storageNeedsReview}
							hierarchy="secondary"
							onClick={() => void handleRunDream()}
						>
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

			<ErrorLine text={error ?? (status?.storageNeedsReview ? t("storageNeedsReview") : undefined)} />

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
						<Field.Root disabled={busy}>
							<Field.Label>{t("synthesizerPromptLabel")}</Field.Label>
							<TextArea
								data-dream-input="dream-prompt"
								maxLength={4000}
								onValueChange={(next) => {
									setDreamPrompt(next);
									setPromptEdited(true);
								}}
								rows={3}
								value={dreamPrompt}
							/>
						</Field.Root>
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
							<Field.Root disabled={busy}>
								<Field.Label>{t("notesDirLabel")}</Field.Label>
								<Input
									className={styles.codeInput}
									data-dream-input="notes-dir"
									onValueChange={(next) => {
										setNotesDir(next);
										setStorageEdited(true);
									}}
									value={notesDir}
								/>
							</Field.Root>
						</div>
						{storageDirty ? (
							<div className={styles.rowActions}>
								<span data-dream-save-config="" style={{ display: "contents" }}>
									<Button
										density="compact"
										disabled={busy || !notesDir.trim()}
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
