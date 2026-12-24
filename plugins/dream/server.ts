// Server facet for `rcarmo.dream`: manages `DreamIndexStore` (SQLite FTS5 + 4-phase consolidation + optional LLM synthesis),
// reports synthesis token spend to `rcarmo.usage`, serves `DreamService`, and loosely contributes a nightly job to `rcarmo.scheduler.jobs`.

import { join } from "node:path";
import {
	allow,
	constant,
	contribute,
	defineFacet,
	deny,
	type Host,
	invalid,
	type KindName,
	type PiRoamPrincipal,
	plugin,
	type TableItem,
} from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitOwner, type InterfaceHolder, ServerRuntime, Things, thingAs } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { type ModelDefinitionSource, ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import type { RegisteredServerJob } from "../scheduler/contract.server.ts";
import {
	DreamAutoEnabledPreference,
	DreamLogFormatPreference,
	DreamPanePreference,
	DreamService,
	DreamSynthesizerPreference,
} from "./contract.ts";
import { DreamIndexStore, SourceStaleError } from "./index-store.ts";
import { dreamPlugin } from "./plugin.ts";
import { reportDreamUsageToLedger, runDreamSynthesizer } from "./synthesizer.ts";

const SchedulerJobs = plugin("rcarmo.scheduler").registry<
	readonly RegisteredServerJob[],
	ReadonlyMap<string, TableItem<RegisteredServerJob>>
>("jobs", { version: 1 });

export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		DreamPanePreference,
		DreamLogFormatPreference,
		DreamAutoEnabledPreference,
		DreamSynthesizerPreference,
	]);

	let store: DreamIndexStore | undefined;
	let activeDataDir: string | undefined;
	let revision = 1;
	const listeners = new Set<(rev: number) => void>();

	let sharedServerHost: Host<PiRoamPrincipal> | undefined;
	let sharedDefinitions: ReadonlyMap<KindName, TableItem<ModelDefinitionSource>> = new Map();
	let sharedHoldProvider: InterfaceHolder<typeof ModelProvider> | undefined;

	contribute(host, dreamPlugin.id("synthesizer-deps"), (depSelf) => {
		const runtime = depSelf.registry(ServerRuntime);
		const defs = depSelf.registry(ModelDefinitions);
		const holder = thingAs(depSelf, ModelProvider);
		depSelf.on(defs, ({ value }) => {
			sharedDefinitions = value;
		});
		depSelf.open(
			async () => {
				sharedServerHost = runtime.value.host;
				sharedDefinitions = defs.value;
				sharedHoldProvider = holder;
				ensureStore(runtime.value.dataDir, runtime.value.host);
				return null;
			},
			async () => {
				store?.close();
				store = undefined;
				activeDataDir = undefined;
			},
		);
	});

	const bumpRevision = () => {
		revision += 1;
		for (const fn of listeners) fn(revision);
	};

	const ensureStore = (dataDir: string, serverHost?: Host<PiRoamPrincipal>): DreamIndexStore => {
		if (serverHost) sharedServerHost = serverHost;
		if (!store || activeDataDir !== dataDir) {
			store?.close();
			activeDataDir = dataDir;
			store = new DreamIndexStore(join(dataDir, "dream", "index.sqlite"), join(dataDir, "dream", "notes"), {
				synthesize: async (args) => {
					if (!sharedServerHost || !sharedHoldProvider) {
						return { synthesizedMarkdown: null, spend: null };
					}
					return runDreamSynthesizer({
						serverHost: sharedServerHost,
						definitions: () => sharedDefinitions,
						holdModelProvider: sharedHoldProvider,
						...args,
					});
				},
				onModelCounter: async (counter) => {
					if (sharedServerHost) {
						await reportDreamUsageToLedger(sharedServerHost, counter);
					}
				},
			});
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
			await s.runDream({ days: 1, force: false, trigger: "scheduled", nowMs });
			bumpRevision();
		},
	};
	self.contribute(SchedulerJobs, [nightlyJob]);

	host.serve(
		DreamService,
		(_params, principal, _admitted, svcSelf) => {
			const runtime = svcSelf.registry(ServerRuntime);
			const things = svcSelf.get(Things, {});
			const revCell = svcSelf.writable(revision);
			const isPerson = principal?.kind === "person";

			const autoPref = isPerson ? svcSelf.get(MyPreferences, { key: DreamAutoEnabledPreference.name }) : undefined;
			const synthPref = isPerson ? svcSelf.get(MyPreferences, { key: DreamSynthesizerPreference.name }) : undefined;

			const openStore = () => ensureStore(runtime.value.dataDir, runtime.value.host);

			if (autoPref) {
				let seenAuto = false;
				svcSelf.on(autoPref.current, ({ value }) => {
					const s = openStore();
					const next = readPreferenceValue(DreamAutoEnabledPreference, value);
					const initial = !seenAuto;
					seenAuto = true;
					if (!initial && s.status().autoDreamEnabled !== next) {
						s.configure({ autoDreamEnabled: next });
						bumpRevision();
					}
				});
			}

			if (synthPref) {
				let seenSynth = false;
				svcSelf.on(synthPref.current, ({ value }) => {
					const s = openStore();
					const next = readPreferenceValue(DreamSynthesizerPreference, value);
					const initial = !seenSynth;
					seenSynth = true;
					if (!s.hasMeta("synthesizer_json")) {
						if (JSON.stringify(next) !== JSON.stringify(DreamSynthesizerPreference.default)) {
							s.setSynthesizer(next);
							bumpRevision();
						}
						return;
					}
					if (!initial && JSON.stringify(s.synthesizer()) !== JSON.stringify(next)) {
						s.setSynthesizer(next);
						bumpRevision();
					}
				});
			}

			svcSelf.onLive(async (ctx) => {
				openStore();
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

			const readServiceStatus = async (ctx: Parameters<typeof things.pi>[1]) => {
				const piWorkspace = isPerson ? await things.pi({}, ctx).catch(() => undefined) : undefined;
				return openStore().status(piWorkspace);
			};

			return {
				revision: svcSelf.derive([revCell], ([r]) => r),
				status: async (_args, ctx) => readServiceStatus(ctx),
				configure: async (opts, ctx) => {
					const s = openStore();
					try {
						s.configure(opts);
						if (opts.autoDreamEnabled !== undefined && autoPref) {
							await autoPref
								.set({ version: DreamAutoEnabledPreference.version, value: opts.autoDreamEnabled }, ctx)
								.catch(() => {});
						}
						if (opts.synthesizer !== undefined && synthPref) {
							await synthPref
								.set({ version: DreamSynthesizerPreference.version, value: s.synthesizer() }, ctx)
								.catch(() => {});
						}
						bumpRevision();
						return readServiceStatus(ctx);
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
				rebuildIndex: async (_args, ctx) => {
					openStore().rebuildIndex();
					bumpRevision();
					return readServiceStatus(ctx);
				},
				queryNotes: async ({ query, limit }) => {
					const s = openStore();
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
					const s = openStore();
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
					openStore().recordSignal(session, excerpt, timestampMs);
					return { recorded: true as const };
				},
				runDream: async ({ days, force, trigger }, ctx) => {
					const s = openStore();
					const out = await s.runDream({
						...(days !== undefined ? { days } : {}),
						...(force !== undefined ? { force } : {}),
						...(trigger !== undefined ? { trigger } : {}),
					});
					bumpRevision();
					return { run: out.run, status: await readServiceStatus(ctx) };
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
