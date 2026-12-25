import { Parser } from "htmlparser2";
import type { LinkPreview } from "./contract.ts";
import { fetchPreviewPayload, type Payload } from "./preview-fetch.ts";
import { rasterMime } from "./preview-raster.ts";
import { previewUrl } from "./preview-url.ts";

function clean(value: string, max: number) {
	return value
		.replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);
}

// Parse metadata only. Never render remote markup or let a <base> change the destination.
export function metadata(html: string) {
	const values = new Map<string, string>();
	let inTitle = false;
	let title = "";
	const parser = new Parser({
		onopentag(name, attributes) {
			if (name === "body") parser.pause();
			if (name === "title") inTitle = true;
			if (name !== "meta") return;
			const key = (attributes.property ?? attributes.name ?? "").toLowerCase();
			if (key && attributes.content && !values.has(key)) values.set(key, attributes.content.trim());
		},
		onclosetag(name) {
			if (name === "title") inTitle = false;
			if (name === "head") parser.pause();
		},
		ontext(text) {
			if (inTitle) title += text;
		},
	});
	parser.end(html);
	const first = (...keys: string[]) => keys.map((k) => values.get(k)).find(Boolean) ?? "";
	return {
		title: clean(first("og:title", "twitter:title") || title, 160),
		description: clean(first("og:description", "twitter:description", "description"), 240),
		image: first("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"),
	};
}

function raster({ mime, bytes }: Payload) {
	return rasterMime(bytes) === mime ? `data:${mime};base64,${bytes.toString("base64")}` : null;
}

export async function loadPreview(
	url: URL,
	signal: AbortSignal,
	fetchPayload = fetchPreviewPayload,
): Promise<LinkPreview | null> {
	const page = await fetchPayload(url, signal);
	if (!page) return null;
	if (page.mime !== "text/html") {
		const image = raster(page);
		const title = clean(page.url.pathname.split("/").pop() ?? "", 160);
		return image ? { title, description: "", image } : null;
	}
	const { title, description, image: src } = metadata(page.bytes.toString("utf8"));
	const target = previewUrl(src, page.url);
	let image: string | null = null;
	if (target && (page.url.protocol === "http:" || target.protocol === "https:")) {
		const payload = await fetchPayload(target, signal, true).catch(() => undefined);
		if (payload) image = raster(payload);
	}
	if (image) return { title, description, image, cover: true };
	return title || description ? { title, description, image: null } : null;
}

type Entry = { value: LinkPreview | null; expires: number; size: number };
const PREVIEW_TTL = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL = 5 * 60 * 1000;
// A Node timer cannot span 30 days in one wake-up. A weak callback lets an
// unloaded facet's cache be collected instead of retaining it for a month.
function scheduleExpiry(expire: () => void, delay: number) {
	const callback = new WeakRef(expire);
	return setTimeout(() => callback.deref()?.(), Math.min(delay, 2_147_483_647)).unref();
}

// One bounded memory cache per server facet. No raw HTML, disk writes or cross-person reuse.
export function previewService(load = loadPreview, now = Date.now, maxEntries = 128, maxBytes = 12 * 1024 * 1024) {
	const cache = new Map<string, Entry>();
	const pending = new Map<string, Promise<LinkPreview | null>>();
	let bytes = 0;
	let expiryTimer: ReturnType<typeof setTimeout> | undefined;
	const starts: number[] = [];
	function remove(key: string) {
		bytes -= cache.get(key)?.size ?? 0;
		cache.delete(key);
	}
	// Expire the metadata and its image together, even if no one requests the URL again.
	function expire() {
		clearTimeout(expiryTimer);
		expiryTimer = undefined;
		const current = now();
		let earliest = Infinity;
		for (const [key, entry] of cache) {
			if (entry.expires <= current) remove(key);
			else earliest = Math.min(earliest, entry.expires);
		}
		if (earliest !== Infinity) expiryTimer = scheduleExpiry(expire, earliest - current);
	}
	return async (person: string, raw: string): Promise<LinkPreview | null> => {
		const url = previewUrl(raw);
		if (!url) return null;
		const key = JSON.stringify([person, url.href]);
		const hit = cache.get(key);
		if (hit) {
			remove(key);
			if (hit.expires > now()) {
				cache.set(key, hit);
				bytes += hit.size;
				return hit.value;
			}
		}
		const running = pending.get(key);
		if (running) return running;
		while (starts.length && starts[0] <= now() - 60000) starts.shift();
		if (pending.size >= 4 || starts.length >= 60) return null;
		starts.push(now());
		const task = load(url, AbortSignal.timeout(8000))
			.catch(() => null)
			.then((value) => {
				const size = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value));
				if (size <= maxBytes) {
					cache.set(key, { value, size, expires: now() + (value ? PREVIEW_TTL : MISS_TTL) });
					bytes += size;
					while (cache.size > maxEntries || bytes > maxBytes) remove(cache.keys().next().value!);
					expire();
				}
				return value;
			})
			.finally(() => pending.delete(key));
		pending.set(key, task);
		return task;
	};
}
