// Server facet for `rcarmo.dream`: manages `DreamIndexStore` (SQLite FTS5 + 4-phase consolidation),
// serves `DreamService`, and loosely contributes a nightly `auto-dream` job to `rcarmo.scheduler.jobs`.

import { join } from "node:path";
import { allow, constant, defineFacet, deny, invalid, plugin, type TableItem } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import type { RegisteredServerJob } from "../scheduler/contract.server.ts";
import { DreamPanePreference, DreamService } from "./contract.ts";
import { DreamIndexStore, SourceStaleError } from "./index-store.ts";

const SchedulerJobs = plugin("rcarmo.scheduler").registry<
	readonly RegisteredServerJob[],
	ReadonlyMap<string, TableItem<RegisteredServerJob>>
>("jobs", { version: 1 });

export default defineFacet((host, self) => {
	self.contribute(Preferences, [DreamPanePreference]);

	let store: DreamIndexStore | undefined;
	let activeDataDir: string | undefined;
	let revision = 1;
	const listeners = new Set<(rev: number) => void>();

	const bumpRevision = () => {
		revision += 1;
		for (const fn of listeners) fn(revision);
	};

	const ensureStore = (dataDir: string): DreamIndexStore => {
		if (!store || activeDataDir !== dataDir) {
			store?.close();
			activeDataDir = dataDir;
			store = new DreamIndexStore(join(dataDir, "dream", "index.sqlite"), join(dataDir, "dream", "notes"));
			store.rebuildIndex();
		}
		return store;
	};

	// Loosely contribute nightly AutoDream consolidation (`0 3 * * *`) to `rcarmo.scheduler` when loaded.
	const nightlyJob: RegisteredServerJob = {
		id: "rcarmo.dream.nightly",
		title: "Nightly AutoDream memory consolidation",
		cron: "0 3 * * *",
		run: async (nowMs) => {
			if (!activeDataDir) return;
			const s = ensureStore(activeDataDir);
			if (!s.status().autoDreamEnabled) return;
			s.runDream({ days: 1, force: false, trigger: "scheduled", nowMs });
			bumpRevision();
		},
	};
	self.contribute(SchedulerJobs, [nightlyJob]);

	host.serve(
		DreamService,
		(_params, _principal, _admitted, svcSelf) => {
			const runtime = svcSelf.registry(ServerRuntime);
			const revCell = svcSelf.writable(revision);

			svcSelf.onLive(async (ctx) => {
				// Prime `activeDataDir` & derived index on first bind.
				ensureStore(runtime.value.dataDir);
				const listener = (nextRev: number) => revCell.set(nextRev);
				listeners.add(listener);
				try {
					await new Promise<void>((resolve) => {
						if (ctx.abortSignal?.aborted) {
							resolve();
							return;
						}
						ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
					});
				} finally {
					listeners.delete(listener);
				}
			});

			return {
				revision: svcSelf.derive([revCell], ([r]) => r),
				status: async () => ensureStore(runtime.value.dataDir).status(),
				configure: async (opts) => {
					const next = ensureStore(runtime.value.dataDir).configure(opts);
					bumpRevision();
					return next;
				},
				rebuildIndex: async () => {
					const next = ensureStore(runtime.value.dataDir).rebuildIndex();
					bumpRevision();
					return next;
				},
				queryNotes: async ({ query, limit }) => {
					const s = ensureStore(runtime.value.dataDir);
					try {
						return { results: s.queryNotes(query, limit) };
					} catch (err) {
						if (err instanceof SourceStaleError) {
							throw invalid("args", err.message);
						}
						throw err;
					}
				},
				getNoteChunk: async ({ chunkId, expectedRevision }) => {
					const s = ensureStore(runtime.value.dataDir);
					try {
						return s.getNoteChunk(chunkId, expectedRevision);
					} catch (err) {
						if (err instanceof SourceStaleError) {
							throw invalid("args", err.message);
						}
						throw err;
					}
				},
				recordSignal: async ({ session, excerpt, timestampMs }) => {
					ensureStore(runtime.value.dataDir).recordSignal(session, excerpt, timestampMs);
					return { recorded: true as const };
				},
				runDream: async ({ days, force, trigger }) => {
					const out = ensureStore(runtime.value.dataDir).runDream({
						...(days !== undefined ? { days } : {}),
						...(force !== undefined ? { force } : {}),
						...(trigger !== undefined ? { trigger } : {}),
					});
					bumpRevision();
					return out;
				},
			};
		},
		{
			admit: (params, principal, admitSelf) => {
				if (principal?.kind === "worker" || principal?.kind === "server") {
					return constant(allow({}));
				}
				if (principal === undefined) {
					return constant(deny("rcarmo.dream: authentication required"));
				}
				return admitOwner(params, principal, admitSelf);
			},
		},
	);
});
