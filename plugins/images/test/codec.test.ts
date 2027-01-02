import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { PNG } from "pngjs";
import { formats, type RasterFormat } from "../codec/limits.ts";
import { detectRasterFormat } from "../codec/raster-format.ts";
import { validateSvg } from "../codec/svg.ts";
import { type ImageProcessParams, normaliseOperation, ProcessInput } from "../contract.ts";
import { workflows } from "../help.ts";
import { codecRunner } from "../run-codec.ts";

const dir = fileURLToPath(new URL("../", import.meta.url));
const run = codecRunner(dir);
const raster = new PNG({ width: 16, height: 12 });
for (let i = 0; i < raster.data.length; i += 4) {
	raster.data[i] = i % 256;
	raster.data[i + 1] = 90;
	raster.data[i + 2] = 215;
	raster.data[i + 3] = i < 80 ? 0 : 255;
}
const png = PNG.sync.write(raster);
const svg = Buffer.from(
	'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><text x="3" y="21" font-family="Inter" font-weight="bold">Café</text></svg>',
);
const req = (input: RasterFormat | "svg", format: RasterFormat, operation: Omit<ImageProcessParams, "input">) => ({
	action: "process" as const,
	input,
	format,
	operation,
});

it("runs the exact released scalar codec and resolves the pinned resvg and Inter assets", async () => {
	const locate = createRequire(import.meta.url);
	for (const [file, hash] of [
		[
			new URL("../vendor/raster-codec-scalar.wasm", import.meta.url),
			"13398230634755ad009ec79b6d3bf7ceff3bc1a836a94edf6bcd39ff020bddd2",
		],
		[
			locate.resolve("@resvg/resvg-wasm/index_bg.wasm"),
			"22bf6e9f9a100d972da0411a69c5ba504367fc1fa87b3b64e3f35e53926d2d70",
		],
		[
			new URL("../vendor/fonts/Inter-Regular.ttf", import.meta.url),
			"40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82",
		],
		[
			new URL("../vendor/fonts/Inter-Bold.ttf", import.meta.url),
			"288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f",
		],
	] as const)
		assert.equal(
			createHash("sha256")
				.update(await readFile(file))
				.digest("hex"),
			hash,
		);
});

it("round trips all supported raster formats with the real WASM codec", { timeout: 45_000 }, async () => {
	for (const format of formats) {
		const converted = await run(req("png", format, { action: "convert" }), png, undefined, undefined);
		assert.ok(converted.bytes, format);
		assert.equal(detectRasterFormat(Buffer.from(converted.bytes)), format);
		const inspected = await run(req(format, format, { action: "metadata" }), converted.bytes, undefined, undefined);
		assert.deepEqual([inspected.width, inspected.height, inspected.frames], [16, 12, 1], format);
		assert.equal(inspected.info?.hasAlpha, format === "jpeg" ? false : inspected.info?.hasAlpha);
	}
});

it("rasterises transparent Inter SVG and composites escaped text", async () => {
	const rendered = await run(req("svg", "png", { action: "svg_render", width: 128 }), svg, undefined, undefined);
	assert.deepEqual([rendered.width, rendered.height], [128, 64]);
	const alpha = PNG.sync.read(Buffer.from(rendered.bytes!)).data.filter((_value, index) => index % 4 === 3);
	assert.ok(alpha.some((value) => value === 0));
	assert.ok(alpha.some((value) => value > 150));
	const label = await run(
		req("png", "png", { action: "text", text: "< &", text_size: 10 }),
		rendered.bytes!,
		undefined,
		undefined,
	);
	assert.notDeepEqual(label.bytes, rendered.bytes);
});

it("applies the median over the full window it is given", async () => {
	const dot = new PNG({ width: 7, height: 7 });
	for (let i = 0; i < dot.data.length; i += 4) dot.data[i + 3] = 255;
	const centre = (3 * 7 + 3) * 4;
	dot.data.fill(255, centre, centre + 3);
	const median = async (median_size?: number) => {
		const result = await run(
			req("png", "png", { action: "median", median_size }),
			PNG.sync.write(dot),
			undefined,
			undefined,
		);
		return PNG.sync.read(Buffer.from(result.bytes!)).data[centre];
	};
	assert.equal(await median(1), 255, "a window of one pixel changes nothing");
	assert.equal(await median(), 0, "the default 3-pixel window removes a lone pixel");
	assert.equal(await median(3), 0);

	const block = new PNG({ width: 7, height: 7 });
	for (let y = 0; y < block.height; y++)
		for (let x = 0; x < block.width; x++) {
			const offset = (y * block.width + x) * 4;
			const white = x >= 2 && x <= 4 && y >= 2 && y <= 4;
			block.data.fill(white ? 255 : 0, offset, offset + 4);
			block.data[offset + 3] = 255;
		}
	const blockMedian = async (size: number) => {
		const result = await run(
			req("png", "png", { action: "median", median_size: size }),
			PNG.sync.write(block),
			undefined,
			undefined,
		);
		return PNG.sync.read(Buffer.from(result.bytes!)).data[centre];
	};
	assert.equal(await blockMedian(3), 255, "a 3 × 3 window preserves the centre of a 3 × 3 block");
	assert.equal(await blockMedian(5), 0, "a 5 × 5 window sees more black than white around the block");
});

it("preserves animation timings and extracts different PNG frames", async () => {
	const animated = await run(
		req("png", "gif", { action: "spritesheet_to_gif", frame_count: 2, delay: [50, 90], loop: 2 }),
		png,
		undefined,
		undefined,
	);
	assert.equal(detectRasterFormat(Buffer.from(animated.bytes!)), "gif");
	assert.deepEqual([animated.width, animated.height, animated.frames], [8, 12, 2]);
	const gif = Buffer.from(animated.bytes!);
	assert.equal(gif.readUInt16LE(gif.indexOf("NETSCAPE2.0") + 13), 2);
	const gce = Buffer.from([0x21, 0xf9, 0x04]);
	const first = gif.indexOf(gce);
	assert.equal(gif.readUInt16LE(first + 4), 5);
	assert.equal(gif.readUInt16LE(gif.indexOf(gce, first + 3) + 4), 9);
	const extracted = await run(req("gif", "gif", { action: "frames" }), animated.bytes!, undefined, undefined);
	assert.equal(extracted.images?.length, 2);
	assert.notDeepEqual(extracted.images?.[0], extracted.images?.[1]);
	assert.equal(
		extracted.images?.every((bytes) => detectRasterFormat(Buffer.from(bytes)) === "png"),
		true,
	);
});

it("refuses unsafe SVG and unsupported/malformed bytes without poisoning the next job", async () => {
	for (const content of [
		"<script/>",
		"<style>text{fill:red}</style>",
		'<use href="file:///no"/>',
		'<rect style="fill:red"/>',
		'<rect fill="url(https://example.test/paint)"/>',
		"<foreignObject/>",
		'<image href="#stillBlocked"/>',
	]) {
		assert.throws(
			() => validateSvg(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${content}</svg>`)),
			/outside the offline subset/,
		);
	}
	await assert.rejects(
		run(
			req("svg", "png", { action: "svg_render" }),
			Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'),
			undefined,
			undefined,
		),
		/offline subset/,
	);
	await assert.rejects(
		run(req("png", "png", { action: "convert" }), png.subarray(0, 25), undefined, undefined),
		/could not be processed|warning/,
	);
	await assert.rejects(
		run(req("png", "png", { action: "convert" }), Buffer.from("no image"), undefined, undefined),
		/do not match/,
	);
	const ctl = new AbortController();
	const pending = run(req("png", "png", { action: "convert" }), png, undefined, ctl.signal);
	ctl.abort(Error("cancel requested"));
	await assert.rejects(pending, /cancel requested/);
	await assert.rejects(
		codecRunner(dir, 1)(req("png", "png", { action: "convert" }), png, undefined, undefined),
		/timed out/,
	);
	assert.equal((await run(req("png", "png", { action: "convert" }), png, undefined, undefined)).width, 16);
});

it("validates every documented recipe and rejects unused combinations", () => {
	for (const { calls } of Object.values(workflows))
		for (const call of calls) {
			assert.equal(checkValue(ProcessInput, call), undefined);
			assert.doesNotThrow(() => normaliseOperation(call));
		}
	assert.throws(
		() => normaliseOperation({ action: "info", input: "x.png", output: "y.png" }),
		/does not accept output/,
	);
	assert.throws(() => normaliseOperation({ action: "resize", input: "x.png", overwrite: true }), /explicit output/);
	assert.throws(() => normaliseOperation({ action: "median", input: "x.png", median_size: 2 }), /odd/);
});
