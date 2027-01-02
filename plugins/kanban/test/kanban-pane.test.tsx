// roam-test: server plugins/kanban/test/screenshot.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as ctx,
	deny,
	type FolderPath,
	forbidden,
	pathSegments,
} from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { AgentKind, ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute, useMessages, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FilePane, FileViewers } from "@earendil-works/pi-roam/v1/web/files";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SessionSide, SessionSideProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useEffect, useState } from "react";
import {
	sidePaneId,
	TabNameReporters,
	TestSessionTabsProvider,
	tabArea,
} from "../../../shared/pane-close/test/tabs.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { fixturePage, type StandIn, standIn, standInValue } from "../../../shared/test/component.ts";
import { handledKey } from "../../../shared/test/handled-key.ts";
import { machineDirectoryStandIn } from "../../../shared/test/machines.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import {
	encodeKanbanShowSpot,
	KanbanBoardFeed,
	type KanbanBoardSnapshot,
	type KanbanCloseTarget,
	KanbanPaneClose,
	KanbanService,
	type KanbanSpot,
	messages,
	parseKanbanMarkdown,
	type SaveBoardResult,
} from "../contract.ts";
import { KanbanPane, kanbanPaneRoute } from "../contract.web.ts";
import kanbanWeb, { KanbanIcon, KanbanSidePane } from "../web.tsx";
import { captureKanbanShot, changeScheme, setBrowserViewport } from "./screenshot.node.ts";

const pi = ids.workspace("pi");
const session = ids.session("kanban-demo");
const machine = ids.thing("studio-host", Machine);
const otherMachine = ids.thing("remote-host", Machine);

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

// These cases test the editor in isolation. Real collaboration is exercised with two signed-in browsers.
const OFFLINE_FEED: StandIn = {
	serve: (host) => {
		host.serve(
			KanbanBoardFeed,
			() => ({
				sync: async () => {
					throw forbidden("Not a live fixture.");
				},
				leave: async () => null,
			}),
			{ admit: () => constant(deny("No live feed in this fixture.")) },
		);
	},
};

const INITIAL_BOARD_PATH = "/workspace/boards/team/sprint.kanban.md";
const LINKED_BOARD_PATH = "/workspace/boards/shared/ops-roadmap.kanban.md";

const INITIAL_MARKDOWN = `---
kanban-plugin: board
---

## Backlog

- [ ] Review [[../shared/ops-roadmap|Ops roadmap]]
- [ ] Draft release checklist

## In Progress

- [ ] Validate Markdown round-trip
  Preserve YAML frontmatter and multiline notes

## Done

- [x] Scaffold Kanban side-pane

---

## Archive

- [x] Migrate starter board format
`;

function makeSnapshot(
	content: string,
	path = INITIAL_BOARD_PATH,
	writable = true,
	revision = "a".repeat(64),
): KanbanBoardSnapshot {
	const parsed = parseKanbanMarkdown(content);
	return {
		machine,
		path,
		content,
		size: content.length,
		mtimeMs: 1_700_000_000_000,
		revision,
		writable,
		formatEditable: parsed.editable,
		...(parsed.unsupportedReason ? { unsupportedReason: parsed.unsupportedReason } : {}),
	};
}

function LocationProbe() {
	const loc = useConversationLocation(session, ROOT_CONVERSATION);
	const { t } = useMessages(messages);
	const [tGen, setTGen] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: intentionally counts new `t` identities across live language switches
	useEffect(() => {
		setTGen((n) => n + 1);
	}, [t]);
	const folder = loc.kind === "ready" ? (loc.chosen?.folder ?? "") : "";
	const mach = loc.kind === "ready" ? (loc.chosen?.machine ?? "") : "";
	return <span data-observed-folder={folder} data-observed-machine={mach} data-observed-t-gen={String(tGen)} hidden />;
}

function HostedKanban({
	piece,
	onPiece,
	side,
	width = "100%",
	height = "100%",
}: {
	readonly piece: readonly string[];
	readonly onPiece?: ((nextPiece: readonly string[]) => void) | undefined;
	readonly side?: SessionSide;
	readonly width?: string;
	readonly height?: string;
}) {
	const viewers = useRegistry(FileViewers);
	const hasKanbanFileViewer = viewers
		? [...viewers.values()].some((entry) => entry.value.viewer.startsWith("rcarmo.kanban."))
		: false;
	const route = useHostedRoute(kanbanPaneRoute, piece, onPiece ?? (() => {}));
	const content = <KanbanSidePane conversation={ROOT_CONVERSATION} route={route} session={session} />;

	return (
		<div
			data-coding-session={session}
			style={{
				width,
				height,
				display: "flex",
				flexDirection: "column",
				backgroundColor: "var(--semantic-color-background-canvas)",
			}}
		>
			<span data-kanban-file-viewer={String(hasKanbanFileViewer)} hidden />
			<span data-kanban-icon-check="" hidden>
				<KanbanIcon size={18} />
				<KanbanIcon size={32} />
			</span>
			<LocationProbe />
			{side ? <SessionSideProvider value={side}>{content}</SessionSideProvider> : content}
		</div>
	);
}

function StatefulTabbedKanban({ initialPiece }: { readonly initialPiece: readonly string[] }) {
	const [currentPiece, setCurrentPiece] = useState<readonly string[]>(initialPiece);
	const paneId = sidePaneId(KanbanPane.part, currentPiece);
	const area = tabArea(paneId, []);
	const side: SessionSide = {
		open: () => {},
	} as unknown as SessionSide;
	return (
		<TestSessionTabsProvider value={area.tabs}>
			<HostedKanban
				onPiece={(nextPiece) => setCurrentPiece(nextPiece)}
				piece={currentPiece}
				side={side}
				width="100%"
			/>
			<span data-observed-route-piece={currentPiece.join("/")} hidden />
		</TestSessionTabsProvider>
	);
}

it("keeps lane counts next to actions and long titles ahead of them", async () => {
	const emptyTitle = "An empty lane with a long title used to check where the zero count appears";
	const fullTitle = "A populated lane with a long title used to check where the two-digit count appears";
	const markdown = `## ${emptyTitle}\n\n## ${fullTitle}\n\n${Array.from(
		{ length: 12 },
		(_, n) => `- [ ] Fixture card ${n + 1}\n`,
	).join("")}`;
	let writable = true;
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Kanban" }],
			},
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.kanban", facet: kanbanWeb }],
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_FEED,
				{
					serve: (host) => {
						host.serve(
							KanbanService,
							() => ({
								findFiles: async () => ({ machine, rootFolder: "/workspace", items: [], truncated: false }),
								resolveTarget: async () => ({
									kind: "board" as const,
									machine,
									resolvedPath: INITIAL_BOARD_PATH,
								}),
								openBoard: async () => makeSnapshot(markdown, INITIAL_BOARD_PATH, writable),
								saveBoard: async () => {
									throw forbidden("This fixture does not write.");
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
	const piece = [machine, ...pathSegments(INITIAL_BOARD_PATH)];
	const getLane = (title: string) => within(document.body).getByRole("region", { name: title });
	const actionName = (title: string) => `Actions for lane ${title}`;
	const headingName = (title: string, count: number) => `Lane ${title}, ${count} cards`;
	const assertHeader = (title: string, count: number) => {
		const lane = within(getLane(title));
		const heading = lane.getByRole("button", { name: headingName(title, count) });
		const label = within(heading).getByText(title);
		const header = heading.closest("header")!;
		const countText = within(header).getByText(String(count), { exact: true });
		const action = lane.queryByRole("button", { name: actionName(title) });
		assert.equal(countText.getAttribute("aria-hidden"), "true");
		assert.equal(!!action, writable);
		const headerBox = header.getBoundingClientRect();
		const titleBox = label.getBoundingClientRect();
		const countBox = countText.getBoundingClientRect();
		const actionBox = action?.getBoundingClientRect();
		assert.ok(label.scrollWidth > label.clientWidth, "full label truncates visually");
		assert.ok(titleBox.width > 100 && countBox.width > 0);
		assert.ok(headerBox.left < titleBox.left && titleBox.right <= countBox.left);
		if (actionBox) {
			assert.ok(countBox.right <= actionBox.left && actionBox.left - countBox.right < 12);
			assert.ok(actionBox.width >= 24 && actionBox.height >= 24);
		}
		const trailing = (actionBox ?? countBox).right;
		assert.ok(trailing < headerBox.right && headerBox.right - trailing <= 16);
	};

	await setBrowserViewport(1040, 740, "light");
	await page.render(<HostedKanban height="700px" piece={piece} />);
	await waitFor(() => assert.equal(document.querySelectorAll("[data-kanban-lane]").length, 2));
	const heading = within(getLane(fullTitle)).getByRole("button", { name: headingName(fullTitle, 12) });
	heading.focus();
	for (const width of [1040, 390]) {
		await setBrowserViewport(width, 740);
		for (const scheme of ["light", "dark"] as const) {
			await changeScheme(scheme);
			assert.equal(matchMedia(`(prefers-color-scheme: ${scheme})`).matches, true);
			assertHeader(emptyTitle, 0);
			assertHeader(fullTitle, 12);
			assert.equal(document.activeElement === heading, true);
		}
	}

	const actions = () => within(getLane(fullTitle)).getByRole("button", { name: actionName(fullTitle) });
	actions().focus();
	await page.user.keyboard("{Enter}");
	await within(document.body).findByRole("menuitem", { name: "Rename lane" });
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(actions().getAttribute("aria-expanded"), "false"));
	await page.user.click(actions());
	await page.user.click(await within(document.body).findByRole("menuitem", { name: "Rename lane" }));
	const rename = await within(getLane(fullTitle)).findByRole("textbox", { name: "Lane title" });
	await waitFor(() => assert.equal(document.activeElement === rename, true));
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(document.activeElement === actions(), true));
	assertHeader(fullTitle, 12);

	await page.user.click(actions());
	await page.user.click(await within(document.body).findByRole("menuitem", { name: "Delete lane" }));
	const confirm = await within(getLane(fullTitle)).findByRole("button", { name: "Delete lane" });
	await page.user.click(confirm);
	await within(document.body).findByText(`Remove "${fullTitle}" and its 12 cards from this draft?`);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!confirm.isConnected || confirm.getAttribute("aria-expanded") === "false"));
	assertHeader(fullTitle, 12);

	writable = false;
	await page.render(<HostedKanban height="700px" key="read-only" piece={piece} />);
	await within(document.body).findByText("Read-only", { exact: true });
	for (const width of [390, 1040]) {
		await setBrowserViewport(width, 740);
		for (const scheme of ["dark", "light"] as const) {
			await changeScheme(scheme);
			assertHeader(emptyTitle, 0);
			assertHeader(fullTitle, 12);
		}
	}
});

it("edits, drags by card grip with before/after slot ordering, preserves focus & selection across real narrow/wide light/dark switches, saves and reopens UI", async () => {
	const revisionFor = (save: number) => save.toString(16).padStart(64, "0");
	let diskText = INITIAL_MARKDOWN;
	let diskRevision = revisionFor(0);
	const savedWrites: Array<{ path: string; content: string; expectedRevision: string }> = [];
	const openedSideCalls: Array<{ token: unknown; value: unknown }> = [];
	const sentMessages: unknown[] = [];

	const fakeSide: SessionSide = {
		open: (token: unknown, value: unknown) => {
			openedSideCalls.push({ token, value });
		},
	} as unknown as SessionSide;

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Kanban" }],
			},
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.kanban", facet: kanbanWeb }],
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_FEED,
				sendStandIn(session, (call) => {
					sentMessages.push(call);
				}),
				{
					serve: (host) => {
						host.serve(
							KanbanService,
							() => ({
								findFiles: async () => ({
									machine,
									rootFolder: "/workspace",
									items: [
										{
											path: INITIAL_BOARD_PATH,
											displayPath: "boards/team/sprint.kanban.md",
											kind: "file" as const,
										},
									],
									truncated: false,
								}),
								resolveTarget: async ({ baseBoardPath, target }) => {
									if (!baseBoardPath && target === INITIAL_BOARD_PATH) {
										return { kind: "board" as const, machine, resolvedPath: INITIAL_BOARD_PATH };
									}
									if (baseBoardPath && target === "../shared/ops-roadmap") {
										return { kind: "board" as const, machine, resolvedPath: LINKED_BOARD_PATH };
									}
									if (baseBoardPath && target === "missing-board") {
										return {
											kind: "missing" as const,
											machine,
											resolvedPath: "/workspace/boards/team/missing-board.kanban.md",
										};
									}
									if (baseBoardPath && target === "../private/restricted") {
										throw forbidden("Outside this workspace's folders.");
									}
									return { kind: "invalid" as const, machine, error: "Invalid link target." };
								},
								openBoard: async ({ path }) => makeSnapshot(diskText, path, true, diskRevision),
								saveBoard: async ({ path, content, expectedRevision }): Promise<SaveBoardResult> => {
									savedWrites.push({ path, content, expectedRevision });
									if (expectedRevision !== diskRevision) {
										return {
											ok: false,
											reason: "conflict",
											error: "Board changed on disk.",
											remoteRevision: diskRevision,
											remoteMtimeMs: Date.now(),
											remoteContent: diskText,
										};
									}
									diskText = content;
									diskRevision = revisionFor(savedWrites.length);
									return {
										ok: true,
										path,
										size: content.length,
										mtimeMs: Date.now(),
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

	await setBrowserViewport(940, 390, "light");
	const piece = [machine, ...pathSegments(INITIAL_BOARD_PATH)];
	await page.render(<HostedKanban height="390px" piece={piece} side={fakeSide} width="100%" />);

	await waitFor(() => {
		assert.equal(document.querySelectorAll("[data-kanban-lane]").length, 3);
	});

	// Plain Markdown keeps its normal viewer: Kanban registers zero FileViewers.
	assert.equal(document.querySelector("[data-kanban-file-viewer]")?.getAttribute("data-kanban-file-viewer"), "false");

	// Capture clean wide light & dark screenshots when KANBAN_SHOTS is set, then switch to full test height.
	await captureKanbanShot("kanban-pane.png");
	await changeScheme("dark");
	await captureKanbanShot("kanban-pane-dark.png");
	await setBrowserViewport(1040, 680, "light");
	await page.render(<HostedKanban height="640px" piece={piece} side={fakeSide} width="100%" />);
	await waitFor(() => {
		assert.equal(document.querySelectorAll("[data-kanban-lane]").length, 3);
	});

	// Wide pane (>30rem) lays out lanes horizontally in a row.
	const scroller = document.querySelector<HTMLElement>("[data-kanban-lanes]")!;
	assert.equal(window.getComputedStyle(scroller).flexDirection, "row");

	// Only the card grip button is draggable (article itself is NOT draggable so text stays selectable).
	const firstArticle = document.querySelector<HTMLElement>("[data-kanban-card-item]")!;
	const firstGrip = firstArticle.querySelector<HTMLElement>("[data-kanban-card]")!;
	assert.equal(firstArticle.hasAttribute("draggable"), false);
	assert.equal(firstGrip.getAttribute("draggable"), "true");

	// Follow [[../shared/ops-roadmap|Ops roadmap]] board link -> opens KanbanPane with canonical path.
	const linkBtn = within(document.body).getByRole("button", { name: "Open board Ops roadmap" });
	await page.user.click(linkBtn);
	await waitFor(() => {
		assert.equal(openedSideCalls.length, 1);
	});
	assert.equal(openedSideCalls[0]!.token, KanbanPane);
	assert.deepEqual(openedSideCalls[0]!.value, { machine, path: LINKED_BOARD_PATH });

	const boardBar = document.querySelector<HTMLElement>("[data-kanban-toolbar]")!;
	const finder = document.querySelector("[data-workspace-finder-input]")!.closest("form")!;
	assert.ok(finder.querySelector("[data-workspace-finder-open] button"));
	assert.ok(finder.compareDocumentPosition(boardBar) & Node.DOCUMENT_POSITION_FOLLOWING);
	const addLane = within(boardBar).getByRole("button", { name: "Add lane" });
	await checkPaneChrome(page, boardBar, [
		within(boardBar).getByRole("button", { name: "Board" }),
		addLane,
		within(boardBar).getByRole("button", { name: "Open sprint.kanban.md in Files" }),
		within(boardBar).getByRole("button", { name: "Send to Agent" }),
		within(boardBar).getByRole("button", { name: "Keyboard shortcuts" }),
	]);
	await setBrowserViewport(1040, 740);

	// Open in Files opens FilePane for original Markdown source access.
	const openFilesBtn = within(document.body).getByRole("button", { name: "Open sprint.kanban.md in Files" });
	await page.user.click(openFilesBtn);
	assert.equal(openedSideCalls.length, 2);
	assert.equal(openedSideCalls[1]!.token, FilePane);
	assert.deepEqual(openedSideCalls[1]!.value, { machine, path: INITIAL_BOARD_PATH });

	// Source mode renders escaped raw Markdown in a selectable <pre>.
	await page.user.click(document.querySelector<HTMLElement>('[data-kanban-mode="source"]')!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-source]") !== null, true);
	});
	assert.equal(document.querySelector("[data-kanban-source]")?.textContent, INITIAL_MARKDOWN);
	await page.user.click(document.querySelector<HTMLElement>('[data-kanban-mode="board"]')!);
	await waitFor(() => {
		assert.equal(document.querySelectorAll("[data-kanban-lane]").length, 3);
	});

	// Keyboard card reorder (Alt+ArrowUp) and cross-lane move (Alt+ArrowRight) keeping focus!
	const checklistGrip = within(document.body).getByRole("button", {
		name: "Card Draft release checklist",
	});
	checklistGrip.focus();
	assert.equal(document.activeElement === checklistGrip, true);

	await page.user.keyboard("{Alt>}{ArrowUp}{/Alt}");
	await waitFor(() => {
		const backlogLane = document.querySelector('[data-kanban-lane-title="Backlog"]')!;
		const topCard = backlogLane.querySelector("[data-kanban-card-item]")!;
		assert.equal(topCard.getAttribute("aria-label"), "Draft release checklist");
	});
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Draft release checklist");

	await page.user.keyboard("{Alt>}{ArrowRight}{/Alt}");
	await waitFor(() => {
		const doingLane = document.querySelector('[data-kanban-lane-title="In Progress"]')!;
		assert.equal(doingLane.querySelectorAll("[data-kanban-card-item]").length, 2);
	});
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Draft release checklist");

	// Native grip drag-and-drop with BEFORE and AFTER card-slot positioning!
	// Move "Validate Markdown round-trip" from In Progress BEFORE "Scaffold Kanban side-pane" in Done,
	// then drag "Draft release checklist" AFTER "Scaffold Kanban side-pane" in Done!
	const doingGrips = document
		.querySelector('[data-kanban-lane-title="In Progress"]')!
		.querySelectorAll<HTMLElement>("[data-kanban-card]");
	const validateGrip = doingGrips[0]!;
	const doneSlot0 = document
		.querySelector('[data-kanban-lane-title="Done"]')!
		.querySelector<HTMLElement>("[data-kanban-card-slot]")!;
	const rectBefore = doneSlot0.getBoundingClientRect();

	fireEvent.dragStart(validateGrip);
	fireEvent.dragOver(doneSlot0, { clientY: rectBefore.top + 2 });
	await waitFor(() => {
		assert.equal(doneSlot0.getAttribute("data-kanban-drop-edge"), "before");
	});
	fireEvent.drop(doneSlot0, { clientY: rectBefore.top + 2 });
	fireEvent.dragEnd(validateGrip);

	await waitFor(() => {
		const doneCards = [
			...document
				.querySelector('[data-kanban-lane-title="Done"]')!
				.querySelectorAll<HTMLElement>("[data-kanban-card-item]"),
		].map((el) => el.getAttribute("aria-label"));
		assert.deepEqual(doneCards, ["Validate Markdown round-trip", "Scaffold Kanban side-pane"]);
	});

	// Now drag "Draft release checklist" from In Progress AFTER "Scaffold Kanban side-pane" in Done!
	const draftGrip = document
		.querySelector('[data-kanban-lane-title="In Progress"]')!
		.querySelector<HTMLElement>("[data-kanban-card]")!;
	const doneSlots = document
		.querySelector('[data-kanban-lane-title="Done"]')!
		.querySelectorAll<HTMLElement>("[data-kanban-card-slot]");
	const scaffoldSlot = doneSlots[1]!;
	const rectAfter = scaffoldSlot.getBoundingClientRect();

	fireEvent.dragStart(draftGrip);
	fireEvent.dragOver(scaffoldSlot, { clientY: rectAfter.bottom - 2 });
	await waitFor(() => {
		assert.equal(scaffoldSlot.getAttribute("data-kanban-drop-edge"), "after");
	});
	fireEvent.drop(scaffoldSlot, { clientY: rectAfter.bottom - 2 });
	fireEvent.dragEnd(draftGrip);

	await waitFor(() => {
		const doneCards = [
			...document
				.querySelector('[data-kanban-lane-title="Done"]')!
				.querySelectorAll<HTMLElement>("[data-kanban-card-item]"),
		].map((el) => el.getAttribute("aria-label"));
		assert.deepEqual(doneCards, [
			"Validate Markdown round-trip",
			"Scaffold Kanban side-pane",
			"Draft release checklist",
		]);
	});

	// Open inline edit on a card, select a substring range, and switch light <-> dark at BOTH wide (1040px)
	// and real narrow (360px < 30rem) container widths — verifying focus, caret selection, draft and stacked layout!
	const cardMenuBtn = within(document.body).getByRole("button", {
		name: "Actions for card Draft release checklist",
	});
	await page.user.click(cardMenuBtn);
	await page.user.click(await within(document.body).findByRole("menuitem", { name: "Edit card" }));

	const textarea = await waitFor(() => {
		const el = document.querySelector<HTMLTextAreaElement>("[data-kanban-card-textarea]");
		assert.ok(el);
		return el;
	});
	await waitFor(() => {
		assert.equal(document.activeElement === textarea, true);
	});

	const editedCard = textarea.closest<HTMLElement>("[data-kanban-card-item]")!;
	const grip = editedCard.querySelector("[data-kanban-card]")!;
	const apply = within(editedCard).getByRole("button", { name: "Apply" });
	const cancel = within(editedCard).getByRole("button", { name: "Cancel" });
	const assertFieldFocus = () => {
		assert.equal(document.activeElement === textarea, true);
		assert.equal(getComputedStyle(textarea).outlineStyle, "solid");
		assert.ok(Number.parseFloat(getComputedStyle(textarea).outlineWidth) > 0);
		assert.equal(getComputedStyle(editedCard).outlineStyle, "none");
		assert.equal(grip.getAttribute("aria-pressed"), "true");
	};
	await page.user.click(textarea);
	assertFieldFocus();
	await page.user.type(textarea, " — updated in draft");
	const textDraft = textarea.value;
	await page.user.keyboard("{Shift>}{Enter}{/Shift}");
	assert.equal(textarea.value, `${textDraft}\n`);
	await page.user.keyboard("{Backspace}");
	fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
	fireEvent.keyDown(textarea, { key: "Escape", isComposing: true });
	assertFieldFocus();
	assert.equal(textarea.value, textDraft);
	fireEvent.change(textarea, { target: { value: "" } });
	assert.equal((apply as HTMLButtonElement).disabled, true);
	fireEvent.change(textarea, { target: { value: textDraft } });

	const fieldBorder = getComputedStyle(editedCard).borderColor;
	await page.user.tab();
	assert.equal(document.activeElement === apply, true);
	await page.user.tab();
	assert.equal(document.activeElement === cancel, true);
	await waitFor(() => assert.notEqual(getComputedStyle(editedCard).borderColor, fieldBorder));
	await page.user.keyboard("{Shift>}{Tab}{/Shift}");
	await page.user.keyboard("{Shift>}{Tab}{/Shift}");
	await waitFor(() => assert.equal(getComputedStyle(editedCard).borderColor, fieldBorder));
	assertFieldFocus();
	textarea.setSelectionRange(6, 13);
	assert.equal(textarea.selectionStart, 6);
	assert.equal(textarea.selectionEnd, 13);

	// Wide dark mode
	await changeScheme("dark");
	assertFieldFocus();
	assert.equal(textarea.selectionStart, 6);
	assert.equal(textarea.selectionEnd, 13);
	assert.match(textarea.value, /Draft release checklist — updated in draft/);

	// Real narrow container (360px < 30rem) in dark and light modes!
	await setBrowserViewport(360, 740, "dark");
	await waitFor(() => {
		const narrowScroller = document.querySelector<HTMLElement>("[data-kanban-lanes]")!;
		assert.equal(window.getComputedStyle(narrowScroller).flexDirection, "column");
	});
	assertFieldFocus();
	assert.equal(textarea.selectionStart, 6);
	assert.equal(textarea.selectionEnd, 13);

	await changeScheme("light");
	assertFieldFocus();
	assert.equal(textarea.selectionStart, 6);
	assert.equal(textarea.selectionEnd, 13);
	assert.match(textarea.value, /Draft release checklist — updated in draft/);

	// Apply inline edit, toggle completion, test missing & forbidden wiki links, and autosave.
	await page.user.click(within(document.body).getByRole("button", { name: "Apply" }));
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-card-textarea]") === null, true);
	});

	const checkbox = within(document.body).getByRole("checkbox", {
		name: 'Mark "Draft release checklist — updated in draft" complete',
	});
	await page.user.click(checkbox);
	await waitFor(() => {
		assert.equal(checkbox.getAttribute("aria-checked"), "true");
	});

	await setBrowserViewport(1040, 740);
	await waitFor(() => {
		const lanes = document.querySelector<HTMLElement>("[data-kanban-lanes]")!;
		assert.equal(window.getComputedStyle(lanes).flexDirection, "row");
	});
	const backlogAddBtn = within(document.body).getByRole("button", { name: "Add card to Backlog" });
	await page.user.click(backlogAddBtn);
	const newCardBox = document.querySelector<HTMLTextAreaElement>("[data-kanban-new-card-input]")!;
	await page.user.type(newCardBox, "Links [[missing-board]] and [[../private/restricted]]");
	await page.user.click(within(document.body).getByRole("button", { name: "Add card" }));

	// Let the save banner settle first, then bring each link fully into the scrollport before clicking.
	await waitFor(() => assert.ok(document.querySelector('[data-kanban-status="saved"]')));
	const clickBoardLink = async (name: string) => {
		const link = await within(document.body).findByRole("button", { name });
		link.scrollIntoView({ block: "center", inline: "nearest" });
		await waitFor(() => {
			const box = link.getBoundingClientRect();
			assert.ok(link.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)));
		});
		await page.user.click(link);
	};
	await clickBoardLink("Open board missing-board");
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Linked board not found/);
	});

	await clickBoardLink("Open board restricted");
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Outside this workspace's folders/);
	});

	// Slow interactions can cross the debounce between board edits. Check the final save and every revision, not the number of idle windows.
	await waitFor(() => {
		assert.ok(savedWrites.at(-1)?.content.includes("Links [[missing-board]] and [[../private/restricted]]"));
		assert.equal(document.querySelector('[data-kanban-status="saved"]') !== null, true);
	});
	assert.deepEqual(
		savedWrites.map(({ expectedRevision }) => expectedRevision),
		Array.from({ length: savedWrites.length }, (_, index) => revisionFor(index)),
	);
	assert.equal(new Set(savedWrites.map(({ content }) => content)).size, savedWrites.length);

	// Send to Agent shares board path, counts and selected card summary
	const sendTrigger = within(document.body).getByRole("button", { name: /Send to agent/i });
	await page.user.click(sendTrigger);
	const previewText = await waitFor(() => {
		const dialog = document.querySelector("[role='dialog'], [data-send-preview]") ?? document.body;
		assert.match(dialog.textContent ?? "", /sprint\.kanban\.md/);
		return dialog.textContent ?? "";
	});
	assert.match(previewText, /Lanes: 3/);
	assert.match(previewText, /Revision: [0-9a-f]{64}/);
	diskRevision = "9".repeat(64);
	await page.user.click(within(document.body).getByRole("button", { name: /^Send$/ }));
	await waitFor(() => assert.match(document.body.textContent ?? "", /The board changed or access was lost/));
	assert.equal(sentMessages.length, 0);

	// Re-open the board UI from scratch (unmount -> remount reading saved diskText) and verify full UI persistence!
	await page.render(<div data-unmounted="" />);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-board]") === null, true);
	});
	await setBrowserViewport(1040, 680, "light");
	await page.render(<HostedKanban height="640px" key="reopened-ui" piece={piece} side={fakeSide} width="100%" />);
	await waitFor(() => {
		assert.equal(document.querySelectorAll("[data-kanban-lane]").length, 3);
	});
	const reopenedDoneCards = [
		...document
			.querySelector('[data-kanban-lane-title="Done"]')!
			.querySelectorAll<HTMLElement>("[data-kanban-card-item]"),
	];
	assert.deepEqual(
		reopenedDoneCards.map((el) => el.getAttribute("aria-label")),
		["Validate Markdown round-trip", "Scaffold Kanban side-pane", "Draft release checklist — updated in draft"],
	);
	assert.equal(reopenedDoneCards[2]!.getAttribute("data-kanban-checked"), "true");
	assert.match(reopenedDoneCards[0]!.textContent ?? "", /Preserve YAML frontmatter and multiline notes/);
});

it("handles read-only access, revoked Use on save, unsupported Markdown, failed reloads, external conflicts and machine-scoped close protection", async () => {
	let writable = false;
	let currentContent = INITIAL_MARKDOWN;
	let currentRev = "a".repeat(64);
	let saveBehavior: "fail" | "readonly" | "conflict" | "ok" = "fail";
	let reloadGate: Promise<KanbanBoardSnapshot> | null = null;

	let emitClose: ((event: { id: number; target?: KanbanCloseTarget }) => void) | undefined;
	const cleanSameMachineSpot: KanbanSpot = { machine, path: "/workspace/boards/clean.kanban.md" };
	const cleanOtherMachineSpot: KanbanSpot = { machine: otherMachine, path: "/workspace/boards/clean.kanban.md" };
	const dirtySpot: KanbanSpot = { machine, path: INITIAL_BOARD_PATH };
	const cleanSamePiece = kanbanPaneRoute.format(cleanSameMachineSpot);
	const cleanOtherPiece = kanbanPaneRoute.format(cleanOtherMachineSpot);
	const dirtyPiece = kanbanPaneRoute.format(dirtySpot);

	const area = tabArea(sidePaneId(KanbanPane.part, dirtyPiece), [
		sidePaneId(KanbanPane.part, cleanSamePiece),
		sidePaneId(KanbanPane.part, cleanOtherPiece),
	]);

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Kanban" }],
			},
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.kanban", facet: kanbanWeb }],
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_FEED,
				{
					session,
					serve: (host) => {
						host.serve(
							KanbanPaneClose,
							(_params, _principal, _admitted, self) => {
								const requested = self.events<{ id: number; target?: KanbanCloseTarget }>();
								emitClose = (ev) => requested.emit(ev);
								return { requested: () => requested };
							},
							{ admit: () => constant(allow({ granted: ["read"] })) },
						);
					},
				},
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
								resolveTarget: async ({ target }) => ({
									kind: "board" as const,
									machine,
									resolvedPath: target,
								}),
								openBoard: async ({ path }) => {
									if (reloadGate) return reloadGate;
									return makeSnapshot(currentContent, path, writable, currentRev);
								},
								saveBoard: async ({ path, content }): Promise<SaveBoardResult> => {
									if (saveBehavior === "fail") {
										throw new Error("Disk quota exceeded.");
									}
									if (saveBehavior === "readonly") {
										return {
											ok: false,
											reason: "readonly",
											error: "Saving a board requires Use access on the machine.",
										};
									}
									if (saveBehavior === "conflict") {
										return {
											ok: false,
											reason: "conflict",
											error: "Board changed on disk.",
											remoteRevision: "f".repeat(64),
											remoteMtimeMs: Date.now(),
											remoteContent: "## Updated Externally\n\n- [x] Fresh disk card\n",
										};
									}
									currentContent = content;
									currentRev = "e".repeat(64);
									return {
										ok: true,
										path,
										size: content.length,
										mtimeMs: Date.now(),
										revision: currentRev,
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

	// 1. Read-only view when writable === false
	await page.render(<HostedKanban piece={dirtyPiece} />);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-readonly]") !== null, true);
	});
	assert.equal(document.querySelector("[data-kanban-save]") === null, true);
	assert.equal(document.querySelector("[data-kanban-add-lane]") === null, true);

	// 2. Unsupported Markdown opens read-only with diagnostic and Source access
	writable = true;
	currentContent = "## Backlog\n\nUnindented paragraph inside lane.\n\n- [ ] Task\n";
	await page.render(<HostedKanban key="unsupported" piece={dirtyPiece} />);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-unsupported-banner]") !== null, true);
	});
	assert.equal(document.querySelector("[data-kanban-save]") === null, true);

	// 3. Writable board: machine-scoped close, failed save, failed reload keeping conflict, then successful reload
	currentContent = INITIAL_MARKDOWN;
	await page.render(
		<>
			<TabNameReporters
				part={KanbanPane.part}
				pieces={[cleanSamePiece, cleanOtherPiece, dirtyPiece]}
				session={session}
				tabs={area.tabs}
			/>
			<TestSessionTabsProvider value={area.tabs}>
				<HostedKanban key="writable-dirty" piece={dirtyPiece} />
			</TestSessionTabsProvider>
		</>,
	);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-save]") !== null, true);
	});

	// Delete a card to make draft dirty
	await page.user.click(
		within(document.body).getByRole("button", { name: "Actions for card Draft release checklist" }),
	);
	await page.user.click(await within(document.body).findByRole("menuitem", { name: "Delete card" }));
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);
	});

	// Targeted close on `otherMachine` closes ONLY `otherMachine`'s tab, never `machine`'s clean tab or dirty tab!
	await waitFor(() => {
		assert.equal(typeof emitClose, "function");
	});
	emitClose!({ id: 1, target: cleanOtherMachineSpot });
	await waitFor(() => {
		assert.equal(area.closed.length, 1);
	});
	assert.deepEqual(area.closed[0], [sidePaneId(KanbanPane.part, cleanOtherPiece)]);

	// Untargeted close closes clean tabs while leaving dirty tab open!
	emitClose!({ id: 2 });
	await waitFor(() => {
		assert.equal(area.closed.length, 2);
	});
	assert.equal(area.closed[1]!.includes(sidePaneId(KanbanPane.part, dirtyPiece)), false);

	// Failed save reports error and keeps the unsaved draft intact
	saveBehavior = "fail";
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-save]")!);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Disk quota exceeded/);
	});
	assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);

	// External change conflict -> open an inline card edit form, then confirm Reload disk while slow reload is pending:
	// the open form MUST become disabled so no post-confirmation edits can be typed/applied and lost when reload finishes!
	saveBehavior = "conflict";
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-save]")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-conflict]") !== null, true);
	});

	await page.user.click(
		within(document.body).getByRole("button", {
			name: "Actions for card Review [[../shared/ops-roadmap|Ops roadmap]]",
		}),
	);
	await page.user.click(await within(document.body).findByRole("menuitem", { name: "Edit card" }));
	const openFormTextarea = await waitFor(() => {
		const el = document.querySelector<HTMLTextAreaElement>("[data-kanban-card-textarea]");
		assert.ok(el);
		return el;
	});
	await page.user.type(openFormTextarea, " — pre-reload note");
	const preReloadValue = openFormTextarea.value;

	const deferredReload = Promise.withResolvers<KanbanBoardSnapshot>();
	reloadGate = deferredReload.promise;
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-reload-disk]")!);
	await page.user.click(await within(document.body).findByRole("button", { name: "Discard and reload" }));

	// While reload is in flight, both board toolbar AND active inline form controls/handlers are disabled!
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-editable"), "false");
	});
	const editForm = document.querySelector<HTMLElement>("[data-kanban-card-edit]")!;
	assert.equal(openFormTextarea.disabled, true);
	assert.equal(within(editForm).getByRole<HTMLButtonElement>("button", { name: "Apply" }).disabled, true);
	assert.equal(within(editForm).getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled, true);
	// Even synthetic input/keydown/submit events during pending reload are rejected by the handler guards!
	fireEvent.input(openFormTextarea, { target: { value: "post-confirmation edit" } });
	fireEvent.keyDown(openFormTextarea, { key: "Enter" });
	fireEvent.submit(editForm);
	assert.equal(openFormTextarea.value, preReloadValue);
	assert.equal(document.querySelector("[data-kanban-card-edit]") !== null, true);
	assert.equal(document.querySelector("[data-kanban-conflict]") !== null, true);

	// Reject reload -> error is visible, conflict stays mounted, and pre-reload open form re-enables intact!
	deferredReload.reject(new Error("SSH connection dropped during reload."));
	reloadGate = null;
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /SSH connection dropped during reload/);
	});
	assert.equal(openFormTextarea.disabled, false);
	assert.equal(openFormTextarea.value, preReloadValue);
	assert.equal(document.querySelector("[data-kanban-conflict]") !== null, true);
	assert.equal(
		document.querySelector('[data-kanban-lane-title="Backlog"]')?.querySelectorAll("[data-kanban-card-item]").length,
		1,
	);

	// Cancel open card edit, then explicitly Revert after conflict reload error:
	// stale-disk notice stays truthfully visible, AND the now-clean tab allows targeted agent close!
	await page.user.click(within(editForm).getByRole<HTMLButtonElement>("button", { name: "Cancel" }));
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-card-edit]") === null, true);
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-revert]")!);
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') === null, true);
	});
	// Conflict / stale-disk notice remains truthful until Reload disk succeeds, but clean tab can close!
	assert.equal(document.querySelector("[data-kanban-conflict]") !== null, true);
	emitClose!({ id: 25, target: dirtySpot });
	await waitFor(() => {
		assert.equal(area.closed.length, 3);
	});
	assert.deepEqual(area.closed[2], [sidePaneId(KanbanPane.part, dirtyPiece)]);

	// Now succeed reload (direct click since tab is clean!) -> loads newer disk content and clears conflict!
	currentContent = "## Updated Externally\n\n- [x] Fresh disk card\n";
	currentRev = "f".repeat(64);
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-reload-disk]")!);
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-lane-title="Updated Externally"]') !== null, true);
	});
	assert.equal(document.querySelector("[data-kanban-conflict]") === null, true);

	// 4. Revoked Use permission on save transitions pane to Read-only while keeping the local draft,
	// AND still provides confirmed Revert (releasing close protection) and Reload disk (refreshing restored Use)!
	writable = true;
	await page.user.click(within(document.body).getByRole("button", { name: "Add card to Updated Externally" }));
	const addedBox = document.querySelector<HTMLTextAreaElement>("[data-kanban-new-card-input]")!;
	await page.user.type(addedBox, "Keep my unsaved card");
	await page.user.click(within(document.body).getByRole("button", { name: "Add card" }));
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);
	});

	writable = false;
	saveBehavior = "readonly";
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-save]")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-readonly]") !== null, true);
	});
	assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-editable"), "false");
	assert.match(document.body.textContent ?? "", /requires Use access/);
	assert.match(document.body.textContent ?? "", /Keep my unsaved card/);

	// Confirmed Revert in Read-only mode discards the local draft and releases close protection!
	const revertBtn = document.querySelector<HTMLButtonElement>("[data-kanban-revert]")!;
	await page.user.click(revertBtn);
	await page.user.click(await within(document.body).findByRole("button", { name: "Discard and revert" }));
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') === null, true);
	});
	assert.doesNotMatch(document.body.textContent ?? "", /Keep my unsaved card/);

	// Targeted close now succeeds because the reverted tab is clean!
	emitClose!({ id: 30, target: dirtySpot });
	await waitFor(() => {
		assert.equal(area.closed.length, 4);
	});
	assert.deepEqual(area.closed[3], [sidePaneId(KanbanPane.part, dirtyPiece)]);

	// Restoring Use access on the server and clicking Reload disk refreshes writable back to true!
	writable = true;
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-reload-readonly]")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-readonly]") === null, true);
		assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-editable"), "true");
	});

	// 5. UI defense-in-depth against symlink retargeting on reload: if openBoard ever returned a different canonical path B,
	// KanbanBoardEditor refuses to retarget, displays an error, and preserves the mounted board A and local draft!
	await page.user.click(within(document.body).getByRole("button", { name: "Add card to Updated Externally" }));
	const retargetDraftInput = document.querySelector<HTMLTextAreaElement>("[data-kanban-new-card-input]")!;
	await page.user.type(retargetDraftInput, "Protected A draft");
	await page.user.click(within(document.body).getByRole("button", { name: "Add card" }));
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);
	});

	saveBehavior = "conflict";
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-save]")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-conflict]") !== null, true);
	});

	reloadGate = Promise.resolve(
		makeSnapshot(
			"## Victim B\n\n- [ ] Secret B\n",
			"/workspace/boards/team/victim-b.kanban.md",
			true,
			"b".repeat(64),
		),
	);
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-reload-disk]")!);
	await page.user.click(await within(document.body).findByRole("button", { name: "Discard and reload" }));
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /canonical target changed; refusing to retarget/i);
	});
	reloadGate = null;
	assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"), INITIAL_BOARD_PATH);
	assert.match(document.body.textContent ?? "", /Protected A draft/);
	assert.doesNotMatch(document.body.textContent ?? "", /Victim B|Secret B/);
});

it("verifies canonical route formatting, folder-change immunity, form contention, focus return, last-lane archive guard, refused route clear and live Send guard", async () => {
	// 1. Shows.showPart string and KanbanSpot canonicalize to the exact same segmented route piece
	const spot: KanbanSpot = { machine, path: INITIAL_BOARD_PATH };
	assert.deepEqual(
		kanbanPaneRoute.format(encodeKanbanShowSpot(spot) as unknown as KanbanSpot),
		kanbanPaneRoute.format(spot),
	);
	assert.deepEqual(kanbanPaneRoute.format("" as unknown as KanbanSpot), []);

	const agentThing = ids.thing("agent", AgentKind);
	const locationCell = standInValue({
		machine,
		folder: "/workspace/boards" as FolderPath,
	});
	const emptyList = constant({ rows: [], moreAfter: false });
	const noAgentWrite = async () => {
		throw forbidden("Read-only in test");
	};

	let openBoardCalls = 0;
	let resolveTargetCalls = 0;
	const openedPaths: string[] = [];
	const savedPaths: string[] = [];
	let allowResolve = true;
	let routeBehavior: "normal" | "missing" | "retarget" | "refused" = "normal";
	const initialTemplate =
		"## Only Active Lane\n\n- [ ] Card A [[slow-link]]\n- [ ] Card B\n\n---\n\n## Archive\n\n- [x] Old\n";
	let boardMarkdown = initialTemplate;
	const VALID_B_PATH = "/workspace/boards/team/valid-b.kanban.md";
	let boardBMarkdown = "## Valid B Lane\n\n- [ ] Card B1\n- [ ] Card B2\n";
	const hungTransportGate = Promise.withResolvers<{
		kind: "board";
		machine: typeof machine;
		resolvedPath: string;
	}>();
	const slowCandidateTypeGate = Promise.withResolvers<{
		kind: "board";
		machine: typeof machine;
		resolvedPath: string;
	}>();
	const slowCandidateOpenGate = Promise.withResolvers<{
		kind: "board";
		machine: typeof machine;
		resolvedPath: string;
	}>();
	const slowAGate = Promise.withResolvers<{ kind: "board"; machine: typeof machine; resolvedPath: string }>();
	const slowSecondGate = Promise.withResolvers<{ kind: "board"; machine: typeof machine; resolvedPath: string }>();
	const slowLinkGate = Promise.withResolvers<{ kind: "board"; machine: typeof machine; resolvedPath: string }>();
	const delayedCGate = Promise.withResolvers<{ kind: "board"; machine: typeof machine; resolvedPath: string }>();
	const sentPayloads: unknown[] = [];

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
						name: "Kanban",
						things: [{ thing: agentThing, kind: AgentKind.name, name: "Agent", ticks: ["read"] }],
					},
				],
			},
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.kanban", facet: kanbanWeb }],
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_FEED,
				sendStandIn(session, (call) => {
					sentPayloads.push(call);
				}),
				standIn(AgentKind, ({ self }) => ({
					main: constant(ROOT_MAIN),
					model: constant(null),
					location: locationCell.watch(self),
					settings: emptyList,
					conversations: emptyList,
					subagents: emptyList,
					archivedSubagents: emptyList,
					moveLocation: noAgentWrite,
					setModel: noAgentWrite,
					setCompaction: noAgentWrite,
					setMain: noAgentWrite,
					addAgent: noAgentWrite,
					setTools: noAgentWrite,
					archiveAgent: noAgentWrite,
				})),
				{
					serve: (host) => {
						host.serve(
							KanbanService,
							() => ({
								findFiles: async () => ({
									machine,
									rootFolder: "/workspace",
									items: [
										{
											path: "/workspace/boards/team/slow-cand-type.kanban.md",
											displayPath: "boards/team/slow-cand-type.kanban.md",
											kind: "file" as const,
										},
										{
											path: "/workspace/boards/team/slow-cand-open.kanban.md",
											displayPath: "boards/team/slow-cand-open.kanban.md",
											kind: "file" as const,
										},
									],
									truncated: false,
								}),
								resolveTarget: async ({ target }) => {
									resolveTargetCalls += 1;
									if (!allowResolve || target.endsWith("refused.kanban.md") || routeBehavior === "refused") {
										throw forbidden("Access revoked.");
									}
									if (routeBehavior === "missing" && target === INITIAL_BOARD_PATH) {
										return { kind: "missing" as const, machine, resolvedPath: INITIAL_BOARD_PATH };
									}
									if (routeBehavior === "retarget" && target === INITIAL_BOARD_PATH) {
										return {
											kind: "board" as const,
											machine,
											resolvedPath: "/workspace/boards/team/retargeted-b.kanban.md",
										};
									}
									if (target.endsWith("alias-to-b.kanban.md")) {
										return {
											kind: "board" as const,
											machine,
											resolvedPath: VALID_B_PATH,
										};
									}
									if (target.endsWith("hung-transport.kanban.md")) {
										return hungTransportGate.promise;
									}
									if (target.endsWith("slow-cand-type.kanban.md")) {
										return slowCandidateTypeGate.promise;
									}
									if (target.endsWith("slow-cand-open.kanban.md")) {
										return slowCandidateOpenGate.promise;
									}
									if (target.endsWith("slow-a.kanban.md")) {
										return slowAGate.promise;
									}
									if (target.endsWith("slow-second.kanban.md")) {
										return slowSecondGate.promise;
									}
									if (target === "slow-link") {
										return slowLinkGate.promise;
									}
									if (target.endsWith("delayed-c.kanban.md")) {
										return delayedCGate.promise;
									}
									return { kind: "board" as const, machine, resolvedPath: target };
								},
								openBoard: async ({ path }) => {
									openBoardCalls += 1;
									if (!allowResolve) throw forbidden("Access revoked.");
									openedPaths.push(path);
									const md = path === VALID_B_PATH ? boardBMarkdown : boardMarkdown;
									return makeSnapshot(md, path, true, "1".repeat(64));
								},
								saveBoard: async ({ path, content }): Promise<SaveBoardResult> => {
									savedPaths.push(path);
									if (path === VALID_B_PATH) {
										boardBMarkdown = content;
									} else {
										boardMarkdown = content;
									}
									return {
										ok: true,
										path,
										size: content.length,
										mtimeMs: Date.now(),
										revision: "2".repeat(64),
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

	const piece = [machine, ...pathSegments(INITIAL_BOARD_PATH)];
	await page.render(<HostedKanban piece={piece} width="100%" />);
	await waitFor(() => {
		assert.equal(document.querySelectorAll("[data-kanban-lane]").length, 1);
	});
	const callsAfterMount = openBoardCalls;
	assert.equal(callsAfterMount >= 1, true);

	// 2. Last active lane cannot be deleted when an Archive section exists
	await page.user.click(within(document.body).getByRole("button", { name: "Actions for lane Only Active Lane" }));
	const deleteLaneItem = await within(document.body).findByRole("menuitem", { name: "Delete lane" });
	assert.equal(deleteLaneItem.getAttribute("aria-disabled"), "true");
	await page.user.keyboard("{Escape}");

	// 3. Escape from Add card and Add lane returns focus to the initiating button, never BODY
	const addCardBtn = within(document.body).getByRole("button", { name: "Add card to Only Active Lane" });
	await page.user.click(addCardBtn);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-new-card-input]") !== null, true);
	});
	await page.user.keyboard("{Escape}");
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-new-card-input]") === null, true);
	});
	await waitFor(() => {
		assert.equal(document.activeElement?.getAttribute("aria-label"), "Add card to Only Active Lane");
	});

	const addLaneBtn = document.querySelector<HTMLButtonElement>("[data-kanban-add-lane]")!;
	await page.user.click(addLaneBtn);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-new-lane-input]") !== null, true);
	});
	await page.user.keyboard("{Escape}");
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-new-lane-input]") === null, true);
	});
	await waitFor(() => {
		assert.equal(document.activeElement?.hasAttribute("data-kanban-add-lane"), true);
	});

	// 4. Live conversation folder & machine change must NOT re-run openBoard or clear an open card edit form!
	await page.user.click(within(document.body).getByRole("button", { name: "Actions for card Card A [[slow-link]]" }));
	await page.user.click(await within(document.body).findByRole("menuitem", { name: "Edit card" }));
	const cardATextarea = await waitFor(() => {
		const el = document.querySelector<HTMLTextAreaElement>("[data-kanban-card-textarea]");
		assert.ok(el);
		return el;
	});
	await page.user.type(cardATextarea, " — unsaved form text");
	handledKey(cardATextarea);
	assert.ok(document.activeElement === cardATextarea && cardATextarea.isConnected);

	locationCell.set({ machine, folder: "/workspace/other-folder" as FolderPath });
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-observed-folder]")?.getAttribute("data-observed-folder"),
			"/workspace/other-folder",
		);
	});
	locationCell.set({ machine: otherMachine, folder: "/remote/folder" as FolderPath });
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-observed-machine]")?.getAttribute("data-observed-machine"),
			otherMachine,
		);
	});
	assert.equal(openBoardCalls, callsAfterMount);
	assert.match(
		document.querySelector<HTMLTextAreaElement>("[data-kanban-card-textarea]")?.value ?? "",
		/Card A \[\[slow-link\]\] — unsaved form text/,
	);

	// 5. Form contention: pressing `e` on Card B's grip refuses replacement, warns, and keeps Card A's textarea focused & intact!
	const cardBGrip = within(document.body).getByRole("button", { name: "Card Card B" });
	cardBGrip.focus();
	await page.user.keyboard("e");
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Apply or cancel the open card or lane edit first/);
	});
	assert.match(
		document.querySelector<HTMLTextAreaElement>("[data-kanban-card-textarea]")?.value ?? "",
		/Card A \[\[slow-link\]\] — unsaved form text/,
	);
	assert.equal(document.activeElement === cardATextarea, true);

	// Cancel Card A edit -> focus returns to Card A's grip!
	await page.user.keyboard("{Escape}");
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-card-textarea]") === null, true);
	});
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Card Card A [[slow-link]]");

	// 5b. Live language changes while dirty under external delete, symlink retarget, and access refusal must NEVER
	// re-run restored-route resolution or unmount/discard the unsaved draft!
	const cardBCheck = within(document.body).getByRole("checkbox", { name: 'Mark "Card B" complete' });
	await page.user.click(cardBCheck);
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);
	});
	const readTGen = () =>
		Number(document.querySelector("[data-observed-t-gen]")?.getAttribute("data-observed-t-gen") ?? "0");
	let prevTGen = await waitFor(() => {
		const gen = readTGen();
		assert.equal(gen >= 1, true);
		return gen;
	});
	const resolveCallsBeforeLang = resolveTargetCalls;

	routeBehavior = "missing";
	page.setLanguage("en-GB");
	prevTGen = await waitFor(() => {
		const gen = readTGen();
		assert.equal(gen > prevTGen, true);
		return gen;
	});
	assert.equal(resolveTargetCalls, resolveCallsBeforeLang);
	assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"), INITIAL_BOARD_PATH);
	assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);

	routeBehavior = "retarget";
	page.setLanguage("en-AU");
	prevTGen = await waitFor(() => {
		const gen = readTGen();
		assert.equal(gen > prevTGen, true);
		return gen;
	});
	assert.equal(resolveTargetCalls, resolveCallsBeforeLang);
	assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"), INITIAL_BOARD_PATH);
	assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);

	routeBehavior = "refused";
	page.setLanguage("en-US");
	await waitFor(() => {
		assert.equal(readTGen() > prevTGen, true);
	});
	assert.equal(resolveTargetCalls, resolveCallsBeforeLang);
	assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"), INITIAL_BOARD_PATH);
	assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);
	routeBehavior = "normal";

	// 5c. Guarded-route pending B recovery on BOTH Revert and Save:
	// (i) A is dirty -> external navigation to valid B keeps editor + finder on A and warns;
	//     clicking Revert immediately opens pending B and updates finder to B!
	const validBPiece = [machine, ...pathSegments(VALID_B_PATH)];
	await page.render(<HostedKanban piece={validBPiece} width="100%" />);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Save or revert your changes before replacing this board/);
	});
	assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"), INITIAL_BOARD_PATH);
	assert.equal(
		document.querySelector<HTMLInputElement>('input[aria-label="Find a .kanban.md board…"]')?.value,
		INITIAL_BOARD_PATH,
	);
	assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-revert]")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"), VALID_B_PATH);
	});
	assert.equal(
		document.querySelector<HTMLInputElement>('input[aria-label="Find a .kanban.md board…"]')?.value,
		VALID_B_PATH,
	);
	assert.equal(document.querySelector('[data-kanban-lane-title="Valid B Lane"]') !== null, true);

	// (ii) Now make B dirty -> external navigation back to valid A keeps editor + finder on B;
	//      clicking Save writes B to VALID_B_PATH and immediately opens pending A!
	await page.user.click(within(document.body).getByRole("checkbox", { name: 'Mark "Card B1" complete' }));
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);
	});
	await page.render(<HostedKanban piece={piece} width="100%" />);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Save or revert your changes before replacing this board/);
	});
	assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"), VALID_B_PATH);
	assert.equal(
		document.querySelector<HTMLInputElement>('input[aria-label="Find a .kanban.md board…"]')?.value,
		VALID_B_PATH,
	);

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-save]")!);
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"),
			INITIAL_BOARD_PATH,
		);
	});
	assert.equal(savedPaths.at(-1), VALID_B_PATH);
	assert.equal(
		document.querySelector<HTMLInputElement>('input[aria-label="Find a .kanban.md board…"]')?.value,
		INITIAL_BOARD_PATH,
	);
	boardMarkdown = initialTemplate;

	// (iii) Even an external route update to a refused target while dirty freezes A until reverted!
	await page.user.click(within(document.body).getByRole("checkbox", { name: 'Mark "Card B" complete' }));
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);
	});
	const refusedPiece = [machine, ...pathSegments("/workspace/boards/team/refused.kanban.md")];
	await page.render(<HostedKanban piece={refusedPiece} width="100%" />);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Access revoked/);
	});
	assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"), INITIAL_BOARD_PATH);
	assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);

	// Restore original piece, wait for route verification commit to finish, and revert so the board is clean again
	await page.render(<HostedKanban piece={piece} width="100%" />);
	await waitFor(() => {
		assert.doesNotMatch(document.body.textContent ?? "", /Loading board|Access revoked/);
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-kanban-revert]")!);
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') === null, true);
	});

	// 6. SendToAgent live source access guard: open preview while readable, revoke source access, click Send -> refused!
	await page.user.click(within(document.body).getByRole("button", { name: /Send to agent/i }));
	const preview = await within(document.body).findByRole("dialog", { name: /Send to agent/i });
	await waitFor(() => {
		assert.match(preview.querySelector("[data-pane-send-preview]")?.textContent ?? "", /Only Active Lane|Lanes: 1/);
	});
	const submitSendBtn = within(preview).getByRole<HTMLButtonElement>("button", { name: "Send" });
	// The board already contains the lane name while the preview is still being positioned.
	const sendPosition = () => {
		const { x, y, width, height } = submitSendBtn.getBoundingClientRect();
		assert.ok(
			!submitSendBtn.disabled && submitSendBtn.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
		);
		return [x, y, width, height];
	};
	await waitFor(async () => {
		const position = sendPosition();
		for (let frame = 0; frame < 2; frame++) {
			await new Promise(requestAnimationFrame);
			assert.deepEqual(sendPosition(), position);
		}
	});
	allowResolve = false;
	await page.user.click(submitSendBtn);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /The board changed or access was lost/);
	});
	assert.equal(sentPayloads.length, 0);
	allowResolve = true;
	await page.user.keyboard("{Escape}");

	// 7. Same-machine route change to a refused target on a CLEAN board clears the previous board instead of leaving stale content!
	await page.render(<HostedKanban piece={refusedPiece} width="100%" />);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Access revoked/);
	});
	assert.equal(document.querySelector("[data-kanban-board]") === null, true);

	// 7b. Restored canonical route after external retarget `A -> B` is REJECTED before opening B
	// so tab/finder A can never silently load or overwrite B!
	routeBehavior = "retarget";
	const openedCountBeforeRetarget = openedPaths.length;
	await page.render(<HostedKanban key="restored-retarget" piece={piece} width="100%" />);
	await waitFor(() => {
		assert.match(
			document.body.textContent ?? "",
			/canonical target changed through a symbolic link; refusing to retarget/i,
		);
	});
	assert.equal(document.querySelector("[data-kanban-board]") === null, true);
	assert.equal(openedPaths.length, openedCountBeforeRetarget);
	assert.equal(openedPaths.includes("/workspace/boards/team/retargeted-b.kanban.md"), false);
	routeBehavior = "normal";

	// 7c. Legitimate explicit picker alias resolution (`alias-to-b.kanban.md` -> `VALID_B_PATH`) in a tabbed pane
	// canonicalizes BOTH the tab route and finder input to `VALID_B_PATH` before opening!
	locationCell.set({ machine, folder: "/workspace/boards" as FolderPath });
	await page.render(<StatefulTabbedKanban initialPiece={piece} key="tabbed-alias" />);
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"),
			INITIAL_BOARD_PATH,
		);
	});
	const tabbedFinderInput = document.querySelector<HTMLInputElement>('input[aria-label="Find a .kanban.md board…"]')!;
	await page.user.clear(tabbedFinderInput);
	await page.user.type(tabbedFinderInput, "/workspace/boards/team/alias-to-b.kanban.md");
	await page.user.click(within(document.body).getByRole("button", { name: "Open" }));
	await waitFor(() => {
		assert.equal(document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"), VALID_B_PATH);
	});
	assert.equal(tabbedFinderInput.value, VALID_B_PATH);
	assert.equal(
		document.querySelector("[data-observed-route-piece]")?.getAttribute("data-observed-route-piece"),
		[machine, ...pathSegments(VALID_B_PATH)].join("/"),
	);

	// 8. Unified cross-source navigation ordering, onChange cancellation & LoadingStatus cleanup:
	// - Clicking a slow dropdown candidate sets LoadingStatus; typing a new query immediately cancels it & clears LoadingStatus!
	// - Clicking a slow dropdown candidate and superseding via typed Open clears LoadingStatus once the newer Open finishes!
	// - Clicking a slow board link (`[[slow-link]]`) and opening another board via picker cancels the older link!
	locationCell.set({ machine, folder: "/workspace/boards" as FolderPath });
	await page.render(<HostedKanban key="picker-race" piece={[]} width="100%" />);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-observed-machine]")?.getAttribute("data-observed-machine"), machine);
	});
	const finderInput = document.querySelector<HTMLInputElement>('input[aria-label="Find a .kanban.md board…"]')!;
	const openPickerBtn = within(document.body).getByRole("button", { name: "Open" });

	// 8a. Unresponsive transport on typed Open + Escape caller abort clears LoadingStatus immediately via per-slot nav.cancel()!
	await page.user.type(finderInput, "/workspace/boards/team/hung-transport.kanban.md");
	await page.user.click(openPickerBtn);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Loading board/);
	});
	finderInput.focus();
	await page.user.keyboard("{Escape}");
	await waitFor(() => {
		assert.doesNotMatch(document.body.textContent ?? "", /Loading board/);
	});
	// Settle the hung fixture RPC after verifying LoadingStatus already cleared; late reply must NOT navigate!
	hungTransportGate.resolve({
		kind: "board",
		machine,
		resolvedPath: "/workspace/boards/team/hung-transport.kanban.md",
	});
	await Promise.resolve();
	assert.equal(document.querySelector("[data-kanban-board]") === null, true);

	// 8b. Pick slow-cand-type, then type a new query -> LoadingStatus clears immediately and late slow-cand-type cannot navigate!
	await page.user.clear(finderInput);
	finderInput.focus();
	await page.user.keyboard("{ArrowDown}");
	const candTypeOpt = await within(document.body).findByRole("option", {
		name: /slow-cand-type\.kanban\.md/,
	});
	await page.user.click(candTypeOpt);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Loading board/);
	});
	await page.user.type(finderInput, "x");
	await waitFor(() => {
		assert.doesNotMatch(document.body.textContent ?? "", /Loading board/);
	});
	slowCandidateTypeGate.resolve({
		kind: "board",
		machine,
		resolvedPath: "/workspace/boards/team/slow-cand-type.kanban.md",
	});
	await Promise.resolve();
	assert.equal(document.querySelector("[data-kanban-board]") === null, true);

	// 8c. Pick slow-cand-open, supersede with typed slow-a, then supersede with slow-second (aborts slow-a's caller context
	// without aborting slow-second!), then resolve slow-second -> opens slow-second cleanly!
	await page.user.clear(finderInput);
	finderInput.focus();
	await page.user.keyboard("{ArrowDown}");
	const candOpenOpt = await within(document.body).findByRole("option", {
		name: /slow-cand-open\.kanban\.md/,
	});
	await page.user.click(candOpenOpt);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Loading board/);
	});

	await page.user.clear(finderInput);
	await page.user.type(finderInput, "/workspace/boards/team/slow-a.kanban.md");
	await page.user.click(openPickerBtn);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Loading board/);
	});

	await page.user.clear(finderInput);
	await page.user.type(finderInput, "/workspace/boards/team/slow-second.kanban.md");
	await page.user.click(openPickerBtn);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Loading board/);
	});
	slowSecondGate.resolve({
		kind: "board",
		machine,
		resolvedPath: "/workspace/boards/team/slow-second.kanban.md",
	});
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"),
			"/workspace/boards/team/slow-second.kanban.md",
		);
	});

	const postSecondFinder = document.querySelector<HTMLInputElement>('input[aria-label="Find a .kanban.md board…"]')!;
	await page.user.clear(postSecondFinder);
	await page.user.type(postSecondFinder, "/workspace/boards/team/fast-b.kanban.md");
	await page.user.click(within(document.body).getByRole("button", { name: "Open" }));
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"),
			"/workspace/boards/team/fast-b.kanban.md",
		);
	});
	await waitFor(() => {
		assert.doesNotMatch(document.body.textContent ?? "", /Loading board/);
	});

	slowCandidateOpenGate.resolve({
		kind: "board",
		machine,
		resolvedPath: "/workspace/boards/team/slow-cand-open.kanban.md",
	});
	slowAGate.resolve({
		kind: "board",
		machine,
		resolvedPath: "/workspace/boards/team/slow-a.kanban.md",
	});
	await Promise.resolve();
	assert.equal(
		document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"),
		"/workspace/boards/team/fast-b.kanban.md",
	);

	// 8c. Click slow board link `[[slow-link]]`, supersede with picker `fast-d.kanban.md` -> late `slow-link` cannot override!
	await page.user.click(within(document.body).getByRole("button", { name: "Open board slow-link" }));
	const nextFinderInput = document.querySelector<HTMLInputElement>('input[aria-label="Find a .kanban.md board…"]')!;
	await page.user.clear(nextFinderInput);
	await page.user.type(nextFinderInput, "/workspace/boards/team/fast-d.kanban.md");
	await page.user.click(within(document.body).getByRole("button", { name: "Open" }));
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"),
			"/workspace/boards/team/fast-d.kanban.md",
		);
	});
	slowLinkGate.resolve({
		kind: "board",
		machine,
		resolvedPath: "/workspace/boards/team/slow-link.kanban.md",
	});
	await Promise.resolve();
	assert.equal(
		document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"),
		"/workspace/boards/team/fast-d.kanban.md",
	);

	// 9. Delayed picker resolution completing AFTER user dirties the currently open board must NOT discard the new draft!
	await page.user.clear(nextFinderInput);
	await page.user.type(nextFinderInput, "/workspace/boards/team/delayed-c.kanban.md");
	await page.user.click(within(document.body).getByRole("button", { name: "Open" }));

	// Make current board (`fast-d.kanban.md`) dirty while `delayed-c` is still resolving
	const cardACheck = within(document.body).getByRole("checkbox", {
		name: 'Mark "Card A [[slow-link]]" complete',
	});
	await page.user.click(cardACheck);
	await waitFor(() => {
		assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);
	});

	delayedCGate.resolve({
		kind: "board",
		machine,
		resolvedPath: "/workspace/boards/team/delayed-c.kanban.md",
	});
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Save or revert your changes before replacing this board/);
	});
	assert.equal(
		document.querySelector("[data-kanban-board]")?.getAttribute("data-kanban-board"),
		"/workspace/boards/team/fast-d.kanban.md",
	);
	assert.equal(document.querySelector('[data-kanban-status="dirty"]') !== null, true);
});
