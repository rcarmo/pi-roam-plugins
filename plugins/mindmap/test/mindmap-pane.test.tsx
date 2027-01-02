// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as ctx,
	deny,
	type FolderPath,
	forbidden,
	invalid,
	pathSegments,
} from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute, useMessages } from "@earendil-works/pi-roam/v1/web";
import { FilePane, type FileViewerProps } from "@earendil-works/pi-roam/v1/web/files";
import { type SessionSide, SessionSideProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { assertCloseReporters, CloseReady } from "../../../shared/pane-close/test/close-request.tsx";
import {
	sidePaneId,
	TabNameReporters,
	TestSessionTabsProvider,
	tabArea,
} from "../../../shared/pane-close/test/tabs.tsx";
import { fixturePage, type StandIn, standIn, standInValue } from "../../../shared/test/component.ts";
import { handledKey } from "../../../shared/test/handled-key.ts";
import { machineDirectoryStandIn } from "../../../shared/test/machines.ts";
import { writePreference } from "../../../shared/test/preferences.node.ts";
import {
	MINDMAP_MAX_DEPTH,
	type MindmapMotion,
	type MindmapNode,
	MindmapPaneClose,
	type MindmapPaneCloseEvent,
	MindmapRoom,
	type MindmapSaveResult,
	MindmapService,
	messages,
	parseMindmapYaml,
	serializeMindmapYaml,
} from "../contract.ts";
import { MindmapPane, mindmapPaneRoute } from "../contract.web.ts";
import { useFilePreviewSession } from "../file-location.ts";
import { MindmapFilePreview } from "../file-preview.tsx";
import { navigationCommands } from "../navigation-keys.ts";
import mindmapWeb, { MindmapIcon, MindmapSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const session = ids.session("mindmap-session");
const machine = ids.thing("dev-machine", Machine);
const otherMachine = ids.thing("other-machine", Machine);
const agentThing = ids.thing("session-agent", AgentKind);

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

// Isolated editor cases deliberately do not share a live room; collaboration has its own real browser case.
const OFFLINE_ROOM: StandIn = {
	serve: (host) => {
		host.serve(
			MindmapRoom,
			(_params, _p, _grant, self) => ({
				snapshot: () => constant(null),
				here: () => constant([]),
				activity: () => constant([]),
				motion: () => self.events<MindmapMotion>(),
				look: async () => null,
				leave: async () => null,
				point: async () => null,
				stageGuide: async () => "unused",
				guide: async () => null,
				inspect: async () => ({ here: [], activity: [] }),
			}),
			{ admit: () => constant(deny("No live room in this fixture.")) },
		);
	},
};

function makeRev(seed: number): string {
	return seed.toString(16).padStart(64, "a");
}

// The page driver has no F2 spelling. Dispatch it at the actual focus after Pi has mounted
// the command handlers for the newly focused card (a separate browser input task).
async function pressEditKey() {
	await sleep(0);
	const card = document.activeElement;
	assert.ok(card);
	assert.ok(card.matches('[role=treeitem][tabindex="0"]'));
	fireEvent.keyDown(card, { key: "F2", code: "F2" });
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

const seenTranslators = new Set<unknown>();
function TranslatorIdentityProbe() {
	const { t } = useMessages(messages);
	seenTranslators.add(t);
	return <span data-translator-identities={String(seenTranslators.size)} hidden />;
}

function HostedMindmapPane({
	piece,
	onPieceChange = () => {},
}: {
	readonly piece: readonly string[];
	readonly onPieceChange?: (next: readonly string[]) => void;
}) {
	const route = useHostedRoute(mindmapPaneRoute, piece, onPieceChange);
	return (
		<div style={{ width: "100%", height: "640px", display: "flex" }}>
			<MindmapSidePane conversation={ROOT_CONVERSATION} route={route} session={session} />
		</div>
	);
}

it("edits nodes and cross-links safely, preserves Tab navigation, aborts pointercancel, guards dblclick & delete-while-editing, and exports SVG & PNG", async () => {
	const mapPath = "/workspace/architecture.mindmap.yaml";
	let diskYaml = [
		"version: 1",
		"layout: horizontal-tree",
		"root:",
		"  id: root",
		'  text: "**Core** `api` <script>window.__mmXss=1</script><img src=x onerror=window.__mmXss=2>"',
		"  children:",
		"    - id: alpha",
		"      text: Alpha service",
		"      side: right",
		"      children:",
		"        - id: alpha-sub",
		"          text: Alpha worker",
		"    - id: beta",
		"      text: Beta store",
		"      side: left",
		"",
	].join("\n");
	let revCounter = 1;
	let currentRev = makeRev(revCounter);
	const savedWrites: { content: string; expectedRevision: string }[] = [];

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Mindmap" }],
			},
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_ROOM,
				{
					serve: (host) => {
						host.serve(
							MindmapService,
							() => ({
								openTarget: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								changeMap: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								findFiles: async () => ({
									machine,
									rootFolder: "/workspace",
									items: [
										{
											path: mapPath,
											displayPath: "architecture.mindmap.yaml",
											kind: "file" as const,
										},
									],
									truncated: false,
								}),
								resolveTarget: async ({ path }) => ({
									machine,
									resolvedPath: path.startsWith("/") ? path : `/workspace/${path}`,
									kind: "mindmap" as const,
								}),
								readFile: async ({ path }) => {
									const parsed = parseMindmapYaml(diskYaml);
									return {
										machine,
										path,
										content: diskYaml,
										size: diskYaml.length,
										mtimeMs: 1000,
										revision: currentRev,
										writable: true,
										valid: parsed.ok,
										diagnostics: parsed.ok ? [] : [...parsed.diagnostics],
									};
								},
								saveFile: async ({ content, expectedRevision }) => {
									savedWrites.push({ content, expectedRevision });
									diskYaml = content;
									revCounter += 1;
									currentRev = makeRev(revCounter);
									return {
										ok: true as const,
										path: mapPath,
										size: content.length,
										mtimeMs: 2000 + revCounter,
										revision: currentRev,
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.mindmap", facet: mindmapWeb }],
		},
		ctx,
	);

	try {
		await page.behavior.setViewport(DESKTOP, "light");
		const piece = [machine, ...pathSegments(mapPath)];
		page.render(
			<>
				<MindmapIcon aria-label="Mindmap icon" size={20} />
				<HostedMindmapPane piece={piece} />
			</>,
		);

		await waitFor(() => {
			assert.ok(document.querySelector('[data-node-id="root"]'));
		});

		// Opening the file makes zero writes, renders Markdown formatting, and never executes raw HTML
		assert.equal(savedWrites.length, 0);
		const rootCard = document.querySelector<HTMLElement>('[data-node-id="root"]')!;
		assert.ok(rootCard.querySelector("strong"));
		assert.ok(rootCard.querySelector("code"));
		assert.equal((window as unknown as { __mmXss?: number }).__mmXss, undefined);
		assert.ok(!rootCard.querySelector("script"));
		assert.ok(!rootCard.querySelector("img"));

		// Tab and Shift+Tab must NOT trap focus, preventDefault, or create/promote nodes!
		rootCard.focus();
		const tabNotPrevented = fireEvent.keyDown(rootCard, { key: "Tab" });
		assert.equal(tabNotPrevented, true);
		const alphaInitial = document.querySelector<HTMLElement>('[data-node-id="alpha-sub"]')!;
		alphaInitial.focus();
		const shiftTabNotPrevented = fireEvent.keyDown(alphaInitial, { key: "Tab", shiftKey: true });
		assert.equal(shiftTabNotPrevented, true);
		assert.equal(document.querySelectorAll('[role="treeitem"]').length, 4);
		assert.equal(savedWrites.length, 0);

		// Ctrl+Enter creates child node -> F2 edits -> double-click inside textarea does NOT reset draft!
		rootCard.focus();
		await page.user.keyboard("{Control>}{Enter}{/Control}");
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 5);
		});

		const activeCreated = document.activeElement as HTMLElement;
		assert.equal(activeCreated?.getAttribute("role"), "treeitem");
		const createdId = activeCreated.getAttribute("data-node-id")!;

		await pressEditKey();
		const editor = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>(`[data-node-editor="${createdId}"]`);
			assert.ok(el);
			return el;
		});
		fireEvent.change(editor, { target: { value: "Gamma queue" } });
		// Double-clicking inside textarea (e.g. word selection) must NOT reset `editingDraft`!
		fireEvent.doubleClick(editor);
		assert.equal(editor.value, "Gamma queue");

		fireEvent.keyDown(editor, { key: "Enter" });
		await waitFor(() => {
			assert.ok(savedWrites.some((w) => w.content.includes("Gamma queue")));
		});
		assert.equal(document.activeElement?.getAttribute("data-node-id"), createdId);

		// While an inline rename is open, competing toolbar & collapse actions are disabled, AND oversized edits keep the draft open!
		const tempSiblingParent = document.querySelector<HTMLElement>(`[data-node-id="${createdId}"]`)!;
		tempSiblingParent.focus();
		await page.user.keyboard("{Shift>}{Enter}{/Shift}");
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 6);
		});
		const tempId = (document.activeElement as HTMLElement).getAttribute("data-node-id")!;
		await pressEditKey();
		const tempTextarea = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>(`[data-node-editor="${tempId}"]`);
			assert.ok(el);
			return el;
		});
		assert.equal(document.querySelector<HTMLButtonElement>("[data-mindmap-add-child]")?.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>("[data-mindmap-add-sibling]")?.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>("[data-mindmap-delete-node]")?.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-node-collapse="alpha"]')?.disabled, true);

		// Oversized (> 2 MiB) inline edit surfaces ErrorLine while preserving `<textarea>` and its draft!
		const hugeDraft = `Oversized-${"z".repeat(2 * 1024 * 1024 + 32)}`;
		fireEvent.change(tempTextarea, { target: { value: hugeDraft } });
		fireEvent.keyDown(tempTextarea, { key: "Enter" });
		await waitFor(() => {
			assert.ok(document.body.textContent?.includes("size limit"));
		});
		assert.ok(document.querySelector(`[data-node-editor="${tempId}"]`));
		assert.equal(tempTextarea.value.startsWith("Oversized-zzz"), true);

		// Cancel oversized edit via Escape, then delete the temporary node and navigate left to `root`
		fireEvent.keyDown(tempTextarea, { key: "Escape" });
		await waitFor(() => {
			assert.ok(!document.querySelector(`[data-node-editor="${tempId}"]`));
		});
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-delete-node]")!);
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 5);
		});
		const focusedAfterDel = document.activeElement as HTMLElement;
		assert.equal(focusedAfterDel?.getAttribute("role"), "treeitem");
		fireEvent.keyDown(focusedAfterDel, { key: "ArrowLeft" });
		await waitFor(
			() => {
				assert.equal(document.activeElement?.getAttribute("data-node-id"), "root");
			},
			{ timeout: 3000 },
		);

		// Undo & Redo via keyboard
		const nodeAfterEdit = document.querySelector<HTMLElement>(`[data-node-id="${createdId}"]`)!;
		fireEvent.keyDown(nodeAfterEdit, { key: "z", ctrlKey: true });
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 6);
		});
		fireEvent.keyDown(document.querySelector<HTMLElement>(`[data-node-id="${createdId}"]`)!, {
			key: "z",
			ctrlKey: true,
			shiftKey: true,
		});
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 5);
		});

		// `pointercancel` aborts both node reparent/move drag AND `Ctrl+drag` cross-link without mutating!
		const writesBeforeCancel = savedWrites.length;
		const alphaForCancel = document.querySelector<HTMLElement>('[data-node-id="alpha"]')!;
		const betaForCancel = document.querySelector<HTMLElement>('[data-node-id="beta"]')!;
		const aBox = alphaForCancel.getBoundingClientRect();
		const bBox = betaForCancel.getBoundingClientRect();

		fireEvent.pointerDown(alphaForCancel, {
			button: 0,
			pointerId: 31,
			clientX: aBox.left + aBox.width / 2,
			clientY: aBox.top + aBox.height / 2,
		});
		fireEvent.pointerMove(window, {
			pointerId: 31,
			clientX: bBox.left + bBox.width / 2,
			clientY: bBox.top + bBox.height / 2,
		});
		fireEvent.pointerCancel(window, { pointerId: 31 });

		fireEvent.pointerDown(alphaForCancel, {
			button: 0,
			ctrlKey: true,
			pointerId: 32,
			clientX: aBox.left + aBox.width / 2,
			clientY: aBox.top + aBox.height / 2,
		});
		fireEvent.pointerMove(window, {
			pointerId: 32,
			clientX: bBox.left + bBox.width / 2,
			clientY: bBox.top + bBox.height / 2,
		});
		fireEvent.pointerCancel(window, { pointerId: 32 });
		assert.equal(document.querySelectorAll("[data-crosslink]").length, 0);
		assert.equal(savedWrites.length, writesBeforeCancel);

		// Keyboard-accessible reparenting via Move to… Popover (excludes descendants to prevent cycles)
		const alphaCard = document.querySelector<HTMLElement>('[data-node-id="alpha"]')!;
		await page.user.click(alphaCard);
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-move-trigger]")!);
		await waitFor(
			() => {
				assert.ok(document.querySelector('[data-mindmap-move-option="beta"]'));
			},
			{ timeout: 3000 },
		);
		assert.ok(!document.querySelector('[data-mindmap-move-option="alpha-sub"]'));
		await page.user.click(document.querySelector<HTMLElement>('[data-mindmap-move-option="beta"]')!);
		await waitFor(
			() => {
				const parsed = parseMindmapYaml(diskYaml);
				assert.equal(parsed.ok, true);
				if (parsed.ok) {
					const beta = parsed.document.root.children.find((c) => c.id === "beta");
					assert.equal(
						beta?.children.some((c) => c.id === "alpha"),
						true,
					);
				}
			},
			{ timeout: 3000 },
		);

		// Cross-reference via Ctrl+drag AND raw-draft label editing ("see also" keeps space!)
		const freshBetaBox = document.querySelector<HTMLElement>('[data-node-id="beta"]')!.getBoundingClientRect();
		const gammaEl = document.querySelector<HTMLElement>(`[data-node-id="${createdId}"]`)!;
		const gammaBox = gammaEl.getBoundingClientRect();
		fireEvent.pointerDown(document.querySelector<HTMLElement>('[data-node-id="beta"]')!, {
			button: 0,
			ctrlKey: true,
			pointerId: 12,
			clientX: freshBetaBox.left + freshBetaBox.width / 2,
			clientY: freshBetaBox.top + freshBetaBox.height / 2,
		});
		fireEvent.pointerMove(window, {
			pointerId: 12,
			clientX: gammaBox.left + gammaBox.width / 2,
			clientY: gammaBox.top + gammaBox.height / 2,
		});
		fireEvent.pointerUp(window, {
			pointerId: 12,
			clientX: gammaBox.left + gammaBox.width / 2,
			clientY: gammaBox.top + gammaBox.height / 2,
		});
		await waitFor(() => {
			assert.equal(document.querySelectorAll("[data-crosslink]").length, 1);
		});

		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);
		const linkLabelInput = await waitFor(() => {
			const expectedKey = JSON.stringify(["beta", createdId]);
			const el = [...document.querySelectorAll<HTMLInputElement>("[data-mindmap-existing-link-label]")].find(
				(item) => item.getAttribute("data-mindmap-existing-link-label") === expectedKey,
			);
			assert.ok(el);
			return el;
		});
		fireEvent.change(linkLabelInput, { target: { value: "see " } });
		assert.equal(linkLabelInput.value, "see ");
		fireEvent.change(linkLabelInput, { target: { value: "see also" } });
		assert.equal(linkLabelInput.value, "see also");
		fireEvent.keyDown(linkLabelInput, { key: "Enter" });
		await waitFor(() => {
			assert.ok(savedWrites.some((w) => w.content.includes("label: see also")));
		});
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);

		// Switch across all 4 layouts & verify zoom/fit never alters saved node hierarchy
		for (const mode of ["vertical-tree", "radial", "force-directed", "horizontal-tree"] as const) {
			await page.user.click(page.screen.getByRole("combobox", { name: "Layout" }));
			const label = {
				"horizontal-tree": "Horizontal",
				"vertical-tree": "Vertical",
				radial: "Radial",
				"force-directed": "Force",
			}[mode];
			await page.user.click(await page.screen.findByRole("option", { name: label }));
			await waitFor(() => {
				assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-layout"), mode);
			});
		}

		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-status"), "saved");
		});
		const writesBeforeZoom = savedWrites.length;
		const zoomBefore = document.querySelector('[aria-label="Zoom to 100%"]')?.textContent;
		fireEvent.click(
			document.querySelector<HTMLElement>('[data-mindmap-zoom-controls] button[aria-label="Zoom in"]')!,
		);
		await waitFor(() => {
			const zoomAfter = document.querySelector('[aria-label="Zoom to 100%"]')?.textContent;
			assert.notEqual(zoomAfter, zoomBefore);
		});
		fireEvent.click(document.querySelector<HTMLElement>('[aria-label="Fit to view"]')!);
		assert.equal(savedWrites.length, writesBeforeZoom);

		// Export SVG and Export PNG in real Chromium
		const capturedBlobs: { download: string; blob: Blob }[] = [];
		const origCreateObjectURL = URL.createObjectURL.bind(URL);
		const blobByUrl = new Map<string, Blob>();
		URL.createObjectURL = (obj: Blob | MediaSource) => {
			const url = origCreateObjectURL(obj);
			if (obj instanceof Blob) blobByUrl.set(url, obj);
			return url;
		};
		const origAnchorClick = HTMLAnchorElement.prototype.click;
		HTMLAnchorElement.prototype.click = function () {
			const b = blobByUrl.get(this.href);
			if (b) capturedBlobs.push({ download: this.download, blob: b });
		};

		try {
			fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-export-trigger]")!);
			const svgBtn = await waitFor(() => {
				const el = document.querySelector<HTMLElement>("[data-mindmap-export-svg]");
				assert.ok(el);
				return el;
			});
			fireEvent.click(svgBtn);
			await waitFor(() => assert.equal(capturedBlobs.length, 1));
			assert.equal(capturedBlobs[0]!.download, "architecture-mindmap.svg");
			const svgText = await capturedBlobs[0]!.blob.text();
			assert.ok(svgText.startsWith("<svg "));
			assert.ok(svgText.includes("Gamma queue"));
			assert.ok(svgText.includes("see also"));

			fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-export-trigger]")!);
			const pngBtn = await waitFor(() => {
				const el = document.querySelector<HTMLElement>("[data-mindmap-export-png]");
				assert.ok(el);
				return el;
			});
			fireEvent.click(pngBtn);
			await waitFor(() => assert.equal(capturedBlobs.length, 2));
			assert.equal(capturedBlobs[1]!.download, "architecture-mindmap.png");
			const pngBytes = new Uint8Array(await capturedBlobs[1]!.blob.arrayBuffer());
			assert.deepEqual([...pngBytes.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		} finally {
			URL.createObjectURL = origCreateObjectURL;
			HTMLAnchorElement.prototype.click = origAnchorClick;
		}

		assert.equal(page.errors.length, 0);
	} finally {
		await page.close(ctx);
	}
});

it("preserves zoom, selection, active draft, and keyboard focus across narrow/wide switches, pans clipped nodes into view, and guards depth limits", async () => {
	// Build a chain reaching MINDMAP_MAX_DEPTH (64) to test both narrow focus-following pan and depth-limit precheck!
	let deepNode: MindmapNode = {
		id: `d-${MINDMAP_MAX_DEPTH}`,
		text: "Deepest leaf",
		children: [],
	};
	for (let d = MINDMAP_MAX_DEPTH - 1; d >= 1; d -= 1) {
		deepNode = {
			id: `d-${d}`,
			text: `Step ${d}`,
			children: [deepNode],
		};
	}
	const deepDoc = {
		version: 1 as const,
		layout: "horizontal-tree" as const,
		root: {
			id: "root",
			text: "Root",
			children: [{ ...deepNode, side: "right" as const }],
		},
		links: [],
	};
	const yaml = serializeMindmapYaml(deepDoc);
	const mapPath = "/workspace/theme.mindmap.yml";

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Theme test" }],
			},
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_ROOM,
				{
					serve: (host) => {
						host.serve(
							MindmapService,
							() => ({
								openTarget: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								changeMap: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								findFiles: async () => ({
									machine,
									rootFolder: "/workspace",
									items: [],
									truncated: false,
								}),
								resolveTarget: async ({ path }) => ({
									machine,
									resolvedPath: path,
									kind: "mindmap" as const,
								}),
								readFile: async ({ path }) => ({
									machine,
									path,
									content: yaml,
									size: yaml.length,
									mtimeMs: 1000,
									revision: makeRev(1),
									writable: true,
									valid: true,
									diagnostics: [],
								}),
								saveFile: async ({ path, content }) => ({
									ok: true as const,
									path,
									size: content.length,
									mtimeMs: 2000,
									revision: makeRev(2),
								}),
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.mindmap", facet: mindmapWeb }],
		},
		ctx,
	);

	try {
		await page.behavior.setViewport(DESKTOP, "light");
		page.render(<HostedMindmapPane piece={[machine, ...pathSegments(mapPath)]} />);

		const branch = await waitFor(() => {
			const el = document.querySelector<HTMLElement>('[data-node-id="d-1"]');
			assert.ok(el);
			return el;
		});

		const checkSurface = (selector: string, token: string) => {
			const el = document.querySelector<HTMLElement>(selector)!;
			const probe = document.createElement("div");
			probe.style.backgroundColor =
				token === "surface"
					? "color-mix(in srgb,var(--semantic-color-background-surface) 94%,transparent)"
					: `var(--semantic-color-background-${token})`;
			el.append(probe);
			const color = getComputedStyle(probe).backgroundColor;
			probe.remove();
			assert.notEqual(color, "rgba(0, 0, 0, 0)");
			assert.equal(getComputedStyle(el).backgroundColor, color);
			return color;
		};
		assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-scheme"), "light");
		const light = checkSurface("[data-mindmap-pane]", "canvas");
		checkSurface("[data-mindmap-zoom-controls]", "surface");
		// A fitted map must follow the actual pane, not a guessed size or the first frame.
		const stage = document.querySelector<HTMLElement>("[data-mindmap-viewport]")!;
		const pane = document.querySelector<HTMLElement>("[data-mindmap-pane]")!;
		const camera = () => document.querySelector("[data-mindmap-zoom-layer]")!.getAttribute("transform");
		const zoom = () => page.screen.getByRole("button", { name: "Zoom to 100%" }).textContent;
		const centred = async () =>
			waitFor(() => {
				const rect = stage.getBoundingClientRect();
				const cards = Array.from(stage.querySelectorAll('[role="treeitem"]'), (item) =>
					item.getBoundingClientRect(),
				);
				const left = Math.min(...cards.map((item) => item.left)) - rect.left;
				const right = rect.right - Math.max(...cards.map((item) => item.right));
				assert.ok(left >= 0 && right >= 0 && Math.abs(left - right) < 1);
				assert.equal(pane.scrollWidth, pane.clientWidth);
			});
		await centred();
		const wide = camera();
		const first = stage.querySelector<HTMLElement>("[role=treeitem]")!;
		first.focus();
		await page.user.keyboard("h");
		await waitFor(() => assert.ok(stage.hasAttribute("data-moving")));
		await page.user.keyboard("v");
		await waitFor(() => assert.ok(!stage.hasAttribute("data-moving")));
		await writePreference({ person: page.person, name: page.name }, "pi.commands.keys", {
			version: 1,
			value: {
				[navigationCommands.hand.id]: { remove: ["h"], add: ["alt+q", "g h", "down", "g right"] },
				[navigationCommands.edit.id]: { remove: ["f2"], add: ["g e"] },
			},
		});
		await waitFor(() => {
			fireEvent.keyDown(first, { key: "q", code: "KeyQ", altKey: true });
			assert.ok(stage.hasAttribute("data-moving"));
		});
		await page.user.keyboard("v{ArrowDown}");
		assert.ok(stage.hasAttribute("data-moving"), "Pi remap takes precedence over default tree navigation");
		assert.equal(document.activeElement === first, true);
		await page.user.keyboard("vh");
		assert.ok(!stage.hasAttribute("data-moving"));
		await page.user.keyboard("gh");
		assert.ok(stage.hasAttribute("data-moving"), "Pi dispatches a two-step remapping");
		await page.user.keyboard("vg{ArrowRight}");
		assert.ok(
			stage.hasAttribute("data-moving") && document.activeElement === first,
			"a chord ending in an arrow wins over tree navigation",
		);
		await page.user.keyboard("v");
		await pressEditKey();
		assert.ok(!document.querySelector("[data-node-editor]"), "removing the default key removes its action");
		const highlightDismissed = () =>
			document.querySelector("[data-mindmap-editor]")?.hasAttribute("data-mindmap-keyboard-highlight-dismissed");
		await page.user.keyboard("ge");
		await waitFor(() => assert.ok(document.activeElement?.matches('[data-node-editor="root"]')));
		assert.equal(highlightDismissed(), true);
		await page.user.keyboard("{ArrowDown}");
		assert.equal(highlightDismissed(), true);
		assert.ok(
			!stage.hasAttribute("data-moving") && document.activeElement?.matches('[data-node-editor="root"]'),
			"the editor keeps its own arrows",
		);
		await page.user.keyboard("{Escape}");
		await waitFor(() => assert.equal(document.activeElement === first, true));
		assert.equal(highlightDismissed(), true, "programmatic editor focus return does not re-arm the halo");
		assert.equal(getComputedStyle(first).outlineStyle, "solid");
		await page.user.keyboard("{Tab}");
		assert.equal(highlightDismissed(), false);
		first.focus();
		await page.user.keyboard("v");
		const picked = () => stage.querySelectorAll("[role=treeitem][aria-selected=true]").length;
		const second = stage.querySelectorAll<HTMLElement>("[role=treeitem]")[1];
		fireEvent.pointerDown(second, { button: 0, pointerId: 100, pointerType: "mouse", shiftKey: true });
		await waitFor(() => assert.equal(picked(), 2));
		assert.ok(page.screen.getByRole("button", { name: "Fit 2 selected nodes" }));
		assert.equal(stage.querySelectorAll('[role=treeitem][tabindex="0"]').length, 1);
		const primaryBeforeBlank = stage.querySelector('[role=treeitem][tabindex="0"]');
		const stageBox = stage.getBoundingClientRect();
		const blank = {
			button: 0,
			pointerId: 101,
			pointerType: "mouse",
			isPrimary: true,
			clientX: stageBox.left + 5,
			clientY: stageBox.top + 5,
		};
		fireEvent.pointerDown(stage, blank);
		fireEvent.pointerMove(window, { ...blank, clientX: blank.clientX + 30 });
		fireEvent.pointerCancel(window, blank);
		assert.equal(picked(), 2);
		assert.equal(highlightDismissed(), false);
		fireEvent.pointerDown(stage, blank);
		fireEvent.pointerUp(window, blank);
		await waitFor(() => assert.equal(highlightDismissed(), true));
		assert.equal(picked(), 2);
		assert.equal(stage.querySelector('[role=treeitem][tabindex="0"]') === primaryBeforeBlank, true);
		assert.ok(page.screen.getByRole("button", { name: "Fit 2 selected nodes" }));
		await page.user.keyboard("{Control>}a{/Control}");
		await waitFor(() => assert.equal(picked(), stage.querySelectorAll("[role=treeitem]").length));
		await page.user.keyboard("{Escape}");
		await waitFor(() => assert.equal(picked(), 1));
		first.focus();
		const tools = () => document.querySelector("[data-mindmap-tools]")!.getBoundingClientRect();
		const dock = () => document.querySelector("[data-mindmap-zoom-controls]")!.getBoundingClientRect();
		const mini = () => document.querySelector('[aria-label="Map overview"]')?.getBoundingClientRect();
		const wideView = stage.getBoundingClientRect();
		assert.ok(wideView.width >= 780 && tools().right < dock().left);
		assert.equal(Math.round(wideView.right - dock().right), 14);
		assert.equal(Math.round(wideView.bottom - dock().bottom), 16);
		assert.equal(Math.round(mini()!.width), 188);
		assert.equal(Math.round(mini()!.height), 116);
		await page.behavior.setViewport(PHONE, "dark");
		await waitFor(() => assert.notEqual(camera(), wide));
		await centred();
		assert.ok(!mini() && dock().bottom < tools().top);
		await page.behavior.setViewport(DESKTOP, "light");
		await waitFor(() => assert.equal(camera(), wide));
		await centred();
		await page.user.click(page.screen.getByRole("button", { name: "Find visible nodes" }));
		const search = await page.screen.findByPlaceholderText<HTMLInputElement>("Find visible nodes");
		await page.user.type(search, "Step 16");
		handledKey(search);
		assert.ok(document.activeElement === search && search.value === "Step 16");
		await page.user.keyboard("{Escape}");
		assert.equal(search.value, "");
		await page.user.type(search, "Step 16");
		const result = await page.screen.findByRole("button", { name: "Step 16" });
		result.focus();
		await page.user.keyboard("{Enter}");
		await waitFor(() => assert.equal(document.activeElement?.getAttribute("data-node-id"), "d-16"));
		assert.equal(zoom(), "100%");
		await page.user.keyboard("b");
		await waitFor(() => assert.notEqual(zoom(), "100%"));
		await page.user.keyboard("f");
		await waitFor(() => assert.equal(camera(), wide));
		await page.user.keyboard("0");
		assert.equal(zoom(), "100%");
		const beforePan = camera();
		fireEvent.wheel(stage, { deltaY: -100, clientX: 100, clientY: 150 });
		await waitFor(() => assert.notEqual(camera(), beforePan));
		assert.equal(zoom(), "100%");
		const vertical = camera();
		fireEvent.wheel(stage, { deltaY: 10, shiftKey: true, clientX: 100, clientY: 150 });
		await waitFor(() => assert.notEqual(camera(), vertical));
		fireEvent.wheel(stage, { ctrlKey: true, deltaY: -100, clientX: 100, clientY: 150 });
		await waitFor(() => assert.equal(zoom(), "182%"));
		const overview = page.screen.getByRole("button", { name: "Map overview" });
		const beforeOverview = camera();
		overview.focus();
		await page.user.keyboard("{ArrowLeft}");
		await waitFor(() => assert.notEqual(camera(), beforeOverview));
		assert.equal(zoom(), "182%");
		await page.user.click(page.screen.getByRole("button", { name: "Fit to view" }));
		await waitFor(() => assert.equal(camera(), wide));
		assert.equal(
			document.querySelector('[aria-selected="true"][role="treeitem"]')?.getAttribute("data-node-id"),
			"d-16",
		);

		// Preflight depth-64 guard: selecting `d-64` and clicking Add child shows nonfatal ErrorLine without crashing!
		const leaf64 = document.querySelector<HTMLElement>(`[data-node-id="d-${MINDMAP_MAX_DEPTH}"]`)!;
		leaf64.focus();
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-add-child]")!);
		await waitFor(
			() => {
				assert.ok(document.body.textContent?.includes(`exceeds depth ${MINDMAP_MAX_DEPTH}`));
			},
			{ timeout: 3000 },
		);
		assert.equal(document.querySelectorAll('[role="treeitem"]').length, MINDMAP_MAX_DEPTH + 1);

		// Zoom in, select d-1, enter inline editing, and type an unsaved draft
		const initialZoom = document.querySelector('[aria-label="Zoom to 100%"]')?.textContent;
		fireEvent.click(
			document.querySelector<HTMLElement>('[data-mindmap-zoom-controls] button[aria-label="Zoom in"]')!,
		);
		const zoomedLabel = await waitFor(() => {
			const current = document.querySelector('[aria-label="Zoom to 100%"]')?.textContent;
			assert.ok(current && current !== initialZoom);
			return current;
		});

		branch.focus();
		await page.user.keyboard("ge");
		const textarea = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>('[data-node-editor="d-1"]');
			assert.ok(el);
			return el;
		});
		const nodeEditorCard = textarea.closest<HTMLElement>('[role="treeitem"]')!;
		const assertEditorFocus = async () => {
			assert.equal(document.activeElement === textarea, true);
			assert.equal(nodeEditorCard.getAttribute("aria-selected"), "true");
			assert.equal(getComputedStyle(textarea).outlineStyle, "solid");
			assert.ok(Number.parseFloat(getComputedStyle(textarea).outlineWidth) > 0);
			await waitFor(() => assert.equal(getComputedStyle(nodeEditorCard).boxShadow, "none"));
		};
		await page.user.click(textarea);
		await assertEditorFocus();
		const draft = "Draft preserved across live scheme switch";
		fireEvent.change(textarea, { target: { value: draft } });
		textarea.setSelectionRange(draft.length, draft.length);
		await page.user.keyboard("{Shift>}{Enter}{/Shift}");
		assert.equal(textarea.value, `${draft}\n`);
		await page.user.keyboard("{Backspace}");
		await page.user.tab();
		assert.equal(document.activeElement === within(nodeEditorCard).getByRole("button", { name: "Cancel" }), true);
		await page.user.tab();
		assert.equal(document.activeElement === within(nodeEditorCard).getByRole("button", { name: "Apply" }), true);
		await page.user.keyboard("{Shift>}{Tab}{/Shift}");
		await page.user.keyboard("{Shift>}{Tab}{/Shift}");
		await assertEditorFocus();
		textarea.setSelectionRange(6, 15);
		fireEvent.keyDown(textarea, { key: "q", code: "KeyQ", altKey: true });
		assert.ok(!stage.hasAttribute("data-moving"));

		// Switch live to PHONE (390px narrow) + DARK scheme!
		await page.behavior.setViewport(PHONE, "dark");
		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-scheme"), "dark");
		});
		assert.notEqual(checkSurface("[data-mindmap-pane]", "canvas"), light);
		checkSurface("[data-mindmap-zoom-controls]", "surface");
		const box = textarea.getBoundingClientRect();
		const vp = document.querySelector("[data-mindmap-viewport]")!.getBoundingClientRect();
		assert.ok(box.width > 200 && box.height > 40 && box.left >= vp.left && box.right <= vp.right);
		assert.equal(getComputedStyle(textarea).resize, "vertical");
		textarea.style.height = "800px";
		const enlarged = textarea.closest('[role="treeitem"]')!.getBoundingClientRect();
		assert.ok(enlarged.height > box.height && enlarged.top >= vp.top && enlarged.bottom <= dock().top);
		assert.equal(document.querySelector('[aria-label="Zoom to 100%"]')?.textContent, zoomedLabel);
		assert.equal(textarea.value, draft);
		assert.equal(textarea.selectionStart, 6);
		assert.equal(textarea.selectionEnd, 15);
		await assertEditorFocus();
		await page.behavior.setViewport(PHONE, "light");
		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-scheme"), "light");
		});
		assert.equal(textarea.selectionStart, 6);
		assert.equal(textarea.selectionEnd, 15);
		await assertEditorFocus();

		// Cancel edit, zoom in to ~150% on 390px phone, and ArrowRight down the chain: focus-following pan keeps the focused node visible!
		fireEvent.keyDown(textarea, { key: "Escape" });
		for (let i = 0; i < 12; i += 1) {
			fireEvent.click(
				document.querySelector<HTMLElement>('[data-mindmap-zoom-controls] button[aria-label="Zoom in"]')!,
			);
		}
		const rootEl = document.querySelector<HTMLElement>('[data-node-id="root"]')!;
		rootEl.focus();
		for (const stepId of ["d-1", "d-2", "d-3"]) {
			fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowRight" });
			await waitFor(
				() => {
					assert.equal(document.activeElement?.getAttribute("data-node-id"), stepId);
					const vpRect = document.querySelector<HTMLElement>("[data-mindmap-viewport]")!.getBoundingClientRect();
					const nodeRect = document
						.querySelector<HTMLElement>(`[data-node-id="${stepId}"]`)!
						.getBoundingClientRect();
					assert.ok(nodeRect.left >= vpRect.left - 2 && nodeRect.right <= vpRect.right + 2);
				},
				{ timeout: 3000 },
			);
		}

		assert.equal(page.errors.length, 0);
	} finally {
		await page.close(ctx);
	}
});

it("closes only matching, closable Mindmap tabs across areas and sessions with event deduplication", async ({
	mock,
}) => {
	await assertCloseReporters<MindmapPaneCloseEvent>({
		contract: MindmapPaneClose,
		facet: mindmapWeb,
		files: true,
		part: MindmapPane.part,
		dedup: { mock, nextId: { id: 2 } },
		serve: (host, setEmit) => {
			host.serve(
				MindmapPaneClose,
				(_params, _principal, _admitted, self) => {
					const requested = self.events<MindmapPaneCloseEvent>();
					setEmit((val) => requested.emit(val));
					return { requested: () => requested };
				},
				{ admit: () => constant(allow({ granted: ["read"] })) },
			);
		},
		request: { id: 1 },
	});
});

it("handles diagnostics, read-only branch expansion, delayed missing routes, non-destructive reload, malformed-conflict overwrite gate, and machine+path close", async () => {
	let mode: "malformed" | "readonly" | "conflict-malformed" | "conflict-valid" | "refused" = "malformed";
	let failNextRead = false;
	let diskText = "title: Bad\nchildren:\n  - [unclosed\n";
	let saveCalls = 0;
	const openedSideCalls: { token: unknown; value: unknown }[] = [];
	let pendingMissingResolve: (() => void) | undefined;

	const fakeSide: SessionSide = {
		open(token: unknown, value?: unknown) {
			openedSideCalls.push({ token, value });
		},
	} as unknown as SessionSide;

	let emitClose: ((ev: MindmapPaneCloseEvent) => void) | undefined;

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Conflict test" }],
			},
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_ROOM,
				{
					session,
					serve: (host) => {
						host.serve(
							MindmapPaneClose,
							(_params, _principal, _admitted, self) => {
								const requested = self.events<MindmapPaneCloseEvent>();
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
							MindmapService,
							() => ({
								openTarget: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								changeMap: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								findFiles: async () => ({
									machine,
									rootFolder: "/workspace",
									items: [],
									truncated: false,
								}),
								resolveTarget: async ({ path }) => {
									const full = path.startsWith("/") ? path : `/workspace/${path}`;
									if (full.endsWith("/delayed-missing.mindmap.yaml")) {
										await new Promise<void>((r) => {
											pendingMissingResolve = r;
										});
										return { machine, resolvedPath: full, kind: "missing" as const };
									}
									if (full.endsWith("/missing.mindmap.yaml")) {
										return { machine, resolvedPath: full, kind: "missing" as const };
									}
									const isMm = /\.mindmap\.ya?ml$/i.test(full);
									return {
										machine,
										resolvedPath: full,
										kind: isMm ? ("mindmap" as const) : ("other-file" as const),
									};
								},
								readFile: async ({ path }) => {
									if (failNextRead) {
										failNextRead = false;
										throw forbidden("Temporary read failure on reload.");
									}
									const parsed = parseMindmapYaml(diskText);
									return {
										machine,
										path,
										content: diskText,
										size: diskText.length,
										mtimeMs: 1000,
										revision: makeRev(1),
										writable: mode !== "readonly",
										valid: parsed.ok,
										diagnostics: parsed.ok ? [] : [...parsed.diagnostics],
									};
								},
								saveFile: async ({ path, content, expectedRevision }): Promise<MindmapSaveResult> => {
									saveCalls += 1;
									if (mode === "refused") {
										throw forbidden("Write permission revoked.");
									}
									if (mode === "conflict-malformed") {
										return {
											ok: false,
											conflict: true,
											reason: "stale",
											error: "Changed externally.",
											remoteContent: "title: [broken\n",
											remoteMtimeMs: 3000,
											remoteRevision: makeRev(8),
											remoteValid: false,
										};
									}
									if (mode === "conflict-valid" && expectedRevision === makeRev(1)) {
										return {
											ok: false,
											conflict: true,
											reason: "stale",
											error: "Changed externally.",
											remoteContent: "title: External Disk\n",
											remoteMtimeMs: 3000,
											remoteRevision: makeRev(9),
											remoteValid: true,
										};
									}
									diskText = content;
									return {
										ok: true,
										path,
										size: content.length,
										mtimeMs: 4000,
										revision: makeRev(10),
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.mindmap", facet: mindmapWeb }],
		},
		ctx,
	);

	try {
		const mapPath = "/workspace/active.mindmap.yaml";
		const piece = [machine, ...pathSegments(mapPath)];

		// Malformed YAML: shows diagnostics + selectable raw source + Open in Files, zero saves
		page.render(
			<SessionSideProvider value={fakeSide}>
				<HostedMindmapPane piece={piece} />
			</SessionSideProvider>,
		);
		await waitFor(() => {
			assert.ok(document.querySelector("[data-mindmap-diagnostics]"));
		});
		assert.match(document.querySelector("[data-mindmap-raw-source]")?.textContent ?? "", /\[unclosed/);
		assert.equal(saveCalls, 0);

		fireEvent.click([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Open in Files"))!);
		assert.equal(openedSideCalls.length, 1);
		assert.equal(openedSideCalls[0]!.token, FilePane);

		// Read-only file with collapsed branch AND cross-reference: allows local expansion AND accessible cross-reference inspection!
		mode = "readonly";
		diskText = [
			"version: 1",
			"root:",
			"  id: root",
			"  text: ReadOnly Map",
			"  children:",
			"    - id: locked-branch",
			"      text: Locked branch",
			"      collapsed: true",
			"      children:",
			"        - id: hidden-leaf",
			"          text: Hidden detail",
			"links:",
			"  - from: root",
			"    to: locked-branch",
			"    label: Inspectable reference",
			"",
		].join("\n");
		fireEvent.click(
			[...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Reload from disk"))!,
		);

		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-status-badge]")?.textContent, "Read-only");
		});
		assert.ok(!document.querySelector("[data-mindmap-add-child]"));
		assert.ok(document.querySelector('[data-mindmap-readonly-reason="access"]'));
		assert.equal(document.querySelectorAll('[role="treeitem"]').length, 2);

		// Accessible read-only cross-reference list is reachable via toolbar Links Popover!
		const roLinksBtn = document.querySelector<HTMLElement>("[data-mindmap-links-trigger]");
		assert.ok(roLinksBtn, "Read-only toolbar must expose Links trigger for screen-reader and keyboard users");
		await page.user.click(roLinksBtn);
		const roLinksList = await waitFor(() => {
			const el = document.querySelector<HTMLElement>("[data-mindmap-readonly-links]");
			assert.ok(el);
			return el;
		});
		assert.match(roLinksList.textContent ?? "", /ReadOnly Map → Locked branch: Inspectable reference/);
		assert.ok(!document.querySelector("[data-mindmap-add-link]"));
		await page.user.click(roLinksBtn);

		// Expand collapsed branch locally in read-only mode via button, then collapse via Space — zero saves!
		fireEvent.click(document.querySelector<HTMLElement>('[data-node-collapse="locked-branch"]')!);
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 3);
		});
		assert.ok(document.body.textContent?.includes("Hidden detail"));

		const branchEl = document.querySelector<HTMLElement>('[data-node-id="locked-branch"]')!;
		branchEl.focus();
		await page.user.keyboard("{Enter}");
		assert.equal(
			document.querySelector("[data-mindmap-editor]")?.hasAttribute("data-mindmap-keyboard-highlight-dismissed"),
			true,
		);
		assert.equal(document.activeElement === branchEl && branchEl.getAttribute("aria-selected") === "true", true);
		assert.ok(!document.querySelector("[data-node-editor]"));
		fireEvent.keyDown(branchEl, { key: " " });
		fireEvent.keyUp(branchEl, { key: " " });
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 2);
		});
		assert.equal(saveCalls, 0);

		// Navigating the route to a delayed missing file immediately hides the old board so it cannot be edited under the new route
		const delayedPiece = [machine, ...pathSegments("/workspace/delayed-missing.mindmap.yaml")];
		page.render(
			<SessionSideProvider value={fakeSide}>
				<HostedMindmapPane piece={delayedPiece} />
			</SessionSideProvider>,
		);
		await waitFor(() => {
			assert.ok(pendingMissingResolve !== undefined);
		});
		// Old board MUST NOT remain mounted while delayed route resolves!
		assert.ok(!document.querySelector("[data-mindmap-editor]"));
		pendingMissingResolve?.();
		await waitFor(() => {
			assert.ok(document.body.textContent?.includes("Mind map file was not found."));
		});

		// Malformed external conflict (`remoteValid: false`) hides Overwrite; failed Reload preserves unsaved draft!
		mode = "conflict-malformed";
		diskText = "title: Editable Map\nchildren:\n  - title: Original\n";
		const existingPaneId = sidePaneId(MindmapPane.part, piece);
		const samePathOtherMachinePiece = [otherMachine, ...pathSegments(mapPath)];
		const samePathOtherMachineId = sidePaneId(MindmapPane.part, samePathOtherMachinePiece);
		const activeArea = tabArea(existingPaneId, [samePathOtherMachineId]);

		page.render(
			<SessionSideProvider value={fakeSide}>
				<TestSessionTabsProvider value={activeArea.tabs}>
					<TabNameReporters
						part={MindmapPane.part}
						pieces={[piece, samePathOtherMachinePiece]}
						session={session}
						tabs={activeArea.tabs}
					/>
					<CloseReady contract={MindmapPaneClose} session={session} />
					<HostedMindmapPane piece={piece} />
				</TestSessionTabsProvider>
			</SessionSideProvider>,
		);

		await waitFor(() => {
			assert.ok(document.querySelector("[data-close-ready]"));
			assert.ok(document.body.textContent?.includes("Editable Map"));
		});

		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-add-child]")!);
		await waitFor(() => {
			assert.equal(
				document.querySelector("[data-mindmap-conflict]")?.getAttribute("data-mindmap-conflict"),
				"stale",
			);
		});
		// `remoteValid: false` -> Overwrite button MUST NOT be offered!
		assert.ok(!document.querySelector("[data-mindmap-overwrite-disk]"));

		// Submitting a missing path in WorkspacePathFinder shows ErrorLine WITHOUT unmounting the open unsaved board!
		const finderInput = document.querySelector<HTMLInputElement>("[data-workspace-finder-input]")!;
		fireEvent.change(finderInput, { target: { value: "/workspace/missing.mindmap.yaml" } });
		await page.user.click(document.querySelector<HTMLButtonElement>("[data-workspace-finder-open] button")!);
		await waitFor(() => {
			assert.ok(document.body.textContent?.includes("Mind map file was not found."));
		});
		assert.equal(document.querySelectorAll('[role="treeitem"]').length, 3);

		// Reload from disk requires ConfirmPopover when unsaved, and if `readFile` fails, retains the unsaved draft!
		failNextRead = true;
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-reload-disk]")!);
		const confirmReloadBtn = await waitFor(() => {
			const btn = [...document.querySelectorAll("button")].find(
				(b) => b.textContent?.trim() === "Discard edits and reload",
			);
			assert.ok(btn);
			return btn;
		});
		await page.user.click(confirmReloadBtn);
		await waitFor(() => {
			assert.ok(document.body.textContent?.includes("Temporary read failure on reload."));
		});
		// Unsaved 3-node board is STILL mounted and protected!
		assert.equal(document.querySelectorAll('[role="treeitem"]').length, 3);

		emitClose?.({ id: 50, machine, path: mapPath });
		assert.deepEqual(activeArea.closed, []);

		// Switch external conflict to valid (`remoteValid: true`), reload cleanly, trigger conflict, then Overwrite!
		mode = "conflict-valid";
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-reload-disk]")!);
		const confirmReloadBtn2 = await waitFor(() => {
			const btn = [...document.querySelectorAll("button")].find(
				(b) => b.textContent?.trim() === "Discard edits and reload",
			);
			assert.ok(btn);
			return btn;
		});
		await page.user.click(confirmReloadBtn2);
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 2);
		});

		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-add-child]")!);
		const overwriteBtn = await waitFor(() => {
			const el = document.querySelector<HTMLElement>("[data-mindmap-overwrite-disk]");
			assert.ok(el);
			return el;
		});
		fireEvent.click(overwriteBtn);
		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-status"), "saved");
		});

		// Targeted close for `machine` closes ONLY `machine`'s tab, leaving `otherMachine`'s tab open!
		emitClose?.({ id: 51, machine, path: mapPath });
		await waitFor(() => {
			assert.deepEqual(activeArea.closed, [[existingPaneId]]);
		});
		assert.equal(page.errors.length, 0);
	} finally {
		await page.close(ctx);
	}
});

it("serializes queued autosaves without self-conflict and keeps close protection active when Undoing while a write is in flight", async () => {
	const mapPath = "/workspace/queue-race.mindmap.yaml";
	let diskYaml = "version: 1\nlayout: horizontal-tree\nroot:\n  id: root\n  text: Initial\n  children: []\n";
	let revSeq = 1;
	let emitClose: ((ev: MindmapPaneCloseEvent) => void) | undefined;

	interface PendingWrite {
		readonly content: string;
		readonly expectedRevision: string;
		resolve: (res: MindmapSaveResult) => void;
	}
	const inFlightWrites: PendingWrite[] = [];

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Queue race test" }],
			},
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_ROOM,
				{
					session,
					serve: (host) => {
						host.serve(
							MindmapPaneClose,
							(_params, _principal, _admitted, self) => {
								const requested = self.events<MindmapPaneCloseEvent>();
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
							MindmapService,
							() => ({
								openTarget: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								changeMap: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								findFiles: async () => ({
									machine,
									rootFolder: "/workspace",
									items: [],
									truncated: false,
								}),
								resolveTarget: async ({ path }) => ({
									machine,
									resolvedPath: path,
									kind: "mindmap" as const,
								}),
								readFile: async ({ path }) => ({
									machine,
									path,
									content: diskYaml,
									size: diskYaml.length,
									mtimeMs: 1000,
									revision: makeRev(1),
									writable: true,
									valid: true,
									diagnostics: [],
								}),
								saveFile: async ({ content, expectedRevision }) =>
									await new Promise<MindmapSaveResult>((resolve) => {
										inFlightWrites.push({ content, expectedRevision, resolve });
									}),
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.mindmap", facet: mindmapWeb }],
		},
		ctx,
	);

	try {
		const piece = [machine, ...pathSegments(mapPath)];
		const paneId = sidePaneId(MindmapPane.part, piece);
		const area = tabArea(paneId, []);

		page.render(
			<TestSessionTabsProvider value={area.tabs}>
				<TabNameReporters part={MindmapPane.part} pieces={[piece]} session={session} tabs={area.tabs} />
				<CloseReady contract={MindmapPaneClose} session={session} />
				<HostedMindmapPane piece={piece} />
			</TestSessionTabsProvider>,
		);

		await waitFor(() => {
			assert.ok(document.querySelector("[data-close-ready]"));
			assert.ok(document.querySelector('[data-node-id="root"]'));
		});

		// 1. Edit A starts save #1; while save #1 is in flight, make Edit B and wait past debounce (320ms).
		// Must NOT send a concurrent save #2 while save #1 is still in flight!
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-add-child]")!);
		await waitFor(() => {
			assert.equal(inFlightWrites.length, 1);
		});
		assert.equal(inFlightWrites[0]!.expectedRevision, makeRev(1));

		// Make Edit B while save #1 is still pending
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-add-sibling]")!);
		await sleep(320);
		assert.equal(inFlightWrites.length, 1, "No overlapping save may start while save #1 is in flight");

		// Resolve save #1 -> loop immediately starts save #2 with the new revision `makeRev(2)`!
		revSeq = 2;
		diskYaml = inFlightWrites[0]!.content;
		inFlightWrites[0]!.resolve({
			ok: true,
			path: mapPath,
			size: diskYaml.length,
			mtimeMs: 2000,
			revision: makeRev(revSeq),
		});

		await waitFor(() => {
			assert.equal(inFlightWrites.length, 2);
		});
		assert.equal(inFlightWrites[1]!.expectedRevision, makeRev(2));

		// Resolve save #2 -> status becomes `"saved"`
		revSeq = 3;
		diskYaml = inFlightWrites[1]!.content;
		inFlightWrites[1]!.resolve({
			ok: true,
			path: mapPath,
			size: diskYaml.length,
			mtimeMs: 2001,
			revision: makeRev(revSeq),
		});
		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-status"), "saved");
		});

		// 2. Make Edit C -> save #3 starts; WHILE save #3 is in flight, Undo back to saved state B!
		// Tab MUST remain `"saving"` and protected against close until save #3 settles AND Undo state B is persisted!
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-add-sibling]")!);
		await waitFor(() => {
			assert.equal(inFlightWrites.length, 3);
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-status"), "saving");
		});
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-undo]")!);
		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-status"), "saving");
		});

		emitClose?.({ id: 1, machine, path: mapPath });
		assert.deepEqual(area.closed, [], "Tab must stay protected while in-flight write #3 has not settled");

		// Resolve save #3 (`C` written on disk with `makeRev(4)`) -> loop immediately persists undone state `B` as save #4!
		revSeq = 4;
		diskYaml = inFlightWrites[2]!.content;
		inFlightWrites[2]!.resolve({
			ok: true,
			path: mapPath,
			size: diskYaml.length,
			mtimeMs: 2002,
			revision: makeRev(revSeq),
		});

		await waitFor(() => {
			assert.equal(inFlightWrites.length, 4);
		});
		assert.equal(inFlightWrites[3]!.expectedRevision, makeRev(4));
		assert.equal(inFlightWrites[3]!.content, inFlightWrites[1]!.content);

		// Resolve save #4 -> undone state `B` is persisted, tab becomes `"saved"`, and close now succeeds!
		revSeq = 5;
		diskYaml = inFlightWrites[3]!.content;
		inFlightWrites[3]!.resolve({
			ok: true,
			path: mapPath,
			size: diskYaml.length,
			mtimeMs: 2003,
			revision: makeRev(revSeq),
		});
		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-status"), "saved");
		});

		emitClose?.({ id: 2, machine, path: mapPath });
		await waitFor(
			() => {
				assert.deepEqual(area.closed, [[paneId]]);
			},
			{ timeout: 3000 },
		);
		assert.equal(inFlightWrites.length, 4);
		await page.loaded();
		assert.equal(page.errors.length, 0);
	} finally {
		for (const pending of inFlightWrites) {
			pending.resolve({ ok: true, path: mapPath, size: 0, mtimeMs: 9999, revision: makeRev(99) });
		}
		await page.close(ctx);
	}
});

it("does not reload, reset unsaved drafts, or retarget saves when live conversation machine or folder changes while editing", async () => {
	const mapPath = "/workspace/project-a/plan.mindmap.yaml";
	const initialYaml = "title: Project A\nchildren:\n  - title: Keep me safe\n";
	const liveLocation = standInValue<{ machine: typeof machine; folder: FolderPath }>({
		machine,
		folder: "/workspace/project-a" as FolderPath,
	});
	const emptyRows = constant({ rows: [], moreAfter: false });
	const noWrite = async () => {
		throw invalid("args", "unused");
	};

	const readCalls: { machine: string; path: string }[] = [];
	const resolveCalls: { machine: string; path: string; folder?: string | undefined }[] = [];
	const saveCalls: { machine: string; path: string; content: string }[] = [];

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
						name: "Live location test",
						things: [{ thing: agentThing, kind: AgentKind.name, name: "Agent", ticks: ["read"] }],
					},
				],
			},
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_ROOM,
				standIn(AgentKind, ({ self }) => ({
					main: constant(ROOT_CONVERSATION),
					location: liveLocation.watch(self),
					model: constant(null),
					settings: emptyRows,
					conversations: emptyRows,
					subagents: emptyRows,
					archivedSubagents: emptyRows,
					moveLocation: noWrite,
					setModel: noWrite,
					setCompaction: noWrite,
					setMain: noWrite,
					addAgent: noWrite,
					setTools: noWrite,
					archiveAgent: noWrite,
				})),
				{
					serve: (host) => {
						host.serve(
							MindmapService,
							() => ({
								openTarget: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								changeMap: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								findFiles: async ({ machine: m, folder }) => ({
									machine: m ?? machine,
									rootFolder: folder ?? "/workspace",
									items: [],
									truncated: false,
								}),
								resolveTarget: async ({ machine: m, path, folder }) => {
									resolveCalls.push({ machine: m, path, folder });
									return {
										machine: m,
										resolvedPath: path,
										kind: "mindmap" as const,
									};
								},
								readFile: async ({ machine: m, path }) => {
									readCalls.push({ machine: m, path });
									return {
										machine: m,
										path,
										content: initialYaml,
										size: initialYaml.length,
										mtimeMs: 1000,
										revision: makeRev(1),
										writable: true,
										valid: true,
										diagnostics: [],
									};
								},
								saveFile: async ({ machine: m, path, content }) => {
									saveCalls.push({ machine: m, path, content });
									return {
										ok: true as const,
										path,
										size: content.length,
										mtimeMs: 2000,
										revision: makeRev(2),
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.mindmap", facet: mindmapWeb }],
		},
		ctx,
	);

	try {
		const piece = [machine, ...pathSegments(mapPath)];
		page.render(<HostedMindmapPane piece={piece} />);

		const childNode = await waitFor(() => {
			const el = document.querySelector<HTMLElement>('[data-node-id="node-1"]');
			assert.ok(el);
			return el;
		});
		const initialReads = readCalls.length;
		const initialResolves = resolveCalls.length;
		assert.ok(initialReads >= 1);
		assert.ok(initialResolves >= 1);

		childNode.focus();
		await pressEditKey();
		const editor = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>('[data-node-editor="node-1"]');
			assert.ok(el);
			return el;
		});
		fireEvent.change(editor, { target: { value: "Unsaved edit surviving folder & machine switch" } });
		editor.focus();
		assert.equal(document.activeElement === editor, true);

		liveLocation.set({
			machine,
			folder: "/workspace/project-b-different-folder" as FolderPath,
		});
		liveLocation.set({
			machine: otherMachine,
			folder: "/remote/other-host-folder" as FolderPath,
		});
		await page.loaded();

		assert.equal(readCalls.length, initialReads);
		assert.equal(resolveCalls.length, initialResolves);
		assert.equal(editor.value, "Unsaved edit surviving folder & machine switch");
		assert.equal(document.activeElement === editor, true);

		fireEvent.keyDown(editor, { key: "Enter" });
		await waitFor(() => {
			assert.equal(saveCalls.length, 1);
		});
		assert.equal(saveCalls[0]!.machine, machine);
		assert.equal(saveCalls[0]!.path, mapPath);
		assert.match(saveCalls[0]!.content, /Unsaved edit surviving folder & machine switch/);
		assert.equal(page.errors.length, 0);
	} finally {
		await page.close(ctx);
	}
});

it("freezes editor during pending reload, protects unfinished new-link drafts after Popover close, renders near-2MiB & root-collision diagnostics on first paint, and fits wide maps monotonically in 374px panes", async () => {
	const mapPath = "/workspace/re-review.mindmap.yaml";
	let diskYaml = [
		"version: 1",
		"layout: horizontal-tree",
		"root:",
		"  id: root",
		"  text: Origin",
		"  children:",
		"    - id: far-east",
		"      text: Far East",
		"      position:",
		"        x: 95000",
		"        y: 0",
		"    - id: far-west",
		"      text: Far West",
		"      position:",
		"        x: -95000",
		"        y: 0",
		"",
	].join("\n");

	let holdNextReload: ((fail: boolean) => void) | "armed" | undefined;
	let returnStaleConflict = false;
	let emitClose: ((ev: MindmapPaneCloseEvent) => void) | undefined;

	const page = await fixturePage(
		{
			viewport: { phone: true, width: 374, height: 680 },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Re-review test" }],
			},
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_ROOM,
				{
					session,
					serve: (host) => {
						host.serve(
							MindmapPaneClose,
							(_params, _principal, _admitted, self) => {
								const requested = self.events<MindmapPaneCloseEvent>();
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
							MindmapService,
							() => ({
								openTarget: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								changeMap: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								findFiles: async () => ({
									machine,
									rootFolder: "/workspace",
									items: [],
									truncated: false,
								}),
								resolveTarget: async ({ path }) => ({
									machine,
									resolvedPath: path,
									kind: "mindmap" as const,
								}),
								readFile: async ({ path }) => {
									if (path.endsWith("/near-limit.mindmap.yaml")) {
										const near = `root: {text: ${"a".repeat(2_097_132)}}\n`;
										const parsed = parseMindmapYaml(near);
										return {
											machine,
											path,
											content: near,
											size: near.length,
											mtimeMs: 1000,
											revision: makeRev(1),
											writable: true,
											valid: parsed.ok,
											diagnostics: parsed.ok ? [] : [...parsed.diagnostics],
										};
									}
									if (path.endsWith("/root-collision.mindmap.yaml")) {
										const col = "root:\n  text: Parent\n  children:\n    - id: root\n      text: Leaf\n";
										const parsed = parseMindmapYaml(col);
										return {
											machine,
											path,
											content: col,
											size: col.length,
											mtimeMs: 1000,
											revision: makeRev(1),
											writable: true,
											valid: parsed.ok,
											diagnostics: parsed.ok ? [] : [...parsed.diagnostics],
										};
									}
									if (holdNextReload === "armed") {
										const failed = await new Promise<boolean>((r) => {
											holdNextReload = r;
										});
										holdNextReload = undefined;
										if (failed) throw forbidden("Reload denied while editing.");
									}
									const parsed = parseMindmapYaml(diskYaml);
									return {
										machine,
										path,
										content: diskYaml,
										size: diskYaml.length,
										mtimeMs: 1000,
										revision: makeRev(1),
										writable: true,
										valid: parsed.ok,
										diagnostics: parsed.ok ? [] : [...parsed.diagnostics],
									};
								},
								saveFile: async ({ path, content }): Promise<MindmapSaveResult> => {
									if (returnStaleConflict) {
										return {
											ok: false,
											conflict: true,
											reason: "stale",
											error: "External edit.",
											remoteContent: diskYaml,
											remoteMtimeMs: 2000,
											remoteRevision: makeRev(5),
											remoteValid: true,
										};
									}
									diskYaml = content;
									return {
										ok: true,
										path,
										size: content.length,
										mtimeMs: 3000,
										revision: makeRev(6),
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.mindmap", facet: mindmapWeb }],
		},
		ctx,
	);

	try {
		// 1. Root-ID child collision & near-2MiB compact YAML render diagnostics + raw source on first paint without throwing!
		for (const badPath of ["/workspace/root-collision.mindmap.yaml", "/workspace/near-limit.mindmap.yaml"]) {
			page.render(<HostedMindmapPane piece={[machine, ...pathSegments(badPath)]} />);
			await waitFor(
				() => {
					assert.ok(document.querySelector("[data-mindmap-diagnostics]"));
					assert.ok(document.querySelector("[data-mindmap-raw-source]"));
				},
				{ timeout: 5000 },
			);
		}

		// 2. ±95,000 wide extent map in 374px viewport: Fit fits all nodes inside viewport, and Zoom Out never jumps upward!
		const piece = [machine, ...pathSegments(mapPath)];
		const paneId = sidePaneId(MindmapPane.part, piece);
		const area = tabArea(paneId, []);

		page.render(
			<TestSessionTabsProvider value={area.tabs}>
				<TabNameReporters part={MindmapPane.part} pieces={[piece]} session={session} tabs={area.tabs} />
				<CloseReady contract={MindmapPaneClose} session={session} />
				<HostedMindmapPane piece={piece} />
			</TestSessionTabsProvider>,
		);

		await waitFor(
			() => {
				assert.ok(document.querySelector('[data-node-id="far-east"]'));
				assert.ok(document.querySelector("[data-close-ready]"));
			},
			{ timeout: 3000 },
		);

		fireEvent.click(document.querySelector<HTMLElement>('[aria-label="Fit to view"]')!);
		await waitFor(() => {
			const vpRect = document.querySelector<HTMLElement>("[data-mindmap-viewport]")!.getBoundingClientRect();
			const eastRect = document.querySelector<HTMLElement>('[data-node-id="far-east"]')!.getBoundingClientRect();
			const westRect = document.querySelector<HTMLElement>('[data-node-id="far-west"]')!.getBoundingClientRect();
			assert.ok(westRect.left >= vpRect.left - 1 && eastRect.right <= vpRect.right + 1);
		});

		const readZoomPct = () =>
			Number.parseFloat(
				(document.querySelector('[aria-label="Zoom to 100%"]')?.textContent ?? "0").replace("%", ""),
			);
		const fittedPct = readZoomPct();
		fireEvent.click(
			document.querySelector<HTMLElement>('[data-mindmap-zoom-controls] button[aria-label="Zoom out"]')!,
		);
		await sleep(50);
		const zoomedOutPct = readZoomPct();
		assert.ok(zoomedOutPct <= fittedPct, `Expected Zoom Out (${zoomedOutPct}%) <= Fit (${fittedPct}%)`);

		// 3. Unfinished new-link label (`linkLabelInput`) retains close protection even after Popover closes!
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);
		const newLinkInput = await waitFor(() => {
			const el = document.querySelector<HTMLInputElement>("[data-mindmap-link-label-input]");
			assert.ok(el);
			return el;
		});
		fireEvent.change(newLinkInput, { target: { value: "Unfinished new link" } });
		// Close Popover by clicking trigger again while leaving `newLinkInput` uncommitted
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);
		emitClose?.({ id: 77, machine, path: mapPath });
		assert.deepEqual(
			area.closed,
			[],
			"Unfinished new-link label must keep close protection active after Popover close",
		);

		// Clear the unfinished new-link label
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);
		const reopenedLinkInput = await waitFor(() => {
			const el = document.querySelector<HTMLInputElement>("[data-mindmap-link-label-input]");
			assert.ok(el);
			return el;
		});
		fireEvent.change(reopenedLinkInput, { target: { value: "" } });
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);

		// 4. Pending Reload freezes editor inputs, toolbar actions, and Overwrite; failed reload restores editable draft!
		returnStaleConflict = true;
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-add-child]")!);
		await waitFor(
			() => {
				assert.ok(document.querySelector("[data-mindmap-overwrite-disk]"));
			},
			{ timeout: 3000 },
		);

		const originNode = document.querySelector<HTMLElement>('[data-node-id="root"]')!;
		originNode.focus();
		await pressEditKey();
		const activeTextarea = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>('[data-node-editor="root"]');
			assert.ok(el);
			return el;
		});
		fireEvent.change(activeTextarea, { target: { value: "Protected during pending reload" } });

		// Arm held reload and confirm Reload from disk
		holdNextReload = "armed";
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-reload-disk]")!);
		const confirmBtn = await waitFor(() => {
			const btn = [...document.querySelectorAll("button")].find(
				(b) => b.textContent?.trim() === "Discard edits and reload",
			);
			assert.ok(btn);
			return btn;
		});
		await page.user.click(confirmBtn);

		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-reloading"), "true");
		});
		// While reload is pending, textarea is readOnly and Overwrite + toolbar buttons are disabled!
		assert.equal(activeTextarea.readOnly, true);
		assert.equal(document.querySelector<HTMLButtonElement>("[data-mindmap-overwrite-disk]")?.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>("[data-mindmap-add-child]")?.disabled, true);

		// Fail the pending reload -> editor unfreezes and retains the exact inline draft!
		await waitFor(() => assert.ok(typeof holdNextReload === "function"));
		if (typeof holdNextReload === "function") (holdNextReload as (failed: boolean) => void)(true);
		await waitFor(() => {
			assert.ok(document.body.textContent?.includes("Reload denied while editing."));
		});
		assert.equal(activeTextarea.readOnly, false);
		assert.equal(activeTextarea.value, "Protected during pending reload");
		await page.loaded();
		assert.equal(page.errors.length, 0);
	} finally {
		if (typeof holdNextReload === "function") (holdNextReload as (failed: boolean) => void)(false);
		await page.close(ctx);
	}
});

it("handles '->' node IDs & reciprocal links, endpoint-bound link drafts with Discard, untouched empty titles, keyboard Undo/Redo focus rehoming, delayed picker Open races, and mismatched reload path rejection", async () => {
	const pathA = "/workspace/alpha.mindmap.yaml";
	const pathB = "/workspace/bravo.mindmap.yaml";
	let yamlA = "version: 1\nroot:\n  id: root\n  text: Stale Map A\n  children: []\n";
	let yamlB = [
		"version: 1",
		"layout: horizontal-tree",
		"root:",
		"  id: root",
		'  text: ""',
		"  children:",
		"    - id: a",
		"      text: Node A",
		"    - id: a->a",
		"      text: Node Arrow",
		"links:",
		"  - from: a",
		"    to: a->a",
		"    label: forward",
		"",
	].join("\n");

	let holdResolveA: (() => void) | "armed" | undefined;
	let holdSaveB: (() => void) | "armed" | undefined;
	let symlinkRetargetAToB = false;
	let forceMismatchedReloadPath = false;
	let returnStaleOnSaveB = false;
	let simulateExternalDeletedB = false;
	let resolveCount = 0;
	let readCount = 0;
	const readPaths: string[] = [];
	const savedB: string[] = [];
	let emitClose: ((ev: MindmapPaneCloseEvent) => void) | undefined;

	const agentThing = ids.thing("agent-final-audit");
	const emptyRows = constant({ rows: [], moreAfter: false });
	const noWrite = async () => {
		throw invalid("args", "unused");
	};

	const page = await fixturePage(
		{
			viewport: { phone: false, width: 1120, height: 740 },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [
					{
						workspace: session,
						kind: ids.kind("pi.sessions.session"),
						name: "Final audit test",
						things: [{ thing: agentThing, kind: AgentKind.name, name: "Agent", ticks: ["read"] }],
					},
				],
			},
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				OFFLINE_ROOM,
				standIn(AgentKind, () => ({
					main: constant(ROOT_CONVERSATION),
					location: constant({ machine, folder: "/workspace" as FolderPath }),
					model: constant(null),
					settings: emptyRows,
					conversations: emptyRows,
					subagents: emptyRows,
					archivedSubagents: emptyRows,
					moveLocation: noWrite,
					setModel: noWrite,
					setCompaction: noWrite,
					setMain: noWrite,
					addAgent: noWrite,
					setTools: noWrite,
					archiveAgent: noWrite,
				})),
				{
					session,
					serve: (host) => {
						host.serve(
							MindmapPaneClose,
							(_params, _principal, _admitted, self) => {
								const requested = self.events<MindmapPaneCloseEvent>();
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
							MindmapService,
							() => ({
								openTarget: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								changeMap: async () => {
									throw invalid("args", "Not used by this browser fixture.");
								},
								findFiles: async () => ({
									machine,
									rootFolder: "/workspace",
									items: [
										{
											path: pathA,
											displayPath: "alpha.mindmap.yaml",
											name: "alpha.mindmap.yaml",
											kind: "file" as const,
										},
										{
											path: pathB,
											displayPath: "bravo.mindmap.yaml",
											name: "bravo.mindmap.yaml",
											kind: "file" as const,
										},
									],
									truncated: false,
								}),
								resolveTarget: async ({ path }) => {
									resolveCount += 1;
									const full = path.startsWith("/") ? path : `/workspace/${path}`;
									if (full === pathA && symlinkRetargetAToB) {
										return {
											machine,
											resolvedPath: pathB,
											kind: "mindmap" as const,
										};
									}
									if (full === pathB && simulateExternalDeletedB) {
										return {
											machine,
											resolvedPath: full,
											kind: "missing" as const,
										};
									}
									if (full === pathA && holdResolveA === "armed") {
										await new Promise<void>((r) => {
											holdResolveA = r;
										});
										holdResolveA = undefined;
									}
									return {
										machine,
										resolvedPath: full,
										kind: "mindmap" as const,
									};
								},
								readFile: async ({ path }) => {
									readCount += 1;
									readPaths.push(path);
									if (path === pathB && simulateExternalDeletedB) {
										throw forbidden("File deleted externally.");
									}
									if (forceMismatchedReloadPath) {
										return {
											machine,
											path: "/workspace/hijacked-other.mindmap.yaml",
											content: "version: 1\nroot:\n  id: root\n  text: Hijacked\n",
											size: 46,
											mtimeMs: 5000,
											revision: makeRev(9),
											writable: true,
											valid: true,
											diagnostics: [],
										};
									}
									const text = path === pathA ? yamlA : yamlB;
									return {
										machine,
										path,
										content: text,
										size: text.length,
										mtimeMs: 1000,
										revision: makeRev(1),
										writable: true,
										valid: true,
										diagnostics: [],
									};
								},
								saveFile: async ({ path, content }): Promise<MindmapSaveResult> => {
									if (path === pathB && holdSaveB === "armed") {
										await new Promise<void>((r) => {
											holdSaveB = r;
										});
										holdSaveB = undefined;
									}
									if (path === pathB && returnStaleOnSaveB) {
										return {
											ok: false,
											conflict: true,
											reason: "stale",
											error: "External edit.",
											remoteContent: yamlB,
											remoteMtimeMs: 3000,
											remoteRevision: makeRev(99),
											remoteValid: true,
										};
									}
									if (path === pathA) {
										yamlA = content;
									} else if (path === pathB) {
										yamlB = content;
										savedB.push(content);
									}
									return {
										ok: true,
										path,
										size: content.length,
										mtimeMs: 2000,
										revision: makeRev(savedB.length + 1),
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.mindmap", facet: mindmapWeb }],
		},
		ctx,
	);

	try {
		seenTranslators.clear();
		const pieceB = [machine, ...pathSegments(pathB)];
		const paneIdB = sidePaneId(MindmapPane.part, pieceB);
		const area = tabArea(paneIdB, []);

		// Start on empty picker with real stateful route + SessionSideProvider so `route.replace` is exercised end-to-end!
		let activePiece: readonly string[] = [];
		const openedSpots: { machine: string; path: string }[] = [];
		const mockSide: SessionSide = {
			area: "test-side-area",
			open: (_entry: unknown, value?: unknown) => {
				if (value && typeof value === "object" && "machine" in value && "path" in value) {
					const s = value as { machine: string; path: string };
					openedSpots.push(s);
					activePiece = [s.machine, ...pathSegments(s.path)];
					rerenderPicker();
				}
			},
		};
		function rerenderPicker() {
			page.render(
				<SessionSideProvider value={mockSide}>
					<TestSessionTabsProvider value={area.tabs}>
						<TranslatorIdentityProbe />
						<CloseReady contract={MindmapPaneClose} session={session} />
						<HostedMindmapPane
							onPieceChange={(next) => {
								activePiece = next;
								rerenderPicker();
							}}
							piece={activePiece}
						/>
					</TestSessionTabsProvider>
				</SessionSideProvider>,
			);
		}
		rerenderPicker();

		// Wait until `effectiveMachine` arrives so `ScopedPathFinder` has its stable machine-scoped key!
		await waitFor(() => {
			assert.ok(document.body.textContent?.includes("Open a .mindmap.yaml, .mindmap.yml or .myaml file"));
		});

		const liveFinderInput = () => document.querySelector<HTMLInputElement>("[data-workspace-finder-input]")!;

		// Hold `resolveTarget` for A, trigger dropdown selection (`onOpenFile` -> `handleFinderOpen(pathA)`),
		// then open B and release delayed A — stale A must NEVER replace B!
		holdResolveA = "armed";
		await page.user.click(liveFinderInput());
		const optionA = await waitFor(() => {
			const opt = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
				el.textContent?.includes("alpha.mindmap.yaml"),
			);
			assert.ok(opt);
			return opt;
		});
		await page.user.click(optionA);
		await waitFor(() => assert.ok(typeof holdResolveA === "function"));

		// Before A finishes resolving, open B from the picker!
		await page.user.clear(liveFinderInput());
		await page.user.type(liveFinderInput(), pathB);
		fireEvent.submit(liveFinderInput().closest("form")!);

		await waitFor(
			() => {
				assert.ok(document.querySelector('[data-node-id="a->a"]'));
			},
			{ timeout: 3000 },
		);

		// Release delayed A -> must NOT overwrite B!
		if (typeof holdResolveA === "function") (holdResolveA as () => void)();
		await sleep(80);
		assert.ok(document.querySelector('[data-node-id="a->a"]'), "Delayed A resolve must never replace active B");

		// 1. Untouched empty `text: ""` on root: F2 -> Enter with no typing must NOT autosave `"Node"`,
		// AND active IME composition (`isComposing: true` / `compositionStart`) ignores premature Enter & Escape!
		const rootCard = document.querySelector<HTMLElement>('[data-node-id="root"]')!;
		rootCard.focus();
		await pressEditKey();
		const rootEditor = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>('[data-node-editor="root"]');
			assert.ok(el);
			return el;
		});
		assert.equal(rootEditor.value, "");
		fireEvent.compositionStart(rootEditor);
		// Unflagged Enter before onChange stays open
		fireEvent.keyDown(rootEditor, { key: "Enter" });
		// onChange triggers React re-render while composition is STILL active (no compositionEnd yet!)
		fireEvent.change(rootEditor, { target: { value: "にほん" } });
		// Unflagged Enter & Escape AFTER onChange (without compositionEnd) MUST STILL stay open!
		fireEvent.keyDown(rootEditor, { key: "Enter" });
		fireEvent.keyDown(rootEditor, { key: "Escape" });
		assert.ok(
			document.querySelector('[data-node-editor="root"]'),
			"Unflagged Enter/Escape after onChange during active composition must not close or save inline editor",
		);
		assert.equal(savedB.length, 0);
		fireEvent.compositionEnd(rootEditor);
		handledKey(rootEditor);
		handledKey(rootEditor, "Enter");
		assert.ok(document.activeElement === rootEditor, "a handled key keeps focus in the editor");
		assert.equal(rootEditor.value, "にほん");
		// Restore `""` and press non-composing Enter -> untouched empty title remains a pure no-op!
		fireEvent.change(rootEditor, { target: { value: "" } });
		fireEvent.keyDown(rootEditor, { key: "Enter" });
		await sleep(450);
		assert.equal(savedB.length, 0, "Untouched empty title F2->Enter must be a no-op with zero saves");

		// 1c. Held autosave finishing for `B` MUST NOT reset Finder input or cancel an already-submitted Open for `A`!
		holdSaveB = "armed";
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-add-child]")!);
		await waitFor(() => assert.ok(typeof holdSaveB === "function"));

		holdResolveA = "armed";
		await page.user.clear(liveFinderInput());
		await page.user.type(liveFinderInput(), pathA);
		await page.user.click(document.querySelector<HTMLElement>("[data-workspace-finder-open] button")!);
		await waitFor(() => assert.ok(typeof holdResolveA === "function"));

		// Finish `B`'s held autosave while `route` is still `B` and `A` Open is pending!
		if (typeof holdSaveB === "function") (holdSaveB as () => void)();
		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-status"), "saved");
		});
		assert.equal(
			liveFinderInput().value,
			pathA,
			"Finishing autosave on current route must not wipe typed/submitted Finder input",
		);

		// Release `A`'s in-flight `resolveTarget` -> `A` opens cleanly instead of being silently ignored!
		if (typeof holdResolveA === "function") (holdResolveA as () => void)();
		await waitFor(
			() => {
				assert.ok(document.body.textContent?.includes("Stale Map A"));
			},
			{ timeout: 3000 },
		);

		// Return to `pathB`, delete the temporary child node back to 3 nodes, and test last-toolbar-Undo/Redo focus handoff!
		activePiece = pieceB;
		rerenderPicker();
		await waitFor(
			() => {
				assert.ok(document.querySelector('[data-node-id="a->a"]'));
			},
			{ timeout: 3000 },
		);
		const tempExtra = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(
			(c) => !["root", "a", "a->a"].includes(c.getAttribute("data-node-id") ?? ""),
		)!;
		await page.user.click(tempExtra);
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-delete-node]")!);
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 3);
		});
		const initialUndoBtn = document.querySelector<HTMLButtonElement>("[data-mindmap-undo]")!;
		const initialRedoBtn = document.querySelector<HTMLButtonElement>("[data-mindmap-redo]")!;
		initialUndoBtn.focus();
		fireEvent.click(initialUndoBtn);
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 4);
		});
		assert.equal(initialUndoBtn.disabled, true);
		assert.equal(
			document.activeElement === initialRedoBtn,
			true,
			"Last toolbar Undo must move focus to enabled Redo button instead of stranding BODY",
		);
		fireEvent.click(initialRedoBtn);
		await waitFor(() => {
			assert.equal(document.querySelectorAll('[role="treeitem"]').length, 3);
		});
		assert.equal(
			document.activeElement === initialUndoBtn,
			true,
			"Last toolbar Redo must move focus back to enabled Undo button",
		);
		await waitFor(() => {
			assert.equal(document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-status"), "saved");
		});
		savedB.length = 0;

		// 2. Per-directed-pair `pendingNewLinkDrafts`: typing a second draft on `a->a -> root` MUST NOT overwrite
		// the first draft on `root -> a`, and each pair can be discarded independently!
		await page.user.click(document.querySelector<HTMLElement>('[data-node-id="root"]')!);
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);
		const draftInput = await waitFor(() => {
			const el = document.querySelector<HTMLInputElement>("[data-mindmap-link-label-input]");
			assert.ok(el);
			return el;
		});
		const rootTargetSelect = document.querySelector<HTMLSelectElement>("[data-mindmap-link-target-select]")!;
		fireEvent.change(rootTargetSelect, { target: { value: "a" } });
		fireEvent.change(draftInput, { target: { value: "bound-to-root-a" } });
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);

		// Select `a->a` and reopen Links Popover:
		// - `arrowLinkInput` is `""` (not retargeted!)
		// - Type a SECOND draft `"bound-to-arrow-root"` on `a->a -> root` -> MUST NOT overwrite `"bound-to-root-a"`!
		const arrowCard = document.querySelector<HTMLElement>('[data-node-id="a->a"]')!;
		await page.user.click(arrowCard);
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);

		const arrowLinkInput = await waitFor(() => {
			const el = document.querySelector<HTMLInputElement>("[data-mindmap-link-label-input]");
			assert.ok(el);
			return el;
		});
		assert.equal(arrowLinkInput.value, "", "Pending link draft must not retarget to another selected source node");
		const arrowTargetSelect = document.querySelector<HTMLSelectElement>("[data-mindmap-link-target-select]")!;
		fireEvent.change(arrowTargetSelect, { target: { value: "root" } });
		fireEvent.change(arrowLinkInput, { target: { value: "bound-to-arrow-root" } });
		// Off-pair banner for `root -> a` is STILL present even after typing a second draft on `a->a -> root`!
		assert.equal(document.querySelectorAll("[data-mindmap-pending-link-draft]").length, 1);

		// Switch back to `root -> a` and verify `"bound-to-root-a"` was preserved!
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);
		await page.user.click(document.querySelector<HTMLElement>('[data-node-id="root"]')!);
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);
		await waitFor(() => {
			assert.equal(
				document.querySelector<HTMLInputElement>("[data-mindmap-link-label-input]")?.value,
				"bound-to-root-a",
			);
		});
		// Discard off-pair `a->a -> root` draft, then verify Ctrl+drag `root -> a` after dismissing Popover
		// preserves `"bound-to-root-a"` as the created cross-link's label!
		const discardOffPair = document.querySelector<HTMLButtonElement>("[data-mindmap-discard-link-draft]")!;
		await page.user.click(discardOffPair);
		assert.ok(!document.querySelector("[data-mindmap-discard-link-draft]"));
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);

		const rootBox = document.querySelector<HTMLElement>('[data-node-id="root"]')!.getBoundingClientRect();
		const aBox = document.querySelector<HTMLElement>('[data-node-id="a"]')!.getBoundingClientRect();
		fireEvent.pointerDown(document.querySelector<HTMLElement>('[data-node-id="root"]')!, {
			button: 0,
			ctrlKey: true,
			pointerId: 31,
			clientX: rootBox.left + rootBox.width / 2,
			clientY: rootBox.top + rootBox.height / 2,
		});
		fireEvent.pointerMove(window, {
			pointerId: 31,
			clientX: aBox.left + aBox.width / 2,
			clientY: aBox.top + aBox.height / 2,
		});
		fireEvent.pointerUp(window, {
			pointerId: 31,
			clientX: aBox.left + aBox.width / 2,
			clientY: aBox.top + aBox.height / 2,
		});
		await waitFor(() => {
			assert.match(yamlB, /bound-to-root-a/);
		});
		// Remove that `root -> a` link so subsequent assertions start with the original `a -> a->a` link!
		await page.user.click(document.querySelector<HTMLElement>('[data-node-id="root"]')!);
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);
		const removeRootToA = await waitFor(() => {
			const key = JSON.stringify(["root", "a"]);
			const btn = [...document.querySelectorAll<HTMLElement>("[data-mindmap-remove-link]")].find(
				(el) => el.getAttribute("data-mindmap-remove-link") === key,
			);
			assert.ok(btn);
			return btn;
		});
		await page.user.click(removeRootToA);
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);
		await page.user.click(arrowCard);
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);

		// Add reciprocal reverse link `a->a -> a` via keyboard Popover, then edit BOTH `a -> a->a` and `a->a -> a` labels and close Popover!
		const targetSelect = await waitFor(() => {
			const el = document.querySelector<HTMLSelectElement>("[data-mindmap-link-target-select]");
			assert.ok(el);
			return el;
		});
		const targetValues = [...targetSelect.options].map((o) => o.value);
		assert.ok(targetValues.includes("a"), "Reciprocal target 'a' must be selectable from 'a->a'");
		fireEvent.change(targetSelect, { target: { value: "a" } });
		fireEvent.change(document.querySelector<HTMLInputElement>("[data-mindmap-link-label-input]")!, {
			target: { value: "reverse" },
		});
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-add-link]")!);

		await waitFor(() => {
			assert.equal(document.querySelectorAll("[data-mindmap-existing-link-label]").length, 2);
		});
		const fwdKey = JSON.stringify(["a", "a->a"]);
		const revKey = JSON.stringify(["a->a", "a"]);
		const existingInputs = [...document.querySelectorAll<HTMLInputElement>("[data-mindmap-existing-link-label]")];
		const fwdInput = existingInputs.find((el) => el.getAttribute("data-mindmap-existing-link-label") === fwdKey)!;
		const revInput = existingInputs.find((el) => el.getAttribute("data-mindmap-existing-link-label") === revKey)!;
		assert.ok(fwdInput && revInput);
		fireEvent.change(fwdInput, { target: { value: "forward-updated" } });
		fireEvent.change(revInput, { target: { value: "reverse-updated" } });
		revInput.focus();
		handledKey(revInput, "Enter");
		handledKey(revInput);
		await sleep(450);
		assert.ok(document.activeElement === revInput && revInput.value === "reverse-updated");
		assert.doesNotMatch(yamlB, /forward-updated|reverse-updated/);
		// Close Popover -> commits both reciprocal arrow-ID labels cleanly without `"->"` split corruption!
		await page.user.click(document.querySelector<HTMLElement>("[data-mindmap-links-trigger]")!);
		await waitFor(() => {
			assert.match(yamlB, /forward-updated/);
			assert.match(yamlB, /reverse-updated/);
		});

		// 3. Tree-initiated Ctrl+Enter -> Ctrl+Z rehomes focus to surviving visible node so immediate Ctrl+Shift+Z redoes!
		const nodeACard = document.querySelector<HTMLElement>('[data-node-id="a"]')!;
		nodeACard.focus();
		await page.user.keyboard("{Control>}{Enter}{/Control}");
		const createdChildCard = await waitFor(() => {
			const cards = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
			const found = cards.find((c) => !["root", "a", "a->a"].includes(c.getAttribute("data-node-id") ?? ""));
			assert.ok(found);
			return found;
		});
		const createdChildId = createdChildCard.getAttribute("data-node-id")!;
		assert.equal(document.activeElement === createdChildCard, true);

		// Press Ctrl+Z on the newly created child -> removes child AND rehomes focus to parent `[data-node-id="a"]`!
		fireEvent.keyDown(createdChildCard, { key: "z", ctrlKey: true });
		await waitFor(() => {
			assert.ok(!document.querySelector(`[data-node-id="${createdChildId}"]`));
		});
		assert.equal(
			(document.activeElement as HTMLElement | null)?.getAttribute("data-node-id"),
			"a",
			"Tree-initiated Undo must rehome focus to surviving node instead of stranding BODY",
		);

		// Immediately dispatch Ctrl+Shift+Z on `document.activeElement` -> Redo restores child!
		fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Z", ctrlKey: true, shiftKey: true });
		await waitFor(() => {
			assert.ok(document.querySelector(`[data-node-id="${createdChildId}"]`));
		});

		// Clicking toolbar Undo leaves focus on the toolbar button (not hijacked by canvas)!
		const undoToolbarBtn = document.querySelector<HTMLButtonElement>("[data-mindmap-undo]")!;
		undoToolbarBtn.focus();
		fireEvent.click(undoToolbarBtn);
		await waitFor(() => {
			assert.ok(!document.querySelector(`[data-node-id="${createdChildId}"]`));
		});
		assert.equal(document.activeElement === undoToolbarBtn, true);

		// 4. Client defence-in-depth: if Reload returns a mismatched `snapshot.path`, reject it and preserve draft!
		returnStaleOnSaveB = true;
		fireEvent.click(document.querySelector<HTMLElement>("[data-mindmap-add-child]")!);
		const reloadTrigger = await waitFor(() => {
			const el = document.querySelector<HTMLElement>("[data-mindmap-reload-disk]");
			assert.ok(el);
			return el;
		});
		nodeACard.focus();
		await pressEditKey();
		const nodeAEditor = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>('[data-node-editor="a"]');
			assert.ok(el);
			return el;
		});
		fireEvent.change(nodeAEditor, { target: { value: "Unsaved draft kept on path mismatch" } });

		forceMismatchedReloadPath = true;
		await page.user.click(reloadTrigger);
		const confirmReload = await waitFor(() => {
			const btn = [...document.querySelectorAll("button")].find(
				(b) => b.textContent?.trim() === "Discard edits and reload",
			);
			assert.ok(btn);
			return btn;
		});
		await page.user.click(confirmReload);

		await waitFor(() => {
			assert.ok(document.body.textContent?.includes("Mind map target changed on disk; keeping your draft"));
		});
		assert.equal(nodeAEditor.value, "Unsaved draft kept on path mismatch");
		emitClose?.({ id: 91, machine, path: pathB });
		assert.deepEqual(area.closed, []);

		// 5. Restored-route + dirty draft + external deletion + live language switch (`page.setLanguage` rotating `t`):
		// Mark `pathB` externally deleted while `nodeAEditor` holds the dirty draft, then switch page language
		// (`en` -> `en-GB` -> `en-AU`), proving `useMessages(messages)` rotates `t` to distinct function identities
		// while `resolveTarget` and initial `readFile` NEVER rerun or unmount the draft!
		forceMismatchedReloadPath = false;
		simulateExternalDeletedB = true;
		const resolvesBeforeLang = resolveCount;
		const readsBeforeLang = readCount;
		const initialTranslatorCount = seenTranslators.size;
		nodeAEditor.focus();

		page.setLanguage("en-GB");
		await waitFor(
			() => {
				assert.ok(seenTranslators.size > initialTranslatorCount);
			},
			{ timeout: 3000 },
		);
		assert.equal(resolveCount, resolvesBeforeLang, "Language switch must never rerun restored-route resolveTarget");
		assert.equal(readCount, readsBeforeLang, "Language switch must never rerun initial readFile");
		assert.equal(nodeAEditor.value, "Unsaved draft kept on path mismatch");
		assert.equal(document.activeElement === nodeAEditor, true);

		const afterGbCount = seenTranslators.size;
		page.setLanguage("en-AU");
		await waitFor(
			() => {
				assert.ok(seenTranslators.size > afterGbCount);
			},
			{ timeout: 3000 },
		);
		assert.equal(resolveCount, resolvesBeforeLang);
		assert.equal(readCount, readsBeforeLang);
		assert.equal(nodeAEditor.value, "Unsaved draft kept on path mismatch");

		// 6. Same-mounted route changes while `B` is dirty (`B` -> valid `A` -> `B` AND `B` -> refused/retargeted `A` -> `B`):
		// `B`'s mounted editor and `nodeAEditor` draft MUST stay mounted and intact across both valid and invalid routes!
		simulateExternalDeletedB = false;
		symlinkRetargetAToB = false;
		readPaths.length = 0;

		// 6a. Same-mounted route change to VALID `pathA` while `B` is dirty -> `B` stays mounted with draft intact!
		activePiece = [machine, ...pathSegments(pathA)];
		rerenderPicker();
		await waitFor(() => {
			assert.ok(document.body.textContent?.includes("Save or discard your unsaved changes"));
		});
		assert.equal(nodeAEditor.isConnected, true, "Dirty B editor must remain mounted when route changes to valid A");
		assert.equal(nodeAEditor.value, "Unsaved draft kept on path mismatch");
		assert.deepEqual(readPaths, [], "Frozen dirty B must not read A while pinned");

		// Return route back to `pathB` -> warning clears and `B`'s draft is still intact!
		activePiece = pieceB;
		rerenderPicker();
		await waitFor(() => {
			assert.ok(!document.body.textContent?.includes("Save or discard your unsaved changes"));
		});
		assert.equal(nodeAEditor.isConnected, true);
		assert.equal(nodeAEditor.value, "Unsaved draft kept on path mismatch");

		// 6b. Same-mounted route change to REFUSED/RETARGETED `pathA -> pathB` while `B` is dirty -> `B` STILL stays mounted!
		symlinkRetargetAToB = true;
		activePiece = [machine, ...pathSegments(pathA)];
		rerenderPicker();
		await waitFor(() => {
			assert.ok(document.body.textContent?.includes("Save or discard your unsaved changes"));
		});
		assert.equal(nodeAEditor.isConnected, true, "Dirty B editor must remain mounted when route changes to refused A");
		assert.equal(nodeAEditor.value, "Unsaved draft kept on path mismatch");

		// Return route back to `pathB` -> warning clears and `B`'s draft is STILL intact!
		activePiece = pieceB;
		rerenderPicker();
		await waitFor(() => {
			assert.ok(!document.body.textContent?.includes("Save or discard your unsaved changes"));
		});
		assert.equal(nodeAEditor.isConnected, true);
		assert.equal(nodeAEditor.value, "Unsaved draft kept on path mismatch");

		// 7. Standalone view (`!side || !tabs`) picker open while `B` is dirty -> refuses in-place replacement!
		returnStaleOnSaveB = false;
		page.render(
			<div data-standalone-stage="">
				<HostedMindmapPane piece={pieceB} />
			</div>,
		);
		const standaloneCardA = await waitFor(
			() => {
				const el = document.querySelector<HTMLElement>('[data-standalone-stage] [data-node-id="a"]');
				assert.ok(el);
				return el;
			},
			{ timeout: 3000 },
		);
		standaloneCardA.focus();
		await pressEditKey();
		const standaloneEditor = await waitFor(
			() => {
				const el = document.querySelector<HTMLTextAreaElement>('[data-standalone-stage] [data-node-editor="a"]');
				assert.ok(el);
				return el;
			},
			{ timeout: 3000 },
		);
		fireEvent.change(standaloneEditor, { target: { value: "Standalone dirty draft in B" } });

		symlinkRetargetAToB = false;
		await page.user.clear(liveFinderInput());
		await page.user.type(liveFinderInput(), pathA);
		await page.user.click(document.querySelector<HTMLElement>("[data-workspace-finder-open] button")!);
		await waitFor(
			() => {
				assert.ok(document.body.textContent?.includes("Save or discard your unsaved changes"));
			},
			{ timeout: 3000 },
		);
		assert.equal(standaloneEditor.isConnected, true, "Standalone dirty B must not be replaced by picker Open");
		assert.equal(standaloneEditor.value, "Standalone dirty draft in B");
		assert.equal(liveFinderInput().value, pathB);

		// 7b. Clean standalone (`!side || !tabs`) at BOTH restored `pieceB` AND empty `[]` route:
		// Cancel `standaloneEditor` so `B` is clean, then open `pathA` via picker (`localSpot = pathA`) ->
		// MUST NOT bounce `B -> A -> B`, and BOTH `F2 -> Escape` and `F2 -> Enter` autosave on `localSpot = pathA`
		// MUST keep `pathA` mounted without reverting to `B` or empty!
		fireEvent.keyDown(standaloneEditor, { key: "Escape" });
		await waitFor(
			() => {
				assert.ok(!document.querySelector('[data-node-editor="a"]'));
			},
			{ timeout: 3000 },
		);

		for (const basePiece of [pieceB, [] as readonly string[]]) {
			const stageName = basePiece.length > 0 ? "from-b" : "from-empty";
			page.render(
				<div data-standalone-clean-stage={stageName} key={stageName}>
					<HostedMindmapPane piece={basePiece} />
				</div>,
			);
			await waitFor(
				() => {
					if (basePiece.length > 0) {
						assert.ok(document.querySelector('[data-standalone-clean-stage="from-b"] [data-node-id="a"]'));
					} else {
						assert.ok(document.querySelector('[data-standalone-clean-stage="from-empty"] [data-mindmap-empty]'));
					}
				},
				{ timeout: 3000 },
			);

			readPaths.length = 0;
			await page.user.clear(liveFinderInput());
			await page.user.type(liveFinderInput(), pathA);
			await page.user.click(document.querySelector<HTMLElement>("[data-workspace-finder-open] button")!);
			await waitFor(
				() => {
					assert.ok(
						document.body.textContent?.includes("Stale Map A") ||
							document.body.textContent?.includes("Standalone Saved A"),
					);
				},
				{ timeout: 3000 },
			);
			await sleep(60);
			assert.ok(
				readPaths.length >= 1 && readPaths.every((p) => p === pathA),
				`Clean standalone picker Open (${stageName}) must read only A without bouncing back to B (got ${JSON.stringify(readPaths)})`,
			);

			// Edit & Escape on standalone `localSpot = pathA` -> stays on `pathA`!
			const cardRootA = document.querySelector<HTMLElement>('[data-node-id="root"]')!;
			cardRootA.focus();
			await pressEditKey();
			const editorRootA = await waitFor(() => {
				const el = document.querySelector<HTMLTextAreaElement>('[data-node-editor="root"]');
				assert.ok(el);
				return el;
			});
			fireEvent.change(editorRootA, { target: { value: "Temporary unsaved" } });
			fireEvent.keyDown(editorRootA, { key: "Escape" });
			await sleep(60);
			assert.equal(liveFinderInput().value, pathA, "Standalone Escape must keep localSpot A active");

			// Edit & Enter autosave on standalone `localSpot = pathA` -> saves and stays on `pathA`!
			const nextTitle = `Standalone Saved A (${stageName})`;
			const cardRootA2 = document.querySelector<HTMLElement>('[data-node-id="root"]')!;
			cardRootA2.focus();
			await pressEditKey();
			const editorRootA2 = await waitFor(() => {
				const el = document.querySelector<HTMLTextAreaElement>('[data-node-editor="root"]');
				assert.ok(el);
				return el;
			});
			fireEvent.change(editorRootA2, { target: { value: nextTitle } });
			fireEvent.keyDown(editorRootA2, { key: "Enter" });
			await waitFor(
				() => {
					assert.equal(
						document.querySelector("[data-mindmap-editor]")?.getAttribute("data-mindmap-status"),
						"saved",
					);
				},
				{ timeout: 3000 },
			);
			assert.equal(liveFinderInput().value, pathA, "Standalone autosave completion must keep localSpot A active");
			assert.ok(document.body.textContent?.includes(nextTitle));
		}

		// 8. Clean restored route `pathA` after external symlink retarget `pathA -> pathB`:
		// Must refuse canonical mismatch BEFORE mounting `MindmapDocumentHost`, never reading or saving `pathB`!
		symlinkRetargetAToB = true;
		readPaths.length = 0;
		const savesBeforeSymlinkRoute = savedB.length;
		page.render(
			<div data-clean-retarget-stage="">
				<HostedMindmapPane piece={[machine, ...pathSegments(pathA)]} />
			</div>,
		);

		await waitFor(
			() => {
				assert.ok(
					document.body.textContent?.includes(
						"Mind map target changed on disk (symbolic link or path replacement)",
					),
				);
			},
			{ timeout: 3000 },
		);
		assert.ok(!document.querySelector("[data-mindmap-editor]"));
		assert.deepEqual(readPaths, [], "Restored symlinked route A->B must never read B");
		assert.equal(savedB.length, savesBeforeSymlinkRoute);

		await page.loaded();
		assert.equal(page.errors.length, 0);
	} finally {
		if (typeof holdSaveB === "function") (holdSaveB as () => void)();
		if (typeof holdResolveA === "function") (holdResolveA as () => void)();
		await page.close(ctx);
	}
});

it("binds Edit to the Files area, machine and canonical snapshot, and drops late reads after a tab switch", async () => {
	const path = "/workspace/shared %23 α.myaml";
	const source = 'title: "<script>bad()</script>"\n';
	let saved = source;
	const calls: { machine: string }[] = [];
	const opened: unknown[] = [];
	const side: SessionSide = {
		area: "left",
		open: (token: unknown, value?: unknown, options?: unknown) => {
			opened.push({ token, value, options });
		},
	};
	const file: FileViewerProps["file"] = {
		name: "shared %23 α.myaml",
		path,
		size: source.length,
		text: async () => source,
		url: async () => {
			throw new Error("no download");
		},
		page: async () => {
			throw new Error("no page");
		},
	};
	const location = { session, machine, path };
	const status: FileViewerProps["onStatus"] = () => {};
	let revision = 1,
		writable = true;
	let wait: Promise<void> | undefined;
	const refused = async (): Promise<never> => {
		throw forbidden("Not offered by Files");
	};
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Preview" }],
			},
			serve: [
				machineDirectoryStandIn(),
				PI_KEYS,
				{
					serve: (host) =>
						host.serve(
							MindmapService,
							() => ({
								openTarget: refused,
								resolveTarget: refused,
								findFiles: refused,
								saveFile: refused,
								changeMap: refused,
								readFile: async (input) => {
									calls.push(input);
									await wait;
									return {
										path,
										machine,
										content: saved,
										size: new TextEncoder().encode(saved).length,
										mtimeMs: 0,
										revision: makeRev(revision),
										valid: true,
										writable,
										diagnostics: [],
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						),
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.mindmap", facet: mindmapWeb }],
		},
		ctx,
	);
	const paneId = (target: typeof location) =>
		sidePaneId(FilePane.part, [target.machine, ...pathSegments(target.path)]);
	const other = paneId({ ...location, machine: otherMachine });
	const own = paneId(location);
	// The focused tab names the identical path on another machine. Only the enclosing tab may open.
	const { tabs } = tabArea(other, [own]);
	function Commands() {
		useFilePreviewSession(session);
		return null;
	}
	const render = (spot?: typeof location, view = file, body = spot && paneId(spot), owner = true) => {
		const pane = spot && paneId(spot);
		page.render(
			<SessionSideProvider value={side}>
				{owner ? <Commands /> : null}
				<TestSessionTabsProvider value={tabs}>
					<div data-coding-session={spot?.session}>
						<section ref={tabs.area}>
							<div data-pane-body="" data-pane={body}>
								<div data-coding-view={pane}>
									<div data-files-pane-file={spot?.path}>
										<div data-files-file={view.path}>
											<div data-files-shown="rcarmo.mindmap.preview">
												<MindmapFilePreview key={pane} file={view} onStatus={status} />
											</div>
										</div>
									</div>
								</div>
							</div>
						</section>
					</div>
				</TestSessionTabsProvider>
			</SessionSideProvider>,
		);
	};
	const edit = () => document.querySelector<HTMLButtonElement>("[data-mindmap-preview] button");
	const ready = async () => waitFor(() => assert.ok(!!edit()));
	try {
		render();
		await waitFor(() => assert.ok(!!document.querySelector("[data-mindmap-preview] img")));
		assert.equal(document.querySelectorAll("[data-mindmap-preview] script").length, 0);
		render({ ...location, session: ids.session("different") }, { ...file });
		await sleep(50);
		render(location, { ...file }, other);
		await sleep(50);
		render(location, { ...file }, own, false);
		await sleep(50);
		assert.equal(calls.length, 0);
		assert.ok(!edit());
		render({ ...location, path: "/alias.myaml" });
		await sleep(50);
		assert.equal(calls.length, 0);
		render({ ...location, machine: otherMachine });
		await waitFor(() => assert.equal(calls.at(-1)?.machine, otherMachine));
		await sleep(40);
		assert.ok(!edit());
		writable = false;
		render(location);
		await waitFor(() => assert.equal(calls.at(-1)?.machine, machine));
		await sleep(50);
		assert.ok(!edit());
		writable = true;
		// Same size is insufficient. Neither a content change nor a BOM appearing after Files read is a match.
		for (const mismatch of [source.replace("bad", "new"), `\uFEFF${source}`]) {
			saved = mismatch;
			const count = calls.length;
			render(location, { ...file });
			await waitFor(() => assert.ok(calls.length > count));
			await sleep(50);
			assert.ok(!edit());
		}
		render(location, { ...file, size: file.size + 3 });
		await ready();
		saved = `\uFEFF${source.replace("bad", "new")}`;
		fireEvent.click(edit()!);
		await waitFor(() => assert.ok(!edit()));
		assert.equal(opened.length, 0);
		saved = source;
		render(undefined);
		render(location, { ...file });
		await ready();
		assert.deepEqual({ ...calls.at(-1) }, { machine, path, workspace: session, expectedCanonicalPath: path });
		revision++;
		fireEvent.click(edit()!);
		await waitFor(() => assert.ok(!edit()));
		assert.equal(opened.length, 0);
		render(location, { ...file });
		await ready();
		writable = false;
		fireEvent.click(edit()!);
		await waitFor(() => assert.ok(!edit()));
		assert.equal(opened.length, 0, "access lost after preflight");
		writable = true;
		render(location, { ...file });
		await ready();
		const gate = Promise.withResolvers<void>();
		wait = gate.promise;
		const before = calls.length;
		fireEvent.click(edit()!);
		await waitFor(() => assert.equal(calls.length, before + 1));
		render(undefined, { ...file, path: "/workspace/different.myaml" });
		// render schedules the switch. Resolve the RPC only after React commits the other viewer.
		await waitFor(() => assert.ok(!edit()));
		gate.resolve();
		await sleep(70);
		assert.equal(opened.length, 0);
		render(location);
		await ready();
		fireEvent.click(edit()!);
		await waitFor(() => assert.equal(opened.length, 1));
		assert.deepEqual(opened[0], {
			token: MindmapPane,
			value: { machine, path },
			options: { pending: false, focus: true },
		});
		assert.equal(page.errors.length, 0);
	} finally {
		await page.close(ctx);
	}
});
