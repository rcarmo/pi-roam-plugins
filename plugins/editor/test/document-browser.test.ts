import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type Rung, type ViewId, Workspace } from "@earendil-works/pi-roam/v1";
import { type DocumentId, DocumentKind, DocumentView } from "@earendil-works/pi-roam/v1/markdown-documents";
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
import {
	type DocumentProvider,
	type DocumentViewChoice,
	documentPreferenceKey,
} from "../../../shared/document-editor/preference.ts";
import { paneAgentScript } from "../../../shared/test/pane-agent-script.node.ts";
import { encodeThingSpot } from "../../../shared/thing-editor/target.ts";
import { editorClientPackages } from "./fixtures/document-packages.ts";

const seed =
	"---\ntitle: Workshop\n---\n\n# Agenda\n\n| Part | Owner |\n| --- | --- |\n| Review | Alex |\n\nShared paragraph.";
const pick = "[data-document-view-preference]";
const query = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const editorSelector = (slug: string) => `[data-collab-document] [data-${slug}-cm]:not([hidden] *)`;
const visibleElement = (selector: string) =>
	`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(e => e.getBoundingClientRect().width > 0)`;
const activeEditor = (slug: string) => visibleElement(editorSelector(slug));
const editorText = (slug: string) => `${activeEditor(slug)}?.shadowRoot?.querySelector('.cm-content')`;
const builtIn = "[data-markdown-documents-view]:not([hidden] *)";

for (const slugs of [["editor"], ["flint"], ["editor", "flint"], ["flint", "editor"]] as const) {
	test(
		`loads ${slugs.join(" then ")} in Chromium with one native document-view owner`,
		{ skip: BROWSER_SKIP, timeout: 220_000 },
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
						const { pi, thing, another } = await server.host.root(async (c) => {
							const things = await c.get(Things, {});
							const pi = await things.pi({}, c);
							const by = { kind: "person", person: admin.person } as const;
							const { thing } = await makeThing(
								things,
								DocumentKind,
								{ workspace, name: "Workshop agenda", input: { markdown: seed }, by },
								c,
							);
							const { thing: another } = await makeThing(
								things,
								DocumentKind,
								{ workspace, name: "Another agenda", input: { markdown: "# Other" }, by },
								c,
							);
							return { pi, thing, another };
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
						const visible = (selector: string) => browser.wait(`Boolean(${visibleElement(selector)})`);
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
							await browser.wait(`${query(trigger)}?.textContent?.trim() === ${JSON.stringify(choice)}`);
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
							const modeButton = (mode: string) => `[data-document-mode="${mode}"]:not([hidden] *)`;
							const tab = (slug: string, id: DocumentId) =>
								`[data-pane-tab=${JSON.stringify(`side:rcarmo.${slug}.pane/${encodeURIComponent(encodeThingSpot({ kind: "thing", thing: id }))}`)}]`;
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
								await browser.size(index === 0 ? DESKTOP : { ...PHONE, width: 390 });
								await browser.colorScheme(index === 0 ? "light" : "dark");
								await page.open(side(slug));
								await assertView(slug);
								assert.equal(
									await browser.evaluate(`document.body.innerText.includes('Workshop agenda')`),
									true,
								);
								const pane = paneScope(slug);
								const chrome = `${pane} [data-document-toolbar]`;
								const source = `${chrome} ${modeButton("source")}`;
								await browser.evaluate(`${query(source)}.focus()`);
								for (const scheme of ["dark", "light"] as const) {
									await browser.colorScheme(scheme);
									await browser.wait(`matchMedia('(prefers-color-scheme: ${scheme})').matches`);
									assert.equal(
										await browser.evaluate(`!${query(`${pane} [data-workspace-finder-input]`)}`),
										true,
									);
									assert.equal(await browser.evaluate(`document.activeElement === ${query(source)}`), true);
									assert.equal(
										await browser.evaluate(
											`(() => { const el = ${query(chrome)}; return el.scrollWidth <= el.clientWidth + 1; })()`,
										),
										true,
									);
								}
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
								await browser.size(DESKTOP);
								await browser.click(`${paneScope(slug)} button[aria-label="Choose a document"]`);
								const other = `Array.from(document.querySelectorAll('[role=option]')).find(e=>e.textContent?.trim()==='Another agenda')`;
								await browser.wait(`Boolean(${other})`);
								await browser.evaluate(`${other}.click()`);
								await browser.wait(
									`${query(tab(slug, another))} !== null && ${query(tab(slug, thing))} === null`,
								);
							}
							await browser.wait(
								`document.body.innerText.split('\\n').filter(line => line === 'ok').length === ${slugs.length}`,
							);
							const agent = await paneAgentScript(
								server,
								workspace,
								slugs.map(
									(slug) =>
										`return await tools.rcarmo__${slug}__open({ document: ${JSON.stringify(thing)} });`,
								),
								ctx,
								slugs.length,
							);
							for (const [index, slug] of slugs.entries()) {
								await agent(index);
								await visible(tab(slug, thing));
								await browser.click(tab(slug, thing));
								await visible(`${paneScope(slug)} [data-collab-document="${thing}"]`);
							}
							await browser.size(DESKTOP);
							await page.open(`${side("editor")}&modal=pi.chrome.me/editor`);
							await assertView("editor");
							await browser.evaluate(`void (window.documentPaneWitness = ${activeEditor("editor")})`);
							for (const label of ["Flint", "Built-in", "Editor"]) {
								await selectPreference(label);
								assert.equal(
									await browser.evaluate(`${activeEditor("editor")} === window.documentPaneWitness`),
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
							const choose = async (choice: DocumentViewChoice) => {
								const old = await Promise.all([current("editor"), current("flint")]);
								const generation =
									Math.max(...old.map((pref) => (pref.value as { generation: number }).generation)) + 1;
								await client.root(async (c) => {
									const ref = await c.get(MyPreferences, { key: documentPreferenceKey("editor") });
									await ref.set({ version: 1, value: { choice, generation } }, c);
								}, ctx);
								await browser.wait(`${query(`[data-document-provider-requested="${choice}"]`)} !== null`);
							};
							await choose("flint");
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
							await remote(
								"Flint hosted edit",
								`Flint hosted edit${Array.from({ length: 60 }, (_, i) => `\n\nLine ${i + 1}`).join("")}`,
							);
							for (const address of [path, hosted]) {
								await page.open(address);
								await choose("editor");
								await assertView("editor");
								await browser.click(`[data-document-provider="editor"] ${modeButton("live")}`);
								const editorLayer = '[data-document-provider="editor"]';
								const field = `${editorLayer} [data-editor-frontmatter-input="scalar"]`;
								const icon = `${editorLayer} [data-editor-frontmatter-icon="title"]`;
								await visible(icon);
								await browser.click(icon);
								await browser.wait(`document.activeElement === ${query(field)}`);
								await browser.evaluate(`${query(field)}.select()`);
								await browser.call("Input.insertText", { text: "Private property" });
								const scroller = `${activeEditor("editor")}.shadowRoot.querySelector('.cm-scroller')`;
								await browser.evaluate(
									`void (window.nativeEditorWitness = ${activeEditor("editor")}); ${scroller}.scrollTop = 100`,
								);
								await browser.wait(`${scroller}.scrollTop >= 100`);
								await choose("flint");
								assert.equal(
									await browser.evaluate(
										`document.activeElement === ${query(field)} && ${query(field)}.value === 'Private property'`,
									),
									true,
								);
								const button = (scope: string, label: string) =>
									`Array.from(document.querySelectorAll(${JSON.stringify(`${scope} button`)})).find(e=>e.textContent?.trim()===${JSON.stringify(label)})`;
								await browser.click(`${editorLayer} [data-editor-frontmatter-cancel]`);
								await assertView("flint");
								const flintLayer = '[data-document-provider="flint"]';
								await browser.click(`${flintLayer} ${modeButton("source")}`);
								await browser.evaluate(`${editorText("flint")}.focus()`);
								await key("End", "End", 35, 2);
								await key("Home", "Home", 36, 8);
								const comment = button(flintLayer, "Comment on selection");
								await browser.wait(`${comment}?.disabled === false`);
								await browser.evaluate(`${comment}.click()`);
								const commentField = `${flintLayer} textarea[aria-label="Comment for the document’s agent"]`;
								await browser.wait(`document.activeElement === ${query(commentField)}`);
								await browser.call("Input.insertText", { text: "Private Flint comment" });
								await choose("builtin");
								assert.equal(
									await browser.evaluate(
										`document.activeElement === ${query(commentField)} && ${query(commentField)}.value === 'Private Flint comment'`,
									),
									true,
								);
								await browser.evaluate(`${button(flintLayer, "Cancel")}.click()`);
								await assertView("builtin");
								await browser.evaluate(
									`(() => { const heading = ${query(`${builtIn} h1`)}; const range = document.createRange(); range.selectNodeContents(heading.firstChild); const s = getSelection(); s.removeAllRanges(); s.addRange(range); })()`,
								);
								await visible("[data-markdown-documents-comment]");
								await browser.click("[data-markdown-documents-comment]");
								const builtinField = "[data-markdown-documents-comment-text]";
								await visible(builtinField);
								await browser.click(builtinField);
								await browser.call("Input.insertText", { text: "Private built-in comment" });
								await choose("editor");
								assert.equal(
									await browser.evaluate(
										`document.activeElement === ${query(builtinField)} && ${query(builtinField)}.value === 'Private built-in comment'`,
									),
									true,
								);
								await browser.evaluate(`${button("[data-markdown-documents-comment-form]", "Cancel")}.click()`);
								await assertView("editor");
								assert.equal(
									await browser.evaluate(
										`${activeEditor("editor")} === window.nativeEditorWitness && ${scroller}.scrollTop >= 100`,
									),
									true,
								);
							}
							assert.doesNotMatch(
								await read(),
								/Private property|Private Flint comment|Private built-in comment/,
							);
							const title = "title: flint notes\n";
							for (const [address, slug, change] of [
								[path, "editor", "rename"],
								[hosted, "flint", "delete"],
								[hosted, "editor", "withdraw"],
							] as const) {
								await page.open(address);
								await choose(slug);
								await assertView(slug);
								const layer = `[data-document-provider="${slug}"]:not([hidden])`;
								await browser.click(`${layer} ${modeButton("live")}`);
								await browser.click(`${layer} [data-editor-frontmatter-icon="title"]`);
								const input = `${layer} [data-editor-frontmatter-input="scalar"]`;
								await browser.wait(`document.activeElement === ${query(input)}`);
								await browser.evaluate(`${query(input)}.select()`);
								await browser.call("Input.insertText", { text: `${change} private draft` });
								await choose("builtin");
								const before = await read();
								const replacement = change === "rename" ? "heading: flint notes\n" : "";
								if (change === "withdraw") await setRole("viewer", true);
								else await remote(title, replacement);
								const recovery = `${layer} [data-document-property-recovery]`;
								await visible(recovery);
								const draft = `${query(recovery)}.querySelectorAll('input')[1]`;
								assert.equal(
									await browser.evaluate(
										`(${draft}.value === ${JSON.stringify(`${change} private draft`)}) && ${draft}.readOnly && ${query(`${recovery} button[disabled]`)}?.textContent.trim() === 'Apply'`,
									),
									true,
								);
								await browser.evaluate(`${draft}.focus()`);
								if (change === "delete") {
									await browser.size(PHONE);
									await browser.colorScheme("dark");
									await visible(recovery);
									assert.equal(await browser.evaluate(`document.activeElement === ${draft}`), true);
								}
								await key("Enter", "Enter", 13);
								await visible(recovery);
								const expected = change === "withdraw" ? before : before.replace(title, replacement);
								assert.equal(await read(), expected);
								await browser.click(`${recovery} button:not([disabled])`);
								await assertView("builtin");
								assert.equal(await read(), expected);
								if (change === "withdraw") await setRole("editor", true);
								else if (change === "rename") await remote(replacement, title);
								else {
									await remote("---\n---\n", `---\n${title}---\n`);
									await browser.size(DESKTOP);
									await browser.colorScheme("light");
								}
							}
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
