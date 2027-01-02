import { crc32, inflateSync } from "node:zlib";
import type { Static } from "@earendil-works/pi-roam/v1";
import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";
import {
	isPdfMime,
	type MailBody,
	type MailFile,
	PREVIEW_BYTES,
	PREVIEW_TEXT_BYTES,
	RASTER_PIXELS,
	RASTER_SIDE,
	RICH_HTML_CHARS,
} from "./mail-browse-contract.ts";

const FORMATTING = new Set([
	"b",
	"blockquote",
	"br",
	"caption",
	"code",
	"dd",
	"del",
	"div",
	"dl",
	"dt",
	"em",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"hr",
	"i",
	"li",
	"ol",
	"p",
	"pre",
	"s",
	"small",
	"span",
	"strong",
	"sub",
	"sup",
	"table",
	"tbody",
	"td",
	"tfoot",
	"th",
	"thead",
	"tr",
	"u",
	"ul",
]);
const DROP = new Set([
	"applet",
	"audio",
	"base",
	"button",
	"canvas",
	"embed",
	"form",
	"frame",
	"frameset",
	"head",
	"iframe",
	"img",
	"input",
	"link",
	"meta",
	"noscript",
	"object",
	"picture",
	"script",
	"select",
	"source",
	"style",
	"template",
	"textarea",
	"title",
	"track",
	"video",
	"xmp",
]);
const ESCAPE: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

/** Parse in Node, and rebuild from allowlisted elements and escaped text. Never serialise the input DOM. */
export function sanitizeRich(html: string): Static<typeof MailBody> {
	const root = parseFragment(html, { scriptingEnabled: false });
	const work: (DefaultTreeAdapterTypes.ChildNode | string)[] = [...root.childNodes].reverse();
	const out: string[] = [];
	let size = 0;
	let visited = 0;
	while (work.length) {
		if (++visited > 16_000) return { kind: "unavailable" };
		const node = work.pop()!;
		let token = "";
		if (typeof node === "string") token = node;
		else if ("value" in node && node.nodeName === "#text") token = node.value.replace(/[&<>]/g, (c) => ESCAPE[c]!);
		else if ("tagName" in node && node.namespaceURI === "http://www.w3.org/1999/xhtml" && !DROP.has(node.tagName)) {
			const tag = node.tagName;
			if (FORMATTING.has(tag)) {
				token = `<${tag}>`;
				if (tag !== "br" && tag !== "hr") work.push(`</${tag}>`);
			}
			for (let i = node.childNodes.length - 1; i >= 0; i--) work.push(node.childNodes[i]!);
		}
		size += token.length;
		if (size > RICH_HTML_CHARS) return { kind: "unavailable" };
		if (token) out.push(token);
	}
	return out.length ? { kind: "rich", html: out.join(""), truncated: false } : { kind: "unavailable" };
}

function dimensions(width: number, height: number) {
	return width > 0 && height > 0 && width <= RASTER_SIDE && height <= RASTER_SIDE && width * height <= RASTER_PIXELS;
}

function png(data: Buffer) {
	if (data.length < 45 || data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return false;
	let pos = 8;
	let expected = 0;
	let palette = false;
	let color = -1;
	let depth = 0;
	let seenData = false;
	let finishedData = false;
	const compressed: Buffer[] = [];
	// Verify the entire single-frame container, including CRCs and the expected decoded scanlines.
	let line = 0;
	for (let chunks = 0; chunks < 2048 && pos + 12 <= data.length; chunks++) {
		const size = data.readUInt32BE(pos);
		const end = pos + 8 + size;
		if (end + 4 > data.length || crc32(data.subarray(pos + 4, end)) !== data.readUInt32BE(end)) return false;
		const kind = data.toString("latin1", pos + 4, pos + 8);
		const start = pos + 8;
		if (chunks === 0 && kind !== "IHDR") return false;
		if (seenData && kind !== "IDAT") finishedData = true;
		switch (kind) {
			case "IHDR": {
				if (chunks !== 0 || size !== 13) return false;
				const width = data.readUInt32BE(start);
				const height = data.readUInt32BE(start + 4);
				depth = data[start + 8]!;
				color = data[start + 9]!;
				const format = (
					{ 0: [1, 1, 2, 4, 8, 16], 2: [3, 8, 16], 3: [1, 1, 2, 4, 8], 4: [2, 8, 16], 6: [4, 8, 16] } as Record<
						number,
						number[]
					>
				)[color];
				if (
					!dimensions(width, height) ||
					!format?.slice(1).includes(depth) ||
					data.subarray(start + 10, end).some(Boolean)
				)
					return false;
				line = 1 + Math.ceil((width * depth * format[0]!) / 8);
				expected = height * line;
				break;
			}
			case "PLTE":
				if (
					palette ||
					seenData ||
					color === 0 ||
					color === 4 ||
					size === 0 ||
					size % 3 ||
					size > 768 ||
					(color === 3 && size / 3 > 2 ** depth)
				)
					return false;
				palette = true;
				break;
			case "IDAT":
				if (finishedData || (color === 3 && !palette)) return false;
				seenData = true;
				compressed.push(data.subarray(start, end));
				break;
			case "IEND": {
				if (!seenData || size !== 0 || end + 4 !== data.length) return false;
				try {
					const input = Buffer.concat(compressed);
					const decoded = inflateSync(input, { maxOutputLength: expected, info: true }) as unknown as {
						buffer: Buffer;
						engine: { bytesWritten: number };
					};
					if (decoded.buffer.length !== expected || decoded.engine.bytesWritten !== input.length) return false;
					for (let offset = 0; offset < expected; offset += line) if (decoded.buffer[offset]! > 4) return false;
					return true;
				} catch {
					return false;
				}
			}
			case "acTL":
			case "fcTL":
			case "fdAT":
				return false;
			case "sRGB":
				if (size !== 1) return false;
				break;
			case "gAMA":
				if (size !== 4) return false;
				break;
			case "cHRM":
				if (size !== 32) return false;
				break;
			case "pHYs":
				if (size !== 9) return false;
				break;
			case "tRNS":
				if (size === 0 || size > 256 || seenData) return false;
				break;
			default:
				// No extra compressed metadata (profiles or text), animation, or unfamiliar chunks.
				return false;
		}
		pos = end + 4;
	}
	return false;
}

function jpeg(data: Buffer) {
	if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return false;
	let pos = 2;
	let frame = false;
	let scans = 0;
	let scanning = false;
	for (let segments = 0; segments < 2048 && pos < data.length; segments++) {
		if (scanning) {
			// Find the next marker outside the entropy stream. Stuffed and restart bytes aren't new segments.
			for (;;) {
				pos = data.indexOf(0xff, pos);
				if (pos < 0 || pos + 1 >= data.length) return false;
				const next = data[pos + 1]!;
				if (next === 0 || (next >= 0xd0 && next <= 0xd7)) pos += 2;
				else if (next === 0xff) pos++;
				else break;
			}
			scanning = false;
		}
		if (data[pos++] !== 0xff) return false;
		while (data[pos] === 0xff) pos++;
		const marker = data[pos++]!;
		if (marker === 0xd9) return frame && scans > 0 && pos === data.length;
		if (pos + 2 > data.length) return false;
		const length = data.readUInt16BE(pos);
		if (length < 2 || pos + length > data.length) return false;
		if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
			const components = data[pos + 7];
			if (
				frame ||
				length < 8 ||
				data[pos + 2] !== 8 ||
				(components !== 1 && components !== 3) ||
				length !== 8 + 3 * components ||
				!dimensions(data.readUInt16BE(pos + 5), data.readUInt16BE(pos + 3))
			)
				return false;
			frame = true;
		} else if (marker === 0xda) {
			if (!frame || ++scans > 64 || length < 6) return false;
			scanning = true;
		} else if (
			!(marker >= 0xe0 && marker <= 0xef) &&
			marker !== 0xfe &&
			marker !== 0xdb &&
			marker !== 0xc4 &&
			marker !== 0xdd
		)
			return false;
		pos += length;
	}
	return false;
}

export function previewFile(mime: string, data: Uint8Array): Static<typeof MailFile> {
	// PDF stays download-only even when its MIME label is wrong. Look at only the header window;
	// never open the document, parse its objects, or decode its streams for a preview.
	const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
	if (isPdfMime(mime) || /%PDF-\d\.\d/.test(buf.toString("latin1", 0, 1024)))
		return { kind: "unavailable", reason: "pdf" };
	if (data.byteLength > PREVIEW_BYTES) return { kind: "unavailable", reason: "size" };
	if ((mime === "image/png" && png(buf)) || (mime === "image/jpeg" && jpeg(buf))) {
		return { kind: "image", mimeType: mime, data };
	}
	if (mime === "text/plain" || mime === "text/csv") {
		if (data.byteLength > PREVIEW_TEXT_BYTES) return { kind: "unavailable", reason: "size" };
		try {
			const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
			// Do not preview markup or binary controls, even when labelled plain text.
			if (
				!text.trimStart().startsWith("<") &&
				!Array.from(text).some((c) => {
					const code = c.charCodeAt(0);
					return (code < 32 && !"\n\r\t".includes(c)) || (code >= 127 && code <= 159);
				})
			)
				return { kind: "text", text };
		} catch {
			/* Invalid UTF-8 is download-only. */
		}
	}
	return { kind: "unavailable", reason: "format" };
}
