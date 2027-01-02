import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { changelogSince } from "@earendil-works/pi-roam/v1";

const ROOT = resolve(import.meta.dir);

describe("catalogue source checks", () => {
	for (const [slug, previous, release, date, entries, previousEntry] of [
		[
			"hydra",
			"1.2.3",
			"1.2.4",
			"2027-01-01",
			["Place Refresh before machine settings"],
			"Put installation and account first in pairing.",
		],
		[
			"powertoys",
			"1.4.0",
			"1.4.1",
			"2027-01-02",
			[
				"System meters switch to two columns",
				"Lead with the live summary in Timing",
				"Use singular and plural labels",
			],
			"Add an optional **Draft handoff request** action",
		],
		[
			"webhooks",
			"0.1.1",
			"0.1.2",
			"2027-01-01",
			[
				"Add default and named HTTPS redirect destinations",
				"Add six script starters",
				"Add an opt-in redirecting bookmarklet",
				"Record redirects in invocation history",
				"Refuse `HEAD`",
				"Place New webhook on its own action row",
			],
			"Mark the plugin experimental",
		],
	] as const) {
		test(`shows ${slug} ${release} release notes when upgrading from ${previous}`, () => {
			const changelog = readFileSync(join(ROOT, "plugins", slug, "CHANGELOG.md"), "utf8");
			const upgrade = changelogSince(changelog, previous) ?? "";
			const heading = `## [${release}]`;
			const start = upgrade.indexOf(heading);
			expect(start).toBeGreaterThanOrEqual(0);
			const releaseNotes = upgrade.slice(start);
			expect(releaseNotes.match(/^## .+/gm)).toEqual([`${heading} - ${date}`]);
			const bullets = releaseNotes.split("\n").filter((line) => line.startsWith("- "));
			expect(bullets).toHaveLength(entries.length);
			for (const [index, entry] of entries.entries()) expect(bullets[index]?.startsWith(`- ${entry}`)).toBe(true);
			expect(upgrade).not.toContain(previousEntry);
			const previousNotes = changelog.slice(changelog.indexOf(`## [${previous}]`)).split(/\n(?=## )/, 1)[0];
			expect(previousNotes).toContain(`- ${previousEntry}`);
		});
	}

	test("shows all PowerToys releases when upgrading from 1.3.0", () => {
		const changelog = readFileSync(join(ROOT, "plugins", "powertoys", "CHANGELOG.md"), "utf8");
		const upgrade = changelogSince(changelog, "1.3.0") ?? "";
		expect(upgrade.match(/^## .+/gm)).toEqual([
			"## [1.4.2] - 2027-01-02",
			"## [1.4.1] - 2027-01-02",
			"## [1.4.0] - 2027-01-02",
		]);
		expect(upgrade).toContain("Move **Draft handoff request** to an icon beside **Send** or **Stop**.");
		expect(upgrade).toContain("Add an optional **Draft handoff request** action");
		expect(upgrade.match(/System meters switch to two columns/g)).toHaveLength(1);
	});

	test("never passes raw DOM nodes to assert.equal/notEqual/deepEqual in plugin tests (jsdom inspect OOM guard)", () => {
		const pluginsDir = join(ROOT, "plugins");
		const violations: string[] = [];

		const splitTopLevelArgs = (src: string): string[] => {
			const args: string[] = [];
			let depth = 0;
			let quote: string | null = null;
			let start = 0;
			for (let i = 0; i < src.length; i += 1) {
				const ch = src[i]!;
				if (quote) {
					if (ch === "\\") i += 1;
					else if (ch === quote) quote = null;
					continue;
				}
				if (ch === '"' || ch === "'" || ch === "`") {
					quote = ch;
					continue;
				}
				if (ch === "(" || ch === "[" || ch === "{") depth += 1;
				else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
				else if (ch === "," && depth === 0) {
					args.push(src.slice(start, i).trim());
					start = i + 1;
				}
			}
			const tail = src.slice(start).trim();
			if (tail) args.push(tail);
			return args;
		};

		const isRawDomNodeExpr = (expr: string): boolean => {
			if (expr.includes("===") || expr.includes("!==")) return false;
			if (
				/\.(?:length|textContent|innerHTML|outerHTML|value|id|tagName|nodeName|className|getAttribute|hasAttribute|style|dataset|disabled|checked|open|scrollTop|scrollLeft|clientWidth|clientHeight)\b/.test(
					expr,
				)
			) {
				return false;
			}
			return /\b(?:querySelector|closest|getElementById)\s*(?:<[^>]*>)?\s*\(|\.(?:parentElement|parentNode|nextElementSibling|previousElementSibling|firstElementChild|lastElementChild|activeElement)\b/.test(
				expr,
			);
		};

		for (const slug of readdirSync(pluginsDir).sort()) {
			const testDir = join(pluginsDir, slug, "test");
			if (!statSync(join(pluginsDir, slug)).isDirectory()) continue;
			let testFiles: string[] = [];
			try {
				testFiles = readdirSync(testDir).filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"));
			} catch {
				continue;
			}
			for (const file of testFiles.sort()) {
				const full = join(testDir, file);
				const src = readFileSync(full, "utf8");
				const assertRe = /assert\.(equal|strictEqual|notEqual|notStrictEqual|deepEqual|deepStrictEqual)\s*\(/g;
				for (const m of src.matchAll(assertRe)) {
					const openParenIdx = m.index! + m[0].length - 1;
					let depth = 1;
					let quote: string | null = null;
					let i = openParenIdx + 1;
					for (; i < src.length && depth > 0; i += 1) {
						const ch = src[i]!;
						if (quote) {
							if (ch === "\\") i += 1;
							else if (ch === quote) quote = null;
							continue;
						}
						if (ch === '"' || ch === "'" || ch === "`") quote = ch;
						else if (ch === "(") depth += 1;
						else if (ch === ")") depth -= 1;
					}
					const body = src.slice(openParenIdx + 1, i - 1);
					const args = splitTopLevelArgs(body).slice(0, 2);
					if (args.some(isRawDomNodeExpr)) {
						const line = src.slice(0, m.index!).split("\n").length;
						violations.push(
							`${slug}/test/${file}:${line}: assert.${m[1]}(${args.join(", ").replace(/\s+/g, " ")})`,
						);
					}
				}
			}
		}

		expect(violations).toEqual([]);
	});

	test("declares migrate iff preference version > 1 across all plugins", () => {
		const pluginsDir = join(ROOT, "plugins");
		const violations: string[] = [];

		for (const slug of readdirSync(pluginsDir).sort()) {
			const plugDir = join(pluginsDir, slug);
			if (!statSync(plugDir).isDirectory()) continue;
			for (const file of readdirSync(plugDir).filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))) {
				const src = readFileSync(join(plugDir, file), "utf8");
				const prefRe = /\.preference(?:<[^>]+>)?\s*\(\s*["']([^"']+)["']\s*,\s*\{([\s\S]*?)\}\s*\)/g;
				for (const m of src.matchAll(prefRe)) {
					const prefName = m[1]!;
					const body = m[2]!;
					const verMatch = body.match(/\bversion\s*:\s*(\d+)\b/);
					if (!verMatch) continue;
					const version = Number(verMatch[1]);
					const hasMigrate = /\bmigrate\s*[:(]/.test(body);
					if (version > 1 !== hasMigrate) {
						violations.push(
							`${slug}/${file}: preference "${prefName}" has version=${version} and migrate=${hasMigrate}`,
						);
					}
				}
			}
		}

		expect(violations).toEqual([]);
	});
});
