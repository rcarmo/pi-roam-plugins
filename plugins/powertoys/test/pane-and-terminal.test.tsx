import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Machine, Machines } from "@earendil-works/pi-roam/v1/environments";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import {
	applyPaneEdit,
	groupsOf,
	type PaneId,
	PaneLayout,
	type PaneNode,
	paneTree,
	splitPane,
} from "@earendil-works/pi-roam/v1/web/layout";
import { fireEvent, waitFor } from "@testing-library/dom";
import { useState } from "react";
import {
	ComposerResizePreference,
	FocusTitlePreference,
	HideInvitePreference,
	isShiftModEnter,
	MAX_TERMINAL_UPLOAD_BYTES,
	PaneControlsPreference,
	PowertoysTerminalUpload,
	quoteShellPath,
	quoteTerminalUploadPaths,
	SystemMetersPreference,
	sanitizeUploadFilename,
	TerminalDropPastePreference,
	TimingPanePreference,
} from "../contract.ts";
import { dispatchPasteToTerminalField } from "../terminal-upload.ts";
import powertoysWeb, { PowertoysHold } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("pt-panes-demo");
const unrelatedSession = ids.session("pt-another-session");
const testMachine = ids.thing("dev-host", Machine);

const secondMachine = ids.thing("other-host", Machine);

const PANE_A = "transcript" as PaneId;
const PANE_B = "side:files" as PaneId;
const PANE_C = "side:preview" as PaneId;

function SplitGridHarness() {
	const [tree, setTree] = useState<PaneNode>(() => {
		const initial = paneTree([PANE_A, PANE_B, PANE_C]);
		const withRight = splitPane(initial, PANE_B, initial.paneGroup, "right");
		const rightGroup = groupsOf(withRight).find((g) => g.paneGroup !== initial.paneGroup);
		return rightGroup
			? applyPaneEdit(withRight, { kind: "move", pane: PANE_C, paneGroup: rightGroup.paneGroup, before: null })
			: withRight;
	});
	const [focused, setFocused] = useState<PaneId>(PANE_B);

	return (
		<div data-coding-session={testSession} style={{ width: "1024px", height: "640px", display: "flex" }}>
			<PowertoysHold />
			<div style={{ flex: "1 1 0", display: "flex" }}>
				<PaneLayout
					focused={focused}
					onChange={(edit) => setTree((prev) => applyPaneEdit(prev, edit))}
					onClose={() => {}}
					onFocus={(pane) => setFocused(pane)}
					panes={[
						{ pane: PANE_A, title: "Chat", closable: false, content: <div>Chat body</div> },
						{ pane: PANE_B, title: "Files", closable: true, content: <div>Files body</div> },
						{ pane: PANE_C, title: "Preview", closable: true, content: <div>Preview body</div> },
					]}
					tree={tree}
				/>
			</div>
			<section data-terminals-pane="">
				<div data-terminal="term_1" data-terminal-state="connected">
					<textarea aria-label="Terminal input" data-terminal-input="" data-test-term-field="" />
				</div>
			</section>
			<div data-coding-session={unrelatedSession}>
				<section data-terminals-pane="">
					<div data-terminal="term_2" data-terminal-state="connected">
						<textarea aria-label="Other terminal input" data-terminal-input="" />
					</div>
				</section>
			</div>
		</div>
	);
}

let page: PageStandIns | undefined;

beforeEach(() => {
	page = undefined;
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("sanitizes filenames, quotes POSIX and Windows shell paths, and matches Shift+Mod+Enter", () => {
	assert.equal(sanitizeUploadFilename("../evil/shot 1.png"), ".._evil_shot 1.png");
	assert.equal(sanitizeUploadFilename("", "webp"), "clipboard.webp");
	assert.equal(quoteShellPath("/tmp/uploads/simple-file.png", "posix"), "/tmp/uploads/simple-file.png");
	assert.equal(quoteShellPath("/tmp/my folder/it's.png", "posix"), "'/tmp/my folder/it'\\''s.png'");
	assert.equal(
		quoteTerminalUploadPaths(["C:\\Users\\pi\\My Uploads\\a.png", "C:\\plain.png"], "windows"),
		"'C:\\Users\\pi\\My Uploads\\a.png' 'C:\\plain.png'",
	);

	assert.equal(isShiftModEnter({ key: "Enter", shiftKey: true, metaKey: true, ctrlKey: false, altKey: false }), true);
	assert.equal(isShiftModEnter({ key: "Enter", shiftKey: true, metaKey: false, ctrlKey: true, altKey: false }), true);
	assert.equal(
		isShiftModEnter({ key: "Enter", shiftKey: false, metaKey: true, ctrlKey: false, altKey: false }),
		false,
	);
});

it("injects desktop PaneTabBar Zoom/Restore & Split buttons and uploads dropped terminal files as quoted paths", async () => {
	const uploadedBatches: Array<{ session: string; machine: string; names: string[] }> = [];

	// Force wide viewport (`>= 48rem`) so `PaneLayout` mounts `PaneSplits` (`data-form="split"`).
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
	window.dispatchEvent(new Event("resize"));

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [
					{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "PT Panes" },
					{ workspace: unrelatedSession, kind: ids.kind("pi.sessions.session"), name: "Other panes" },
				],
			},
			preferences: [
				[TimingPanePreference, true],
				[SystemMetersPreference, false],
				[ComposerResizePreference, false],
				[HideInvitePreference, false],
				[FocusTitlePreference, false],
				[PaneControlsPreference, true],
				[TerminalDropPastePreference, true],
			],
			serve: [
				{
					serve: (host) => {
						host.serve(
							Machines,
							({ workspace }) => ({
								machines: constant({
									rows: (workspace === testSession ? [testMachine] : [testMachine, secondMachine]).map(
										(machine) => ({
											machine,
											name: machine,
											sortName: machine,
											access: "use" as const,
											agentsWork: true,
											status: "ready" as const,
										}),
									),
									moreAfter: false,
								}),
							}),
							{ admit: () => constant(allow({})) },
						);
						host.serve(
							PowertoysTerminalUpload,
							() => ({
								uploadFiles: async ({ session, machine, files }) => {
									uploadedBatches.push({ session, machine, names: files.map((f) => f.name) });
									const paths = files.map((f) => `/uploads/${session}/a1b2-${f.name}`);
									return {
										machine: testMachine,
										paths,
										quotedText: quoteTerminalUploadPaths(paths, "posix"),
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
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
			facets: [{ name: "rcarmo.powertoys", facet: powertoysWeb }],
			address: "/",
		},
		context,
	);

	page.render(<SplitGridHarness />);

	// 1. Verify quick Zoom & Split controls appear on desktop pane tab bars and toggle Zoom -> Restore.
	await waitFor(() => {
		assert.ok(document.querySelector("[data-powertoys-pane-zoom]") !== null, "renders Zoom button on split band");
		assert.ok(
			document.querySelector("[data-powertoys-split-right]") !== null,
			"renders Split right button on 2-tab group",
		);
		assert.ok(
			document.querySelector("[data-powertoys-split-down]") !== null,
			"renders Split down button on 2-tab group",
		);
	});

	const zoomButtons = document.querySelectorAll<HTMLButtonElement>("[data-powertoys-pane-zoom]");
	const rightGroupZoom = zoomButtons[zoomButtons.length - 1]!;
	assert.equal(rightGroupZoom.getAttribute("aria-pressed"), "false");
	fireEvent.click(rightGroupZoom);

	await waitFor(() => {
		const activeZoom = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-powertoys-pane-zoom]")).find(
			(btn) => btn.getAttribute("aria-pressed") === "true",
		);
		assert.ok(activeZoom !== undefined, "switches button into Restore state when zoomed");
		assert.match(activeZoom.textContent ?? "", /Restore/);
	});

	// 2. Verify dropping a file onto `[data-terminal]` uploads and pastes quoted path without Enter.
	await waitFor(() => {
		assert.equal(document.documentElement.dataset.powertoysTerminalDrop, "ready");
	});
	const termField = document.querySelector<HTMLTextAreaElement>("[data-test-term-field]")!;
	let pastedIntoPty = "";
	termField.addEventListener("paste", (ev) => {
		ev.preventDefault();
		pastedIntoPty = (ev as ClipboardEvent).clipboardData?.getData("text/plain") ?? "";
	});

	const termEl = document.querySelector<HTMLElement>("[data-terminal]")!;
	const fakeFile = new File([new Uint8Array([137, 80, 78, 71])], "my shot.png", { type: "image/png" });
	await waitFor(() => {
		fireEvent.dragOver(termEl, { dataTransfer: { files: [fakeFile], types: ["Files"] } });
		assert.equal(termEl.getAttribute("data-powertoys-drop-active"), "true");
	});
	fireEvent.drop(termEl, {
		dataTransfer: {
			files: [fakeFile],
			types: ["Files"],
		},
	});

	await waitFor(() => {
		assert.equal(termEl.getAttribute("data-powertoys-upload-error"), null);
		assert.equal(uploadedBatches.length, 1);
		assert.deepEqual(uploadedBatches[0], { session: testSession, machine: testMachine, names: ["my shot.png"] });
		assert.equal(pastedIntoPty, `'/uploads/${testSession}/a1b2-my shot.png'`);
		assert.equal(pastedIntoPty.endsWith("\n"), false, "never appends Enter");
	});

	const otherField = document.querySelector<HTMLTextAreaElement>("[data-terminal='term_2'] textarea")!;
	assert.equal(fireEvent.paste(otherField, { clipboardData: { files: [fakeFile], getData: () => "" } }), false);
	assert.match(otherField.parentElement?.querySelector('[role="alert"]')?.textContent ?? "", /Upload via Files/);
	assert.equal(uploadedBatches.length, 1);
	assert.equal(otherField.value, "");

	assert.equal(
		fireEvent.paste(otherField, {
			clipboardData: { files: [], getData: () => "ordinary text" },
		}),
		true,
		"plain text paste remains native",
	);

	// An oversized second file must not cause the first file to be read or the batch to be sent.
	const first = new File(["notes"], "notes.txt", { type: "text/plain" });
	let readFirst = false;
	Object.defineProperty(first, "arrayBuffer", {
		value: async () => {
			readFirst = true;
			return new ArrayBuffer(0);
		},
	});
	const big = new File([], "large.txt", { type: "text/plain" });
	Object.defineProperty(big, "size", { value: MAX_TERMINAL_UPLOAD_BYTES + 1 });
	fireEvent.drop(termEl, { dataTransfer: { files: [first, big], types: ["Files"] } });
	await waitFor(() => assert.match(termEl.getAttribute("data-powertoys-upload-error") ?? "", /16 MiB/));
	assert.equal(readFirst, false);
	assert.equal(uploadedBatches.length, 1);

	pastedIntoPty = "";
	// Clipboard image paste uses the same pinned target, including browsers exposing clipboard items only.
	assert.equal(
		fireEvent.paste(termField, {
			clipboardData: { items: [{ kind: "file", getAsFile: () => fakeFile }], getData: () => "" },
		}),
		false,
	);
	await waitFor(() => {
		assert.equal(uploadedBatches.length, 2);
		assert.deepEqual(uploadedBatches[1], uploadedBatches[0]);
		assert.equal(termEl.getAttribute("data-powertoys-upload-error"), null);
		assert.equal(pastedIntoPty, `'/uploads/${testSession}/a1b2-my shot.png'`);
	});

	// Direct helper verification
	dispatchPasteToTerminalField(termField, "'/tmp/second file.png'");
	assert.equal(pastedIntoPty, "'/tmp/second file.png'");
});

it("skips title and pane scans during meter and transcript updates but tracks structural changes", async (test) => {
	page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			preferences: [
				[FocusTitlePreference, true],
				[PaneControlsPreference, true],
				[SystemMetersPreference, false],
				[ComposerResizePreference, false],
				[TerminalDropPastePreference, false],
			],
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
			facets: [{ name: "rcarmo.powertoys", facet: powertoysWeb }],
			address: "/",
		},
		context,
	);
	page.render(<main data-test-screen="" />);
	await waitFor(() => assert.ok(document.querySelector("[data-test-screen]")));
	const screen = document.querySelector("[data-test-screen]")!;
	screen.innerHTML = `
		<span data-coding-title="session">Demo</span>
		<div data-pane-layout data-form="split"><div data-pane-group><div data-pane-tabs>
			<span data-pane-tab="one" data-active><span data-pane-title>Files</span></span>
			<span data-pane-tab="two"><span data-pane-title>Preview</span></span>
		</div></div></div>
		<section data-powertoys-meters><span data-powertoys-meter-value="cpu">0%</span></section>
		<div data-transcript><div data-transcript-markdown></div></div>`;
	const band = screen.querySelector("[data-pane-tabs]")!;
	const meter = screen.querySelector("[data-powertoys-meter-value]")!;
	const stream = screen.querySelector("[data-transcript-markdown]")!;
	const frame = async () => {
		// Deliver mutations first so our frame follows any scheduled pane sync.
		await Promise.resolve();
		await new Promise((resolve) => window.requestAnimationFrame(resolve));
	};
	await waitFor(() => {
		assert.equal(document.title, "Demo - Files");
		assert.ok(band.querySelector("[data-powertoys-split-right]"));
	});
	await frame();
	const titles = test.mock.method(document, "querySelector");
	const panes = test.mock.method(document.body, "querySelectorAll");
	const scans = () => ({
		title: titles.mock.calls.filter(({ arguments: [selector] }) => selector === "[data-coding-session]").length,
		pane: panes.mock.calls.filter(({ arguments: [selector] }) => selector === '[data-pane-layout][data-form="split"]')
			.length,
	});
	for (let i = 1; i <= 5; i++) {
		meter.firstChild!.nodeValue = `${i}%`;
		meter.setAttribute("title", `CPU ${i}%`);
		meter.append(document.createElement("i"));
		stream.innerHTML = `<h2>Section ${i}</h2><p><strong>Chunk</strong> ${i}</p>`;
		stream.setAttribute("aria-label", `Answer ${i}`);
		stream.toggleAttribute("data-active");
		await frame();
	}
	assert.deepEqual(scans(), { title: 0, pane: 0 });

	const second = band.querySelector('[data-pane-tab="two"]')!;
	band.querySelector("[data-active]")!.removeAttribute("data-active");
	second.setAttribute("data-active", "");
	await frame();
	assert.equal(document.title, "Demo - Preview");
	assert.deepEqual(scans(), { title: 1, pane: 1 });
	second.querySelector("[data-pane-title]")!.firstChild!.nodeValue = "Image";
	await frame();
	assert.equal(document.title, "Demo - Image");
	second.remove();
	await frame();
	assert.ok(!band.querySelector("[data-powertoys-split-right]"));
	band.append(second);
	await frame();
	assert.ok(band.querySelector("[data-powertoys-split-right]"));

	const group = document.createElement("div");
	group.innerHTML = "<div data-pane-group></div>";
	screen.querySelector("[data-pane-layout]")!.append(group);
	await frame();
	assert.ok(band.querySelector("[data-powertoys-pane-zoom]"));
	group.remove();
	await frame();
	assert.ok(!band.querySelector("[data-powertoys-pane-zoom]"));

	const modal = document.createElement("div");
	modal.innerHTML = '<section role="dialog"><h2><span>Settings</span></h2></section>';
	screen.append(modal);
	await frame();
	assert.equal(document.title, "Settings - Demo - Image");
	modal.querySelector("span")!.textContent = "Plugins";
	await frame();
	assert.equal(document.title, "Plugins - Demo - Image");
	modal.remove();
	await frame();
	assert.equal(document.title, "Demo - Image");

	const beforeFocus = scans();
	band.setAttribute("data-focused", "");
	await frame();
	assert.deepEqual(scans(), { title: beforeFocus.title + 1, pane: beforeFocus.pane + 1 });

	screen.innerHTML = `<span data-coding-title="session">Phone</span><span data-coding-title-mark="idle"></span>
		<div data-coding-strip><span data-active><button title="Files"></button></span></div>`;
	await frame();
	assert.equal(document.title, "Phone - Files");
	screen.querySelector("button")!.title = "Code";
	await frame();
	assert.equal(document.title, "Phone - Code");
	screen.querySelector("[data-coding-title-mark]")!.setAttribute("data-coding-title-mark", "working");
	await frame();
	assert.equal(document.title, "⟳ Phone - Code");
	document.title = "Navigating";
	window.dispatchEvent(new Event("popstate"));
	await frame();
	assert.equal(document.title, "⟳ Phone - Code");
});
