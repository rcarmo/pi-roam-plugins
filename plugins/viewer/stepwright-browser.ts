// Lazy browser STEP/IGES tessellator backed by `VIEWER_STEPWRIGHT_WASM_PATH`.
// Compiles `WebAssembly.Module` once per window on first CAD load and executes
// B-Rep tessellation without blocking initial plugin startup.

import {
	type ExtractedStepMesh,
	instantiateStepwright,
	type StepwrightRuntime,
	VIEWER_STEPWRIGHT_WASM_PATH,
} from "./contract.ts";

let runtimePromise: Promise<StepwrightRuntime> | undefined;

export function getBrowserStepwright(customWasmBytes?: BufferSource): Promise<StepwrightRuntime> {
	if (customWasmBytes) {
		return instantiateStepwright(customWasmBytes);
	}
	if (!runtimePromise) {
		runtimePromise = (async () => {
			const res = await fetch(VIEWER_STEPWRIGHT_WASM_PATH);
			if (!res.ok) {
				throw new Error(`HTTP ${res.status} loading stepwright WASM`);
			}
			const bytes = await res.arrayBuffer();
			return await instantiateStepwright(bytes);
		})().catch((err) => {
			runtimePromise = undefined;
			throw err;
		});
	}
	return runtimePromise;
}

export async function tessellateStepInBrowser(bytes: Uint8Array): Promise<ExtractedStepMesh> {
	const runtime = await getBrowserStepwright();
	return runtime.tessellate(bytes);
}
