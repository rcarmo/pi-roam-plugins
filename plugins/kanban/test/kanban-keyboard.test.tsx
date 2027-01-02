// roam-test: server plugins/kanban/test/screenshot.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as ctx, deny, forbidden, pathSegments } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute } from "@earendil-works/pi-roam/v1/web";
import { type SessionSide, SessionSideProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { fixturePage, type StandIn, standIn } from "../../../shared/test/component.ts";
import { machineDirectoryStandIn } from "../../../shared/test/machines.ts";
import { writePreference } from "../../../shared/test/preferences.node.ts";
import { encodeThingSpot } from "../../../shared/thing-editor/target.ts";
import {
	KanbanBoardFeed,
	type KanbanBoardId,
	KanbanBoardKind,
	type KanbanBoardSnapshot,
	KanbanService,
	parseKanbanMarkdown,
	type SaveBoardResult,
} from "../contract.ts";
import { kanbanPaneRoute } from "../contract.web.ts";
import { navigationCommands } from "../navigation-keys.ts";
import kanbanWeb, { KanbanSidePane } from "../web.tsx";
import { changeScheme, setBrowserViewport } from "./screenshot.node.ts";

const pi = ids.workspace("pi");
const session = ids.session("kanban-kbd-session");
const machine = ids.thing("kbd-host", Machine);
const boardThing = ids.thing("kbd-board-thing", KanbanBoardKind) as KanbanBoardId;

const BUILT_INS = [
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
] as const;

const PI_KEYS: StandIn = {
	serve: (host) => {
		host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out")),
		});
	},
};

const OFFLINE_FEED: StandIn = {
	serve: (host) => {
		host.serve(
			KanbanBoardFeed,
			() => ({
				sync: async () => {
					throw forbidden("No live feed in this fixture.");
				},
				leave: async () => null,
			}),
			{ admit: () => constant(deny("No live feed in this fixture.")) },
		);
	},
};

const BOARD_PATH = "/workspace/boards/sprint.kanban.md";
const LINKED_PATH = "/workspace/boards/ops-roadmap.kanban.md";

const BOARD_MD = `## Backlog

- [ ] Alpha [[ops-roadmap|Ops roadmap]]
- [ ] Beta

## Empty Lane

## Done

- [x] Shipped

---

## Archive

- [x] Old one
- [x] Old two
`;

function makeSnapshot(content: string, isWritable = true, revision = "1".repeat(64)): KanbanBoardSnapshot {
	const parsed = parseKanbanMarkdown(content);
	return {
		machine,
		path: BOARD_PATH,
		content,
		size: content.length,
		mtimeMs: 1_700_000_000_000,
		revision,
		writable: isWritable,
		formatEditable: parsed.editable,
	};
}

function HostedBoard({
	piece,
	side,
	paneAttr = "primary",
}: {
	readonly piece: readonly string[];
	readonly side?: SessionSide;
	readonly paneAttr?: string;
}) {
	const route = useHostedRoute(kanbanPaneRoute, piece, () => {});
	const content = <KanbanSidePane conversation={ROOT_CONVERSATION} route={route} session={session} />;
	return (
		<div
			data-coding-session={session}
			data-test-host={paneAttr}
			style={{
				width: "100%",
				height: "640px",
				display: "flex",
				flexDirection: "column",
				backgroundColor: "var(--semantic-color-background-canvas)",
			}}
		>
			{side ? <SessionSideProvider value={side}>{content}</SessionSideProvider> : content}
		</div>
	);
}

it("supports spatial navigation, remapped Pi commands and chords, ? shortcut reference, focus return, forms and drag/Escape guards", async () => {
	let diskMarkdown = BOARD_MD;
	const revisionFor = (write: number) => write.toString(16).padStart(64, "0");
	let diskRevision = revisionFor(0);
	const savedWrites: { content: string; expectedRevision: string }[] = [];
	const openedLinks: unknown[] = [];

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Keyboard Session" }],
			},
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.kanban", facet: kanbanWeb }],
			viewport: { width: 1040, height: 680, phone: false },
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_FEED,
				{
					serve: (host) => {
						host.serve(
							KanbanService,
							() => ({
								findFiles: async () => ({
									machine,
									rootFolder: "/workspace",
									items: [],
									truncated: false,
								}),
								resolveTarget: async ({ target }) => {
									if (target === "ops-roadmap" || target === LINKED_PATH) {
										return { kind: "board" as const, machine, resolvedPath: LINKED_PATH };
									}
									return { kind: "board" as const, machine, resolvedPath: BOARD_PATH };
								},
								openBoard: async () => makeSnapshot(diskMarkdown, true, diskRevision),
								saveBoard: async ({ content, expectedRevision }): Promise<SaveBoardResult> => {
									if (expectedRevision !== diskRevision) {
										return {
											ok: false,
											reason: "conflict",
											error: "Changed on disk.",
											remoteRevision: diskRevision,
											remoteMtimeMs: 1_700_000_005_000,
											remoteContent: diskMarkdown,
										};
									}
									diskMarkdown = content;
									savedWrites.push({ content, expectedRevision });
									diskRevision = revisionFor(savedWrites.length);
									return {
										ok: true,
										path: BOARD_PATH,
										size: content.length,
										mtimeMs: 1_700_000_010_000,
										revision: diskRevision,
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
		},
		ctx,
	);

	await setBrowserViewport(1040, 680, "light");
	const piece = [machine, ...pathSegments(BOARD_PATH)];
	const side: SessionSide = {
		open: (_token: unknown, value: unknown) => {
			openedLinks.push(value);
		},
	} as unknown as SessionSide;
	await page.render(<HostedBoard piece={piece} side={side} />);
	await waitFor(() => {
		assert.equal(document.querySelectorAll("[data-kanban-lane]").length, 3);
	});

	// 1. Toolbar -> Lane headers -> Cards -> Empty lane -> Add card -> Archive spatial arrow navigation
	const boardModeBtn = document.querySelector<HTMLElement>('[data-kanban-mode="board"]')!;
	boardModeBtn.focus();
	await page.user.keyboard("{ArrowDown}");
	await waitFor(
		() => {
			assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Backlog, 2 cards");
		},
		{ timeout: 3000 },
	);
	await page.user.keyboard("{ArrowDown}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Alpha [[ops-roadmap|Ops roadmap]]");

	// ArrowUp from top card reaches its lane header; ArrowRight/Left/End/Home move across all lane headers (including Empty Lane)
	await page.user.keyboard("{ArrowUp}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Backlog, 2 cards");
	await page.user.keyboard("{ArrowRight}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Empty Lane, 0 cards");
	await page.user.keyboard("{ArrowRight}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Done, 1 card");
	await page.user.keyboard("{Home}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Backlog, 2 cards");
	await page.user.keyboard("{ArrowUp}");
	assert.equal(document.activeElement?.getAttribute("data-kanban-mode"), "board");

	// Toolbar horizontal arrow navigation across action buttons
	const addLaneBtn = document.querySelector<HTMLElement>("[data-kanban-add-lane]")!;
	addLaneBtn.focus();
	await page.user.keyboard("{End}");
	assert.equal(document.activeElement?.hasAttribute("data-kanban-shortcuts-trigger"), true);
	await page.user.keyboard("{Home}");
	assert.equal(document.activeElement?.getAttribute("data-kanban-mode"), "board");

	// Card navigation across an empty middle lane & down into Add card + Archive
	await page.user.keyboard("{ArrowDown}{ArrowDown}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Beta");
	const highlightDismissed = () =>
		document.querySelector("[data-kanban-board]")?.hasAttribute("data-kanban-keyboard-highlight-dismissed");
	const beta = document.activeElement as HTMLElement;
	assert.equal(highlightDismissed(), false);

	// Escape clears card selection without losing focus
	assert.equal(document.activeElement?.getAttribute("aria-pressed"), "true");
	await page.user.keyboard("{Escape}");
	assert.equal(document.activeElement?.getAttribute("aria-pressed"), "false");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Beta");
	// Return suppresses the extra border, without swallowing native selection or moving real focus.
	let activated = 0;
	const countActivation = () => {
		activated += 1;
	};
	beta.addEventListener("click", countActivation);
	await page.user.keyboard("{Enter}");
	beta.removeEventListener("click", countActivation);
	assert.equal(activated, 1);
	assert.equal(document.activeElement?.getAttribute("aria-pressed"), "true");
	assert.equal(document.activeElement === beta, true);
	assert.equal(highlightDismissed(), true);
	assert.equal(getComputedStyle(beta).outlineStyle, "solid");
	await page.user.tab();
	assert.equal(highlightDismissed(), false);
	await page.user.keyboard("{Shift>}{Tab}{/Shift}");
	assert.equal(document.activeElement === beta, true);

	fireEvent.keyDown(beta, { key: "Enter", repeat: true });
	fireEvent.keyDown(beta, { key: "Enter", ctrlKey: true });
	fireEvent.keyDown(beta, { key: "Enter", isComposing: true });
	fireEvent.click(beta.closest("[data-kanban-card-item]")!, { detail: 1 });
	assert.equal(highlightDismissed(), false);
	fireEvent.click(document.querySelector("[data-kanban-lanes]")!, { detail: 1 });
	await waitFor(() => assert.equal(highlightDismissed(), true));
	assert.equal(beta.getAttribute("aria-pressed"), "true");
	assert.equal(document.activeElement === beta, true);
	assert.equal(savedWrites.length, 0);

	// ArrowRight from Card Beta into Empty Lane lands cleanly on Empty Lane's header; ArrowRight again -> Done header -> ArrowDown -> Shipped
	await page.user.keyboard("{ArrowRight}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Empty Lane, 0 cards");
	assert.equal(highlightDismissed(), false);
	await page.user.keyboard("{Escape}{Enter}");
	assert.equal(document.activeElement?.getAttribute("aria-pressed"), "true");
	assert.equal(highlightDismissed(), true);
	await page.user.keyboard("{ArrowRight}{ArrowDown}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Shipped");

	// Narrow stacked layout (<30rem): ArrowDown from bottom of Backlog steps into Empty Lane header, ArrowUp steps back
	await setBrowserViewport(380, 680, "dark");
	await waitFor(() => {
		const scroller = document.querySelector<HTMLElement>("[data-kanban-lanes]")!;
		assert.equal(window.getComputedStyle(scroller).flexDirection, "column");
	});
	const addBacklogBtn = within(document.body).getByRole("button", { name: "Add card to Backlog" });
	addBacklogBtn.focus();
	await page.user.keyboard("{ArrowDown}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Empty Lane, 0 cards");
	await page.user.keyboard("{ArrowUp}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Add card to Backlog");
	await setBrowserViewport(1040, 680, "light");

	// 2. Native commands: Archive toggle (Shift+A), Restore (U) focus stability, Open link (O), Source toggle (V), no-op repeats
	const alphaGrip = within(document.body).getByRole("button", { name: "Card Alpha [[ops-roadmap|Ops roadmap]]" });
	alphaGrip.focus();
	// Boundary Alt+ArrowUp and Alt+ArrowLeft are safe no-ops (no dirty status, focus stays on Alpha)
	await page.user.keyboard("{Alt>}{ArrowUp}{/Alt}{Alt>}{ArrowLeft}{/Alt}");
	assert.equal(document.querySelector('[data-kanban-status="dirty"]') === null, true);
	assert.equal(document.activeElement === alphaGrip, true);

	// Open linked board via `o`
	await page.user.keyboard("o");
	await waitFor(() => assert.equal(openedLinks.length, 1));
	assert.deepEqual(openedLinks[0], { machine, path: LINKED_PATH });

	// Toggle completion via `x`, and verify held repeat is ignored
	await page.user.keyboard("x");
	await waitFor(() => {
		assert.equal(alphaGrip.closest("[data-kanban-card-item]")?.getAttribute("data-kanban-checked"), "true");
	});
	fireEvent.keyDown(alphaGrip, { key: "x", code: "KeyX", repeat: true });
	assert.equal(alphaGrip.closest("[data-kanban-card-item]")?.getAttribute("data-kanban-checked"), "true");

	// Switch to Source (`v`) and back (`v`) preserving card focus
	await page.user.keyboard("v");
	await waitFor(() => assert.equal(document.activeElement?.hasAttribute("data-kanban-source-view"), true));
	await page.user.keyboard("v");
	await waitFor(() => {
		assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Alpha [[ops-roadmap|Ops roadmap]]");
	});

	// Toggle Archive (`Shift+A`), navigate archived cards with arrows, restore both with `u` keeping focus stable!
	await page.user.keyboard("{Shift>}A{/Shift}");
	const archiveToggle = await waitFor(() => {
		const el = document.querySelector<HTMLElement>("[data-kanban-archive-toggle]");
		assert.equal(el?.getAttribute("aria-expanded"), "true");
		return el!;
	});
	archiveToggle.focus();
	await page.user.keyboard("{ArrowDown}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Archived card Old one");
	await page.user.keyboard("{End}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Archived card Old two");
	assert.equal(highlightDismissed(), false);
	await page.user.keyboard("{Escape}{Enter}");
	assert.equal(document.activeElement?.getAttribute("aria-pressed"), "true");
	assert.equal(highlightDismissed(), true);
	await page.user.keyboard("u");
	await waitFor(() => {
		assert.equal(document.activeElement?.getAttribute("aria-label"), "Archived card Old one");
	});
	// Restoring the last archived card unmounts Archive and moves focus to the restored card on the board (never BODY!)
	await page.user.keyboard("u");
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-archive]") === null, true);
		assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Old one");
	});

	// Lane keyboard commands: Add lane (`Shift+N`), Move lane left (`Alt+Shift+Left`), Rename (`r`), Delete empty (`Shift+Delete`)
	await page.user.keyboard("{Shift>}N{/Shift}");
	const newLaneInput = await within(document.body).findByRole("textbox", { name: "Lane title" }, { timeout: 3000 });
	await waitFor(() => assert.equal(document.activeElement === newLaneInput, true), { timeout: 3000 });
	await page.user.keyboard("Staging{Enter}");
	await waitFor(
		() => {
			assert.equal(document.activeElement?.getAttribute("aria-label"), "Add card to Staging");
		},
		{ timeout: 3000 },
	);
	await page.user.keyboard("{ArrowUp}");
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Staging, 0 cards");
	await page.user.keyboard("{Alt>}{Shift>}{ArrowLeft}{/Shift}{/Alt}");
	await waitFor(
		() => {
			const titles = [...document.querySelectorAll("[data-kanban-lane]")].map((el) =>
				el.getAttribute("data-kanban-lane-title"),
			);
			assert.deepEqual(titles, ["Backlog", "Empty Lane", "Staging", "Done"]);
		},
		{ timeout: 3000 },
	);
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Staging, 0 cards");
	await page.user.keyboard("r");
	const renameInput = await waitFor(
		() => {
			const el = document.querySelector<HTMLInputElement>("[data-kanban-lane-rename] input");
			assert.ok(el);
			return el;
		},
		{ timeout: 3000 },
	);
	await page.user.clear(renameInput);
	await page.user.keyboard("QA{Enter}");
	await waitFor(
		() => {
			assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane QA, 0 cards");
		},
		{ timeout: 3000 },
	);
	await page.user.keyboard("{Shift>}{Delete}{/Shift}");
	await waitFor(() => {
		const titles = [...document.querySelectorAll("[data-kanban-lane]")].map((el) =>
			el.getAttribute("data-kanban-lane-title"),
		);
		assert.deepEqual(titles, ["Backlog", "Empty Lane", "Done"]);
	});
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Done, 1 card");

	// Autosave may finish between keyboard actions. Check content and the revision chain, not idle windows.
	await page.user.keyboard("{Control>}s{/Control}");
	await waitFor(() => {
		const saved = parseKanbanMarkdown(diskMarkdown);
		assert.deepEqual(
			saved.lanes.map((lane) => lane.title),
			["Backlog", "Empty Lane", "Done"],
		);
		assert.equal(saved.archive.length, 0);
		assert.equal(saved.lanes[2]?.cards[0]?.checked, true);
		assert.ok(document.querySelector('[data-kanban-status="saved"]'));
	});
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Done, 1 card");

	await page.user.keyboard("{ArrowDown}x");
	const saveBtn = document.querySelector<HTMLButtonElement>("[data-kanban-save]")!;
	if (!saveBtn.disabled) {
		saveBtn.focus();
		fireEvent.click(saveBtn);
	}
	await waitFor(() => {
		assert.equal(parseKanbanMarkdown(diskMarkdown).lanes[2]?.cards[0]?.checked, false);
		assert.ok(document.querySelector('[data-kanban-status="saved"]'));
	});
	assert.equal(savedWrites.at(-1)?.content, diskMarkdown);
	assert.deepEqual(
		savedWrites.map(({ expectedRevision }) => expectedRevision),
		savedWrites.map((_, n) => revisionFor(n)),
	);
	await waitFor(() => {
		assert.equal(document.activeElement !== document.body && document.activeElement !== null, true);
		assert.ok(document.querySelector("[data-kanban-board]")?.contains(document.activeElement));
	});

	// 3. `?` & toolbar Keyboard shortcuts reference, live remappings, chords, unassigned rows, narrow/dark bounds & focus return
	const betaGrip = within(document.body).getByRole("button", { name: "Card Beta" });
	betaGrip.focus();
	await page.user.keyboard("?");
	const shortcutsDialog = await page.screen.findByRole("dialog", { name: "Keyboard shortcuts" });
	const shortcutsRegion = page.screen.getByRole("region", { name: "Keyboard shortcuts" });
	await waitFor(() => assert.equal(document.activeElement === shortcutsRegion, true));
	assert.equal(document.querySelector("[data-kanban-shortcut-settings]") !== null, true);

	// Check dialog stays inside pane bounds across narrow/wide and dark/light schemes
	for (const [width, scheme] of [
		[380, "dark"],
		[380, "light"],
		[1040, "dark"],
		[1040, "light"],
	] as const) {
		await setBrowserViewport(width, 680, scheme);
		await changeScheme(scheme);
		await waitFor(() => {
			const paneRect = document.querySelector("[data-kanban-pane]")!.getBoundingClientRect();
			const dlgRect = shortcutsDialog.getBoundingClientRect();
			assert.ok(dlgRect.left >= paneRect.left && dlgRect.right <= paneRect.right);
			assert.ok(shortcutsRegion.scrollWidth <= shortcutsRegion.clientWidth + 1);
		});
	}

	// Remap commands via native Pi preference while the reference is open!
	await writePreference({ person: page.person, name: page.name }, "pi.commands.keys", {
		version: 1,
		value: {
			[navigationCommands.editCard.id]: { remove: ["e", "f2"], add: ["g e"] },
			[navigationCommands.moveCardRight.id]: { add: ["g right"] },
			[navigationCommands.toggleCard.id]: { remove: ["x"], add: ["down"] },
			[navigationCommands.renameLane.id]: { remove: ["r"] },
			[navigationCommands.shortcuts.id]: { add: ["g k"] },
		},
	});
	await waitFor(() => {
		assert.equal(
			shortcutsDialog.querySelector('[data-shortcut-row="editCard"] [data-shortcut-current]')?.textContent,
			"G E",
		);
		assert.equal(
			shortcutsDialog.querySelector('[data-shortcut-row="editCard"] [data-shortcut-defaults]')?.textContent,
			"Other defaults: E, F2",
		);
		assert.equal(
			shortcutsDialog.querySelector('[data-shortcut-row="renameLane"] [data-shortcut-current]')?.textContent,
			"Unassigned",
		);
		assert.equal(
			shortcutsDialog.querySelector('[data-shortcut-row="shortcuts"] [data-shortcut-current]')?.textContent,
			"G K",
		);
	});

	// Escape closes ShortcutReference and returns focus to Card Beta
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(page.screen.queryByRole("dialog", { name: "Keyboard shortcuts" }), null));
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Beta");

	// Remapped `g k` opens ShortcutReference; Close button returns focus to Card Beta
	await page.user.keyboard("gk");
	await page.screen.findByRole("dialog", { name: "Keyboard shortcuts" });
	await page.user.click(page.screen.getByRole("button", { name: "Close keyboard shortcuts" }));
	await waitFor(() => assert.equal(page.screen.queryByRole("dialog", { name: "Keyboard shortcuts" }), null));
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Beta");

	// Toolbar trigger opens ShortcutReference and returns focus to the toolbar trigger
	const triggerBtn = document.querySelector<HTMLButtonElement>("[data-kanban-shortcuts-trigger]")!;
	await page.user.click(triggerBtn);
	await page.screen.findByRole("dialog", { name: "Keyboard shortcuts" });
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(document.activeElement === triggerBtn, true));

	// Verify remapped bindings & form isolation on Card Beta
	const currentBeta = within(document.body).getByRole("button", { name: "Card Beta" });
	currentBeta.focus();
	await page.user.keyboard("e");
	fireEvent.keyDown(currentBeta, { key: "F2", code: "F2" });
	assert.equal(
		document.querySelector("[data-kanban-card-textarea]") === null,
		true,
		"removed defaults no longer open edit",
	);

	await page.user.keyboard("ge");
	const cardTextarea = await waitFor(() => {
		const el = document.querySelector<HTMLTextAreaElement>("[data-kanban-card-textarea]");
		assert.ok(el);
		return el;
	});
	// Typing ?, v, F2, Alt+Up, ArrowDown inside form never triggers shortcuts, source switch or moves
	await waitFor(() => assert.equal(document.activeElement === cardTextarea, true), { timeout: 3000 });
	await page.user.keyboard("{End} ?v{Shift>}{Enter}{/Shift}note");
	fireEvent.keyDown(cardTextarea, { key: "F2", code: "F2" });
	fireEvent.keyDown(cardTextarea, { key: "ArrowUp", code: "ArrowUp", altKey: true });
	assert.equal(page.screen.queryByRole("dialog", { name: "Keyboard shortcuts" }), null);
	assert.equal(document.querySelector("[data-kanban-source]") === null, true);
	assert.match(cardTextarea.value, /Beta \?v\nnote/);
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.equal(document.querySelector("[data-kanban-card-textarea]") === null, true));
	const editedBeta = within(document.body).getByRole("button", { name: "Card Beta ?v" });
	assert.equal(document.activeElement === editedBeta, true);

	// Remapped `down` toggles completion (taking precedence over spatial ArrowDown), and `g right` moves to next lane!
	await page.user.keyboard("{ArrowDown}");
	await waitFor(() => {
		assert.equal(editedBeta.closest("[data-kanban-card-item]")?.getAttribute("data-kanban-checked"), "true");
	});
	await page.user.keyboard("g{ArrowRight}");
	await waitFor(() => {
		const emptyLaneCards = document
			.querySelector('[data-kanban-lane-title="Empty Lane"]')!
			.querySelectorAll("[data-kanban-card-item]");
		assert.equal(emptyLaneCards.length, 1);
	});
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Beta ?v");

	// 4. Drag cancellation with Escape + split-pane dismissed-Escape protection
	const movedBeta = within(document.body).getByRole("button", { name: "Card Beta ?v" });
	fireEvent.dragStart(movedBeta);
	await waitFor(() => {
		assert.equal(movedBeta.closest("[data-kanban-card-item]")?.className.includes("cardDragging"), true);
	});
	await page.user.keyboard("{Escape}");
	await waitFor(() => {
		assert.equal(movedBeta.closest("[data-kanban-card-item]")?.className.includes("cardDragging"), false);
	});
	assert.equal(document.activeElement === movedBeta, true);

	// Reset custom bindings before rendering split-pane Escape isolation check
	await writePreference({ person: page.person, name: page.name }, "pi.commands.keys", {
		version: 1,
		value: {},
	});
	await page.render(
		<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", width: "100%", height: "640px" }}>
			<HostedBoard paneAttr="left" piece={piece} />
			<HostedBoard paneAttr="right" piece={piece} />
		</div>,
	);
	const leftPane = await waitFor(() => {
		const el = document.querySelector<HTMLElement>('[data-test-host="left"]');
		assert.equal((el?.querySelectorAll("[data-kanban-lane]").length ?? 0) > 0, true);
		return el!;
	});
	const rightPane = await waitFor(() => {
		const el = document.querySelector<HTMLElement>('[data-test-host="right"]');
		assert.equal((el?.querySelectorAll("[data-kanban-lane]").length ?? 0) > 0, true);
		return el!;
	});
	// Open an inline card edit in right pane AND ShortcutReference in left pane
	const rightCard = within(rightPane).getByRole("button", { name: "Card Beta" });
	rightCard.focus();
	await page.user.keyboard("e");
	const rightTextarea = await waitFor(() => {
		const el = rightPane.querySelector<HTMLTextAreaElement>("[data-kanban-card-textarea]");
		assert.ok(el);
		return el;
	});
	await page.user.type(rightTextarea, " split draft");
	await page.user.click(leftPane.querySelector<HTMLElement>("[data-kanban-shortcuts-trigger]")!);
	const leftDialog = await within(leftPane).findByRole("dialog", { name: "Keyboard shortcuts" });
	// Dismiss left pane's ShortcutReference with Escape, then send held Escape repeat to right pane's textarea!
	fireEvent.keyDown(leftDialog, { key: "Escape", code: "Escape" });
	await waitFor(() => assert.equal(within(leftPane).queryByRole("dialog", { name: "Keyboard shortcuts" }), null));
	rightTextarea.focus();
	fireEvent.keyDown(rightTextarea, { key: "Escape", code: "Escape", repeat: true });
	assert.equal(rightPane.querySelector("[data-kanban-card-textarea]") !== null, true);
	assert.match(rightTextarea.value, /Beta split draft/);
	fireEvent.keyUp(window, { key: "Escape", code: "Escape" });
	fireEvent.keyDown(rightTextarea, { key: "Escape", code: "Escape", repeat: false });
	await waitFor(() => assert.equal(rightPane.querySelector("[data-kanban-card-textarea]") === null, true));
});

it("enforces read-only gating, conflict save refusal and identical keyboard parity between native Thing and file boards", async () => {
	let fileWritable = true;
	let fileRevision = "a".repeat(64);
	let fileMarkdown = BOARD_MD;
	let fileSaveCalls = 0;

	let thingCanWrite = true;
	let thingRevision = "b".repeat(64);
	let thingMarkdown = BOARD_MD;
	let thingSaveCalls = 0;

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [
					{
						workspace: session,
						kind: ids.kind("pi.sessions.session"),
						name: "Parity Session",
						things: [
							{
								thing: boardThing,
								kind: KanbanBoardKind.name,
								name: "Native Board",
								ticks: ["read", "write"],
							},
						],
					},
				],
			},
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.kanban", facet: kanbanWeb }],
			viewport: { width: 1040, height: 680, phone: false },
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_FEED,
				standIn(KanbanBoardKind, () => ({
					content: () =>
						constant({ markdown: thingMarkdown, revision: thingRevision, mtimeMs: 1_700_000_000_000 }),
					readBoard: async () => {
						throw forbidden("Unused in UI test.");
					},
					readContent: async () => ({
						markdown: thingMarkdown,
						revision: thingRevision,
						mtimeMs: 1_700_000_000_000,
					}),
					saveBoard: async ({ markdown, expectedRevision }) => {
						thingSaveCalls += 1;
						if (expectedRevision !== thingRevision) {
							return {
								ok: false as const,
								reason: "conflict" as const,
								remote: {
									markdown: thingMarkdown,
									revision: thingRevision,
									mtimeMs: 1_700_000_005_000,
								},
							};
						}
						thingMarkdown = markdown;
						thingRevision = String(thingSaveCalls + 1).repeat(64);
						return {
							ok: true as const,
							size: markdown.length,
							mtimeMs: 1_700_000_010_000,
							revision: thingRevision,
						};
					},
					changeBoard: async () => {
						throw forbidden("Unused in UI test.");
					},
					guideBoard: async () => null,
					sync: async () => ({
						revision: thingRevision,
						writable: thingCanWrite,
						here: [],
						activity: [],
					}),
					leave: async () => null,
				})),
				{
					serve: (host) => {
						host.serve(
							KanbanService,
							() => ({
								findFiles: async () => ({
									machine,
									rootFolder: "/workspace",
									items: [],
									truncated: false,
								}),
								resolveTarget: async () => ({
									kind: "board" as const,
									machine,
									resolvedPath: BOARD_PATH,
								}),
								openBoard: async () => makeSnapshot(fileMarkdown, fileWritable, fileRevision),
								saveBoard: async ({ content, expectedRevision }): Promise<SaveBoardResult> => {
									fileSaveCalls += 1;
									if (expectedRevision !== fileRevision) {
										return {
											ok: false,
											reason: "conflict",
											error: "Disk conflict.",
											remoteRevision: fileRevision,
											remoteMtimeMs: 1_700_000_005_000,
											remoteContent: fileMarkdown,
										};
									}
									fileMarkdown = content;
									fileRevision = String(fileSaveCalls + 1).repeat(64);
									return {
										ok: true,
										path: BOARD_PATH,
										size: content.length,
										mtimeMs: 1_700_000_010_000,
										revision: fileRevision,
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
		},
		ctx,
	);

	const filePiece = [machine, ...pathSegments(BOARD_PATH)];
	const thingPiece = [encodeThingSpot({ kind: "thing", thing: boardThing })];

	// 1. Verify identical writable keyboard flow on BOTH file-backed and native Thing boards
	for (const [label, expectedBoard, piece] of [
		["file", BOARD_PATH, filePiece],
		["thing", boardThing, thingPiece],
	] as const) {
		await page.render(<HostedBoard key={`writable-${label}`} piece={piece} />);
		await waitFor(
			() => {
				assert.equal(
					document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"),
					expectedBoard,
				);
				assert.equal(document.querySelectorAll("[data-kanban-lane]").length, 3);
			},
			{ timeout: 5000 },
		);

		const beta = within(document.body).getByRole("button", { name: "Card Beta" });
		beta.focus();
		await page.user.keyboard("?");
		const dlg = await waitFor(
			() => {
				const found = page.screen.queryByRole("dialog", { name: "Keyboard shortcuts" });
				assert.ok(found);
				return found;
			},
			{ timeout: 3000 },
		);
		assert.deepEqual(
			[...dlg.querySelectorAll('th[scope="rowgroup"]')].map((el) => el.textContent),
			["View and navigate", "Edit cards and archive", "Edit lanes and board", "Forms and pointer"],
		);
		await page.user.keyboard("{Escape}");
		await waitFor(() => assert.equal(page.screen.queryByRole("dialog", { name: "Keyboard shortcuts" }), null));
		assert.equal(document.activeElement === beta, true);

		// Toggle (`x`), cross-lane move (`Alt+Right`), and Save (`Ctrl+S`)
		await page.user.keyboard("x{Alt>}{ArrowRight}{/Alt}");
		await waitFor(() => {
			assert.equal(
				document.querySelector('[data-kanban-lane-title="Empty Lane"]')?.querySelectorAll("[data-kanban-card-item]")
					.length,
				1,
			);
		});
		assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Beta");
		await page.user.keyboard("{Control>}s{/Control}");
		await waitFor(() => assert.equal(document.querySelector('[data-kanban-status="saved"]') !== null, true));
	}
	assert.equal(fileSaveCalls, 1);
	assert.equal(thingSaveCalls, 1);

	// 2. Conflict protection: dirty edit + remote revision advance -> first Ctrl+S detects conflict; further Ctrl+S refuses to mutate!
	await page.render(<HostedBoard key="conflict-file" piece={filePiece} />);
	await waitFor(
		() => {
			assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"), BOARD_PATH);
			assert.equal(document.querySelectorAll("[data-kanban-lane]").length, 3);
		},
		{ timeout: 5000 },
	);
	const shipped = within(document.body).getByRole("button", { name: "Card Shipped" });
	shipped.focus();
	await page.user.keyboard("x");
	await waitFor(() => assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true), {
		timeout: 5000,
	});
	fileRevision = "f".repeat(64);
	await page.user.keyboard("{Control>}s{/Control}");
	await waitFor(() => assert.equal(document.querySelector("[data-kanban-conflict]") !== null, true));
	const callsAfterConflict = fileSaveCalls;
	await page.user.keyboard("{Control>}s{/Control}");
	assert.equal(fileSaveCalls, callsAfterConflict, "Mod+S never attempts a write while a conflict is unresolved");
	assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);

	// Revert keeps focus inside the board when Revert unmounts
	const revertBtn = document.querySelector<HTMLButtonElement>("[data-kanban-revert]")!;
	revertBtn.focus();
	await page.user.click(revertBtn);
	await waitFor(() => assert.equal(document.querySelector('[data-kanban-status="dirty"]') === null, true));
	assert.ok(document.querySelector("[data-kanban-board]")?.contains(document.activeElement));

	// 3. Read-only parity on BOTH file (`fileWritable = false`) and native Thing (`setTicks(["read"])`)
	fileWritable = false;
	thingCanWrite = false;
	page.behavior.setTicks(boardThing, ["read"]);
	const savedFileBeforeRo = fileSaveCalls;
	const savedThingBeforeRo = thingSaveCalls;

	for (const [label, expectedBoard, piece] of [
		["ro-file", BOARD_PATH, filePiece],
		["ro-thing", boardThing, thingPiece],
	] as const) {
		await page.render(<HostedBoard key={label} piece={piece} />);
		await waitFor(
			() => {
				assert.equal(
					document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"),
					expectedBoard,
				);
				assert.equal(document.querySelector("[data-kanban-readonly]") !== null, true);
			},
			{ timeout: 5000 },
		);

		// Read navigation works across lanes, cards, archive and Source
		const backlogHeader = within(document.body).getByRole("button", { name: "Lane Backlog, 1 card" });
		backlogHeader.focus();
		await page.user.keyboard("{ArrowRight}");
		assert.equal(document.activeElement?.getAttribute("aria-label"), "Lane Empty Lane, 1 card");
		await page.user.keyboard("{ArrowDown}");
		assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Beta");

		// `?` opens ShortcutReference with write groups omitted!
		await page.user.keyboard("?");
		const roDlg = await page.screen.findByRole("dialog", { name: "Keyboard shortcuts" });
		assert.deepEqual(
			[...roDlg.querySelectorAll('th[scope="rowgroup"]')].map((el) => el.textContent),
			["View and navigate"],
		);
		await page.user.keyboard("{Escape}");
		await waitFor(() => assert.equal(page.screen.queryByRole("dialog", { name: "Keyboard shortcuts" }), null));
		assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Beta");

		// Write keys never mutate or open inline forms in read-only mode
		const roBeta = within(document.body).getByRole("button", { name: "Card Beta" });
		fireEvent.keyDown(roBeta, { key: "F2", code: "F2" });
		await page.user.keyboard(
			"excaur{Delete}{Backspace}{Alt>}{ArrowUp}{/Alt}{Alt>}{ArrowRight}{/Alt}{Shift>}N{/Shift}{Shift>}{Delete}{/Shift}{Control>}s{/Control}",
		);
		assert.equal(document.querySelector("[data-kanban-card-textarea]") === null, true);
		assert.equal(document.querySelector("[data-kanban-new-card-input]") === null, true);
		assert.equal(document.querySelector("[data-kanban-new-lane-input]") === null, true);
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') === null, true);

		// Source toggle (`v`) still works in read-only mode!
		await page.user.keyboard("v");
		await waitFor(() => assert.equal(document.activeElement?.hasAttribute("data-kanban-source-view"), true));
		await page.user.keyboard("v");
		await waitFor(() => assert.equal(document.querySelectorAll("[data-kanban-lane]").length, 3));
	}
	assert.equal(fileSaveCalls, savedFileBeforeRo);
	assert.equal(thingSaveCalls, savedThingBeforeRo);
});
