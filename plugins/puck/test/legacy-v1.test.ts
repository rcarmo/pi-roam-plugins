import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { Canvas, FileService, Operations } from "../contract.ts";
import { MAX_HTML, renderHtml, snapshotEntries } from "../export.ts";
import {
	apply,
	BLOCKS,
	decode,
	emptyDesign,
	encode,
	findNode,
	MAX_BYTES,
	MAX_DEPTH,
	MAX_NODES,
	MAX_OPS,
	type Operation,
	SPEC,
} from "../model.ts";
import { MAX_SVG, safeSvg } from "../svg.ts";

/** Literal synthetic bytes recorded before #519 at 49dce92c. Never generate these from current defaults at test time. */
export async function readLegacyV1() {
	const read = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
	const [file, thing, payload] = await Promise.all([
		read("legacy-v1.puck.json"),
		read("legacy-v1-thing-input.json"),
		read("legacy-v1-agent-payloads.json"),
	]);
	return {
		file,
		thing: JSON.parse(thing) as { name: string; content: string },
		payload: JSON.parse(payload) as {
			catalogue: {
				blocks: { name: string; group: string; defaultWidth: number; defaultHeight: number }[];
				maximumOperations: number;
				maximumDepth: number;
				maximumLayers: number;
			};
			inspect: ReturnType<typeof snapshotEntries>;
			svg: string;
			operations: Operation[];
		},
	};
}

it("retains frozen v1 Thing and file content, all block types, and existing agent payloads", async () => {
	const { file, thing, payload } = await readLegacyV1();
	assert.equal(Canvas.contract.version, 1);
	assert.equal(Canvas.contract.fingerprint, "f1f90054e3149d01");
	assert.equal(FileService.version, 1);
	assert.equal(FileService.fingerprint, "c6a0bff8cc104e61");
	assert.equal(thing.content, file);
	const design = decode(file);
	assert.equal(encode(design), file);
	assert.deepEqual(JSON.parse(JSON.stringify(snapshotEntries(design))), payload.inspect);
	assert.deepEqual(
		[...new Set(payload.inspect.filter((item) => item.node).map((item) => item.type))].sort(),
		[...BLOCKS].sort(),
	);
	assert.deepEqual(
		BLOCKS.map((name) => {
			const [group, defaultWidth, defaultHeight] = SPEC[name];
			return { name, group, defaultWidth, defaultHeight };
		}),
		payload.catalogue.blocks,
	);
	assert.equal(safeSvg(payload.svg), payload.svg);
	assert.equal(findNode(design.artboards[0]!, "svg").node.props.svg, payload.svg);
	assert.equal(checkValue(Operations, payload.operations), undefined);
	const edited = apply(design, payload.operations);
	assert.equal(findNode(edited.artboards[0]!, "button").node.props.text, "Continue");
	assert.equal(findNode(edited.artboards[1]!, "rectangle").node.props.fill, "$sea");
	assert.equal(encode(design), file);
});

it("keeps v1 document, nesting, wire and export limits unchanged", () => {
	assert.deepEqual(
		[MAX_DEPTH, MAX_NODES, MAX_OPS, MAX_BYTES, MAX_SVG, MAX_HTML],
		[10, 320, 32, 192 * 1024, 48 * 1024, 384 * 1024],
	);
	let many = emptyDesign("Large HTML fixture");
	for (let start = 0; start < 2; start++)
		many = apply(
			many,
			Array.from({ length: MAX_OPS }, (_, n) => ({
				op: "add",
				board: "board-1",
				id: `html-${start}-${n}`,
				block: "Text",
				patch: { text: "&".repeat(2000) },
			})),
		);
	assert.throws(() => renderHtml(many), /384 KiB/);
	assert.match(renderHtml(many, "board-1", "html-0-0"), /&amp;/);
});
