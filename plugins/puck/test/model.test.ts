import assert from "node:assert/strict";
import { it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { Operations } from "../contract.ts";
import { renderHtml, snapshotEntries } from "../export.ts";
import { apply, BLOCKS, decode, emptyDesign, encode, findNode, MAX_DEPTH, type Operation } from "../model.ts";
import { safeSvg } from "../svg.ts";

const svg =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><defs><linearGradient id="land"><stop offset="0%" stop-color="#4682b4"/></linearGradient></defs><path d="M0 0 L40 40 H0 Z" fill="url(#land)"/></svg>';

it("validates all palette types and moves independent nested design data", () => {
	const initial = emptyDesign("Synthetic trail");
	const ops: Operation[] = [
		{ op: "new_board", id: "second", patch: { name: "Details" } },
		...BLOCKS.map(
			(block, i): Operation => ({
				op: "add",
				board: "board-1",
				id: `block-${i}`,
				block,
				...(block === "Svg" ? { patch: { svg } } : {}),
			}),
		),
	];
	assert.equal(checkValue(Operations, ops), undefined);
	const full = apply(initial, ops);
	assert.equal(full.artboards[0]?.data.content.length, BLOCKS.length);
	assert.equal(initial.artboards[0]?.data.content.length, 0);
	const changed = apply(full, [
		{ op: "move", board: "board-1", toBoard: "board-1", parent: "block-0", node: "block-10", x: 7, y: 8 },
		{ op: "set", board: "board-1", node: "block-10", patch: { width: 188, hierarchy: "primary" } },
		{ op: "move", board: "board-1", toBoard: "second", node: "block-0", x: 16, y: 17 },
		{ op: "duplicate", board: "second", node: "block-0", id: "copy" },
		{ op: "duplicate_board", board: "second", id: "third" },
	]);
	assert.deepEqual(decode(encode(changed)), changed);
	const board = changed.artboards[1]!;
	assert.equal(findNode(board, "block-10").parent?.props.id, "block-0");
	assert.equal(findNode(board, "block-10").node.props.width, 188);
	assert.equal(findNode(board, "copy-1").node.props.hierarchy, "primary");
	assert.equal(snapshotEntries(changed, "second", "block-10")[0]?.node, "block-10");
	assert.throws(
		() => apply(changed, [{ op: "move", board: "second", toBoard: "second", parent: "block-0", node: "block-0" }]),
		/children/,
	);
	assert.throws(
		() =>
			apply(changed, [
				{ op: "remove_board", board: "second" },
				{ op: "set_board", board: "second", patch: { name: "missing" } },
			]),
		/artboard not found/,
	);
	assert.equal(changed.artboards.length, 3);
});

it("retains safe SVG verbatim and rejects active, remote, oversized and unknown source", () => {
	assert.equal(safeSvg(svg), svg);
	const withTag = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
	for (const markup of [
		withTag('<circle onload="alert(1)"/>'),
		withTag("<script>1</script>"),
		withTag("<foreignObject/>"),
		withTag('<image href="https://example.test/x"/>'),
		withTag('<rect fill="url(https://example.test/x)"/>'),
		withTag('<rect style="fill:red"/>'),
		withTag('<path d="M1e100 0"/>'),
		`<!DOCTYPE svg>${svg}`,
		`<?go a?>${svg}`,
		withTag("<g>".repeat(21) + "</g>".repeat(21)),
		withTag("<rect/>".repeat(305)),
		withTag(" ".repeat(49 * 1024)),
	])
		assert.throws(() => safeSvg(markup), /SVG/);
	const saved = apply(emptyDesign("<name>"), [
		{ op: "add", block: "Svg", board: "board-1", id: "art", patch: { svg } },
		{ op: "add", block: "Text", board: "board-1", id: "text", patch: { text: "<script>alert(1)</script>" } },
	]);
	assert.equal(findNode(saved.artboards[0]!, "art").node.props.svg, svg);
	const exported = renderHtml(saved);
	assert.match(exported, /default-src 'none'/);
	assert.match(exported, /data:image\/svg\+xml;charset=utf-8/);
	assert.doesNotMatch(exported, /<script|<foreignObject/);
	assert.throws(
		() =>
			apply(saved, [{ op: "set", board: "board-1", node: "text", patch: JSON.parse('{"__proto__":{"bad":true}}') }]),
		/unknown/,
	);
	assert.throws(() => decode(encode(saved).replace('"type": "Text"', '"type": "Executable"')), /unknown layer/);
});

it("validates limits, lock transitions, tokens and exact targets", () => {
	const initial = emptyDesign("Trail");
	const depth: Operation[] = Array.from({ length: MAX_DEPTH + 1 }, (_, idx) => ({
		op: "add",
		block: "Frame",
		board: "board-1",
		id: `frame-${idx}`,
		...(idx ? { parent: `frame-${idx - 1}` } : {}),
	}));
	assert.throws(() => apply(initial, depth), /depth/);
	const locked = apply(initial, [
		{ op: "token", name: "ocean", color: "#26708d" },
		{ op: "add", block: "Rectangle", id: "lake", board: "board-1", patch: { fill: "$ocean", locked: true } },
	]);
	assert.throws(() => apply(locked, [{ op: "remove", node: "lake", board: "board-1" }]), /locked/);
	assert.throws(() => apply(locked, [{ op: "token", name: "ocean" }]), /unknown paint/);
	assert.throws(() => apply(locked, [{ op: "add", board: "board-1", id: "constructor", block: "Text" }]), /ID/);
	const edited = apply(locked, [
		{ op: "set", node: "lake", board: "board-1", patch: { locked: false } },
		{ op: "set", node: "lake", board: "board-1", patch: { width: 224 } },
	]);
	assert.equal(findNode(edited.artboards[0]!, "lake").node.props.width, 224);
});

it("opens a compact design that fits the limit when pretty printing does not", () => {
	let design = emptyDesign("Large compact design");
	for (let batch = 0; batch < 3; batch++) {
		design = apply(
			design,
			Array.from({ length: 30 }, (_, index) => ({
				op: "add",
				board: "board-1",
				id: `text-${batch}-${index}`,
				block: "Text",
				patch: { text: "a".repeat(2000) },
			})),
		);
	}
	const compact = JSON.stringify(design);
	assert.equal(encode(decode(compact)), compact);
});
