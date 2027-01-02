// roam-test: server shared/test/scheme.node.ts
// catalogue-test: preferences
import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, QUERY_MAX } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FilePane, FileViewers, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { type SessionSide, SessionSideProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useState } from "react";
import { sidePaneId, TabNameReporters, tabArea } from "../../../shared/pane-close/test/tabs.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { fixturePage, type StandIn } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import type { FindFilesInput, FindFilesResult } from "../../../shared/workspace-finder/schema.ts";
import {
	ViewerBackdropPreference,
	ViewerPaneClose,
	ViewerPanePreference,
	ViewerPaneUpdates,
	ViewerService,
	ViewerWatchIntervalPreference,
	ViewerWatchPreference,
} from "../contract.ts";
import { ViewerPane, viewerPaneRoute } from "../contract.web.ts";
import viewerWeb, { ViewerCadFileViewer, ViewerIcon, ViewerSidePane, ViewerSvgFileViewer } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("viewer-demo");
const testMachine = ids.thing("dev-host", Machine);
const otherMachine = ids.thing("other-host", Machine);
const SLOT_PIECE: readonly string[] = ["slot", "preview"];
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
const svgText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360"/></svg>';

function SvgViewerHarness({ onStatus }: { readonly onStatus: (st: ViewerStatus) => void }) {
	const viewers = useRegistry(FileViewers);
	const hasSvg = viewers ? [...viewers.values()].some((v) => v.value.viewer === "rcarmo.viewer.svg") : false;
	const hasCad = viewers ? [...viewers.values()].some((v) => v.value.viewer === "rcarmo.viewer.cad") : false;
	const hasScene = viewers ? [...viewers.values()].some((v) => v.value.viewer === "rcarmo.viewer.scene") : false;
	return (
		<div data-coding-session={testSession} style={{ width: "520px", height: "380px", display: "flex" }}>
			<span data-has-viewers={`${hasSvg},${hasCad},${hasScene}`} hidden />
			<span data-icon-probe="">
				<ViewerIcon size={20} />
				<ViewerIcon aria-label="Viewer tile" size={48} />
			</span>
			<ViewerSvgFileViewer
				file={{
					name: "latency.svg",
					path: "/work/plots/latency.svg",
					size: 128,
					text: async () => svgText,
					url: async () => "",
					page: async () => "",
				}}
				onStatus={onStatus}
			/>
		</div>
	);
}

function SidePaneHarness({
	initialPiece = SLOT_PIECE,
	side,
}: {
	readonly initialPiece?: readonly string[];
	readonly side?: SessionSide;
}) {
	const [piece, setPiece] = useState(initialPiece);
	const route = useHostedRoute(viewerPaneRoute, piece, setPiece);
	return (
		<div style={{ width: "560px", height: "420px", display: "flex" }}>
			<SessionSideProvider value={side}>
				<ViewerSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
			</SessionSideProvider>
			<button
				data-switch-machine=""
				onClick={() => route.go({ kind: "path", machine: otherMachine, path: "/work/models" })}
				type="button"
			>
				Switch machine
			</button>
		</div>
	);
}

function PreferencesProbe() {
	const sections = useRegistry(PreferenceSections);
	const Section = sections?.find((entry) => entry.name === "viewer")?.component;
	return Section ? <Section onPiece={() => {}} piece={[]} /> : null;
}

it("registers SVG, CAD, and Scene FileViewers, renders SVG dimensions, and toggles Fit/1:1 & backdrop", async () => {
	let latestStatus: ViewerStatus = { kind: "loading" };

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Viewer demo" }],
			},
			preferences: [
				[ViewerPanePreference, true],
				[ViewerWatchPreference, true],
				[ViewerWatchIntervalPreference, 1000],
				[ViewerBackdropPreference, "theme"],
			],
			serve: [
				PI_KEYS,
				{
					serve: (host) => {
						host.serve(
							ViewerPaneUpdates,
							() => ({ updates: constant({ selection: null, slotRevision: 0, target: null, reload: 0 }) }),
							{ admit: () => constant(allow({})) },
						);
						host.serve(
							ViewerService,
							() => {
								return {
									reloads: constant([]),
									slots: constant([]),
									findFiles: async () => ({
										machine: testMachine,
										rootFolder: "/work",
										items: [],
										truncated: false,
									}),
									setSlot: async (args) => ({ ...args, revision: 1 }),
									openCapability: async (args) => ({
										token: "tok_1",
										frameUrl: "/x/rcarmo.viewer/frame/tok_1/index.html",
										machine: testMachine,
										resolvedPath: args.path,
										rootPath: "/work",
										entryRelPath: "index.html",
										status: "ready" as const,
										kind: "html" as const,
										mime: "text/html; charset=utf-8",
										size: 42,
										mtimeMs: 1000,
									}),
									statTarget: async () => ({
										status: "ready" as const,
										kind: "html" as const,
										mime: "text/html; charset=utf-8",
										size: 42,
										mtimeMs: 1000,
										entryRelPath: "index.html",
									}),
									readBytesBase64: async () => ({
										base64: "",
										mime: "image/svg+xml",
										size: 0,
										mtimeMs: 1000,
									}),
									listDirectory: async (args) => ({
										machine: testMachine,
										resolvedPath: args.path,
										entries: [],
										truncated: false,
									}),
									revokeCapability: async () => ({ revoked: true as const }),
									bumpReload: async () => ({ revision: 1 }),
								};
							},
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.viewer", facet: viewerWeb }],
			address: "/",
		},
		context,
	);

	page.render(
		<SvgViewerHarness
			onStatus={(st) => {
				latestStatus = st;
			}}
		/>,
	);

	await waitFor(() => {
		assert.equal(latestStatus.kind, "shown");
		assert.equal(document.querySelector("[data-has-viewers]")?.getAttribute("data-has-viewers"), "true,true,true");
		assert.equal(document.querySelectorAll("[data-viewer-icon]").length, 2);
		assert.match(document.querySelector("[data-viewer-badge]")?.textContent ?? "", /640×360/);
	});

	const fitBtn = document.querySelector<HTMLButtonElement>("[data-viewer-fit]")!;
	assert.equal(fitBtn.textContent, "Fit");
	fireEvent.click(fitBtn);
	await waitFor(() => {
		assert.equal(fitBtn.textContent, "1:1");
	});

	const trigger = page.screen.getByRole("combobox", { name: "Backdrop" });
	trigger.focus();
	await page.user.keyboard("{Enter}");
	await page.screen.findByRole("option", { name: "Theme", selected: true });
	await page.user.keyboard("{Escape}");
	await waitFor(() => {
		assert.ok(!page.screen.queryByRole("listbox"), "the backdrop dropdown is closed");
		assert.ok(document.activeElement === trigger, "the backdrop trigger has focus");
	});
	assert.equal(document.querySelector(".rcarmo-viewer-stage")?.getAttribute("data-backdrop"), "theme");

	await page.user.keyboard("{Enter}");
	await page.screen.findByRole("option", { name: "Theme", selected: true });
	await page.user.keyboard("{End}{Enter}");
	await waitFor(() => {
		assert.equal(document.querySelector(".rcarmo-viewer-stage")?.getAttribute("data-backdrop"), "grid");
		assert.equal(document.querySelector(".rcarmo-viewer-stage")?.getAttribute("data-zoom"), "actual");
		assert.ok(document.activeElement === trigger, "the backdrop trigger has focus");
	});
	assert.deepEqual(
		page.log.calls.filter((call) => call.contract === MyPreferences.name),
		[],
	);
});

it("completes files and directories on the slot machine while retaining direct opens and the pinboard", async ({
	mock,
}) => {
	let fileReady = false;
	let polls = 0;
	const pendingPoll = Promise.withResolvers<void>();
	let refusedText = false;
	const emptyDirectoryReady = Promise.withResolvers<void>();
	const plainTextReady = Promise.withResolvers<void>();
	const inheritedFilter = `${" ".repeat(QUERY_MAX)}.step`;
	const searches: FindFilesInput[] = [];
	const opened: Array<{ path: string; machine?: string | undefined; folder?: string | undefined }> = [];
	const paneOpens: unknown[][] = [];
	const side: SessionSide = { area: "viewer-fixture", open: (...args: unknown[]) => paneOpens.push(args) };
	const slow = Promise.withResolvers<FindFilesResult>();
	const pendingScope = Promise.withResolvers<FindFilesResult>();
	let slowSignal: AbortSignal | undefined;
	let scopeSignal: AbortSignal | undefined;

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Viewer demo" }],
			},
			preferences: [
				[ViewerPanePreference, true],
				[ViewerWatchPreference, true],
				[ViewerWatchIntervalPreference, 5000],
				[ViewerBackdropPreference, "theme"],
			],
			serve: [
				PI_KEYS,
				sendStandIn(testSession),
				{
					serve: (host) => {
						const target = {
							machine: testMachine,
							path: "/work/models",
							slot: "preview",
							tree: true,
							filter: inheritedFilter,
							revision: 1,
						};
						host.serve(
							ViewerPaneUpdates,
							({ session, slot, machine }) => ({
								updates: constant({
									selection:
										session === testSession && slot === "preview"
											? { machine: testMachine, revision: 1 }
											: null,
									slotRevision: session === testSession && slot === "preview" ? 1 : 0,
									target:
										session === testSession && slot === "preview" && machine === testMachine ? target : null,
									reload: 0,
								}),
							}),
							{ admit: () => constant(allow({})) },
						);
						host.serve(
							ViewerService,
							() => {
								return {
									reloads: constant([]),
									slots: constant([]),
									findFiles: async (args, call) => {
										searches.push(args);
										if (args.query === "slow") {
											slowSignal = call.abortSignal;
											return slow.promise;
										}
										if (args.query === "scope") {
											scopeSignal = call.abortSignal;
											return pendingScope.promise;
										}
										const dir = {
											path: "/work/models",
											displayPath: "models/",
											kind: "directory" as const,
											marks: [0, 2],
										};
										const part = {
											path: "/work/models/housing.step ",
											displayPath: "housing.step ",
											kind: "file" as const,
											marks: [0, 3, 5],
										};
										return {
											machine: args.machine ?? testMachine,
											rootFolder: "/work",
											items:
												args.query === "md"
													? [part, dir]
													: args.query === "/work/models/" || args.query === "models/"
														? [part]
														: [],
											truncated: false,
										};
									},
									setSlot: async (args) => ({ ...args, revision: 2 }),
									openCapability: async (args) => {
										opened.push(args);
										const svg = args.path.endsWith(".svg");
										const kind = svg
											? "svg"
											: args.path.endsWith(".md")
												? "markdown"
												: args.path.endsWith(".txt")
													? "text"
													: "directory";
										if (kind === "text" && !refusedText) {
											refusedText = true;
											throw new Error("Fixture text refused.");
										}
										return {
											token: "tok_dir",
											frameUrl: "/x/rcarmo.viewer/frame/tok_dir/",
											machine: testMachine,
											resolvedPath: args.path,
											rootPath: args.path,
											entryRelPath: "",
											status:
												fileReady && args.path !== "generated/future.step"
													? ("ready" as const)
													: ("missing" as const),
											kind,
											mime: svg ? "image/svg+xml" : "text/html; charset=utf-8",
											size: 0,
											mtimeMs: fileReady ? 2000 : 0,
										};
									},
									statTarget: async () => {
										polls++;
										await pendingPoll.promise;
										return {
											status: fileReady ? ("ready" as const) : ("missing" as const),
											kind: "directory" as const,
											mime: "text/html; charset=utf-8",
											size: 0,
											mtimeMs: fileReady ? 2000 : 0,
											entryRelPath: "",
										};
									},
									readBytesBase64: async ({ path }) => {
										const svg = path.endsWith(".svg");
										const markdown = path.endsWith(".md");
										if (!svg && !markdown) await plainTextReady.promise;
										const body = svg
											? svgText
											: markdown
												? "# Markdown preview\n\n**Bold content**"
												: path.endsWith("empty.txt")
													? ""
													: "Plain preview\nSecond line.";
										return {
											base64: btoa(body),
											mime: svg ? "image/svg+xml" : "text/plain",
											size: body.length,
											mtimeMs: 2000,
										};
									},
									listDirectory: async (args) => {
										const empty = args.path.endsWith("/parts");
										if (empty) await emptyDirectoryReady.promise;
										return {
											machine: testMachine,
											resolvedPath: args.path,
											entries: empty
												? []
												: [
														{ name: "housing.step", relPath: "housing.step", kind: "file" as const },
														{ name: "README.md", relPath: "README.md", kind: "file" as const },
														{ name: "parts", relPath: "parts", kind: "directory" as const },
													],
											truncated: false,
										};
									},
									revokeCapability: async () => ({ revoked: true as const }),
									bumpReload: async () => ({ revision: 2 }),
								};
							},
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.viewer", facet: viewerWeb }],
			address: "/",
		},
		context,
	);

	// Advance Viewer's watch timer by hand; all other browser timers stay real.
	const schedule = window.setTimeout.bind(window);
	const watchTicks: Array<() => void> = [];
	mock.method(window, "setTimeout", (handler: TimerHandler, delay?: number, ...args: unknown[]) => {
		if (delay !== 5000 || typeof handler !== "function") return schedule(handler, delay, ...args);
		watchTicks.push(() => handler(...args));
		return -watchTicks.length;
	});
	page.render(<SidePaneHarness side={side} />);

	await waitFor(() => assert.ok(document.querySelector("[data-viewer-waiting]")));
	const sendRole = { name: "Send to Agent" };
	assert.ok(page.screen.queryByRole("button", sendRole) === null, "unwritten paths cannot be shared");
	const showPreview = async (path: string, kind: string) => {
		await page.user.click(await page.screen.findByRole("button", sendRole));
		await page.screen.findByRole("dialog", sendRole);
		assert.equal(
			document.querySelector("[data-pane-send-preview]")?.textContent,
			`Path: ${path}\nMachine: ${testMachine}\nPreview type: ${kind}`,
		);
		await page.user.keyboard("{Escape}");
	};
	const reload = page.screen.getByRole("button", { name: "Reload" });
	reload.focus();
	await waitFor(() => assert.equal(watchTicks.length, 1));
	watchTicks[0]!();
	try {
		await waitFor(() => assert.equal(polls, 1));
		assert.equal(watchTicks.length, 1, "a pending stat prevents scheduling the next poll");
		fileReady = true;
	} finally {
		pendingPoll.resolve();
	}
	await waitFor(() => assert.ok(document.querySelector("[data-viewer-tree]")));
	assert.ok(polls > 0, "watch reloads the waiting target when it appears");
	assert.ok(document.activeElement === reload, "mounting the directory filter does not steal focus");
	const watch = page.screen.getByRole("button", { name: "Watch", pressed: true });
	await page.user.click(watch);
	assert.equal(watch.getAttribute("aria-pressed"), "false");
	assert.equal(watch.getAttribute("data-density"), "compact");
	const toolbar = watch.parentElement!;
	const finder = document.querySelector<HTMLElement>("[data-workspace-finder-input]")!.closest("form")!;
	assert.ok(finder.querySelector("[data-workspace-finder-open] button"));
	assert.ok(finder.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING);
	await checkPaneChrome(page, toolbar, [watch, reload, page.screen.getByRole("button", { name: "Send to Agent" })]);

	const filterInput = page.screen.getByRole<HTMLInputElement>("searchbox", { name: "Filter files…" });
	assert.equal(filterInput.value, inheritedFilter, "the inherited filter is not truncated to the typed limit");
	assert.equal(filterInput.maxLength, QUERY_MAX);
	const entries = () => [...document.querySelectorAll("[data-viewer-tree-item]")].map((row) => row.textContent);
	await waitFor(() => assert.deepEqual(entries(), ["housing.step"]));
	await page.user.click(page.screen.getByRole("button", { name: "Clear file filter" }));
	assert.ok(document.activeElement === filterInput, "the filter retains focus");
	assert.deepEqual(entries(), ["housing.step", "README.md", "parts/"]);
	await showPreview("/work/models", "DIRECTORY");

	const target = page.screen.getByRole<HTMLSelectElement>("combobox", { name: "Target pane" });
	fireEvent.change(target, { target: { value: "files" } });
	await page.user.type(filterInput, "README");
	assert.deepEqual(entries(), ["README.md"]);
	await page.user.keyboard("{Escape}");
	assert.equal(filterInput.value, "");
	assert.ok(document.activeElement === filterInput, "the filter retains focus");
	assert.equal(target.value, "files");
	assert.deepEqual(entries(), ["housing.step", "README.md", "parts/"]);
	await page.user.type(filterInput, "absent");
	page.screen.getByText("No directory entries match the filter.");
	await page.user.keyboard("{Escape}");

	await page.user.click(page.screen.getByRole("button", { name: "parts/" }));
	try {
		await waitFor(() => assert.equal(opened.at(-1)?.path, "/work/models/parts"));
		assert.ok(!page.screen.queryByText("Directory is empty."), "a pending listing is not an empty directory");
		assert.ok(!page.screen.queryByText("No directory entries match the filter."));
	} finally {
		emptyDirectoryReady.resolve();
	}
	await page.screen.findByText("Directory is empty.");
	const up = page.screen.getByRole("button", { name: "Parent directory" });
	await page.user.click(up);
	const readme = await page.screen.findByRole("button", { name: "README.md" });
	assert.equal(opened.at(-1)?.path, "/work/models");
	assert.ok(document.activeElement === up, "the parent directory button retains focus");
	assert.equal(target.value, "files");
	readme.focus();
	await page.user.keyboard("{Enter}");
	assert.deepEqual(paneOpens.at(-1), [
		FilePane,
		{ machine: testMachine, path: "/work/models/README.md" },
		{ focus: false, pending: true },
	]);
	fireEvent.change(target, { target: { value: "tab" } });
	await page.user.click(readme);
	assert.deepEqual(paneOpens.at(-1), [
		ViewerPane,
		{ kind: "path", machine: testMachine, path: "/work/models/README.md" },
		{ focus: false },
	]);
	fireEvent.change(target, { target: { value: "preview" } });
	await page.user.click(readme);
	await waitFor(() =>
		assert.deepEqual(paneOpens.at(-1), [ViewerPane, { kind: "slot", slot: "preview" }, { focus: false }]),
	);

	try {
		const input = document.querySelector<HTMLInputElement>("[data-workspace-finder-input]")!;
		const type = (value: string) => fireEvent.change(input, { target: { value } });
		const key = (name: string) => page.user.keyboard(name);
		const option = (label: string) =>
			document.querySelector<HTMLElement>(`[data-workspace-finder-option="${label}"]`);
		await page.user.click(input);
		await waitFor(() => assert.equal(searches.at(-1)?.query, "/work/models"));
		const beforeBurst = searches.length;
		type("m");
		type("md");
		await waitFor(() => assert.ok(option("models/")));
		assert.deepEqual(
			searches.slice(beforeBurst).map((args) => args.query),
			["md"],
		);
		assert.equal(searches.at(-1)?.machine, testMachine);
		assert.equal(searches.at(-1)?.folder, undefined);
		assert.equal(option("models/")?.querySelector("mark")?.textContent, "m");
		assert.equal(input.getAttribute("role"), "combobox");
		await key("{ArrowDown}");
		assert.equal(input.getAttribute("aria-activedescendant"), option("models/")?.id);
		await key("{ArrowUp}");
		assert.equal(input.getAttribute("aria-activedescendant"), option("housing.step ")?.id);
		await key("{ArrowDown}{Tab}");
		await waitFor(() => assert.ok(option("housing.step ")));
		assert.equal(input.value, "models/");
		assert.equal(searches.at(-1)?.query, "models/");
		assert.equal(opened.at(-1)?.path, "/work/models", "Tab completes the directory without opening it");

		type("slow");
		await waitFor(() => assert.equal(searches.at(-1)?.query, "slow"));
		const beforeCache = searches.length;
		type("models/");
		await waitFor(() => assert.ok(option("housing.step ")));
		const ignored = { path: "/work/stale.step", displayPath: "stale.step", kind: "file" as const };
		slow.resolve({ machine: testMachine, rootFolder: "/work", items: [ignored], truncated: false });
		await waitFor(() => assert.equal(slowSignal?.aborted, true));
		assert.equal(searches.length, beforeCache, "directory query uses the LRU cache");
		assert.ok(!option("stale.step"), "stale search results are absent");
		await key("{Enter}");
		await waitFor(() => assert.equal(opened.at(-1)?.path, "/work/models/housing.step "));
		assert.equal(opened.at(-1)?.machine, testMachine, "selected path retains the search machine");

		type("generated/future.step");
		await key("{Escape}{Enter}");
		await waitFor(() => assert.equal(opened.at(-1)?.path, "generated/future.step"));
		assert.ok(document.querySelector("[data-viewer-waiting]"));
		type("/work/models/");
		await page.user.click(document.querySelector<HTMLButtonElement>("[data-workspace-finder-open] button")!);
		await waitFor(() => {
			assert.equal(opened.at(-1)?.path, "/work/models");
			assert.equal(input.value, "/work/models");
			assert.ok(document.querySelector("[data-viewer-tree]"));
		});

		// Change the route's machine with a query in flight, then repeat a cached query.
		await page.user.click(input);
		type("scope");
		await waitFor(() => assert.equal(searches.at(-1)?.query, "scope"));
		fireEvent.click(document.querySelector<HTMLButtonElement>("[data-switch-machine]")!);
		await waitFor(() => assert.equal(scopeSignal?.aborted, true));
		pendingScope.resolve({ machine: testMachine, rootFolder: "/work", items: [ignored], truncated: false });
		const newInput = document.querySelector<HTMLInputElement>("[data-workspace-finder-input]")!;
		assert.ok(newInput !== input);
		assert.equal(newInput.getAttribute("aria-expanded"), "false");
		fireEvent.change(newInput, { target: { value: "models/" } });
		await waitFor(() => assert.equal(searches.at(-1)?.machine, otherMachine));
		assert.equal(searches.at(-1)?.query, "models/", "the old machine's cached items were not reused");
		assert.ok(!option("stale.step"), "stale search results are absent");

		await page.user.click(newInput);
		fireEvent.change(newInput, { target: { value: "/work/models/drawing.svg" } });
		await key("{Escape}{Enter}");
		await waitFor(() => {
			assert.equal(opened.at(-1)?.path, "/work/models/drawing.svg");
			assert.ok(document.querySelector("[data-viewer-side-img]"));
		});
		const trigger = page.screen.getByRole("combobox", { name: "Backdrop" });
		await page.user.click(trigger);
		await page.user.click(await page.screen.findByRole("option", { name: "Light" }));
		const stage = document.querySelector(".rcarmo-viewer-stage");
		await waitFor(() => {
			assert.equal(stage?.getAttribute("data-backdrop"), "light");
			assert.ok(document.activeElement === trigger, "the backdrop trigger has focus");
		});
		await page.user.click(page.screen.getByRole("button", { name: "Fit" }));
		assert.equal(stage?.getAttribute("data-zoom"), "actual");
		assert.deepEqual(
			page.log.calls.filter((call) => call.contract === MyPreferences.name),
			[],
		);
		const go = async (path: string) => {
			const finder = document.querySelector<HTMLInputElement>("[data-workspace-finder-input]")!;
			await page.user.click(finder);
			fireEvent.change(finder, { target: { value: path } });
			await key("{Escape}{Enter}");
		};
		const selectable = () => document.querySelectorAll("[data-viewer-side-pane] [data-selectable]");
		await go("/work/models/README.md");
		await page.screen.findByRole("heading", { name: "Markdown preview" });
		assert.equal(selectable().length, 1);
		assert.ok(selectable()[0]?.hasAttribute("data-viewer-side-markdown"));
		assert.match(selectable()[0]?.textContent ?? "", /Bold content/);
		assert.equal(
			selectable()[0]?.querySelectorAll("[data-workspace-finder-input], [data-viewer-reload-btn]").length,
			0,
		);

		await showPreview("/work/models/README.md", "MARKDOWN");
		await go("/work/models/notes.txt");
		await waitFor(() =>
			assert.match(document.querySelector("[data-error-line]")?.textContent ?? "", /Fixture text refused/),
		);
		assert.equal(selectable().length, 0, "old Markdown is not selectable after a failed navigation");
		assert.ok(page.screen.queryByRole("button", sendRole) === null, "a failed navigation cannot share the old file");
		await page.user.click(page.screen.getByRole("button", { name: "Reload" }));
		await waitFor(() => assert.equal(document.querySelectorAll("[data-error-line]").length, 0));
		assert.equal(selectable().length, 0, "no region is marked while the text read is pending");
		plainTextReady.resolve();
		await waitFor(() => {
			assert.equal(selectable().length, 1);
			assert.ok(selectable()[0]?.hasAttribute("data-viewer-side-code"));
			assert.equal(selectable()[0]?.textContent, "Plain preview\nSecond line.");
		});
		await go("/work/models/empty.txt");
		await waitFor(() => assert.equal(document.querySelector("[data-viewer-side-code]")?.textContent, ""));
		assert.equal(selectable().length, 0, "an empty text file has no selectable content");
		assert.deepEqual(page.errors, []);
	} finally {
		const empty = { machine: testMachine, rootFolder: "/work", items: [], truncated: false };
		slow.resolve(empty);
		pendingScope.resolve(empty);
		plainTextReady.resolve();
	}
});

async function openPreferences() {
	return fixturePage(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			preferences: [[ViewerBackdropPreference, "theme"]],
			serve: [PI_KEYS],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.viewer", facet: viewerWeb }],
			viewport: PHONE,
			address: "/",
		},
		context,
	);
}

it("anchors the backdrop preference on a phone, blocks a second pick while saving, and persists the value", async () => {
	const page = await openPreferences();
	page.render(<PreferencesProbe />);
	const row = await waitFor(() => {
		const element = document.querySelector<HTMLElement>("[data-viewer-backdrop-row]");
		assert.ok(element);
		return within(element);
	});
	const trigger = row.getByRole("combobox", { name: "Default vector and image backdrop Theme" });
	trigger.focus();
	await page.user.keyboard("{Enter}");
	await page.screen.findByRole("option", { name: "Theme", selected: true });
	await page.user.keyboard("{Escape}");
	await waitFor(() => {
		assert.equal(trigger.getAttribute("aria-expanded"), "false");
		assert.ok(document.activeElement === trigger, "focus returns to the preference after dismissal");
	});
	await page.user.keyboard("{Enter}");
	const dark = await page.screen.findByRole("option", { name: "Dark" });
	assert.deepEqual(
		page.screen.getAllByRole("option").map((option) => option.textContent),
		["Theme", "Light", "Dark", "Checkerboard"],
	);
	page.frames.gate('"dark"');
	try {
		await page.user.click(dark);
		await waitFor(() => {
			assert.equal(page.frames.held().filter((frame) => frame.kind === "call").length, 1);
			assert.equal(trigger.getAttribute("aria-expanded"), "false");
		});
		assert.match(trigger.textContent ?? "", /Theme/);
		trigger.focus();
		assert.ok(document.activeElement === trigger, "the preference stays focusable while saving");
		await page.user.keyboard("{Enter}");
		assert.equal(trigger.getAttribute("aria-expanded"), "false");
		assert.ok(document.activeElement === trigger, "the preference retains keyboard focus while saving");
		assert.equal(page.frames.held().filter((frame) => frame.kind === "call").length, 1);
		assert.deepEqual(await page.readPreference(ViewerBackdropPreference), {
			version: ViewerBackdropPreference.version,
			value: "theme",
		});
	} finally {
		page.frames.release();
	}
	await page.screen.findByRole("combobox", { name: "Default vector and image backdrop Dark" });
	assert.deepEqual(await page.readPreference(ViewerBackdropPreference), {
		version: ViewerBackdropPreference.version,
		value: "dark",
	});
	const writes = page.log.calls.filter((call) => call.contract === MyPreferences.name);
	assert.deepEqual(
		writes.map((call) => call.args),
		[{ version: ViewerBackdropPreference.version, value: "dark" }],
	);
	page.render(<PreferencesProbe key="remount" />);
	await waitFor(() => assert.equal(trigger.isConnected, false));
	await page.screen.findByRole("combobox", { name: "Default vector and image backdrop Dark" });
	assert.deepEqual(page.errors, []);
});

it("reports a refused backdrop preference without changing the saved selection", async () => {
	const page = await openPreferences();
	page.calls.refuseHolds(MyPreferences, "Preferences unavailable");
	page.render(<PreferencesProbe />);
	const trigger = await page.screen.findByRole("combobox", { name: "Default vector and image backdrop Theme" });
	await page.user.click(trigger);
	await page.user.click(await page.screen.findByRole("option", { name: "Checkerboard" }));
	await page.screen.findByText("Couldn't save your preference. Try again.");
	await waitFor(() => assert.ok(document.activeElement === trigger, "focus returns after refusal"));
	assert.equal(trigger.getAttribute("aria-expanded"), "false");
	assert.match(trigger.textContent ?? "", /Theme/);
	assert.deepEqual(
		page.log.calls.filter((call) => call.contract === MyPreferences.name),
		[],
	);
	assert.deepEqual(page.errors, []);
});

it("mounts ViewerCadFileViewer with Canvas2D fallback, triangle summary, and Wire/Spin controls", async ({ mock }) => {
	let cadStatus: ViewerStatus = { kind: "loading" };
	const stlText = [
		"solid bracket",
		"facet normal 0 0 1",
		"  outer loop",
		"    vertex 0 0 0",
		"    vertex 12 0 0",
		"    vertex 0 18 4",
		"  endloop",
		"endfacet",
		"endsolid bracket",
	].join("\n");
	const dataUrl = `data:model/stl;base64,${btoa(stlText)}`;

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Viewer demo" }],
			},
			preferences: [
				[ViewerPanePreference, true],
				[ViewerWatchPreference, true],
				[ViewerWatchIntervalPreference, 1000],
				[ViewerBackdropPreference, "theme"],
			],
			serve: [PI_KEYS],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.viewer", facet: viewerWeb }],
			address: "/",
		},
		context,
	);

	const canvas = HTMLCanvasElement.prototype;
	const getContext = canvas.getContext;
	mock.method(canvas, "getContext", function (this: HTMLCanvasElement, type: string, ...args: unknown[]) {
		return type === "webgl2" ? null : Reflect.apply(getContext, this, [type, ...args]);
	});
	page.render(
		<div style={{ width: "480px", height: "360px", display: "flex" }}>
			<ViewerCadFileViewer
				file={{
					name: "bracket.stl",
					path: "/work/bracket.stl",
					size: stlText.length,
					text: async () => undefined,
					url: async () => dataUrl,
					page: async () => "",
				}}
				onStatus={(st) => {
					cadStatus = st;
				}}
			/>
		</div>,
	);

	await waitFor(() => {
		assert.equal(cadStatus.kind, "shown");
		assert.ok(document.querySelector('[data-viewer-cad][data-renderer="canvas2d"]') !== null);
	});
	assert.match(document.querySelector("[data-viewer-cad-summary]")?.textContent ?? "", /1 tris · 12×18×4/);
	const wireBtn = document.querySelector<HTMLButtonElement>("[data-viewer-wire]")!;
	assert.equal(wireBtn.getAttribute("aria-pressed"), "false");
	fireEvent.click(wireBtn);
	await waitFor(() => {
		assert.equal(wireBtn.getAttribute("aria-pressed"), "true");
	});
});

it("closes a Viewer slot without closing a file tab for the same string", async () => {
	const part = ViewerPane.part;
	const target = "/workspace/art.svg";
	const selected = viewerPaneRoute.format({ kind: "slot", slot: target });
	const path = viewerPaneRoute.format({ kind: "path", machine: testMachine, path: target });
	const similar = viewerPaneRoute.format({ kind: "slot", slot: `${target}x` });
	const selectedId = sidePaneId(part, selected);
	const { tabs, closed } = tabArea(sidePaneId(part, path), [selectedId, sidePaneId(part, similar)]);

	let emit: ((value: { id: number; target: string }) => void) | undefined;
	const closePage = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Close Viewer" }],
			},
			serve: [
				PI_KEYS,
				{
					session: testSession,
					serve: (host) =>
						host.serve(
							ViewerPaneClose,
							(_params, _principal, _admitted, self) => {
								const event = self.events<{ id: number; target?: string }>();
								emit = (value) => event.emit(value);
								return { requested: () => event };
							},
							{ admit: () => constant(allow({ granted: ["read"] })) },
						),
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.viewer", facet: viewerWeb }],
		},
		context,
	);
	try {
		closePage.render(
			<TabNameReporters part={part} pieces={[path, selected, similar]} session={testSession} tabs={tabs} />,
		);
		await waitFor(() => {
			assert.ok(emit);
			if (closed.length === 0) emit({ id: 1, target });
			assert.deepEqual(closed, [[selectedId]]);
		});
		assert.deepEqual(closePage.errors, []);
	} finally {
		await closePage.close(context);
	}
});
