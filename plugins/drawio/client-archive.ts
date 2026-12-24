import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { type Entry, fromBufferPromise } from "yauzl";

export const DRAWIO_VERSION = "31.4.2";
export const CLIENT_ARCHIVE = `vendor/drawio-client-${DRAWIO_VERSION}.zip`;
const CLIENT_BYTES = 39_234_630;
const CLIENT_SHA256 = "42bf333237552886d837666767ebf8ec75bc9208f0f015d5df09c2a97eb3183d";
const CLIENT_ENTRIES = 3_276;
export const MAX_ENTRY_BYTES = 12 * 1024 * 1024;
export const REQUIRED_ASSETS = ["js/bootstrap.js", "js/app.min.js", "js/main.js", "styles/grapheditor.css"];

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

export interface ClientAssets {
	read(path: string): Promise<Uint8Array | undefined>;
}

/** Retain the checked archive bytes, never resolve a request path on the filesystem. */
export async function loadClientArchive(path: string): Promise<ClientAssets> {
	const recovery = "Reinstall or update the Draw.io plugin.";
	let bytes: Buffer;
	try {
		const file = await open(path, "r");
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.size !== CLIENT_BYTES) throw new Error("Unexpected archive size.");
			bytes = Buffer.alloc(CLIENT_BYTES);
			for (let offset = 0; offset < bytes.length; ) {
				const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
				if (!bytesRead) throw new Error("Incomplete archive.");
				offset += bytesRead;
			}
		} finally {
			await file.close();
		}
	} catch (error) {
		const detail =
			(error as NodeJS.ErrnoException).code === "ENOENT" ? "is missing" : "could not be read at the expected size";
		throw new Error(`Bundled Draw.io ${DRAWIO_VERSION} editor ${detail}. ${recovery}`, { cause: error });
	}
	if (createHash("sha256").update(bytes).digest("hex") !== CLIENT_SHA256) {
		throw new Error(`Bundled Draw.io ${DRAWIO_VERSION} editor failed its SHA-256 check. ${recovery}`);
	}
	const entries = new Map<string, Entry>();
	const zip = await fromBufferPromise(bytes, { autoClose: false, lazyEntries: true, strictFileNames: true });
	if (zip.entryCount !== CLIENT_ENTRIES) {
		throw new Error(`Bundled Draw.io ${DRAWIO_VERSION} editor has an unexpected entry count. ${recovery}`);
	}
	for await (const entry of zip.eachEntry()) {
		if (
			!assetMime(entry.fileName) ||
			entries.has(entry.fileName) ||
			entry.uncompressedSize > MAX_ENTRY_BYTES ||
			!entry.canDecodeFileData()
		) {
			throw new Error(`Bundled Draw.io ${DRAWIO_VERSION} editor contains an invalid entry. ${recovery}`);
		}
		entries.set(entry.fileName, entry);
	}
	for (const name of REQUIRED_ASSETS) {
		if (!entries.has(name)) throw new Error(`Bundled Draw.io editor is missing ${name}. ${recovery}`);
	}
	return {
		async read(path) {
			const entry = entries.get(path);
			if (!entry) return undefined;
			return buffer(await zip.openReadStreamPromise(entry));
		},
	};
}

/** PNG and GIF in the checked archive are carried as images in an inert SVG resource. Chord rejects foreign binary downloads. */
export function rasterAsset(bytes: Uint8Array, mime: "image/png" | "image/gif"): string {
	const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const png = mime === "image/png";
	const width = png ? data.readUInt32BE(16) : data.readUInt16LE(6);
	const height = png ? data.readUInt32BE(20) : data.readUInt16LE(8);
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image width="${width}" height="${height}" href="data:${mime};base64,${data.toString("base64")}"/></svg>`;
}
