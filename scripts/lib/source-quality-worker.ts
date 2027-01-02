import { parentPort } from "node:worker_threads";
import { type Edge, graphCheck, type Manifest } from "./source-quality-graph.ts";
import { findHookTdz, javascriptTranspiler } from "./source-quality-tdz.ts";

export type HookTask = {
	files: [string, string][];
	inventory: string[];
	manifests: Map<string, Manifest>;
};
export type HookAnswer = {
	candidates: number;
	recover: Set<string>;
	diagnostics: string[];
	graph: Map<string, Set<string>>;
};
export const possibleHook = /useEffect|useLayoutEffect|useMemo|useCallback|useMakeState|\\u/;

export function analyseSources(task: HookTask): HookAnswer {
	const ts = javascriptTranspiler("ts");
	const tsx = javascriptTranspiler("tsx");
	const hooks: string[] = [];
	let candidates = 0;
	function analyseHooks(file: string, source: string, imports: Edge[]) {
		// Aliases and shadowing are checked by the parser, not this necessary-condition filter.
		if (!possibleHook.test(source)) return;
		if (!imports.some(({ path }) => path === "react" || path === "@earendil-works/pi-roam/v1/web")) return;
		candidates++;
		try {
			const js = (file.endsWith(".tsx") ? tsx : ts).transformSync(source);
			for (const { hook, name } of findHookTdz(js))
				hooks.push(`${file}: ${hook} dependency ${name} is read before its declaration`);
		} catch (error) {
			throw new Error(`${file}: could not analyse hook dependencies`, { cause: error });
		}
	}
	const { diagnostics, graph, recover } = graphCheck(
		new Map(task.files),
		task.manifests,
		new Set(task.inventory),
		analyseHooks,
	);
	return { candidates, recover, diagnostics: [...diagnostics, ...hooks], graph };
}

if (parentPort) {
	const port = parentPort;
	port.once("message", (task: HookTask) => {
		port.postMessage(analyseSources(task));
		port.close();
	});
}
