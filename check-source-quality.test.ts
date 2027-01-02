import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkSourceQuality } from "./scripts/check-source-quality.ts";
import { cycleWitnesses, graphCheck, type Manifest, recoveryDiagnostics } from "./scripts/lib/source-quality-graph.ts";
import { recoverModuleSources } from "./scripts/lib/source-quality-recovery.ts";
import { findHookTdz, javascriptTranspiler } from "./scripts/lib/source-quality-tdz.ts";

const jsx = javascriptTranspiler("tsx");
function hooks(source: string) {
	return findHookTdz(jsx.transformSync(source)).map(({ hook, name }) => `${hook}:${name}`);
}

const manifests = new Map<string, Manifest>([
	["mail", { name: "@sample/mail", exports: { "./contract": "./public.ts" } }],
	["book", { name: "@sample/book", exports: { "./contract.server": "./contract.server.ts" } }],
]);
async function graph(files: Record<string, string>) {
	const sources = new Map(Object.entries(files));
	const inventory = new Set(sources.keys());
	const { recover, diagnostics, graph } = graphCheck(sources, manifests, inventory, () => {});
	const additional = recoveryDiagnostics(await recoverModuleSources(recover, sources), manifests, inventory);
	return {
		diagnostics: [...new Set([...diagnostics, ...additional])],
		recoveries: recover.size,
		cycles: cycleWitnesses(graph),
	};
}

test("checks literal ownership and facet edges including type-only dependencies", async () => {
	const result = await graph({
		"plugins/mail/server.ts": `
			import type { Remote } from "@sample/book/contract.server";
			import type { OldRemote } from "../book/contract.server.ts";
			import { type Secret } from "../book/private.ts";
			import type { Fixture } from "./test/fake.ts";
			import type { Framework } from "third-party/test/harness";
			import type { SharedShape } from "third-party/web/shapes";
			import type { Parser } from "@earendil-works/chord/dist/parser";
			import type Escaped from "@earendil-works/chord/di\u0073t/escaped";
			import type { Render } from "react-dom";
			import { type Popup } from "@earendil-works/pi-roam/v1/web";
			export type Fn = import("./web.tsx").Fn;
			const open = () => import("@sample/book/contract.fake");
		`,
		"plugins/mail/contract.web.ts": 'import { useState } from "react"; export const demo = useState;',
		"plugins/mail/web.tsx": "export const example = 1;",
		"plugins/mail/test/fake.ts": "export type Fixture = 1;",
		"plugins/book/contract.server.ts": "export type Remote = 1;",
		"plugins/book/private.ts": "export type Secret = 1;",
		"shared/mail/index.ts": 'export type { Fn } from "@sample/mail/contract";',
		"plugins/mail/public.ts": "export type Fn = 1;",
	});
	expect(result.diagnostics.sort()).toEqual([
		"plugins/mail/server.ts: deep SDK import: @earendil-works/chord/dist/escaped",
		"plugins/mail/server.ts: deep SDK import: @earendil-works/chord/dist/parser",
		"plugins/mail/server.ts: non-web entry imports a web module: ./web.tsx",
		"plugins/mail/server.ts: non-web entry imports a web module: @earendil-works/pi-roam/v1/web",
		"plugins/mail/server.ts: non-web entry imports a web module: react-dom",
		"plugins/mail/server.ts: private cross-plugin import: ../book/private.ts",
		"plugins/mail/server.ts: private cross-plugin import: @sample/book/contract.fake",
		"plugins/mail/server.ts: production source imports a test or fixture: ./test/fake.ts",
		"shared/mail/index.ts: shared source imports a plugin: @sample/mail/contract",
	]);
});

test("finds deterministic cycles through .js resolution and index modules, but not types or deferred imports", async () => {
	const result = await graph({
		"plugins/mail/entry.ts": 'export { n } from "./nested";',
		"plugins/mail/nested/index.ts": 'import "../entry.js"; export const n = 1;',
		"plugins/book/self.ts": 'import "./self.ts";',
		"plugins/book/a.ts": 'import { type Y } from "./b.ts"; export type X = ":";',
		"plugins/book/b.ts": 'export type { X } from "./a.ts"; export type Y = ":";',
		"plugins/book/c.ts": 'export const lazy = () => import("./d.ts");',
		"plugins/book/d.ts": 'import "./c.ts";',
	});
	expect(result.diagnostics).toEqual([]);
	expect(result.cycles).toEqual([
		["plugins/book/self.ts", "plugins/book/self.ts"],
		["plugins/mail/entry.ts", "plugins/mail/nested/index.ts", "plugins/mail/entry.ts"],
	]);
});

test("matches type uses after valid generic JSX without treating strings or comments as imports", async () => {
	const result = await graph({
		"plugins/mail/example.tsx": `
			// import type Private from "../book/private.ts";
			const label = "Précise on a byte boundary: '../book/unused-private.ts'";
			const C = <Widget<{ item: number }> name={label} />;
			export type { Private } from "../book/private.ts";
			import type More = require /* trivia */ ( /* token */ '../book/more.ts' );
			type Direct = import(/* import evidence */ "../book/direct.ts").More;
			type Query = typeof import("../bo\\u006fk/query.ts", { with: { "resolution-mode": "import" } }).More;
		`,
		"plugins/mail/other.tsx": `
			const label = "../book/unused-private.ts";
			const C = <Widget<{ item: number }> name={label} />;
			export type { Open } from "@sample/book/contract.server";
		`,
		"plugins/book/private.ts": "export type Private = 1;",
		"plugins/book/contract.server.ts": "export type Open = 2;",
	});
	expect(result.recoveries).toBe(2);
	expect(result.diagnostics.sort()).toEqual([
		"plugins/mail/example.tsx: private cross-plugin import: ../book/direct.ts",
		"plugins/mail/example.tsx: private cross-plugin import: ../book/more.ts",
		"plugins/mail/example.tsx: private cross-plugin import: ../book/private.ts",
		"plugins/mail/example.tsx: private cross-plugin import: ../book/query.ts",
	]);
});

test("rejects an invalid module during Biome type-import recovery", async () => {
	const invalid = "plugins/mail/invalid.tsx";
	await expect(
		recoverModuleSources(new Set([invalid]), new Map([[invalid, 'const = import("./private")']])),
	).rejects.toThrow(`Biome could not verify type imports in ${invalid}`);
});

test("verifies Biome snapshot offsets for BOM and CRLF, and aborts in-flight recovery", async () => {
	const file = "plugins/mail/bom.tsx";
	const sources = new Map([[file, '\uFEFFimport type { Foo } from "./x.ts";\r\n']]);
	const recover = new Set([file]);
	expect(await recoverModuleSources(recover, sources)).toEqual(new Map([[file, new Set(["./x.ts"])]]));
	const controller = new AbortController();
	const pending = recoverModuleSources(recover, sources, controller.signal);
	controller.abort();
	await expect(pending).rejects.toThrow();
});

test("checks every Biome snapshot across recovery batches", async () => {
	const sources = new Map(
		Array.from({ length: 33 }, (_, id) => [
			`plugins/mail/${id}.tsx`,
			`export type { Value } from "../book/part-${id}.ts";`,
		]),
	);
	const result = await recoverModuleSources(new Set(sources.keys()), sources);
	expect([...result.values()].map((values) => [...values])).toEqual(
		Array.from({ length: 33 }, (_, id) => [`../book/part-${id}.ts`]),
	);
});

test("checks aliased hooks and eager subexpressions after normalising generic TSX", () => {
	expect(
		hooks(`
		import { useEffect as effect, useCallback } from "react";
		import * as R from "react";
		import { useMakeState as make } from "@earendil-works/pi-roam/v1/web";
		function Component<T>(props: { selected: T }) {
			const sample = <Row<{ value: T }> item={{ value: props.selected }} />;
			effect(() => next, [value.key, map[key], {...tail}, {next}, () => deferred]);
			R.useMemo(() => 1, [{ [label]: key }]);
			(R)["useLayoutEffect"](() => 1, ([...list]));
			make(props, () => 1, [state]);
			const { nested: [value, ...tail], key, next, label } = read();
			let [map, list, state, deferred] = read();
			useCallback(() => next, [next]);
			return sample;
		}
	`),
	).toEqual([
		"effect:value",
		"effect:map",
		"effect:key",
		"effect:tail",
		"effect:next",
		"R.useMemo:label",
		"R.useMemo:key",
		'R["useLayoutEffect"]:list',
		"make:state",
	]);
});

test("resolves the nearest binding and ignores unrelated callbacks, comments and string lookalikes", () => {
	expect(
		hooks(`
		import { useEffect as effect } from "react";
		import React from "react";
		const stable = 1;
		function Shadow(effect: (fn: () => void, deps: unknown[]) => void, React: typeof stable) {
			effect(() => 0, [later]);
			React.useMemo(() => 0, [later]);
			let later = 1;
		}
		function Outer() {
			effect(() => later, [stable, props.later, "later", () => later]);
			{
				effect(() => 0, [later]);
				const later = 1;
			}
			effect(() => 0, [stable]);
			{ const stable = 2; }
			function Inner() { effect(() => 0, [later]); }
			const later = 1;
			const text = "effect(() => 0, [future])";
			// effect(() => 0, [future]);
			const future = 2;
		}
		const Inline = () => { React.useEffect(() => 0, [last]); const last = 1; };
	`),
	).toEqual(["effect:later", "React.useEffect:last"]);
});

test("checks unignored local production changes and joins cycle edges across workers", async () => {
	const root = mkdtempSync(join(tmpdir(), "source-quality-test-"));
	function file(path: string, text: string) {
		const target = join(root, path);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, text);
	}
	try {
		execFileSync("git", ["init", "-q"], { cwd: root });
		file(".gitignore", "plugins/mail/ignored.ts\n");
		file(
			"plugins/mail/main.ts",
			`
			import "./other.ts";
			import { useMemo as memo } from "react";
			export function Main() { memo(() => late, [late]); const late = 3; }
		`,
		);
		file("plugins/mail/other.ts", 'import "./main.ts";');
		file("plugins/mail/ignored.ts", 'import "./ignored.ts";');
		file("plugins/mail/test/synthetic.ts", 'import "./synthetic.ts";');
		file(
			"plugins/mail/generic.tsx",
			`
			const element = <Box<{ value: number }> value={{ value: 1 }} />;
			export type { Private } from "../book/private.ts";
		`,
		);
		const result = await checkSourceQuality(root);
		expect(result).toEqual({
			files: 3,
			candidates: 1,
			recoveries: 1,
			problems: [
				"Import cycle: plugins/mail/main.ts -> plugins/mail/other.ts -> plugins/mail/main.ts",
				"plugins/mail/generic.tsx: private cross-plugin import: ../book/private.ts",
				"plugins/mail/main.ts: memo dependency late is read before its declaration",
			],
		});
		file("plugins/mail/other.ts", "const invalid = ;");
		await expect(checkSourceQuality(root)).rejects.toThrow("plugins/mail/other.ts: could not scan module imports");
	} finally {
		rmSync(root, { force: true, recursive: true });
	}
});
