import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inventory, syncVendor } from "./scripts/vendor-inventory.ts";

const notice = "plugins/example/vendor/text/NOTICE\nnotes.txt";
const binary = "plugins/example/vendor/payload.wasm";

function fixture(
	run: (root: string, add: (path: string, text: string) => void, git: (...args: string[]) => void) => void,
) {
	const root = mkdtempSync(join(tmpdir(), "vendor-inventory-test-"));
	const git = (...args: string[]) => void execFileSync("git", args, { cwd: root, stdio: "pipe" });
	try {
		git("init", "-q");
		const add = (path: string, text: string) => {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
			git("add", "--", path);
		};
		run(root, add, git);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

test("checks exact working bytes of tracked vendor assets and notices only", () => {
	fixture((root, add, git) => {
		add(notice, "Original license\n");
		add(binary, "x");
		add("vendor/ambient.wasm", "outside plugin");
		add("plugins/example/lib/generated.wasm", "outside vendor");
		add("plugins/images/vendor/fonts/derive-niphra.py", "local helper");
		add("plugins/images/vendor/PROVENANCE.md", "local provenance");
		writeFileSync(join(root, "plugins/example/vendor/untracked.wasm"), "not staged");
		expect(inventory(root).files).toEqual([
			{ path: binary, bytes: 1, sha256: "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881" },
			{ path: notice, bytes: 17, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
		]);
		expect(() => syncVendor(root, "--check")).toThrow(/differs/);
		syncVendor(root, "--write");
		syncVendor(root, "--check");
		const before = readFileSync(join(root, "vendor-inventory.json"), "utf8");
		writeFileSync(join(root, binary), "y");
		expect(() => syncVendor(root, "--check")).toThrow(/differs/);
		expect(readFileSync(join(root, "vendor-inventory.json"), "utf8")).toBe(before);
		writeFileSync(join(root, binary), "x");
		add("plugins/example/vendor/new.zip", "new tracked item");
		expect(() => syncVendor(root, "--check")).toThrow(/differs/);
		syncVendor(root, "--write");
		git("rm", "--cached", "--", "plugins/example/vendor/new.zip");
		expect(() => syncVendor(root, "--check")).toThrow(/differs/);
	});
});

test("refuses missing assets, symlinks and symlinked parent directories", () => {
	fixture((root, add) => {
		add(binary, "x");
		add(notice, "notice");
		rmSync(join(root, binary));
		expect(() => inventory(root)).toThrow(/expected a tracked regular file/);
		symlinkSync(join(root, notice), join(root, binary));
		expect(() => inventory(root)).toThrow(/without symbolic links/);
		rmSync(join(root, binary));
		writeFileSync(join(root, binary), "x");
		const folder = join(root, "plugins/example/vendor/text");
		rmSync(folder, { recursive: true });
		const outside = join(root, "elsewhere");
		mkdirSync(outside);
		writeFileSync(join(outside, "NOTICE\nnotes.txt"), "notice");
		symlinkSync(outside, folder, "dir");
		expect(() => inventory(root)).toThrow(/without symbolic links/);
	});
});
