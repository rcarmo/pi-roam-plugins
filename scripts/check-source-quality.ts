#!/usr/bin/env bun
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { cycleWitnesses, production, recoveryDiagnostics, repoSources } from "./lib/source-quality-graph.ts";
import type { HookAnswer, HookTask } from "./lib/source-quality-worker.ts";

export async function checkSourceQuality(root: string, signal?: AbortSignal) {
	signal?.throwIfAborted();
	// Use one small pool for the whole catalogue. The main thread reads every production module once.
	const workers = Array.from({ length: 3 }, () => {
		const worker = new Worker(new URL("./lib/source-quality-worker.ts", import.meta.url));
		const answer = new Promise<HookAnswer>((resolve, reject) => {
			worker.once("message", resolve);
			worker.once("error", reject);
			worker.once("exit", (code) => reject(new Error(`Source checker worker exited before its result (${code})`)));
		});
		return { worker, answer, files: [] as HookTask["files"] };
	});
	try {
		const { sources, manifests } = repoSources(root);
		const inventory = [...sources.keys()];
		const files = [...sources].filter(([path]) => production(path)).sort((a, b) => b[1].length - a[1].length);
		for (const [i, file] of files.entries()) workers[i % workers.length]!.files.push(file);
		for (const { worker, files } of workers) {
			const task: HookTask = { files, inventory, manifests };
			worker.postMessage(task);
		}
		const answers = await Promise.all(workers.map(({ answer }) => answer));
		const graph = new Map(answers.flatMap(({ graph }) => [...graph]));
		const cycles = cycleWitnesses(graph).map((cycle) => `Import cycle: ${cycle.join(" -> ")}`);
		signal?.throwIfAborted();
		const recover = new Set(answers.flatMap((answer) => [...answer.recover]));
		const diagnostics = new Set([...cycles, ...answers.flatMap((answer) => answer.diagnostics)]);
		if (recover.size) {
			const { recoverModuleSources } = await import("./lib/source-quality-recovery.ts");
			const recovered = await recoverModuleSources(recover, sources, signal);
			for (const diagnostic of recoveryDiagnostics(recovered, manifests, new Set(inventory)))
				diagnostics.add(diagnostic);
		}
		signal?.throwIfAborted();
		return {
			files: graph.size,
			candidates: answers.reduce((count, result) => count + result.candidates, 0),
			recoveries: recover.size,
			problems: [...diagnostics].sort(),
		};
	} finally {
		// Observe all waiter rejections even if inventorying fails before submitting tasks.
		await Promise.allSettled(workers.flatMap(({ worker, answer }) => [worker.terminate(), answer]));
	}
}

if (import.meta.main) {
	const controller = new AbortController();
	let signalCode: number | undefined;
	function interrupt(code: number) {
		signalCode = code;
		controller.abort();
	}
	const sigint = () => interrupt(130);
	const sigterm = () => interrupt(143);
	process.on("SIGINT", sigint);
	process.on("SIGTERM", sigterm);
	try {
		const { files, candidates, recoveries, problems } = await checkSourceQuality(
			fileURLToPath(new URL("../", import.meta.url)),
			controller.signal,
		);
		if (problems.length) {
			for (const problem of problems) console.error(problem);
			process.exitCode = 1;
		} else {
			console.log(
				`Source quality checked ${files} production modules (${candidates} hook candidates, ${recoveries} Biome recoveries).`,
			);
		}
	} catch (error) {
		if (signalCode === undefined) throw error;
		process.exitCode = signalCode;
	} finally {
		process.off("SIGINT", sigint);
		process.off("SIGTERM", sigterm);
	}
}
