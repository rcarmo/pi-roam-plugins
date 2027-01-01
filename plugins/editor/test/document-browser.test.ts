import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type Rung, type ViewId, Workspace } from "@earendil-works/pi-roam/v1";
import { DocumentKind, DocumentView } from "@earendil-works/pi-roam/v1/markdown-documents";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	person,
	TEST_MODEL_PROVIDER,
	targetPath,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { type DocumentProvider, documentPreferenceKey } from "../../../shared/document-editor/preference.ts";
import { encodeThingSpot } from "../../../shared/thing-editor/target.ts";
import { editorClientPackages } from "./fixtures/document-packages.ts";

const seed =
	"---\ntitle: Workshop\n---\n\n# Agenda\n\n| Part | Owner |\n| --- | --- |\n| Review | Alex |\n\nShared paragraph.";
const pick = "[data-document-view-preference]";
const query = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const editorSelector = (slug: string) => `[data-collab-document] [data-${slug}-cm]`;
const editorText = (slug: string) => `${query(editorSelector(slug))}?.shadowRoot?.querySelector('.cm-content')`;
const builtIn = "[data-markdown-documents-view]";

for (const slugs of [["editor"], ["flint"], ["editor", "flint"], ["flint", "editor"]] as const) {
	test(
		`loads ${slugs.join(" then ")} in Chromium with one native document-view owner`,
		{ skip: BROWSER_SKIP, timeout: 160_000 },
		async () => {
			const root = await mkdtemp(join(tmpdir(), "document-page-test-"));
			try {
				const roots = slugs.map((slug) => join(root, slug));
				const plugins = [];
				for (const [index, slug] of slugs.entries())
					plugins.push(await stagePlugin(roots[index]!, slug, editorClientPackages));
				const page = await openPage(
					{
						plugins: [...roots, TEST_MODEL_PROVIDER],
						as: (server, c) => person(server, { name: "Document editor fixture" }, c),
						viewport: DESKTOP,
					},
					ctx,
				);
				try {
					const { server, browser, as } = page;
					const harness = await testHarness(server, { plugins, settings: "agent thing" }, ctx);
					try {
						const { workspace } = harness;
						const admin = await owner(server, ctx);
						const ownerClient = await server.client(admin, ctx);
						const client = await server.client(as, ctx);
						const party = { kind: "person", person: as.person } as const;
						const { pi, thing } = await server.host.root(async (c) => {
							const things = await c.get(Things, {});
							const pi = await things.pi({}, c);
							const by = { kind: "person", person: admin.person } as const;
							const { thing } = await makeThing(
								things,
								DocumentKind,
								{ workspace, name: "Workshop agenda", input: { markdown: seed }, by },
								c,
							);
							return { pi, thing };
						}, ctx);
						const setRole = (role: Rung, document = false) =>
							ownerClient.root(
								async (c) =>
									(await c.get(Workspace, { workspace })).setRole!(
										{ party, role, ...(document ? { thing } : {}) },
										c,
									),
								ctx,
							);
						await setRole("editor");
						const path = targetPath(
							[pi, workspace],
							{ kind: "thing", workspace, thing },
							{ kind: "view", view: DocumentView },
						);
						const read = () =>
							ownerClient.root(
								async (c) =>
									(await (await c.get(DocumentKind.contract, { workspace, thing })).readText!({}, c)).markdown,
								ctx,
							);
						const remote = (old: string, value: string) =>
							ownerClient.root(
								async (c) =>
									(await c.get(DocumentKind.contract, { workspace, thing })).edit!(
										{ edits: [{ old, new: value }] },
										c,
									),
								ctx,
							);
						const current = (slug: DocumentProvider) =>
							client.root(async (c) => {
								const pref = await (
									await c.get(MyPreferences, { key: documentPreferenceKey(slug) })
								).current.watch(c);
								try {
									return pref.value;
								} finally {
									await pref.stop();
								}
							}, ctx);
						const two = slugs.length === 2;
						const initial = (slugs as readonly string[]).includes("editor") ? "editor" : "builtin";
						const view = (slug: string) => (slug === "builtin" ? builtIn : editorSelector(slug));
						const visible = (selector: string) =>
							browser.wait(`${query(selector)}?.getBoundingClientRect().width > 0`);
						const assertView = (slug: string) => visible(view(slug));
						const selectPreference = async (choice: string) => {
							const trigger = `${pick} button`;
							await visible(trigger);
							await browser.click(trigger);
							await browser.wait(
								`Array.from(document.querySelectorAll('[role="option"], [role="menuitemradio"]')).some(e => e.textContent.trim() === ${JSON.stringify(choice)})`,
							);
							await browser.evaluate(
								`Array.from(document.querySelectorAll('[role="option"], [role="menuitemradio"]')).find(e => e.textContent.trim() === ${JSON.stringify(choice)}).click()`,
							);
						};
						await page.open(`${path}&modal=pi.chrome.me/${slugs[0]}`);
						await assertView(initial);
						const original = slugs[0];
						for (const [label, expected] of [
							["Built-in", "builtin"],
							[original === "editor" ? "Editor" : "Flint", original],
							...(two ? [[original === "editor" ? "Flint" : "Editor", slugs[1]]] : []),
							["Automatic", initial],
						] as const) {
							await selectPreference(label);
							await assertView(expected);
						}
						const preferences = await Promise.all(slugs.map(current));
						for (const pref of preferences) assert.deepEqual(pref, preferences[0]);
						await browser.escape();
						// Exercise the web wrapper from both page and session routes in one load order. Other orders
						// cover real independently bundled provider election and all preference choices above.
						if (slugs[0] === "editor" && two) {
							const side = (slug: string) =>
								targetPath(
									[pi, workspace],
									{ kind: "workspace", workspace },
									{ kind: "app", app: "pi.coding.app" as ViewId },
									["~side", `rcarmo.${slug}.pane`, encodeThingSpot({ kind: "thing", thing })],
								);
							const modeButton = (mode: string) => `[data-document-mode="${mode}"]`;
							const paneScope = (slug: string) => `[data-${slug}-pane="ready"]`;
							const clickMode = async (slug: string, mode: string) =>
								browser.click(`${paneScope(slug)} ${modeButton(mode)}`);
							const key = async (key: string, code: string, windowsVirtualKeyCode: number, modifiers = 0) => {
								for (const type of ["keyDown", "keyUp"])
									await browser.call("Input.dispatchKeyEvent", {
										type,
										key,
										code,
										windowsVirtualKeyCode,
										modifiers,
									});
							};
							const insertAtEnd = async (slug: string, text: string) => {
								await assertView(slug);
								await browser.evaluate(`${editorText(slug)}.focus()`);
								await key("End", "End", 35, 2);
								await browser.call("Input.insertText", { text });
							};
							for (const [index, slug] of slugs.entries()) {
								await browser.size(index === 0 ? DESKTOP : PHONE);
								await browser.colorScheme(index === 0 ? "light" : "dark");
								await page.open(side(slug));
								await assertView(slug);
								assert.equal(
									await browser.evaluate(`document.body.innerText.includes('Workshop agenda')`),
									true,
								);
								await clickMode(slug, "source");
								await insertAtEnd(slug, `\n${slug} local edit`);
								await remote(
									index === 0 ? "Shared paragraph." : "Shared paragraph. Remote editor.",
									index === 0 ? "Shared paragraph. Remote editor." : "Shared paragraph. Remote flint.",
								);
								await browser.wait(`${editorText(slug)}?.textContent.includes('Remote ${slug}.')`);
								assert.match(await read(), new RegExp(`${slug} local edit`));
								await clickMode(slug, "live");
								const icon = `${paneScope(slug)} [data-editor-frontmatter-icon="title"]`;
								await visible(icon);
								await browser.click(icon);
								const field = `${paneScope(slug)} [data-editor-frontmatter-input="scalar"]`;
								await browser.wait(`document.activeElement === ${query(field)}`);
								await browser.evaluate(`${query(field)}.select()`);
								await browser.call("Input.insertText", { text: `${slug} notes` });
								await browser.colorScheme(index === 0 ? "dark" : "light");
								assert.equal(
									await browser.evaluate(
										`${query(field)}.value === ${JSON.stringify(`${slug} notes`)} && document.activeElement === ${query(field)}`,
									),
									true,
								);
								await browser.click(
									`${paneScope(slug)} [data-editor-frontmatter-pending] button[type="submit"]`,
								);
								await browser.wait(`${query(field)} === null`);
								await clickMode(slug, "source");
								assert.match(await read(), new RegExp(`title: ${slug} notes`));
								if (slug === "flint") {
									await clickMode(slug, "reading");
									await visible("[data-flint-doc-reading]");
									await clickMode(slug, "source");
								}
								await browser.evaluate(`${editorText(slug)}.focus()`);
								await key("End", "End", 35, 2);
								await key("Home", "Home", 36, 8);
								const label = (text: string) =>
									`Array.from(document.querySelectorAll(${JSON.stringify(`${paneScope(slug)} button`)})).find(e => e.textContent.trim() === ${JSON.stringify(text)})`;
								await browser.wait(`${label("Comment on selection")}?.disabled === false`);
								await browser.evaluate(`${label("Comment on selection")}.click()`);
								await browser.wait(
									`document.activeElement?.getAttribute('aria-label') === 'Comment for the document’s agent'`,
								);
								harness.respond([() => fauxAssistantMessage("Received document comment.")]);
								await browser.call("Input.insertText", { text: `Review the ${slug} line.` });
								await browser.evaluate(`${label("Send comment")}.click()`);
								await browser.wait(`document.body.innerText.includes('Comment sent.')`);
								await setRole("viewer", true);
								await browser.wait(`${editorText(slug)}?.getAttribute('contenteditable') === 'false'`);
								await setRole("editor", true);
								await browser.wait(`${editorText(slug)}?.getAttribute('contenteditable') === 'true'`);
							}
							await browser.size(DESKTOP);
							await page.open(`${side("editor")}&modal=pi.chrome.me/editor`);
							await assertView("editor");
							await browser.evaluate(`void (window.documentPaneWitness = ${query(editorSelector("editor"))})`);
							for (const label of ["Flint", "Built-in", "Editor"]) {
								await selectPreference(label);
								assert.equal(
									await browser.evaluate(`${query(editorSelector("editor"))} === window.documentPaneWitness`),
									true,
								);
							}
							// The same collaboration bridge is active outside the side pane, under both
							// the page host and the session’s native hosted view.
							await page.open(path);
							await assertView("editor");
							await browser.click(modeButton("source"));
							await insertAtEnd("editor", "\nEditor page edit");
							const waitForCommit = async (value: string) => {
								for (let attempt = 0; attempt < 30; attempt++) {
									if ((await read()).includes(value)) return;
									await new Promise((resolve) => setTimeout(resolve, 50));
								}
								assert.fail(`Document edit did not commit: ${value}`);
							};
							await waitForCommit("Editor page edit");
							const chooseFlint = () =>
								client.root(async (c) => {
									const old = await current("editor");
									const generation = (old.value as { generation: number }).generation + 1;
									const ref = await c.get(MyPreferences, { key: documentPreferenceKey("flint") });
									await ref.set({ version: 1, value: { choice: "flint", generation } }, c);
								}, ctx);
							await chooseFlint();
							const hosted = targetPath(
								[pi, workspace],
								{ kind: "thing", workspace, thing },
								{ kind: "app", app: "pi.coding.app" as ViewId },
							);
							await page.open(hosted);
							await assertView("flint");
							await browser.click(modeButton("source"));
							await insertAtEnd("flint", "\nFlint hosted edit");
							await remote("Agenda", "Updated agenda");
							await browser.wait(`${editorText("flint")}?.textContent.includes('Updated agenda')`);
							await waitForCommit("Flint hosted edit");
							assert.match(await read(), /Editor page edit[\s\S]*Flint hosted edit/);
						}
						assert.deepEqual(browser.errors, []);
						assert.deepEqual(server.errors, []);
						assert.deepEqual(server.pageErrors, []);
					} finally {
						await harness.close(ctx);
					}
				} finally {
					await page.close(ctx);
				}
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	);
}
