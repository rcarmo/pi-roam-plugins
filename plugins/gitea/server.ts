import { join } from "node:path";
import { BACKGROUND_CONTEXT, contribute, defineFacet, reportError } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { serveComments } from "./comments-server.ts";
import {
	GiteaCommitChartPreference,
	GiteaCommitsPreference,
	GiteaIssuesPreference,
	GiteaPullsPreference,
	GiteaStarsPreference,
	type Snapshot,
	TrackerV2,
} from "./contract.ts";
import { giteaPlugin } from "./plugin.ts";
import { Store, type Vault } from "./store.ts";

function stopped(signal?: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal?.aborted) resolve();
		else signal?.addEventListener("abort", () => resolve(), { once: true });
	});
}
export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		GiteaStarsPreference,
		GiteaIssuesPreference,
		GiteaPullsPreference,
		GiteaCommitsPreference,
		GiteaCommitChartPreference,
	]);
	const vaultFor = (secrets: import("@earendil-works/pi-roam/v1").Reference<typeof Secrets>): Vault => ({
		seal: (value) => secrets.seal({ value }, BACKGROUND_CONTEXT),
		unseal: (sealed) => secrets.unseal({ sealed }, BACKGROUND_CONTEXT),
	});
	let store: Store | undefined;
	const commentsLifetime = new AbortController();
	let commentVault: Vault | undefined;
	const ensure = (dir: string) => {
		store ??= new Store(join(dir, "gitea"));
		return store;
	};
	contribute(host, giteaPlugin.id("runner"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const vault = vaultFor(self.get(Secrets, {}));
		self.onLive(async (ctx) => {
			commentVault = vault;
			const tick = async () => {
				try {
					await ensure(runtime.value.dataDir).refresh(false, vault, ctx.abortSignal);
				} catch {
					reportError(
						"Gitea Tracker could not update the local cache",
						new Error("Cache unavailable"),
						BACKGROUND_CONTEXT,
					);
				}
			};
			const timer = setInterval(() => void tick(), 60_000);
			timer.unref?.();
			void tick();
			try {
				await stopped(ctx.abortSignal);
			} finally {
				clearInterval(timer);
				commentVault = undefined;
				commentsLifetime.abort();
				store?.close();
			}
		});
	});
	serveComments(
		host,
		ensure,
		(self) => vaultFor(self.get(Secrets, {})),
		() => commentVault,
		commentsLifetime.signal,
	);
	host.serve(
		TrackerV2,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const service = ensure(runtime.value.dataDir);
			const vault = vaultFor(self.get(Secrets, {}));
			const cell = self.writable(service.state);
			self.onLive(async (ctx) => {
				const sync = (next: Snapshot) => cell.set(next);
				service.listeners.add(sync);
				sync(service.state);
				try {
					await stopped(ctx.abortSignal);
				} finally {
					service.listeners.delete(sync);
				}
			});
			return {
				snapshot: self.derive([cell], ([value]) => value),
				connect: ({ origin, token, binding, allowInsecureTls }, ctx) =>
					service.connect(origin, token, vault, binding, ctx.abortSignal, allowInsecureTls),
				disconnect: async ({ binding }) => service.disconnect(binding),
				discover: ({ force }, ctx) => service.discover(vault, ctx.abortSignal, force),
				configure: async ({ binding, revision, ...settings }) => service.configure(settings, binding, revision),
				refresh: (_, ctx) => service.refresh(true, vault, ctx.abortSignal),
				browse: (query, ctx) => service.browse(query, vault, ctx.abortSignal),
				details: (selection, ctx) => service.details(selection, vault, ctx.abortSignal),
				diff: (target, ctx) => service.diff(target, vault, ctx.abortSignal),
				write: ({ binding, ...change }, ctx) => service.write(binding, change, vault, ctx.abortSignal),
				checkPublic: ({ binding, repo, number, pr }, ctx) =>
					service.checkPublic(binding, repo, number, pr, ctx.abortSignal),
			};
		},
		{
			admit: admitOwner,
			accepts: {
				1: { state: { snapshot: ({ selectionRevision: _revision, ...legacy }) => legacy } },
			},
		},
	);
});
