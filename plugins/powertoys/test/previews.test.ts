import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { it, type TestContext } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { imageSize } from "image-size";
import { SqlitePreviewCache } from "../preview-cache.ts";
import { fetchPreviewPayload, isPublicAddress, readBody } from "../preview-fetch.ts";
import { rasterInfo, rasterMetadata } from "../preview-raster.ts";
import { loadPreview, metadata, previewService } from "../preview-service.ts";
import { createPreviewThumbnailer } from "../preview-thumbnail.ts";
import { previewUrl } from "../preview-url.ts";

const origin = "https://www.example.org/";
const signal = new AbortController().signal;
const png = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
	"base64",
);
const makeThumbnail = createPreviewThumbnailer(() =>
	createRequire(import.meta.url).resolve("@earendil-works/pi-images/pi-images.wasm"),
);
function fixture(width: number, height: number, alpha = false) {
	// A deterministic RGBA source, in a valid PNG stream with no compression.
	function chunk(name: string, value: Buffer) {
		const data = Buffer.concat([Buffer.from(name), value]);
		const size = Buffer.alloc(4);
		const checksum = Buffer.alloc(4);
		size.writeUInt32BE(value.length);
		checksum.writeUInt32BE(crc32(data));
		return Buffer.concat([size, data, checksum]);
	}
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = 6;
	const rowBytes = 1 + 4 * width;
	const pixels = Buffer.alloc(rowBytes * height);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const start = y * rowBytes + 1 + x * 4;
			pixels[start] = x % 251;
			pixels[start + 1] = y % 251;
			pixels[start + 2] = (x + y) % 251;
			pixels[start + 3] = alpha && y < height / 2 ? 0 : 255;
		}
	return Buffer.concat([
		Buffer.from("89504e470d0a1a0a", "hex"),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(pixels, { level: 0 })),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

function decodeImage(src: string | null | undefined) {
	assert.ok(typeof src === "string" && src.startsWith("data:image/"));
	const bytes = Buffer.from(src.split(",")[1], "base64");
	return { bytes, ...imageSize(bytes) };
}

it("accepts standard public URLs only and drops fragments and likely credentials", () => {
	for (const raw of [
		"file:///tmp/test",
		"javascript:alert(1)",
		"http://alice:pass@web.net/",
		"https://foo.local/",
		"http://localhost/",
		"https://server",
		"http://0x7f000001/",
		"https://[::1]/",
		"http://10.1.2.3/",
		"https://a.com:8080",
		`${origin}?api_key=x`,
		`${origin}?%74oken=x`,
		`${origin}local-login`,
		`${origin}_pi-roam/sign-in`,
		origin + "x".repeat(2048),
	])
		assert.equal(previewUrl(raw), undefined, raw);
	assert.equal(previewUrl(`${origin}a?b=test#secret`)?.href, `${origin}a?b=test`);
	for (const ip of [
		"0.0.0.0",
		"127.0.0.1",
		"10.1.2.3",
		"169.254.169.254",
		"168.63.129.16",
		"172.16.0.1",
		"192.168.1.1",
		"192.0.2.1",
		"198.18.1.1",
		"224.0.0.1",
		"100.64.0.1",
		"::1",
		"::ffff:8.8.8.8",
		"64:ff9b::a00:1",
		"fe80::1",
		"fc00::1",
		"2001:db8::1",
		"2002:7f00:1::",
		"3fff::1",
	])
		assert.equal(isPublicAddress(ip), false, ip);
	for (const ip of ["1.1.1.1", "2606:4700:4700::1111"]) assert.ok(isPublicAddress(ip));
});
function reply(statusCode: number, headers: Record<string, string | undefined>, body = Buffer.alloc(0)) {
	return Object.assign(Readable.from([body]), { statusCode, headers }) as IncomingMessage;
}
it("pins each hop, blocks mixed public/private DNS and insecure redirects before sending the next request", async () => {
	for (const location of [
		"https://other.example.org/",
		"https://127.0.0.1",
		"http://www.example.org/",
		"/a?token=key",
		"/same",
	]) {
		let reads = 0,
			lookups = 0;
		const result = await fetchPreviewPayload(new URL(origin), signal, false, {
			resolveHost: async () => (++lookups === 1 ? ["1.1.1.1"] : ["1.1.1.1", "fd00::1"]),
			request: async (url, address) => {
				reads++;
				assert.equal(address, "1.1.1.1");
				assert.equal(url.hostname, "www.example.org");
				return reply(302, { location });
			},
		});
		assert.equal(result, undefined);
		assert.equal(reads, 1);
		assert.equal(
			lookups,
			(location.endsWith("org/") && location.startsWith("https:")) || location === "/same" ? 2 : 1,
		);
	}
	let count = 0;
	assert.equal(
		await fetchPreviewPayload(new URL(origin), signal, false, {
			resolveHost: async () => ["1.1.1.1"],
			request: async () => {
				count++;
				return reply(301, { location: "/loop" });
			},
		}),
		undefined,
	);
	assert.equal(count, 4);
});
it("bounds streamed responses, rejects encoded and oversized images and never follows HTML as an image", async () => {
	const chunks = async function* () {
		yield Buffer.from("abcd");
		yield Buffer.from("efgh");
	};
	assert.equal((await readBody(chunks(), 5, true))?.toString(), "abcde");
	assert.equal(await readBody(chunks(), 5, false), undefined);
	for (const headers of [
		{ "content-type": "text/html" },
		{ "content-type": "image/svg+xml" },
		{ "content-type": "image/png", "content-encoding": "gzip" },
		{ "content-type": "image/png", "content-length": "900000" },
	]) {
		assert.equal(
			await fetchPreviewPayload(new URL(origin), signal, true, {
				resolveHost: async () => ["1.1.1.1"],
				request: async () => reply(200, headers, png),
			}),
			undefined,
		);
	}
});
it("reads only head metadata, normalises text and applies the same checks to OG and direct images", async () => {
	const url = new URL(`${origin}no-extension`);
	const bytes = fixture(480, 252);
	const source = { url, mime: "image/png", bytes };
	const direct = await loadPreview(url, signal, async () => source, makeThumbnail);
	const small = decodeImage(direct?.image);
	assert.deepEqual([small.width, small.height], [96, 50]);
	assert.ok(small.bytes.length < bytes.length / 10);
	assert.deepEqual(direct?.imageMetadata, { mime: "image/png", width: 480, height: 252, bytes: bytes.length });
	const html = `<head><base href="https://other.org/"><title>Fallback</title><meta content="One &amp; two" property="og:title"><meta name="description" content="a  b"><meta property="og:image" content="/raster"></head><body><meta property="og:description" content="wrong">`;
	assert.deepEqual(metadata(html), { title: "One & two", description: "a b", image: "/raster" });
	const preview = await loadPreview(
		url,
		signal,
		async (target, _ctx, imageOnly) =>
			imageOnly
				? { url: target, mime: "image/png", bytes: target.href === `${origin}raster` ? bytes : Buffer.alloc(0) }
				: { url, mime: "text/html", bytes: Buffer.from(html) },
		makeThumbnail,
	);
	const fit = decodeImage(preview?.image);
	assert.deepEqual([fit.width, fit.height], [240, 126]);
	assert.ok(fit.bytes.length < bytes.length / 10);
	assert.deepEqual(preview?.imageMetadata, direct?.imageMetadata);
	assert.equal(preview?.cover, true);
	assert.equal(direct?.cover, undefined);
	const oversized = Buffer.from(png);
	oversized.writeUInt32BE(30000, 16);
	for (const bytes of [oversized, Buffer.from("<svg></svg>"), Buffer.concat([png, Buffer.from("acTL")])])
		assert.equal(
			await loadPreview(url, signal, async () => ({ url, bytes, mime: "image/png" }), makeThumbnail),
			null,
		);
	assert.equal(
		await loadPreview(url, signal, async () => ({ url, bytes: png, mime: "image/jpeg" }), makeThumbnail),
		null,
	);
});
it("retains transparency, does not upscale small images, and omits malformed and aborted images", async () => {
	const url = new URL(origin);
	const source = fixture(20, 40, true);
	const result = await makeThumbnail({ url, mime: "image/png", bytes: source }, true, signal);
	const transparent = decodeImage(result?.image);
	assert.deepEqual(
		[transparent.type, transparent.width, transparent.height, transparent.bytes[25]],
		["png", 20, 40, 6],
	);
	assert.equal(await makeThumbnail({ url, mime: "image/png", bytes: source.subarray(0, 40) }, true, signal), null);
	assert.equal(await makeThumbnail({ url, mime: "image/png", bytes: source }, true, AbortSignal.abort()), null);
});

it("keeps full Open Graph text within the wire limits and preserves a long query URL", async () => {
	const title = `A ${"long title ".repeat(18)}with a final word`;
	const description = `${"A description with spaces. ".repeat(18)}The final sentence.`;
	const raw = `${origin}page?filter=${"abcdef0123456789".repeat(32)}&sort=updated`;
	const url = previewUrl(raw);
	assert.equal(url?.href, raw);
	assert.ok(url);
	const html = `<meta property="og:title" content="${title}"><meta property="og:description" content="${description}">`;
	let requests = 0;
	assert.deepEqual(
		await loadPreview(url, signal, async (target) => {
			requests++;
			assert.equal(target.href, raw);
			return { url: target, bytes: Buffer.from(html), mime: "text/html" };
		}),
		{ title, description, image: null },
	);
	assert.equal(requests, 1);
	const bounded = metadata(`<title>${"t".repeat(513)}</title><meta name="description" content="${"d".repeat(2049)}">`);
	assert.equal(bounded.title.length, 512);
	assert.equal(bounded.description.length, 2048);
});

it("reports source format, displayed pixel dimensions and the exact byte count", async () => {
	// The JPEG stores 160 × 84 pixels and has EXIF orientation 6 (a quarter turn).
	const bytes = await readFile(new URL("./fixtures/oriented-preview.jpg", import.meta.url));
	const info = rasterInfo(bytes);
	assert.deepEqual(info, { mime: "image/jpeg", width: 160, height: 84, orientation: 6 });
	assert.ok(info);
	const expected = { mime: "image/jpeg", width: 84, height: 160, bytes: bytes.length };
	assert.deepEqual(rasterMetadata(info, bytes.length), expected);
	const url = new URL(`${origin}without-an-extension`);
	const preview = await loadPreview(url, signal, async () => ({ url, bytes, mime: "image/jpeg" }), makeThumbnail);
	assert.deepEqual(preview?.imageMetadata, expected);
	const thumbnail = decodeImage(preview?.image);
	assert.deepEqual([thumbnail.width, thumbnail.height], [34, 64]);
	assert.notEqual(thumbnail.bytes.length, expected.bytes);
});

function diskCache(test: TestContext, now?: () => number) {
	const root = mkdtempSync(join(tmpdir(), "powertoys-preview-service-"));
	const disk = new SqlitePreviewCache(join(root, "v1.sqlite"), now);
	test.after(() => {
		disk.close();
		rmSync(root, { recursive: true, force: true });
	});
	return disk;
}

it("coalesces in-flight requests and reuses positive and negative disk hits only for the same person", async (test) => {
	let calls = 0;
	const disk = diskCache(test);
	const read = previewService({
		cache: () => disk,
		load: async (url) => {
			calls++;
			return url.pathname === "/bad" ? null : { title: `load ${calls}`, image: null, description: "" };
		},
	});
	const get = (path: string) => read("owner", origin + path);
	const [one, two, separate] = await Promise.all([get("a"), get("a#fragment"), read("other", `${origin}a`)]);
	assert.equal(calls, 2);
	assert.equal(one?.title, "load 1");
	assert.deepEqual(two, one);
	assert.equal(separate?.title, "load 2");
	assert.deepEqual(await get("a"), one);
	assert.equal(await get("bad"), null);
	assert.equal(await get("bad"), null);
	assert.equal(calls, 3);
});

it("loads uncached when the SQLite directory is unavailable, without retaining results in memory", async (test) => {
	const root = mkdtempSync(join(tmpdir(), "powertoys-no-preview-disk-"));
	test.after(() => rmSync(root, { recursive: true, force: true }));
	const blocked = join(root, "cache");
	writeFileSync(blocked, "not a directory");
	let calls = 0;
	const read = previewService({
		cache: () => new SqlitePreviewCache(join(blocked, "v1.sqlite")),
		load: async () => ({ title: `load ${++calls}`, image: null, description: "" }),
	});
	assert.equal((await read("owner", origin))?.title, "load 1");
	assert.equal((await read("owner", origin))?.title, "load 2");
});

it("returns a pending preview if the disk cache closes during a fetch", async (test) => {
	const root = mkdtempSync(join(tmpdir(), "powertoys-closed-preview-disk-"));
	test.after(() => rmSync(root, { recursive: true, force: true }));
	const disk = new SqlitePreviewCache(join(root, "v1.sqlite"));
	const value = { title: "A preview", image: null, description: "" };
	const read = previewService({ cache: () => disk, load: async () => value });
	const loading = read("owner", origin);
	disk.close();
	assert.deepEqual(await loading, value);
	assert.deepEqual(await read("owner", origin), value);
});

it("bounds parallel requests and request starts even when the cache is cold", async (test) => {
	let time = 0,
		count = 0;
	const now = () => time;
	const disk = diskCache(test, now);
	const read = previewService({
		cache: () => disk,
		now,
		load: async (url) => {
			count++;
			return url.pathname === "/0" ? { title: "Saved", image: null, description: "" } : null;
		},
	});
	const get = (id: number) => read("owner", origin + id);
	await Promise.all([0, 1, 2, 3, 4, 5].map(get));
	assert.equal(count, 4);
	for (let i = 4; i < 80; i++) await get(i);
	assert.equal(count, 60);
	assert.equal((await get(0))?.title, "Saved", "a saved preview bypasses the request-start budget");
	assert.equal(count, 60);
	time = 60_000;
	await get(80);
	assert.equal(count, 61);
});
