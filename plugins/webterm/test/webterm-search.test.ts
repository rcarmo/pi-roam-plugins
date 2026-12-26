import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { Ghostty, SearchAddon, Terminal } from "ghostty-web";
import { createScrollbackSearch, visibleGhosttySelection } from "../ghostty-client.ts";

it("moves to older and newer matches in Ghostty's real scrollback order", async () => {
	const bytes = await readFile(new URL(import.meta.resolve("ghostty-web/ghostty-vt.wasm")));
	const ghostty = await Ghostty.loadFromBytes(bytes.buffer);
	// Use the pinned WASM core without opening a renderer, a socket or a PTY.
	const terminal = new Terminal({ ghostty, cols: 40, rows: 5 });
	terminal.wasmTerm = ghostty.createTerminal(40, 5);
	const addon = new SearchAddon();
	try {
		terminal.loadAddon(addon);
		terminal.wasmTerm.write("first hit\r\nsecond hit\r\nlast hit");
		const indices: number[] = [];
		addon.onDidChangeResults(({ resultIndex }) => indices.push(resultIndex));
		const search = createScrollbackSearch(addon);
		search("hit", undefined, {});
		search("hit", "older", {});
		search("hit", "newer", {});
		search("", undefined, {});
		assert.deepEqual(indices, [2, 1, 2, -1]);
	} finally {
		addon.dispose();
		terminal.dispose();
	}
});

it("does not ask Ghostty for selection text when the selection may include rows outside the viewport", () => {
	let selection: ReturnType<Terminal["getSelectionPosition"]>;
	let reads = 0;
	const terminal = {
		rows: 5,
		getSelectionPosition: () => selection,
		getSelection: () => {
			reads++;
			return "explicit excerpt";
		},
	};
	for (const [start, end] of [
		[0, 3],
		[2, 4],
		[-1, 2],
		[1, 5],
	] as const) {
		selection = { start: { x: 0, y: start }, end: { x: 0, y: end } };
		assert.equal(visibleGhosttySelection(terminal), null);
	}
	selection = undefined;
	assert.equal(visibleGhosttySelection(terminal), null);
	assert.equal(reads, 0, "a possibly clipped selection must never read hidden text");
	selection = { start: { x: 0, y: 1 }, end: { x: 6, y: 3 } };
	assert.equal(visibleGhosttySelection(terminal), "explicit excerpt");
	assert.equal(reads, 1);
});
