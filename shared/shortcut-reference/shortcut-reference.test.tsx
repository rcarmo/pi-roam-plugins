import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { Popover, usePopup } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { useRef } from "react";
import { commandDefaultLabels, commandShortcutRow, ShortcutReference } from "./shortcut-reference.tsx";

it("lays out translated shortcut rows, long bindings and missing values in the owning pane", async () => {
	const editCmd = {
		id: "acme.board.edit",
		keys: ["e", "f2", { key: "mod+enter", platform: "mac" as const }],
	};
	const macDefaults = commandDefaultLabels([editCmd], true);
	const otherDefaults = commandDefaultLabels([editCmd], false);
	assert.deepEqual(
		commandShortcutRow({
			id: "edit",
			command: editCmd,
			action: "Edit card",
			currentKey: "E",
			defaults: otherDefaults,
		}),
		{ id: "edit", action: "Edit card", shortcut: "E", defaults: ["F2"] },
	);
	assert.deepEqual(
		commandShortcutRow({
			id: "edit",
			command: editCmd,
			action: "Edit card",
			currentKey: "",
			defaults: macDefaults,
		}),
		{ id: "edit", action: "Edit card", shortcut: null, defaults: ["E", "F2", "⌘↩"] },
	);

	const page = await componentPage({ builtIns: [], viewport: { width: 390, height: 660, phone: true } });
	function Fixture({ remapped = false }: { readonly remapped?: boolean }) {
		const pane = useRef<HTMLDivElement>(null);
		const popup = usePopup();
		return (
			<div ref={pane} data-test-pane="" style={{ width: 252, height: 290, margin: "36px auto" }}>
				<button type="button" onClick={() => popup.onOpenChange(true)}>
					Open test reference
				</button>
				<Popover.Root modal="trap-focus" popup={popup}>
					<ShortcutReference
						pane={pane}
						dataAttribute="data-test-shortcuts"
						labels={{
							title: "Raccourcis",
							close: "Fermer",
							action: "Action",
							shortcut: "Touche",
							unassigned: "Non attribué",
							defaults: "Autres valeurs par défaut :",
						}}
						groups={[
							{
								id: "move",
								title: "Navigation",
								rows: [
									{
										id: "fit",
										action: "Ajuster très précisément la sélection",
										shortcut: remapped ? "G B" : "Ctrl+Shift+Backspace Ctrl+Shift+ArrowUp",
										defaults: ["F2", "B"],
									},
									{ id: "pan", action: "Pointer", shortcut: "Ctrl + glisser", gesture: true },
								],
							},
							{
								id: "edit",
								title: "Modification",
								rows: [{ id: "rename", action: "Renommer", shortcut: null }],
							},
						]}
						notes={["Voir les préférences."]}
					/>
				</Popover.Root>
			</div>
		);
	}
	page.render(<Fixture />);
	await page.user.click(await page.screen.findByRole("button", { name: "Open test reference" }));
	const dialog = await page.screen.findByRole("dialog", { name: "Raccourcis" });
	assert.equal(dialog.hasAttribute("data-shortcut-reference"), true);
	assert.equal(dialog.hasAttribute("data-test-shortcuts"), true);
	const region = page.screen.getByRole("region", { name: "Raccourcis" });
	const table = page.screen.getByRole("table");
	await waitFor(() => assert.ok(document.activeElement === region));
	assert.deepEqual(
		[...table.querySelectorAll('th[scope="col"]')].map((e) => e.textContent),
		["Action", "Touche"],
	);
	assert.deepEqual(
		[...table.querySelectorAll('th[scope="rowgroup"]')].map((e) => e.textContent),
		["Navigation", "Modification"],
	);
	assert.equal(table.querySelectorAll("[data-shortcut-current] kbd, kbd[data-shortcut-current]").length, 1);
	assert.equal(table.querySelector("[data-shortcut-defaults]")?.textContent, "Autres valeurs par défaut : F2, B");
	assert.equal(table.querySelector('[data-shortcut-row="rename"] td')?.textContent, "Non attribué");
	await waitFor(() => {
		const pane = document.querySelector("[data-test-pane]")!.getBoundingClientRect();
		const rect = dialog.getBoundingClientRect();
		assert.ok(rect.left > pane.left && rect.right < pane.right && rect.top > pane.top && rect.bottom < pane.bottom);
		assert.ok(region.scrollWidth <= region.clientWidth);
		const starts = [...table.querySelectorAll("td")].map((cell) => cell.getBoundingClientRect().left);
		assert.ok(starts.every((left) => left === starts[0]));
	});
	page.render(<Fixture remapped />);
	await waitFor(() => assert.equal(table.querySelector("kbd")?.textContent, "G B"));
	assert.ok(document.activeElement === region);
	await page.user.click(page.screen.getByRole("button", { name: "Fermer" }));
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog", { name: "Raccourcis" })));
});
