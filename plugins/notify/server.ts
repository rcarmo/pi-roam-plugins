// Server facet for `rcarmo.notify`: contributes non-secret preferences into `pi.preferences`,
// seals Pushover and HTTPS webhook/Web Push credentials exclusively via `pi.secrets` (`Secrets.seal`/`Secrets.unseal`),
// serves owner-only `NotifyAdmin` (backing `Your preferences -> Notify` and the read-only `Notify` viewer pane),
// and serves worker-scoped `NotifyWorkerGateway` for `rcarmo__notify__push__send` and session transitions.

import { join } from "node:path";
import { allow, BACKGROUND_CONTEXT, constant, defineFacet, deny, invalid } from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	NotifyAdmin,
	NotifyLogFormatPreference,
	NotifyPanePreference,
	NotifyQuietHoursPreference,
	NotifyStripMarkdownPreference,
	NotifyTriggersPreference,
	NotifyWorkerGateway,
} from "./contract.ts";
import { NotifyStore, type SecretVaultSealAdapter } from "./dispatcher.ts";

export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		NotifyPanePreference,
		NotifyLogFormatPreference,
		NotifyStripMarkdownPreference,
		NotifyTriggersPreference,
		NotifyQuietHoursPreference,
	]);

	let store: NotifyStore | undefined;
	let activeDataDir: string | undefined;
	let revision = 1;
	const listeners = new Set<(rev: number) => void>();

	const bumpRevision = () => {
		revision += 1;
		for (const fn of listeners) fn(revision);
	};

	const ensureStore = (
		dataDir: string,
		secretsRef: {
			seal: (
				args: { value: Uint8Array },
				ctx: typeof BACKGROUND_CONTEXT,
			) => Promise<import("@earendil-works/pi-roam/v1/server/secrets").Sealed>;
			unseal: (
				args: { sealed: import("@earendil-works/pi-roam/v1/server/secrets").Sealed },
				ctx: typeof BACKGROUND_CONTEXT,
			) => Promise<Uint8Array>;
		},
	): NotifyStore => {
		if (!store || activeDataDir !== dataDir) {
			store?.close();
			activeDataDir = dataDir;
			const vault: SecretVaultSealAdapter = {
				seal: async (plaintextJson) =>
					secretsRef.seal({ value: new TextEncoder().encode(plaintextJson) }, BACKGROUND_CONTEXT),
				unseal: async (sealed) => {
					const raw = await secretsRef.unseal({ sealed }, BACKGROUND_CONTEXT);
					try {
						return new TextDecoder().decode(raw);
					} finally {
						raw.fill(0);
					}
				},
			};
			store = new NotifyStore(join(dataDir, "notify", "notify.sqlite"), vault);
		}
		return store;
	};

	// 1. Owner-only `NotifyAdmin` contract (configuration in `Your preferences -> Notify` + viewer status).
	host.serve(
		NotifyAdmin,
		(_params, _principal, _admitted, svcSelf) => {
			const runtime = svcSelf.registry(ServerRuntime);
			const secrets = svcSelf.get(Secrets, {});
			const stripPref = svcSelf.get(MyPreferences, { key: NotifyStripMarkdownPreference.name });
			const triggersPref = svcSelf.get(MyPreferences, { key: NotifyTriggersPreference.name });
			const quietPref = svcSelf.get(MyPreferences, { key: NotifyQuietHoursPreference.name });
			const revCell = svcSelf.writable(revision);

			// Hydrate headless SQLite mirror from owner `MyPreferences` when `notify_config` is empty (e.g. after backup
			// restore), preserve existing v0.1.x `notify_config` rows on upgrade, and propagate subsequent preference edits.
			let seenStrip = false;
			svcSelf.on(stripPref.current, ({ value }) => {
				const s = ensureStore(runtime.value.dataDir, secrets);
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
				const s = ensureStore(runtime.value.dataDir, secrets);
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
				const s = ensureStore(runtime.value.dataDir, secrets);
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

			return {
				revision: svcSelf.derive([revCell], ([r]) => r),
				status: async () => ensureStore(runtime.value.dataDir, secrets).status(),
				configure: async (input, ctx) => {
					const s = ensureStore(runtime.value.dataDir, secrets);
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
						bumpRevision();
						return s.status();
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
				clearDeliveries: async () => {
					const s = ensureStore(runtime.value.dataDir, secrets);
					s.clearDeliveries();
					bumpRevision();
					return s.status();
				},
				sendTest: async ({ title, message }) => {
					const s = ensureStore(runtime.value.dataDir, secrets);
					const delivery = await s.dispatch({
						trigger: "test",
						title: title?.trim() || "Pi Roam test notification",
						message: message?.trim() || "Pushover / HTTPS Web Push delivery verified.",
						priority: "normal",
						force: true,
					});
					bumpRevision();
					return { delivery, status: s.status() };
				},
			};
		},
		{ admit: admitOwner },
	);

	// 2. Worker-scoped `NotifyWorkerGateway` (outbound nudges + session attention transitions, zero secret access).
	host.serve(
		NotifyWorkerGateway,
		(_params, _principal, _admitted, gwSelf) => {
			const runtime = gwSelf.registry(ServerRuntime);
			const secrets = gwSelf.get(Secrets, {});

			return {
				status: async () => ensureStore(runtime.value.dataDir, secrets).status(),
				sendPush: async ({ session, title, message, priority, force }) => {
					const s = ensureStore(runtime.value.dataDir, secrets);
					const delivery = await s.dispatch({
						trigger: "agent",
						title: title?.trim() || `Session ${session.slice(0, 8)}`,
						message: message.trim(),
						priority: priority ?? "normal",
						force: force === true,
					});
					bumpRevision();
					return { delivery };
				},
				reportTransition: async ({ session, kind, summary }) => {
					const s = ensureStore(runtime.value.dataDir, secrets);
					await s.dispatch({
						trigger: kind,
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
				principal?.kind === "worker" || principal?.kind === "server"
					? constant(allow({}))
					: constant(deny("rcarmo.notify: worker gateway only")),
		},
	);
});
