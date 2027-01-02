import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, type ViewId } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	targetPath,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { EditorFontSizePreference } from "../contract.ts";
import { editorPaneRoute } from "../contract.web.ts";

const path = "/workspace/example.md";
const machine = ids.thing("editor-fixture", Machine);
const content =
	"---\ntitle: 'Design review'\nrating: +4.50\nupdated: 2026-12-26T14:30:45Z\ntags: [editor, draft]\nlink: https://example.com/note\n---\n\n# Design review\n\n| Section | Owner | Status |\n| --- | --- | --- |\n| Properties | Alex | Ready |\n| Tables | Sam | Draft |\n";
const fixture = `
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { EditorService, EditorFontSizePreference, EditorVimPreference, EditorLineWrapPreference } from "./contract.ts";
export default defineFacet((host, self) => {
	self.contribute(Preferences, [EditorFontSizePreference, EditorVimPreference, EditorLineWrapPreference]);
	const machine = ${JSON.stringify(machine)};
	const note = { path: "/workspace/notes/draft.md", displayPath: "/workspace/notes/draft.md", kind: "file" };
	const next = { path: "/workspace/next.ts", displayPath: "next.ts", kind: "file", marks: [0, 1, 2, 3] };
	const content = ${JSON.stringify(content)};
	host.serve(EditorService, () => ({
		findFiles: async ({ query }) => ({ machine, rootFolder: "/workspace", items: query === "next" ? [next] : query === "/workspace/notes/" ? [note] : [], truncated: false }),
		readFile: async ({ path }) => {
			if (path === "/workspace/notes") throw new Error("Attempted to read a directory");
			return { machine, path, content, size: content.length, mtimeMs: 1000, sha256: "editor_browser_fixture_1000", writable: true };
		},
		resolveMarkdownTarget: async ({ path }) => {
			const resolvedPath = path.startsWith("/") ? path : "/workspace/" + path;
			return { machine, resolvedPath, kind: resolvedPath === "/workspace/notes" ? "directory" : "file" };
		},
		readMarkdownAsset: async () => { throw new Error("Unused in this fixture"); },
		savePart: async () => { throw new Error("Save must refuse pending input"); },
		saveFile: async () => { throw new Error("Save must refuse pending input"); },
	}), { admit: admitOwner });
});
`;

const toggle = '[data-editor-mode="live"]';
const root = "[data-editor-frontmatter-structured]";
const textInput = '[data-editor-frontmatter-input="scalar"]';
const nativeInput = '[data-editor-frontmatter-native="number"]';
const select = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;

it(
	"edits properties and tables in phone and desktop panes and preserves focus across theme changes",
	{ skip: BROWSER_SKIP, timeout: 80_000 },
	async (test) => {
		const dir = await mkdtemp(join(tmpdir(), "editor-properties-browser-"));
		test.after(() => rm(dir, { recursive: true, force: true }));
		const plugin = await stagePlugin(dir, "editor");
		// The staged source uses the checkout's pinned client packages. No install or network access.
		const installed = fileURLToPath(new URL("../../../node_modules", import.meta.url));
		for (const name of ["@codemirror", "@lezer", "@replit", "@marijn", "crelt", "style-mod", "w3c-keyname"]) {
			await cp(join(installed, name), join(dir, "node_modules", name), { recursive: true, dereference: true });
		}
		await writeFile(join(plugin, "server.ts"), fixture);
		const page = await openPage({ plugins: [dir, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, ctx);
		const { server, browser } = page;
		try {
			assert.deepEqual(server.errors, []);
			const pi = await server.host.root(async (call) => (await call.get(Things, {})).pi({}, call), ctx);
			const harness = await testHarness(server, { plugins: [plugin], settings: "agent thing" }, ctx);
			try {
				const admin = await server.client(page.as, ctx);
				const fontSize = (value: number) =>
					admin.root(async (call) => {
						const pref = await call.get(MyPreferences, { key: EditorFontSizePreference.name });
						await pref.set({ version: EditorFontSizePreference.version, value }, call);
					}, ctx);
				const address = targetPath(
					[pi, harness.workspace],
					{ kind: "workspace", workspace: harness.workspace },
					{ kind: "app", app: "pi.coding.app" as ViewId },
					["~side", "rcarmo.editor.pane", ...editorPaneRoute.format({ machine, path })],
				);
				for (const viewport of [DESKTOP, PHONE]) {
					await browser.size(viewport);
					await browser.colorScheme("light");
					await page.open(address);
					assert.deepEqual(server.errors, []);
					await browser.wait(
						`${select(toggle)}?.getBoundingClientRect().width > 0 && !!document.querySelector('[data-editor-status="clean"]')`,
					);
					await browser.evaluate("document.fonts.ready.then(() => true)");
					if (viewport.width === DESKTOP.width) {
						const divider = '[data-pane-divider][data-direction="row"]';
						const box = await browser.box(divider);
						await browser.drag(divider, box.x - 180, box.y + box.height / 2);
					}
					const checkMetrics = async (size = 14) => {
						const metrics = await browser.evaluate(`(() => {
							const font = el => {
								const style = getComputedStyle(el);
								return [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight].join(' ');
							};
							const cursor = font(document.querySelector('[data-editor-cursor]'));
							const cm = document.querySelector('[data-editor-cm]').shadowRoot;
							const body = getComputedStyle(cm.querySelector('.cm-content')).fontSize;
							const marks = [...document.querySelectorAll('[data-editor-frontmatter-icon] svg')];
							const values = [...document.querySelectorAll('[data-editor-frontmatter-label], [data-editor-frontmatter-edit], [data-editor-frontmatter-pill], [data-editor-frontmatter-pending] input:not([type=hidden])')];
							const bar = document.querySelector('[data-editor-bar]');
							const finder = document.querySelector('[data-workspace-finder-input]').form;
							const open = finder.querySelector('button');
							const save = bar.querySelector('[data-editor-save] button');
							return {
								mono: /mono/i.test(cursor),
								matches: ['wrap','vim'].every(k => font(document.querySelector('[data-editor-toggle-'+k+']')) === cursor),
								body,
								sizes: [...new Set(values.map(el => getComputedStyle(el).fontSize))],
								icons: marks.length === 5 && marks.every(el => el.getBoundingClientRect().width === 12 && el.closest('button').offsetWidth >= 24),
								compact: [finder, bar].every(row => row.offsetHeight <= 34 && row.scrollWidth <= row.clientWidth),
								actions: open.offsetHeight === save.offsetHeight && font(open) === font(save),
							};
						})()`);
						assert.deepEqual(metrics, {
							mono: true,
							matches: true,
							body: `${size}px`,
							sizes: [`${size}px`],
							icons: true,
							compact: true,
							actions: true,
						});
					};
					const typePath = async (text: string) => {
						const pathField = select("[data-workspace-finder-input]");
						await browser.evaluate(`${pathField}.focus();${pathField}.select()`);
						await browser.call("Input.insertText", { text });
					};
					const pickFile = async (byKey = false) => {
						await typePath("next");
						const option = '[data-workspace-finder-option="next.ts"]';
						await browser.wait(`!!${select(option)}`);
						assert.equal(
							await browser.evaluate(
								`document.activeElement.getAttribute('aria-activedescendant') === ${select(option)}.id`,
							),
							true,
						);
						if (!byKey) return browser.click(option);
						for (const type of ["keyDown", "keyUp"])
							await browser.call("Input.dispatchKeyEvent", {
								type,
								key: "Enter",
								code: "Enter",
								windowsVirtualKeyCode: 13,
							});
					};
					// A mode change keeps the mounted editor and swaps raw YAML for the property rows.
					assert.deepEqual(
						await browser.evaluate(
							`Array.from(document.querySelectorAll('[data-editor-mode]'),item=>item.dataset.editorMode)`,
						),
						["source", "live"],
					);
					await browser.click('[data-editor-mode="source"]');
					const editor = select("[data-editor-cm]");
					await browser.wait(
						`${editor}?.shadowRoot?.querySelector('.cm-content')?.textContent.includes('rating: +4.50') && !${select(root)}`,
					);
					await browser.click(toggle);
					await browser.wait(
						`${select(toggle)}.getAttribute('aria-pressed') === 'true' && !${editor}.shadowRoot.querySelector('.cm-content').textContent.includes('rating: +4.50')`,
					);
					await browser.wait(`!!${select(root)}`);
					await checkMetrics();
					for (const control of ["wrap", "vim"]) {
						const selector = `[data-editor-toggle-${control}]`;
						const initial = `${select(selector)}.getAttribute('aria-pressed')`;
						const state = await browser.evaluate(initial);
						for (const target of [state === "true" ? "false" : "true", state]) {
							await browser.click(selector);
							await browser.wait(`${initial}==='${target}'`);
							await checkMetrics();
						}
					}
					await browser.click('[data-editor-frontmatter-icon="updated"]');
					const timeInput = select('[data-editor-frontmatter-native="datetime-local"]');
					await browser.wait(
						`${timeInput}?.value === '2026-12-26T14:30' && document.activeElement === ${timeInput}`,
					);
					await browser.escape();
					await browser.wait(
						`!${timeInput} && document.activeElement === ${select('[data-editor-frontmatter-icon="updated"]')}`,
					);
					await browser.click("[data-editor-frontmatter-add]");
					const name = select("[data-editor-frontmatter-add-name]");
					const triggerSelector = '[data-editor-frontmatter-add-form] [role="combobox"]';
					const trigger = select(triggerSelector);
					await browser.wait(`document.activeElement === ${name}`);
					await browser.call("Input.insertText", { text: "aliases" });
					for (const size of [18, 14]) {
						await fontSize(size);
						await browser.wait(
							`getComputedStyle(${editor}.shadowRoot.querySelector('.cm-content')).fontSize === '${size}px' && getComputedStyle(${name}).fontSize === '${size}px'`,
						);
						await checkMetrics(size);
						assert.equal(
							await browser.evaluate(`document.activeElement===${name} && ${name}.value==='aliases'`),
							true,
						);
					}
					assert.equal(
						await browser.evaluate(`(() => {
						const field=${name};
						const row=field.closest('[data-editor-frontmatter-row]');
						const value=row.querySelector('[data-editor-frontmatter-input="add"]');
						const existing=document.querySelector('[data-editor-frontmatter-rename="title"]').closest('[data-editor-frontmatter-row]');
						const box=field.getBoundingClientRect();
						return box.width>52 && box.right<=value.getBoundingClientRect().left &&
							row.scrollWidth <= row.clientWidth && getComputedStyle(row).gridTemplateColumns === getComputedStyle(existing).gridTemplateColumns;
					})()`),
						true,
					);
					await browser.click(triggerSelector);
					await browser.wait(`${trigger}?.getAttribute('aria-expanded') === 'true'`);
					await browser.escape();
					await browser.wait(
						`${trigger}?.getAttribute('aria-expanded') === 'false' && ${name}?.value === 'aliases'`,
					);
					await browser.wait(`document.activeElement === ${trigger}`);
					await browser.escape();
					await browser.wait(`!${name} && document.activeElement === ${select("[data-editor-frontmatter-add]")}`);
					await browser.click('[data-editor-frontmatter-rename="title"]');
					const key = select('[data-editor-frontmatter-input="rename"]');
					await browser.wait(
						`${key} && document.activeElement === ${key} && !!${key}.closest('[data-editor-frontmatter-key]')`,
					);
					await browser.escape();
					await browser.click('[data-editor-frontmatter-edit="title"]');
					const input = select(textInput);
					await browser.wait(`document.activeElement === ${input}`);
					await browser.evaluate(`${input}.select()`);
					await browser.call("Input.insertText", { text: "Unapplied note" });
					await browser.evaluate(`${input}.setSelectionRange(2, 5)`);
					const initialColor = await browser.evaluate(`getComputedStyle(${input}).color`);
					for (const scheme of ["dark", "light"] as const) {
						await browser.colorScheme(scheme);
						await browser.wait(`matchMedia('(prefers-color-scheme: ${scheme})').matches &&
							(getComputedStyle(${input}).color === ${JSON.stringify(initialColor)}) === ${scheme === "light"}`);
						await checkMetrics();
						assert.equal(
							await browser.evaluate(`(() => {
							const input = ${input};
							const root = ${select(root)};
							const row = input.closest('[data-editor-frontmatter-row]');
							const bounds = root.getBoundingClientRect();
							const fits = [...root.querySelectorAll('input, button, a')].filter(el => el.offsetWidth).every(el => {
								const box = el.getBoundingClientRect();
								return box.left >= bounds.left - 1 && box.right <= bounds.right + 1;
							});
							const bar = document.querySelector('[data-editor-bar]');
							return fits && bar.scrollWidth <= bar.clientWidth && row.scrollWidth <= row.clientWidth &&
								document.activeElement === input && input.value === 'Unapplied note' && input.selectionStart === 2 && input.selectionEnd === 5;
						})()`),
							true,
						);
					}
					await browser.escape();
					await browser.wait(
						`!${input} && document.activeElement === ${select('[data-editor-frontmatter-edit="title"]')}`,
					);
					await browser.click('[data-editor-frontmatter-edit="rating"]');
					const native = select(nativeInput);
					await browser.wait(`${native}?.value === '4.50' && document.activeElement === ${native}`);
					await browser.evaluate(`${native}.select()`);
					await browser.call("Input.insertText", { text: "-" });
					await browser.wait(`${native}.validity.badInput && ${native}.value === ''`);
					const nativeBackground = await browser.evaluate(`getComputedStyle(${native}).backgroundColor`);
					await browser.colorScheme("dark");
					await browser.wait(
						`getComputedStyle(${native}).backgroundColor !== ${JSON.stringify(nativeBackground)}`,
					);
					assert.equal(
						await browser.evaluate(`document.activeElement === ${native} && ${native}.validity.badInput`),
						true,
					);
					await browser.click('[data-editor-frontmatter-pending] button[type="submit"]');
					await browser.wait(
						`${select("[data-editor-frontmatter-error]")}?.textContent.includes('complete, valid value') && document.activeElement === ${native}`,
					);
					await browser.escape();
					const shadow = `${editor}.shadowRoot`;
					const ownerCell = `${shadow}.querySelector('[data-table-editor] input[data-row="1"][data-col="1"]')`;
					await browser.wait(`!!${ownerCell}`);
					await browser.evaluate(`${ownerCell}.closest('td').click()`);
					await browser.wait(`${shadow}.activeElement===${ownerCell}`);
					await browser.call("Input.insertText", { text: "Jess|Lee" });
					await browser.wait(`${ownerCell}.value === 'Jess|Lee' && ${shadow}.activeElement===${ownerCell}`);
					await browser.colorScheme("light");
					await browser.wait(
						`matchMedia('(prefers-color-scheme: light)').matches && ${shadow}.activeElement===${ownerCell}`,
					);
					await browser.call("Input.dispatchKeyEvent", {
						type: "keyDown",
						key: "Tab",
						code: "Tab",
						windowsVirtualKeyCode: 9,
					});
					await browser.call("Input.dispatchKeyEvent", {
						type: "keyUp",
						key: "Tab",
						code: "Tab",
						windowsVirtualKeyCode: 9,
					});
					await browser.wait(
						`${shadow}.activeElement?.dataset.col==='2' && ${shadow}.activeElement?.dataset.row==='1'`,
					);
					assert.equal(
						await browser.evaluate(
							`(()=>{const table=${shadow}.querySelector('[data-table-editor]');return table.scrollWidth<=table.clientWidth+1;})()`,
						),
						true,
					);
					await browser.click('[data-editor-mode="source"]');
					await browser.wait(
						`!${shadow}.querySelector('[data-table-editor]') && ${shadow}.querySelector('.cm-content').textContent.includes('Jess\\\\|Lee')`,
					);
					// Browsing a folder does not replace a dirty document or change its address.
					for (const folder of ["/workspace/notes", "notes"]) {
						await typePath(folder);
						if (folder.startsWith("/")) await browser.click("[data-workspace-finder-open] button");
						else await browser.enter();
						const field = select("[data-workspace-finder-input]");
						await browser.wait(
							`${field}.value === '/workspace/notes/' && !!${select('[data-workspace-finder-option="/workspace/notes/draft.md"]')}`,
						);
						assert.equal(
							await browser.evaluate(
								`document.activeElement === ${field} && location.pathname.endsWith('/example.md') && !!${select('[data-editor-status="dirty"]')} && ${shadow}.querySelector('.cm-content').textContent.includes('Jess')`,
							),
							true,
						);
						await browser.escape();
					}
					await pickFile();
					await browser.wait(`document.body.textContent.includes('Save or revert your changes')`);
					assert.equal(await browser.evaluate(`document.querySelectorAll('[data-editor-pane]').length`), 1);
					await browser.click("[data-editor-revert] button");
					await browser.wait(`!!${select('[data-editor-status="clean"]')}`);
					await pickFile(viewport.width === PHONE.width);
					await browser.wait(
						`!!${select('[data-editor-viewer="/workspace/next.ts"] [data-editor-status="clean"]')}`,
					);
					assert.equal(await browser.evaluate(`document.querySelectorAll('[data-editor-pane]').length`), 1);
					assert.equal(await browser.evaluate(`location.pathname.includes('next.ts')`), true);
					await typePath("example.md");
					await browser.click("[data-workspace-finder-open] button");
					await browser.wait(`!!${select(root)}`);
					assert.equal(await browser.evaluate(`document.querySelectorAll('[data-editor-pane]').length`), 1);
					await checkMetrics();
				}
				// A direct address can name a directory too. It must not mount a text buffer.
				await page.open(
					targetPath(
						[pi, harness.workspace],
						{ kind: "workspace", workspace: harness.workspace },
						{ kind: "app", app: "pi.coding.app" as ViewId },
						["~side", "rcarmo.editor.pane", ...editorPaneRoute.format({ machine, path: "/workspace/notes" })],
					),
				);
				const folderPane = "[data-editor-pane]:has([data-editor-empty])";
				await browser.wait(
					`${select(`${folderPane} [data-workspace-finder-input]`)}?.value === '/workspace/notes/'`,
				);
				assert.equal(
					await browser.evaluate(
						`!!${select(folderPane)} && !document.body.textContent.includes('Attempted to read a directory')`,
					),
					true,
				);
				assert.deepEqual(browser.errors, []);
			} finally {
				await harness.close(ctx);
			}
		} finally {
			await page.close(ctx);
		}
	},
);
