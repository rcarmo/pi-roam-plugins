import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { buffer } from "node:stream/consumers";
import { type Entry, fromBufferPromise, type ZipFile } from "yauzl";

export const WAR_VERSION = "31.4.2";
export const WAR_BYTES = 53_634_352;
export const WAR_SHA256 = "cfc35c3da0ad40f7b16f163e60eaef75b267919a97f939f6bf2f6f2ee608239b";
const MAX_ENTRY_BYTES = 12 * 1024 * 1024;

const MIME: Readonly<Record<string, string>> = {
	js: "text/javascript; charset=utf-8",
	css: "text/css; charset=utf-8",
	xml: "application/xml",
	json: "application/json",
	txt: "text/plain; charset=utf-8",
	svg: "image/svg+xml",
	png: "image/png",
	gif: "image/gif",
};

export function assetMime(path: string): string | undefined {
	const parts = path.split("/");
	if (parts.some((part) => !part || part === "." || part === ".." || !/^[\w. +@()'-]+$/.test(part))) return;
	if (
		!/^(?:js|styles|img|images|resources|mxgraph|shapes|stencils|templates|math4)$/.test(parts[0] ?? "") ||
		parts.length < 2
	)
		return;
	const ext = parts.at(-1)?.split(".").at(-1)?.toLowerCase();
	return ext && Object.hasOwn(MIME, ext) ? MIME[ext] : undefined;
}

export interface WarAssets {
	read(path: string): Promise<Uint8Array | undefined>;
}

/** Retain the checked archive bytes, never resolve a request path on the filesystem. */
export async function loadWar(path: string | undefined): Promise<WarAssets> {
	if (!path || !isAbsolute(path))
		throw new Error("Set RCARMO_DRAWIO_WAR to the absolute path of the verified Draw.io archive.");
	let bytes: Buffer;
	try {
		const file = await open(path, "r");
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.size !== WAR_BYTES) throw new Error("Invalid archive size.");
			bytes = Buffer.alloc(WAR_BYTES);
			const { bytesRead } = await file.read({ buffer: bytes });
			if (bytesRead !== WAR_BYTES) throw new Error("Incomplete archive.");
		} finally {
			await file.close();
		}
	} catch {
		throw new Error(
			`Could not read the Draw.io ${WAR_VERSION} archive at RCARMO_DRAWIO_WAR (expected ${WAR_BYTES} bytes).`,
		);
	}
	if (createHash("sha256").update(bytes).digest("hex") !== WAR_SHA256) {
		throw new Error(`Draw.io ${WAR_VERSION} archive SHA-256 does not match the pinned release.`);
	}
	const zip = await fromBufferPromise(bytes, { autoClose: false, lazyEntries: true, strictFileNames: true });
	const entries = await indexAssets(zip);
	for (const name of ["js/bootstrap.js", "js/app.min.js", "js/main.js", "styles/grapheditor.css"]) {
		if (!entries.has(name)) throw new Error(`Verified Draw.io archive is missing ${name}.`);
	}
	return {
		async read(path) {
			const entry = entries.get(path);
			if (!entry) return undefined;
			return buffer(await zip.openReadStreamPromise(entry));
		},
	};
}

function indexAssets(zip: ZipFile): Promise<Map<string, Entry>> {
	return new Promise((resolve, reject) => {
		const entries = new Map<string, Entry>();
		zip.on("error", reject);
		zip.once("end", () => resolve(entries));
		zip.on("entry", (entry: Entry) => {
			if (assetMime(entry.fileName) && entry.uncompressedSize <= MAX_ENTRY_BYTES && entry.canDecodeFileData()) {
				entries.set(entry.fileName, entry);
			}
			zip.readEntry();
		});
		zip.readEntry();
	});
}

/** PNG and GIF in the checked WAR are carried as images in an inert SVG resource. Chord rejects foreign binary downloads. */
export function rasterAsset(bytes: Uint8Array, mime: "image/png" | "image/gif"): string {
	const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const png = mime === "image/png";
	const width = png ? data.readUInt32BE(16) : data.readUInt16LE(6);
	const height = png ? data.readUInt32BE(20) : data.readUInt16LE(8);
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image width="${width}" height="${height}" href="data:${mime};base64,${data.toString("base64")}"/></svg>`;
}
