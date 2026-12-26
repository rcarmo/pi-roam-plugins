import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { Ghostty, SearchAddon, Terminal } from "ghostty-web";
import { createScrollbackSearch } from "../ghostty-client.ts";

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
