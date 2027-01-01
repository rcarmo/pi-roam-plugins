import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type FolderPath, idOf, PI_WORKSPACE, ThingsList } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	builtInPlugin,
	owner,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { documentPreferenceKey } from "../../../shared/document-editor/preference.ts";

import { editorClientPackages } from "./fixtures/document-packages.ts";

for (const slugs of [["editor"], ["flint"], ["editor", "flint"], ["flint", "editor"]] as const) {
	test(`loads ${slugs.join(" then ")} and validates document tool targets`, async () => {
		const root = await mkdtemp(join(tmpdir(), "document-tool-test-"));
		try {
			const roots = slugs.map((slug) => join(root, slug));
			const plugins = [];
			for (const [index, slug] of slugs.entries())
				plugins.push(await stagePlugin(roots[index]!, slug, editorClientPackages));
			const server = await testServer({ plugins: [...roots, TEST_MODEL_PROVIDER, TEST_PLACES] }, ctx);
			try {
				const entrance = await fetch(`http://127.0.0.1:${server.port}/`);
				assert.equal(entrance.status, 200);
				await entrance.text();
				assert.deepEqual(server.errors, []);
				const prefs = (await server.host.registry(Preferences, ctx)).value;
				for (const slug of ["editor", "flint"] as const)
					assert.equal(prefs.has(documentPreferenceKey(slug)), (slugs as readonly string[]).includes(slug));
				const as = await owner(server, ctx);
				const admin = await server.client(as, ctx);
				const machine = await admin.root(async (c) => {
					const list = await (
						await c.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" })
					).list.watch(c);
					const id = list.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
					await list.stop();
					assert.ok(id);
					return id;
				}, ctx);
				const h = await testHarness(
					server,
					{
						plugins: [...plugins, TEST_PLACES, builtInPlugin("environments")],
						settings: "agent thing",
						location: { machine, folder: server.home as FolderPath },
					},
					ctx,
				);
				try {
					const other = await testHarness(server, { plugins: [] }, ctx);
					try {
						const make = (workspace: typeof h.workspace) =>
							server.host.root(
								async (c) =>
									makeThing(
										await c.get(Things, {}),
										DocumentKind,
										{
											workspace,
											name: "Fixture document",
											by: { kind: "person", person: as.person },
											input: { markdown: "Fixture text" },
										},
										c,
									),
								ctx,
							);
						const { thing: document } = await make(h.workspace);
						const { thing: denied } = await make(other.workspace);
						for (const slug of slugs) {
							const run = async (code: string) => {
								h.respond([
									() =>
										fauxAssistantMessage(fauxToolCall(CODEMODE_TOOL_NAME, { code }), {
											stopReason: "toolUse",
										}),
									() => fauxAssistantMessage("Done."),
								]);
								assert.equal((await h.ask("Run target check", ctx)).status, "done");
								return h.results().at(-1)?.text ?? "";
							};
							const open = `tools.rcarmo__${slug}__open`;
							const close = `tools.rcarmo__${slug}__close`;
							const encoded = JSON.stringify(document);
							const success = await run(
								`return [await ${open}({ document: ${encoded} }), await ${close}({ document: ${encoded} }), await ${open}({ path: "test.md", line: 2 }), await ${close}({ path: "test.md" })];`,
							);
							assert.match(success, /"opened":\s*true/);
							assert.ok(success.includes(document), success);
							assert.ok(success.includes(`${server.home}/test.md`), success);
							assert.match(success, slug === "editor" ? /"closed":\s*true/ : /"requested":\s*true/);
							const invalid = await run(`return ${open}({ document: ${encoded}, line: 2 });`);
							assert.match(invalid, /cannot be combined/);
							const forbidden = await run(`return ${open}({ document: ${JSON.stringify(denied)} });`);
							assert.match(forbidden, /no .* you can reach|may not read|\bnot given\b|\bnothing given here\b/i);
							assert.doesNotMatch(forbidden, /"opened":\s*true/);
						}
					} finally {
						await other.close(ctx);
					}
					assert.deepEqual(h.errors, []);
				} finally {
					await h.close(ctx);
				}
			} finally {
				await server.close(ctx);
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
}
