// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as ctx, deny } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useRef } from "react";
import { fixturePage } from "../../../shared/test/component.ts";
import { MINDMAP_MAX_LINKS, parseMindmapYaml } from "../contract.ts";
import { MindmapEditorHost, type MindmapEditorIO } from "../mindmap-view.tsx";
import mindmapWeb from "../web.tsx";

const workspace = ids.workspace("context-link-fixture");
const baseYaml = `version: 1
layout: horizontal-tree
root:
  id: root
  text: Map
  children:
    - id: source
      text: Source node
    - id: excluded
      text: Already linked
    - id: folded
      text: Folded branch
      collapsed: true
      children:
        - id: hidden-1
          text: Duplicate name
        - id: hidden-2
          text: Duplicate name
    - id: reverse
      text: Duplicate name
links:
  - from: source
    to: excluded
  - from: reverse
    to: source
`;

function Fixture({ io, onDirty }: { io: MindmapEditorIO; onDirty: (dirty: boolean) => void }) {
	const pane = useRef<HTMLDivElement>(null);
	return (
		<div style={{ display: "flex", width: "100%", height: "580px" }}>
			<div ref={pane} style={{ display: "flex", minWidth: 0, flex: 1 }}>
				<MindmapEditorHost io={io} onUnsavedChange={onDirty} paneRef={pane} />
			</div>
			<button type="button">Other split</button>
		</div>
	);
}

const node = (id: string) => document.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;
const composer = () => document.querySelector<HTMLElement>("[data-mindmap-link-composer]");
function contextMenuOn(card: HTMLElement) {
	const box = card.getBoundingClientRect();
	fireEvent.contextMenu(card, { button: 2, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 });
}

it("opens Link to for the invoked source and protects the draft across cancellation, stale reads and write refusal", async () => {
	const page = await fixturePage(
		{
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
				"files",
			],
			facets: [{ name: "rcarmo.mindmap", facet: mindmapWeb }],
			serve: [
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
					},
				},
			],
			viewport: DESKTOP,
		},
		ctx,
	);
	let content = baseYaml;
	let rev = 1;
	let writable = true;
	let dirty = false;
	let readGate: (() => Promise<void>) | undefined;
	const onDirty = (next: boolean) => {
		dirty = next;
	};
	const saves: string[] = [];
	const revision = () => rev.toString(16).padStart(64, "0");
	const ioFor = (key: string): MindmapEditorIO => ({
		key,
		label: "Synthetic map",
		workspace,
		read: async () => {
			await readGate?.();
			return {
				content,
				writable,
				valid: true,
				diagnostics: [],
				size: content.length,
				mtimeMs: rev,
				revision: revision(),
			};
		},
		save: async (yaml, expected) => {
			assert.equal(expected, revision());
			assert.equal(writable, true);
			saves.push(yaml);
			content = yaml;
			rev += 1;
			return { ok: true, size: content.length, mtimeMs: rev, revision: revision() };
		},
	});
	await page.render(<Fixture io={ioFor("original")} onDirty={onDirty} />);
	await waitFor(() => assert.ok(!!node("source")));
	const source = () => node("source");
	const other = () => page.screen.getByRole("button", { name: "Other split" });
	const picker = () => within(composer()!).getByRole<HTMLSelectElement>("combobox", { name: "Target node" });
	const label = () => within(composer()!).getByRole<HTMLInputElement>("textbox", { name: "Label (optional)" });
	const add = () => within(composer()!).getByRole<HTMLButtonElement>("button", { name: "Add link" });
	const cancel = () => within(composer()!).getByRole("button", { name: "Cancel" });
	const open = async (card: HTMLElement, keyboard = false) => {
		if (keyboard) {
			card.focus();
			fireEvent.keyDown(card, { key: "F10", code: "F10", shiftKey: true });
		} else {
			contextMenuOn(card);
		}
		const edit = await page.screen.findByRole("menuitem", { name: "Edit node" });
		const action = page.screen.getByRole("menuitem", { name: "Link to…" });
		if (keyboard) {
			edit.focus();
			await page.user.keyboard("{ArrowDown}{Enter}");
		} else {
			await page.user.click(action);
		}
		await waitFor(() => assert.equal(document.activeElement === (composer() && picker()), true));
	};
	const primary = () => node("excluded");
	primary().focus();
	await waitFor(() => assert.equal(primary().getAttribute("aria-selected"), "true"));
	const assertEditTargetsPrimary = async (key: "F2" | "Enter") => {
		assert.equal(document.activeElement === primary(), true);
		// Run the key in a new browser task after the popup has released its command scope.
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
		if (key === "F2") fireEvent.keyDown(primary(), { key, code: key });
		else await page.user.keyboard("{Enter}");
		await waitFor(() => assert.equal(document.activeElement?.getAttribute("data-node-editor"), "excluded"));
		await page.user.keyboard("{Escape}");
		await waitFor(() => assert.equal(document.activeElement === primary(), true));
	};
	await open(source());
	assert.equal(primary().getAttribute("aria-selected"), "true");
	assert.equal(source().getAttribute("aria-selected"), "false");
	assert.ok(within(composer()!).getByText("Link from Source node"));
	assert.equal(node("hidden-1"), null);
	assert.equal(add().disabled, true, "a destination must be explicitly chosen");
	// The folded descendants and the reverse edge remain choices. Outgoing edges and self do not.
	assert.deepEqual(
		Array.from(picker().options, (option) => option.value),
		["", "root", "folded", "hidden-1", "hidden-2", "reverse"],
	);
	assert.deepEqual(Array.from(picker().options, (option) => option.text).slice(3), [
		"Duplicate name — Folded branch (hidden-1)",
		"Duplicate name — Folded branch (hidden-2)",
		"Duplicate name — Map (reverse)",
	]);
	fireEvent.change(picker(), { target: { value: "hidden-2" } });
	fireEvent.change(label(), { target: { value: "Discard me" } });
	assert.equal(dirty, true);
	await page.user.click(cancel());
	await waitFor(() => assert.equal(document.activeElement === primary() && composer() === null, true));
	assert.equal(primary().getAttribute("aria-selected"), "true");
	await assertEditTargetsPrimary("F2");
	assert.equal(dirty, false);
	assert.equal(saves.length, 0);

	await open(source());
	fireEvent.change(picker(), { target: { value: "hidden-2" } });
	fireEvent.change(label(), { target: { value: "Hidden target" } });
	await page.behavior.setViewport(PHONE, "dark");
	assert.equal(label().value, "Hidden target");
	await page.user.click(add());
	await waitFor(() => assert.equal(document.activeElement === primary() && composer() === null, true));
	await assertEditTargetsPrimary("Enter");
	await waitFor(() => assert.equal(saves.length, 1));
	const parsed = parseMindmapYaml(content);
	assert.ok(parsed.ok);
	assert.deepEqual(parsed.document.links.at(-1), { from: "source", to: "hidden-2", label: "Hidden target" });
	const undo = page.screen.getByRole("button", { name: "Undo" });
	await page.user.click(undo);
	await waitFor(() => assert.equal(saves.length, 2));
	assert.doesNotMatch(content, /Hidden target/);
	assert.equal((undo as HTMLButtonElement).disabled, true, "the add contributed one Undo step");
	await page.user.click(page.screen.getByRole("button", { name: "Redo" }));
	await waitFor(() => assert.equal(saves.length, 3));
	assert.match(content, /Hidden target/);

	await page.behavior.setViewport(DESKTOP, "light");
	await open(source(), true);
	fireEvent.change(picker(), { target: { value: "hidden-1" } });
	fireEvent.change(label(), { target: { value: "Keep me" } });
	writable = false;
	await page.user.click(add());
	await waitFor(() => assert.ok(composer()?.textContent?.includes("Could not verify write access")));
	assert.equal(label().value, "Keep me");
	assert.equal(saves.length, 3);
	writable = true;
	content = content.replace(/ {8}- id: hidden-1\r?\n {10}text: Duplicate name\r?\n/u, "");
	rev += 1;
	await page.user.click(add());
	await waitFor(() => assert.ok(composer()?.textContent?.includes("The map changed")));
	assert.equal(label().value, "Keep me");
	assert.equal(saves.length, 3);
	await page.user.click(other());
	await waitFor(() => assert.ok(!composer()));
	assert.equal(document.activeElement === other(), true, "outside dismissal leaves the other split focused");
	assert.equal(dirty, true, "a dismissed but unfinished link still protects its tab");
	await open(source());
	assert.equal(picker().value, "hidden-1");
	assert.equal(label().value, "Keep me");
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!composer() && !dirty));
	assert.equal(saves.length, 3);

	await open(source());
	fireEvent.change(picker(), { target: { value: "reverse" } });
	let release: (() => void) | undefined;
	readGate = () =>
		new Promise<void>((done) => {
			release = done;
		});
	await page.user.click(add());
	await waitFor(() => assert.ok(!!release));
	await page.user.click(cancel());
	release?.();
	readGate = undefined;
	await waitFor(() => assert.ok(!composer()));
	assert.equal(saves.length, 3, "a cancelled verification must never add a link");

	// A large collapsed branch can consume the link budget without rendering thousands of cards or SVG arcs.
	const hidden = Array.from({ length: 46 }, (_, i) => `        - id: item-${i}\n          text: Hidden ${i}\n`).join(
		"",
	);
	const edges = Array.from({ length: 46 }, (_, from) =>
		Array.from({ length: 46 }, (_, to) => (to === from ? "" : `  - from: item-${from}\n    to: item-${to}\n`)).filter(
			Boolean,
		),
	)
		.flat()
		.slice(0, MINDMAP_MAX_LINKS);
	content = `version: 1\nlayout: horizontal-tree\nroot:\n  id: root\n  text: Map\n  children:\n    - id: source\n      text: Source node\n    - id: folded\n      text: Folded branch\n      collapsed: true\n      children:\n${hidden}links:\n${edges.join("")}`;
	rev += 1;
	await page.render(<Fixture io={ioFor("link-limit")} key="link-limit" onDirty={onDirty} />);
	await waitFor(() => assert.ok(!!source() && !node("excluded")));
	await open(source());
	fireEvent.change(picker(), { target: { value: "root" } });
	assert.ok(composer()!.textContent?.includes(`already has ${MINDMAP_MAX_LINKS} cross-references`));
	assert.equal(add().disabled, true);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!composer()));
	assert.equal(saves.length, 3);
	assert.equal(page.errors.length, 0);
});
