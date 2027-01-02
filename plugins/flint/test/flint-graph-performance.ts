// Reproducible synthetic 2k/10k/20k graph benchmark (no workspace or vault I/O).
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { buildVaultGraph, projectVaultGraph } from "../graph-index.ts";
import { VaultIndex } from "../vault-index.ts";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild") as { build(options: object): Promise<{ outputFiles: { text: string }[] }> };
const renderer = await esbuild.build({
	absWorkingDir: import.meta.dirname,
	stdin: {
		resolveDir: import.meta.dirname,
		contents: `
export * from '../graph-render.ts';
export * from '../graph-scene.ts';
export * from '../graph-motion.ts';
`,
	},
	bundle: true,
	write: false,
	format: "iife",
	globalName: "FlintBench",
});
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM_BIN ?? "/usr/bin/chromium",
	args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
	const counts = [2000, 10_000, 20_000].filter(
		(count) => !process.env.FLINT_BENCH_COUNT || Number(process.env.FLINT_BENCH_COUNT) === count,
	);
	for (const count of counts) {
		global.gc?.();
		const before = process.memoryUsage();
		const begin = performance.now();
		const index = new VaultIndex("/synthetic");
		for (let i = 0; i < count; i++) {
			const text = `# Note ${i}\n\n[[Note ${(i + 1) % count}]] [[Note ${(i + 13) % count}]] [[Note ${(i + 211) % count}]] [[Note 0]] #work/${i % 10}\n`;
			index.upsert(`/synthetic/Note ${i}.md`, text, Buffer.byteLength(text), 1_700_000_000_000 + i * 1000);
		}
		const parsed = performance.now();
		const graph = buildVaultGraph(index, []);
		const indexed = performance.now();
		const result = projectVaultGraph(graph, 1, { query: "", exclude: "", groups: [], refresh: false });
		const json = JSON.stringify(result);
		const wire = Buffer.byteLength(json);
		const wireAt = performance.now();
		const incr = index.fork();
		const p = "/synthetic/Note 42.md",
			old = incr.get(p)!;
		incr.upsert(p, old.content.replace("[[Note 0]]", "[[Note 1]]"), old.size, old.mtimeMs);
		buildVaultGraph(incr, []);
		const incremental = performance.now() - wireAt;
		global.gc?.();
		const after = process.memoryUsage();
		console.error(`Measured ${count} synthetic notes; starting renderer`);
		const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
		try {
			await page.setContent(
				'<div id="graph" style="width:1200px;height:800px"><canvas></canvas><canvas></canvas></div>',
			);
			await page.addScriptTag({ content: renderer.outputFiles[0]!.text });
			// Avoid CDP's recursive Value serializer on large fixtures. The payload remains the measured JSON.
			await page.evaluate(() => {
				Object.defineProperty(window, "flintBenchInput", { value: [] });
			});
			for (let offset = 0; offset < json.length; offset += 256 * 1024) {
				await page.evaluate(
					(chunk) => (window as unknown as { flintBenchInput: string[] }).flintBenchInput.push(chunk),
					json.slice(offset, offset + 256 * 1024),
				);
			}

			const modes: ("webgl2" | "canvas2d")[] =
				count === 2000 || process.env.FLINT_BENCH_WEBGL === "all" ? ["webgl2", "canvas2d"] : ["canvas2d"];
			const render = await page.evaluate(async (modes) => {
				const fragments = (window as unknown as { flintBenchInput: string[] }).flintBenchInput;
				const data = JSON.parse(fragments.join("")) as typeof result;
				fragments.length = 0;
				type API = typeof import("../graph-render.ts") &
					typeof import("../graph-scene.ts") &
					typeof import("../graph-motion.ts");
				const api = (window as unknown as { FlintBench: API }).FlintBench;
				const Fn = HTMLCanvasElement.prototype.getContext;
				const host = document.querySelector<HTMLElement>("#graph")!;
				const percentile = (nums: number[], q: number) =>
					[...nums].sort((a, b) => a - b)[Math.min(nums.length - 1, Math.floor(nums.length * q))] ?? 0;
				const rows = [];
				for (const mode of modes) {
					const surface = document.createElement("canvas"),
						overlay = document.createElement("canvas");
					host.replaceChildren(surface, overlay);
					if (mode === "canvas2d")
						Object.defineProperty(surface, "getContext", {
							value: (kind: string, ...options: unknown[]) =>
								kind === "webgl2" ? null : Reflect.apply(Fn, surface, [kind, ...options]),
						});
					const state: { backend: string } = { backend: "" };
					const renderer = new api.GraphRenderer(
						surface,
						overlay,
						(kind) => {
							state.backend = kind;
						},
						true,
					);
					renderer.resize(1200, 800);
					const scene = api.graphScene(data, api.DEFAULT_FILTERS);
					const layout = new api.GraphLayout();
					layout.update(scene);
					const camera = { x: -2100, y: -1400, zoom: 0.27 };
					const palette = api.graphPalette(host);
					const frames: number[] = [],
						intervals: number[] = [],
						hit: number[] = [];
					let previous = 0;
					const frameBudget = performance.now() + 18_000;
					for (let i = 0; i < (mode === "webgl2" ? 8 : 24) && (i < 3 || performance.now() < frameBudget); i++) {
						const time = await new Promise<number>((resolve) => {
							const timer = setTimeout(() => {
								cancelAnimationFrame(frame);
								resolve(performance.now());
							}, 350);
							const frame = requestAnimationFrame((stamp) => {
								clearTimeout(timer);
								resolve(stamp);
							});
						});
						if (previous) intervals.push(time - previous);
						previous = time;
						const start = performance.now();
						const moved = layout.step(api.DEFAULT_FORCES, 4);
						renderer.draw(
							scene,
							layout,
							[],
							palette,
							{ ...camera, x: camera.x + i * 2 },
							api.DEFAULT_DISPLAY,
							moved,
							i % 6 === 0 ? "note:Note 0.md" : null,
							true,
						);
						frames.push(performance.now() - start);
						const pick = performance.now();
						for (let j = 0; j < 50; j++) renderer.pick((j * 317) % 1200, (j * 17) % 800);
						hit.push((performance.now() - pick) / 50);
					}
					const gestureCpu: number[] = [],
						gestureRAF: number[] = [];
					let settledCpu: number | null = null;
					if (mode === "canvas2d") {
						// Retain the latest paint and change only its transform during camera motion.
						const last = { ...camera, x: camera.x + (frames.length - 1) * 2 };
						overlay.style.transformOrigin = "0 0";
						let lastRAF = 0;
						for (let i = 0; i < 18; i++) {
							const time = await new Promise<number>(requestAnimationFrame);
							if (lastRAF) gestureRAF.push(time - lastRAF);
							lastRAF = time;
							const start = performance.now();
							const moved = { ...last, x: last.x + i * 2, zoom: last.zoom * (1 + i * 0.007) };
							const transform = api.retainedTransform(last, moved);
							overlay.style.transform = api.retainedCss(transform);
							const sample = api.retainedPick({ x: 430, y: 210 }, transform);
							renderer.pick(sample.x, sample.y);
							gestureCpu.push(performance.now() - start);
						}
						overlay.style.transform = "";
						const settled = performance.now();
						renderer.draw(scene, layout, [], palette, last, api.DEFAULT_DISPLAY, false, null, false);
						settledCpu = performance.now() - settled;
					}

					const teardown = performance.now();
					renderer.dispose();
					rows.push({
						mode: state.backend,
						frameCount: frames.length,
						frameCpuP50: percentile(frames, 0.5),
						frameCpuP95: percentile(frames, 0.95),
						rafP50: percentile(intervals, 0.5),
						rafP95: percentile(intervals, 0.95),
						hitP95: percentile(hit, 0.95),
						gestureP95: gestureRAF.length ? percentile(gestureRAF, 0.95) : null,
						gestureCpuP95: gestureCpu.length ? percentile(gestureCpu, 0.95) : null,
						settledCpu,
						teardownMs: performance.now() - teardown,
						cleared: surface.width === 1 && overlay.width === 1,
					});
				}
				return rows;
			}, modes);
			console.log(
				JSON.stringify({
					count,
					parsedMs: parsed - begin,
					adjacencyMs: indexed - parsed,
					projectionAndJSONMs: wireAt - indexed,
					wire,
					edgeCount: result.edges.length,
					incrementalMs: incremental,
					parsedDelta: incr.parseCount - index.parseCount,
					heapMiB: (after.heapUsed - before.heapUsed) / 2 ** 20,
					rssMiB: (after.rss - before.rss) / 2 ** 20,
					partial: result.partial,
					render,
				}),
			);
		} finally {
			await page.close();
		}
	}
} finally {
	await browser.close();
}
