// Splittable Dream memory & FTS5 note recall side-pane (`~side/rcarmo.dream.pane`) for `rcarmo.dream`.

import { Button, IconButton } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	CheckRow,
	ErrorLine,
	type Held,
	NotAvailable,
	RefreshIcon,
	RowNote,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { type DreamChunkCitation, DreamService, type DreamStatus } from "./contract.ts";
import styles from "./dream.module.css";
import { messages } from "./messages.ts";

const REVISION_READ = ["revision"] as const;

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

	return <DreamConnectedView client={hold.held.plain} revision={hold.held.data.revision} />;
}

export function DreamConnectedView({
	client,
	revision,
}: {
	readonly client: Held<typeof DreamService, typeof REVISION_READ>["plain"];
	readonly revision: number;
}) {
	const { t } = useMessages(messages);
	const [status, setStatus] = useState<DreamStatus | null>(null);
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<readonly DreamChunkCitation[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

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

	const handleRebuild = async () => {
		setBusy(true);
		setError(undefined);
		try {
			const next = await client.rebuildIndex({}, BACKGROUND_CONTEXT);
			setStatus(next);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const handleRunDream = async () => {
		setBusy(true);
		setError(undefined);
		try {
			const out = await client.runDream({ days: 7, force: true, trigger: "manual" }, BACKGROUND_CONTEXT);
			setStatus(out.status);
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

	return (
		<section aria-label={t("paneTitle")} className={styles.view} data-dream-pane="ready">
			<header className={styles.bar}>
				<span className={styles.summaryText} data-dream-coverage="">
					{status ? `${status.filesIndexed} files · ${status.chunksIndexed} chunks` : "…"}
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

			<ErrorLine text={error} />

			<div className={styles.scrollBody}>
				{status ? (
					<>
						<div className={styles.metaGrid}>
							<div className={styles.metaItem}>
								<span className={styles.metaLabel}>Last Dream</span>
								<span className={styles.metaValue}>{formatTime(status.lastDreamAtMs)}</span>
							</div>
							<div className={styles.metaItem}>
								<span className={styles.metaLabel}>Pending signals</span>
								<span className={styles.metaValue}>{status.pendingSignals}</span>
							</div>
							<div className={styles.metaItem}>
								<span className={styles.metaLabel}>Notes directory</span>
								<span className={styles.metaValue}>{status.notesDir}</span>
							</div>
						</div>

						<CheckRow
							checked={status.autoDreamEnabled}
							data={{ "data-dream-auto-checkbox": "" }}
							description={t("autoDreamDescription")}
							disabled={busy}
							label={t("autoDreamLabel")}
							onChange={(next) => void handleToggleAuto(next)}
						/>
					</>
				) : null}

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
										<span>
											{hit.path}:L{hit.startLine}–L{hit.endLine}
										</span>
										<span>rev {hit.sourceRevision}</span>
									</div>
									<p className={styles.chunkBody}>{hit.text}</p>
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
