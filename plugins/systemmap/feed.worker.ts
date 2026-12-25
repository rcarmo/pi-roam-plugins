import {
	allow,
	checkValue,
	constant,
	deny,
	type FacetHost,
	type PiRoamPrincipal,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { CodemodeSandbox, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { FeedBridge } from "./feed.bridge.ts";
import { FeedUpdates } from "./sample.ts";

export async function compute(code: string, input: string, workerUrl?: URL, signal?: AbortSignal) {
	const sandbox = new CodemodeSandbox({
		timeoutMs: 1000,
		memoryLimitBytes: 8 * 1024 * 1024,
		...(workerUrl ? { workerUrl } : {}),
	});
	try {
		const result = await sandbox.execute(`const {now, charts, api, file} = load('input');\n${code}`, {
			store: { input: JSON.parse(input) },
			...(signal ? { signal } : {}),
		});
		if (
			!result.ok ||
			checkValue(FeedUpdates, result.value) !== undefined ||
			Buffer.byteLength(JSON.stringify(result.value)) > 64 * 1024
		)
			throw new Error("Invalid script result");
		return result.value as Static<typeof FeedUpdates>;
	} finally {
		await sandbox.close();
	}
}

export function serveFeeds(host: FacetHost<PiRoamPrincipal>) {
	host.serve(
		FeedBridge,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(WorkerRuntime);
			return {
				compute: async ({ code, input }, ctx) => {
					try {
						return await compute(code, input, runtime.value.codemode.worker, ctx.abortSignal);
					} catch {
						throw new Error("Script failed or did not return card or chart updates");
					}
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal?.kind === "server" ? constant(allow({})) : constant(deny("Server only")),
		},
	);
}
