import { join } from "node:path";
import { BACKGROUND_CONTEXT, contribute, defineFacet, reportError } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { type Snapshot, Tracker } from "./contract.ts";
import { githubPlugin } from "./plugin.ts";
import { Store } from "./store.ts";

function stopped(signal?: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal?.aborted) resolve();
		else signal?.addEventListener("abort", () => resolve(), { once: true });
	});
}
export default defineFacet((host) => {
	let store: Store | undefined;
	const ensure = (dir: string) => {
		store ??= new Store(join(dir, "github"));
		return store;
	};
	contribute(host, githubPlugin.id("runner"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.onLive(async (ctx) => {
			const tick = async () => {
				try {
					await ensure(runtime.value.dataDir).refresh(false, ctx.abortSignal);
				} catch {
					reportError(
						"GitHub Tracker could not update the local cache",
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
			}
		});
	});
	host.serve(
		Tracker,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const service = ensure(runtime.value.dataDir);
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
				discover: ({ force }, ctx) => service.discover(ctx.abortSignal, force),
				configure: async (settings) => service.configure(settings),
				refresh: (_, ctx) => service.refresh(true, ctx.abortSignal),
			};
		},
		{ admit: admitOwner },
	);
});
