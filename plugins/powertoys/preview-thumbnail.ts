import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pluginFile } from "@earendil-works/chord/plugins";
import { compileImages, openImageJob } from "@earendil-works/pi-images";
import type { PreviewImageMetadata } from "./contract.ts";
import type { Payload } from "./preview-fetch.ts";
import { rasterInfo, rasterMetadata } from "./preview-raster.ts";

const WASM = "@earendil-works/pi-images/pi-images.wasm";
const MAX_THUMBNAIL_BYTES = 128 * 1024;
const JPEG_QUALITY = 80;

export function createPreviewThumbnailer(resolveWasm: () => string) {
	let compiled: Promise<WebAssembly.Module> | undefined;
	return async (
		{ mime, bytes }: Payload,
		cover: boolean,
		signal: AbortSignal,
	): Promise<{ image: string; imageMetadata: PreviewImageMetadata } | null> => {
		const source = rasterInfo(bytes);
		if (signal.aborted || source?.mime !== mime) return null;
		try {
			compiled ??= Promise.resolve()
				.then(() => readFile(resolveWasm()))
				.then(compileImages)
				.catch((error) => {
					compiled = undefined;
					throw error;
				});
			const module = await compiled;
			if (signal.aborted) return null;
			const job = await openImageJob(module);
			try {
				if (signal.aborted || !job.fit(bytes, cover ? 240 : 96, cover ? 126 : 64, source.orientation ?? 1))
					return null;

				// pi-images writes RGB PNG for opaque pixels, RGBA PNG when any pixel has alpha.
				// Never strip that alpha. For opaque images keep whichever encoding is smaller.
				const png = job.png();
				if (!png) return null;
				const fallback = Buffer.from(png); // Encoder views are valid only until the next call.
				const jpeg = png[25] === 2 ? job.jpeg(JPEG_QUALITY) : undefined;
				const output = jpeg && jpeg.byteLength < fallback.byteLength ? Buffer.from(jpeg) : fallback;
				if (signal.aborted || output.byteLength > MAX_THUMBNAIL_BYTES) return null;
				return {
					image: `data:image/${output === fallback ? "png" : "jpeg"};base64,${output.toString("base64")}`,
					imageMetadata: rasterMetadata(source, bytes.length),
				};
			} finally {
				job.close();
			}
		} catch {
			// Failed decode or encode: leave the card text intact, never fall back to source bytes.
			return null;
		}
	};
}

// Resolve the pinned codec asset from this plugin's installed package, not the facet bundle's directory.
export const makePreviewThumbnail = createPreviewThumbnailer(() =>
	createRequire(pluginFile("package.json")).resolve(WASM),
);
