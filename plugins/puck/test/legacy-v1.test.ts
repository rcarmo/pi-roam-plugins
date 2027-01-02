import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { Canvas, FileService, Operations } from "../contract.ts";
import { snapshotEntries } from "../export.ts";
import { apply, BLOCKS, decode, encode, findNode, type Operation, SPEC } from "../model.ts";
import { safeSvg } from "../svg.ts";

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
