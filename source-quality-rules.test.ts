import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL(".", import.meta.url));
const config = createRequire(import.meta.url).resolve("@earendil-works/pi-roam/biome.plugin.json");
type Diagnostic = { category?: string; description?: string; location?: { span?: [number, number] } };

function lint(file: string, text: string) {
	const root = mkdtempSync(join(tmpdir(), "source-quality-rules-"));
	try {
		const settings = JSON.parse(readFileSync(join(repo, "biome.json"), "utf8"));
		writeFileSync(join(root, "biome.json"), JSON.stringify({ ...settings, extends: [config] }));
		writeFileSync(join(root, "package.json"), '{"name":"synthetic-quality-fixture","private":true}');
		writeFileSync(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true},"include":["**/*.ts"]}');
		mkdirSync(join(root, "rules"));
		const grit = "rules/no-bare-empty-catch.grit";
		writeFileSync(join(root, grit), readFileSync(join(repo, grit)));
		const target = join(root, file);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, text);
		const result = spawnSync(join(repo, "node_modules/.bin/biome"), ["lint", "--reporter=json", file], {
			cwd: root,
			encoding: "utf8",
		});
		if (result.error || !result.stdout) throw new Error(result.stderr, { cause: result.error });
		return {
			status: result.status,
			diagnostics: (JSON.parse(result.stdout) as { diagnostics: Diagnostic[] }).diagnostics,
		};
	} finally {
		rmSync(root, { force: true, recursive: true });
	}
}

test("Grit reports only empty catch bodies, including with finally and comments outside the body", () => {
	const text = `try { work(); } catch {}
try { work(); } catch ({ context }) {}
try { work(); } catch { // intentional fallback {
}
try { work(); } catch { /* intentional teardown */ }
try { work(); } catch (error) { report(error); }
try { work(); } catch { if (optional) {} }
try { work(); } catch ({ field = () => {} }) { /* documented fallback */ }
try { work(); } catch /* separate note */ (e) /* edge */ {}
try { try {} catch { /* inner fallback */ } } catch {} finally { finish(); }
foo().catch(() => {});
const x = "try { stuff(); } catch {}";
`;
	const { status, diagnostics } = lint("plugins/fixture/main.ts", text);
	const catchLines = diagnostics
		.filter((item) => item.description === "Handle or document the catch.")
		.map((item) => text.slice(0, item.location?.span?.[0]).split("\n").length);
	expect(status).toBe(1);
	expect(catchLines).toEqual([1, 2, 9, 10]);
});

test("production lint runs noFloatingPromises and test and preview overrides allow fixtures", () => {
	const text = `export async function probe(input: any): Promise<unknown> {
  console.log(input);
  return input;
}
async function queued(): Promise<number> { return 1; }
queued();
`;
	const rules = ["lint/nursery/noFloatingPromises", "lint/suspicious/noConsole", "lint/suspicious/noExplicitAny"];
	const production = lint("plugins/fixture/main.ts", text);
	expect(production.status).toBe(1);
	expect(production.diagnostics.map(({ category }) => category).sort()).toEqual(rules.sort());
	for (const file of ["plugins/fixture/test/sample.ts", "shared/fixture/preview/sample.ts"]) {
		const nonProduct = lint(file, text);
		expect(nonProduct.status).toBe(0);
		expect(nonProduct.diagnostics).toEqual([]);
	}
});
