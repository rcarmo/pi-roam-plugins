// Pure TypeScript WebAssembly bindings for `vendor/stepwright/stepwright_wasm_bg.wasm`.
// Avoids `import.meta.url` and dynamic `import()` so Pi Roam's plugin compiler (`esbuild`)
// compiles cleanly on both server and browser facets.

import { type ExtractedStepMesh, extractStepGlbMesh } from "./step-glb.ts";

interface StepwrightExports {
	readonly memory: WebAssembly.Memory;
	readonly __wbindgen_externrefs: WebAssembly.Table;
	readonly __wbindgen_start: () => void;
	readonly __wbindgen_malloc: (size: number, align: number) => number;
	readonly __wbindgen_realloc: (ptr: number, oldSize: number, newSize: number, align: number) => number;
	readonly __wbindgen_free: (ptr: number, size: number, align: number) => void;
	readonly __externref_table_dealloc: (idx: number) => void;
	readonly __wbg_model_free: (ptr: number, flag: number) => void;
	readonly model_new: (
		ptr: number,
		len: number,
		relative: number,
		angleDeg: number,
	) => readonly [number, number, number];
	readonly model_info: (modelPtr: number) => readonly [number, number];
	readonly model_export: (
		modelPtr: number,
		fmtPtr: number,
		fmtLen: number,
	) => readonly [number, number, number, number];
	readonly version: () => readonly [number, number];
}

export interface StepwrightRuntime {
	version(): string;
	tessellate(bytes: Uint8Array, relativeTolerance?: number, angleDegrees?: number): ExtractedStepMesh;
}

export const DEFAULT_STEP_RELATIVE_TOLERANCE = 0.001;
export const DEFAULT_STEP_ANGLE_DEGREES = 20;

export async function instantiateStepwright(source: BufferSource | WebAssembly.Module): Promise<StepwrightRuntime> {
	let wasm: StepwrightExports | undefined;
	let cachedMem: Uint8Array | null = null;
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
	const encoder = new TextEncoder();

	const getMem = (): Uint8Array => {
		if (!wasm) throw new Error("stepwright WASM not initialized");
		if (!cachedMem || cachedMem.byteLength === 0) {
			cachedMem = new Uint8Array(wasm.memory.buffer);
		}
		return cachedMem;
	};

	const getString = (ptr: number, len: number): string => {
		const uPtr = ptr >>> 0;
		return decoder.decode(getMem().subarray(uPtr, uPtr + len));
	};

	const imports: WebAssembly.Imports = {
		"./stepwright_wasm_bg.js": {
			__wbg___wbindgen_throw_4c88d8bf264fd984(ptr: number, len: number) {
				throw new Error(getString(ptr, len));
			},
			__wbg_now_52bf93b24e7698fa() {
				return Date.now();
			},
			__wbindgen_generic_0000000000000001(ptr: number, len: number) {
				return getString(ptr, len);
			},
			__wbindgen_init_externref_table() {
				if (!wasm) return;
				const table = wasm.__wbindgen_externrefs;
				const offset = table.grow(4);
				table.set(0, undefined);
				table.set(offset + 0, undefined);
				table.set(offset + 1, null);
				table.set(offset + 2, true);
				table.set(offset + 3, false);
			},
		},
	};

	let instance: WebAssembly.Instance;
	if (source instanceof WebAssembly.Module) {
		instance = await WebAssembly.instantiate(source, imports);
	} else {
		const loaded = await WebAssembly.instantiate(source, imports);
		instance = loaded.instance;
	}

	wasm = instance.exports as unknown as StepwrightExports;
	cachedMem = null;
	wasm.__wbindgen_start();

	const takeExternref = (idx: number): unknown => {
		if (!wasm) return undefined;
		const val = wasm.__wbindgen_externrefs.get(idx);
		wasm.__externref_table_dealloc(idx);
		return val;
	};

	const passBytes = (bytes: Uint8Array): [number, number] => {
		if (!wasm) throw new Error("stepwright WASM not initialized");
		const ptr = wasm.__wbindgen_malloc(bytes.length, 1) >>> 0;
		getMem().set(bytes, ptr);
		return [ptr, bytes.length];
	};

	const passString = (text: string): [number, number] => {
		const encoded = encoder.encode(text);
		return passBytes(encoded);
	};

	return {
		version(): string {
			if (!wasm) throw new Error("stepwright WASM not initialized");
			const [ptr, len] = wasm.version();
			try {
				return getString(ptr, len);
			} finally {
				wasm.__wbindgen_free(ptr, len, 1);
			}
		},

		tessellate(
			bytes: Uint8Array,
			relativeTolerance = DEFAULT_STEP_RELATIVE_TOLERANCE,
			angleDegrees = DEFAULT_STEP_ANGLE_DEGREES,
		): ExtractedStepMesh {
			if (!wasm) throw new Error("stepwright WASM not initialized");
			const [inPtr, inLen] = passBytes(bytes);
			const ret = wasm.model_new(inPtr, inLen, relativeTolerance, angleDegrees);
			if (ret[2]) {
				const err = takeExternref(ret[1]);
				throw err instanceof Error ? err : new Error(String(err));
			}
			const modelPtr = ret[0];
			try {
				const [infoPtr, infoLen] = wasm.model_info(modelPtr);
				let infoJson = "";
				try {
					infoJson = getString(infoPtr, infoLen);
				} finally {
					wasm.__wbindgen_free(infoPtr, infoLen, 1);
				}

				const [fmtPtr, fmtLen] = passString("glb");
				const expRet = wasm.model_export(modelPtr, fmtPtr, fmtLen);
				if (expRet[3]) {
					const err = takeExternref(expRet[2]);
					throw err instanceof Error ? err : new Error(String(err));
				}
				const glbPtr = expRet[0] >>> 0;
				const glbLen = expRet[1];
				let glbCopy: Uint8Array;
				try {
					glbCopy = getMem()
						.subarray(glbPtr, glbPtr + glbLen)
						.slice();
				} finally {
					wasm.__wbindgen_free(glbPtr, glbLen, 1);
				}
				return extractStepGlbMesh(glbCopy, infoJson);
			} finally {
				wasm.__wbg_model_free(modelPtr, 0);
			}
		},
	};
}
