import { Parser } from "htmlparser2";
import type { LinkPreview } from "./contract.ts";
import { type PreviewCache, previewCacheKey } from "./preview-cache.ts";
import { fetchPreviewPayload } from "./preview-fetch.ts";
import { makePreviewThumbnail } from "./preview-thumbnail.ts";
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
		title: clean(first("og:title", "twitter:title") || title, 512),
		description: clean(first("og:description", "twitter:description", "description"), 2048),
		image: first("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"),
	};
}

export async function loadPreview(
	url: URL,
	signal: AbortSignal,
	fetchPayload = fetchPreviewPayload,
	thumbnail = makePreviewThumbnail,
): Promise<LinkPreview | null> {
	const page = await fetchPayload(url, signal);
	if (!page) return null;
	if (page.mime !== "text/html") {
		const image = await thumbnail(page, false, signal);
		const title = clean(page.url.pathname.split("/").pop() ?? "", 512);
		return image ? { title, description: "", ...image } : null;
	}
	const { title, description, image: src } = metadata(page.bytes.toString("utf8"));
	const target = previewUrl(src, page.url);
	let image: Awaited<ReturnType<typeof thumbnail>> = null;
	if (target && (page.url.protocol === "http:" || target.protocol === "https:")) {
		const payload = await fetchPayload(target, signal, true).catch(() => undefined);
		if (payload) image = await thumbnail(payload, true, signal);
	}
	if (image) return { title, description, ...image, cover: true };
	return title || description ? { title, description, image: null } : null;
}

// Coalesce and rate-limit in-flight reads. The disk store owns all completed results.
export function previewService({
	cache,
	load = loadPreview,
	now = Date.now,
}: {
	cache?: () => PreviewCache | undefined;
	load?: typeof loadPreview;
	now?: () => number;
} = {}) {
	const pending = new Map<string, Promise<LinkPreview | null>>();
	const starts: number[] = [];
	return async (person: string, raw: string): Promise<LinkPreview | null> => {
		const url = previewUrl(raw);
		if (!url) return null;
		const key = previewCacheKey(person, url);
		const running = pending.get(key);
		if (running) return running;
		let disk: PreviewCache | undefined;
		try {
			disk = cache?.();
			const hit = disk?.get(key);
			if (hit !== undefined) return hit;
		} catch {
			// An unreadable cache does not block an uncached preview.
		}
		while (starts.length && starts[0] <= now() - 60000) starts.shift();
		if (pending.size >= 4 || starts.length >= 60) return null;
		starts.push(now());
		const task = load(url, AbortSignal.timeout(8000))
			.catch(() => null)
			.then((value) => {
				try {
					disk?.put(key, value);
				} catch {
					// The cache may be unwritable or already closed during facet unload.
				}
				return value;
			})
			.finally(() => pending.delete(key));
		pending.set(key, task);
		return task;
	};
}
