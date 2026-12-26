// Server facet for `rcarmo.notify`: contributes non-secret preferences into `pi.preferences`,
// seals Pushover and HTTPS webhook/Web Push credentials exclusively via `pi.secrets` (`Secrets.seal`/`Secrets.unseal`),
// runs optional LLM notification synthesis with token tracking into `rcarmo.usage`, serves owner-only `NotifyAdmin`,
// and serves worker-scoped `NotifyWorkerGateway` for `rcarmo__notify__push__send` and session transitions.

import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	allow,
	BACKGROUND_CONTEXT,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	type Host,
	invalid,
	type KindName,
	type PiRoamPrincipal,
	PluginError,
	type TableItem,
} from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitOwner, type InterfaceHolder, ServerRuntime, Things, thingAs } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { type ModelDefinitionSource, ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	NotifyAdmin,
	NotifyLogFormatPreference,
	NotifyPanePreference,
	NotifyQuietHoursPreference,
	NotifyStripMarkdownPreference,
	NotifySummarizerPreference,
	NotifyTriggersPreference,
	NotifyWorkerGateway,
} from "./contract.ts";
import { NotifyStore, type SecretVaultSealAdapter } from "./dispatcher.ts";
import { notifyPlugin } from "./plugin.ts";
import { reportSummarizerUsageToLedger, runNotifySummarizer } from "./summarizer.ts";

export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		NotifyPanePreference,
		NotifyLogFormatPreference,
		NotifyStripMarkdownPreference,
		NotifyTriggersPreference,
		NotifyQuietHoursPreference,
		NotifySummarizerPreference,
	]);

	let store: NotifyStore | undefined;
	let activeDataDir: string | undefined;
	let revision = 1;
	const listeners = new Set<(rev: number) => void>();

	let sharedServerHost: Host<PiRoamPrincipal> | undefined;
	let sharedDefinitions: ReadonlyMap<KindName, TableItem<ModelDefinitionSource>> = new Map();
	let sharedHoldProvider: InterfaceHolder<typeof ModelProvider> | undefined;
	let sharedSecrets:
		| {
				seal: (
					args: { value: Uint8Array },
					ctx: typeof BACKGROUND_CONTEXT,
				) => Promise<import("@earendil-works/pi-roam/v1/server/secrets").Sealed>;
				unseal: (
					args: { sealed: import("@earendil-works/pi-roam/v1/server/secrets").Sealed },
					ctx: typeof BACKGROUND_CONTEXT,
				) => Promise<Uint8Array>;
		  }
		| undefined;

	contribute(host, notifyPlugin.id("summarizer-deps"), (depSelf) => {
		const runtime = depSelf.registry(ServerRuntime);
		const defs = depSelf.registry(ModelDefinitions);
		const secrets = depSelf.get(Secrets, {});
		const holder = thingAs(depSelf, ModelProvider);
		sharedSecrets = secrets;
		depSelf.on(defs, ({ value }) => {
			sharedDefinitions = value;
		});
		depSelf.open(
			async () => {
				sharedServerHost = runtime.value.host;
				sharedDefinitions = defs.value;
				sharedHoldProvider = holder;
				sharedSecrets = secrets;
				return null;
			},
			async () => {
				store?.close();
				store = undefined;
				activeDataDir = undefined;
				sharedSecrets = undefined;
			},
		);
	});

	const bumpRevision = () => {
		revision += 1;
		for (const fn of listeners) fn(revision);
	};

	let latestSecretsRef = sharedSecrets;
	const ensureStore = (
		dataDir: string,
		serverHost: Host<PiRoamPrincipal>,
		secretsRef: NonNullable<typeof sharedSecrets>,
	): NotifyStore => {
		sharedServerHost = serverHost;
		latestSecretsRef = secretsRef;
		const activeSecrets = () => sharedSecrets ?? latestSecretsRef!;
		if (!store || activeDataDir !== dataDir) {
			store?.close();
			activeDataDir = dataDir;
			const vault: SecretVaultSealAdapter = {
				seal: async (plaintextJson) => {
					const bytes = new TextEncoder().encode(plaintextJson);
					for (let attempt = 0; ; attempt++) {
						try {
							return await activeSecrets().seal({ value: bytes }, BACKGROUND_CONTEXT);
						} catch (err) {
							// On a fresh Pi start, `pi.secrets.file` provisions asynchronously during seed making.
							if (err instanceof PluginError && err.code === "pi.secrets.key-missing" && attempt < 20) {
								await delay(50);
								continue;
							}
							throw err;
						}
					}
				},
				unseal: async (sealed) => {
					const raw = await activeSecrets().unseal({ sealed }, BACKGROUND_CONTEXT);
					try {
						return new TextDecoder().decode(raw);
					} finally {
						raw.fill(0);
					}
				},
			};
			store = new NotifyStore(join(dataDir, "notify", "notify.sqlite"), vault, undefined, {
				synthesize: async (args) => {
					if (!sharedServerHost || !sharedHoldProvider) {
						return { synthesizedMessage: null, spend: null };
					}
					return runNotifySummarizer({
						serverHost: sharedServerHost,
						definitions: () => sharedDefinitions,
						holdModelProvider: sharedHoldProvider,
						...args,
					});
				},
				onSummarizerCounter: async (counter) => {
					if (sharedServerHost) {
						await reportSummarizerUsageToLedger(sharedServerHost, counter);
					}
				},
			});
		}
		return store;
	};

	// 1. Owner-only `NotifyAdmin` contract (configuration in `Your preferences -> Notify` + viewer status).
	host.serve(
		NotifyAdmin,
		(_params, _principal, _admitted, svcSelf) => {
			const runtime = svcSelf.registry(ServerRuntime);
			const secrets = svcSelf.get(Secrets, {});
			const things = svcSelf.get(Things, {});
			const stripPref = svcSelf.get(MyPreferences, { key: NotifyStripMarkdownPreference.name });
			const triggersPref = svcSelf.get(MyPreferences, { key: NotifyTriggersPreference.name });
			const quietPref = svcSelf.get(MyPreferences, { key: NotifyQuietHoursPreference.name });
			const summarizerPref = svcSelf.get(MyPreferences, { key: NotifySummarizerPreference.name });
			const revCell = svcSelf.writable(revision);

			const openStore = () => ensureStore(runtime.value.dataDir, runtime.value.host, secrets);

			// Hydrate headless SQLite mirror from owner `MyPreferences` when `notify_config` is empty (e.g. after backup
			// restore), preserve existing `notify_config` rows on upgrade, and propagate subsequent preference edits.
			let seenStrip = false;
			svcSelf.on(stripPref.current, ({ value }) => {
				const s = openStore();
				const next = readPreferenceValue(NotifyStripMarkdownPreference, value);
				const initial = !seenStrip;
				seenStrip = true;
				if (!s.hasConfig("strip_markdown")) {
					if (next !== NotifyStripMarkdownPreference.default) {
						s.setStripMarkdown(next);
						bumpRevision();
					}
					return;
				}
				if (!initial && s.stripMarkdown() !== next) {
					s.setStripMarkdown(next);
					bumpRevision();
				}
			});
			let seenTriggers = false;
			svcSelf.on(triggersPref.current, ({ value }) => {
				const s = openStore();
				const next = readPreferenceValue(NotifyTriggersPreference, value);
				const initial = !seenTriggers;
				seenTriggers = true;
				if (!s.hasConfig("triggers")) {
					if (JSON.stringify(next) !== JSON.stringify(NotifyTriggersPreference.default)) {
						s.setTriggers(next);
						bumpRevision();
					}
					return;
				}
				if (!initial && JSON.stringify(s.triggers()) !== JSON.stringify(next)) {
					s.setTriggers(next);
					bumpRevision();
				}
			});
			let seenQuiet = false;
			svcSelf.on(quietPref.current, ({ value }) => {
				const s = openStore();
				const next = readPreferenceValue(NotifyQuietHoursPreference, value);
				const initial = !seenQuiet;
				seenQuiet = true;
				if (!s.hasConfig("quiet_hours")) {
					if (JSON.stringify(next) !== JSON.stringify(NotifyQuietHoursPreference.default)) {
						try {
							s.setQuietHours(next);
							bumpRevision();
						} catch {
							// Ignore invalid persisted value.
						}
					}
					return;
				}
				if (!initial && JSON.stringify(s.quietHours()) !== JSON.stringify(next)) {
					try {
						s.setQuietHours(next);
						bumpRevision();
					} catch {
						// Ignore invalid persisted value and preserve current usable state.
					}
				}
			});
			let seenSummarizer = false;
			svcSelf.on(summarizerPref.current, ({ value }) => {
				const s = openStore();
				const next = readPreferenceValue(NotifySummarizerPreference, value);
				const initial = !seenSummarizer;
				seenSummarizer = true;
				if (!s.hasConfig("summarizer")) {
					if (JSON.stringify(next) !== JSON.stringify(NotifySummarizerPreference.default)) {
						s.setSummarizer(next);
						bumpRevision();
					}
					return;
				}
				if (!initial && JSON.stringify(s.summarizer()) !== JSON.stringify(next)) {
					s.setSummarizer(next);
					bumpRevision();
				}
			});

			svcSelf.onLive(async (ctx) => {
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

			const readAdminStatus = async (ctx: Parameters<typeof things.pi>[1]) => {
				const piWorkspace = await things.pi({}, ctx).catch(() => undefined);
				return openStore().status(Date.now(), piWorkspace);
			};

			return {
				revision: svcSelf.derive([revCell], ([r]) => r),
				// Keep the full owner log as the default. Match session IDs in storage, not titles or message text.
				status: async ({ session }, ctx) =>
					session === undefined ? readAdminStatus(ctx) : openStore().workerStatus(session),
				configure: async (input, ctx) => {
					const s = openStore();
					try {
						if (input.pushover !== undefined) {
							await s.setPushoverSecret(input.pushover);
						}
						if (input.webhook !== undefined) {
							await s.setWebhookSecret(input.webhook);
						}
						if (input.stripMarkdown !== undefined) {
							s.setStripMarkdown(input.stripMarkdown);
							await stripPref
								.set({ version: NotifyStripMarkdownPreference.version, value: input.stripMarkdown }, ctx)
								.catch(() => {});
						}
						if (input.triggers !== undefined) {
							s.setTriggers(input.triggers);
							await triggersPref
								.set({ version: NotifyTriggersPreference.version, value: input.triggers }, ctx)
								.catch(() => {});
						}
						if (input.quietHours !== undefined) {
							s.setQuietHours(input.quietHours);
							await quietPref
								.set({ version: NotifyQuietHoursPreference.version, value: input.quietHours }, ctx)
								.catch(() => {});
						}
						if (input.summarizer !== undefined) {
							s.setSummarizer(input.summarizer);
							await summarizerPref
								.set({ version: NotifySummarizerPreference.version, value: s.summarizer() }, ctx)
								.catch(() => {});
						}
						bumpRevision();
						return readAdminStatus(ctx);
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
				clearDeliveries: async (_args, ctx) => {
					const s = openStore();
					s.clearDeliveries();
					bumpRevision();
					return readAdminStatus(ctx);
				},
				sendTest: async ({ title, message }, ctx) => {
					const s = openStore();
					const delivery = await s.dispatch({
						trigger: "test",
						title: title?.trim() || "Pi Roam test notification",
						message: message?.trim() || "Pushover / HTTPS Web Push delivery verified.",
						priority: "normal",
						force: true,
					});
					bumpRevision();
					return { delivery, status: await readAdminStatus(ctx) };
				},
			};
		},
		{ admit: admitOwner },
	);

	// 2. Worker-scoped `NotifyWorkerGateway` (outbound nudges + session attention transitions, zero secret access).
	host.serve(
		NotifyWorkerGateway,
		(_params, _principal, { session: workerSession }, gwSelf) => {
			const runtime = gwSelf.registry(ServerRuntime);
			const secrets = gwSelf.get(Secrets, {});
			const openStore = () => ensureStore(runtime.value.dataDir, runtime.value.host, secrets);

			return {
				status: async () => openStore().workerStatus(workerSession),
				sendPush: async ({ session, title, message, priority, force }) => {
					if (workerSession !== undefined && workerSession !== session) {
						throw forbidden("rcarmo.notify: workers can only record deliveries for their own session");
					}
					const s = openStore();
					const delivery = await s.dispatch({
						trigger: "agent",
						session,
						title: title?.trim() || `Session ${session.slice(0, 8)}`,
						message: message.trim(),
						priority: priority ?? "normal",
						force: force === true,
					});
					bumpRevision();
					return { delivery };
				},
				reportTransition: async ({ session, kind, summary }) => {
					if (workerSession !== undefined && workerSession !== session) {
						throw forbidden("rcarmo.notify: workers can only record deliveries for their own session");
					}
					const s = openStore();
					await s.dispatch({
						trigger: kind,
						session,
						title:
							kind === "failed"
								? `Session failed (${session.slice(0, 8)})`
								: kind === "needs_you"
									? `Session needs input (${session.slice(0, 8)})`
									: `Run completed (${session.slice(0, 8)})`,
						message: summary.trim() || `Session ${session.slice(0, 8)} entered ${kind}.`,
						priority: kind === "failed" ? "high" : "normal",
						force: false,
					});
					bumpRevision();
					return { recorded: true as const };
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal?.kind === "worker"
					? constant(allow({ session: principal.session }))
					: principal?.kind === "server"
						? constant(allow({}))
						: constant(deny("rcarmo.notify: worker gateway only")),
		},
	);
});
