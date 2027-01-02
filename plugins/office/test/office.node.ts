import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { server as trackBrowser } from "../../../shared/test/test-browser.ts";

// Use the same staged catalogue for the component server and the lifecycle probe.
export async function server() {
	const dir = await mkdtemp(join(tmpdir(), "office-reload-"));
	const close = () => rm(dir, { recursive: true, force: true });
	try {
		await stagePlugin(dir, "office", [
			"@e965/xlsx",
			"fflate",
			"saxes",
			"xmlchars",
			"docx-preview",
			"pptxviewjs",
			"chart.js",
			"jszip",
			// Include transitive browser dependencies so a direct import fails on retention, not resolution.
			"@kurkle/color",
			"pako",
			"setimmediate",
			"lie",
			"immediate",
			"readable-stream",
			"core-util-is",
			"inherits",
			"isarray",
			"process-nextick-args",
			"safe-buffer",
			"string_decoder",
			"util-deprecate",
		]);
		const browser = trackBrowser();
		return {
			options: { plugins: [dir] },
			async close() {
				browser.close();
				await close();
			},
			reset: browser.reset,
		};
	} catch (error) {
		await close();
		throw error;
	}
}
