import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FileViewers, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { fireEvent, waitFor } from "@testing-library/dom";
import { useState } from "react";
import type { FindFilesInput, FindFilesResult } from "../../../shared/workspace-finder/schema.ts";
import {
	ViewerBackdropPreference,
	ViewerPanePreference,
	type ViewerReloadEntry,
	ViewerService,
	type ViewerSlotEntry,
	ViewerWatchIntervalPreference,
	ViewerWatchPreference,
} from "../contract.ts";
import { viewerPaneRoute } from "../contract.web.ts";
import viewerWeb, { ViewerCadFileViewer, ViewerIcon, ViewerSidePane, ViewerSvgFileViewer } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("viewer-demo");
const testMachine = ids.thing("dev-host", Machine);
const otherMachine = ids.thing("other-host", Machine);
const SLOT_PIECE: readonly string[] = ["slot", "preview"];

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
					text: async () =>
						'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360"/></svg>',
					url: async () => "",
					page: async () => "",
				}}
				onStatus={onStatus}
			/>
		</div>
	);
}

function SidePaneHarness({ initialPiece = SLOT_PIECE }: { readonly initialPiece?: readonly string[] }) {
	const [piece, setPiece] = useState(initialPiece);
	const route = useHostedRoute(viewerPaneRoute, piece, setPiece);
	return (
		<div style={{ width: "560px", height: "420px", display: "flex" }}>
			<ViewerSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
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

it("registers SVG, CAD, and Scene FileViewers, renders SVG dimensions, and toggles Fit/1:1 & backdrop", async () => {
	let latestStatus: ViewerStatus = { kind: "loading" };

	page = await pageStandIns(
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
				{
					serve: (host) => {
						host.serve(
							ViewerService,
							(_params, _principal, _admitted, self) => {
								const reloads = self.writable<ViewerReloadEntry[]>([]);
								const slots = self.writable<ViewerSlotEntry[]>([]);
								return {
									reloads: self.derive([reloads], ([v]) => v),
									slots: self.derive([slots], ([v]) => v),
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

	const backdropSelect = document.querySelector<HTMLSelectElement>("[data-viewer-backdrop-select]")!;
	fireEvent.change(backdropSelect, { target: { value: "grid" } });
	await waitFor(() => {
		assert.equal(document.querySelector(".rcarmo-viewer-stage")?.getAttribute("data-backdrop"), "grid");
	});
});

it("completes files and directories on the slot machine while retaining direct opens and the pinboard", async () => {
	let fileReady = false;
	const searches: FindFilesInput[] = [];
	const opened: Array<{ path: string; machine?: string | undefined; folder?: string | undefined }> = [];
	const slow = Promise.withResolvers<FindFilesResult>();
	const pendingScope = Promise.withResolvers<FindFilesResult>();
	let slowSignal: AbortSignal | undefined;
	let scopeSignal: AbortSignal | undefined;

	page = await pageStandIns(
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
				{
					serve: (host) => {
						host.serve(
							ViewerService,
							(_params, _principal, _admitted, self) => {
								const reloads = self.writable<ViewerReloadEntry[]>([]);
								const slots = self.writable<ViewerSlotEntry[]>([
									{
										key: `${testSession}:preview`,
										target: {
											machine: testMachine,
											path: "/work/models",
											slot: "preview",
											tree: true,
											revision: 1,
										},
									},
								]);
								return {
									reloads: self.derive([reloads], ([v]) => v),
									slots: self.derive([slots], ([v]) => v),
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
											kind: "directory" as const,
											mime: "text/html; charset=utf-8",
											size: 0,
											mtimeMs: fileReady ? 2000 : 0,
										};
									},
									statTarget: async () => ({
										status: fileReady ? ("ready" as const) : ("missing" as const),
										kind: "directory" as const,
										mime: "text/html; charset=utf-8",
										size: 0,
										mtimeMs: fileReady ? 2000 : 0,
										entryRelPath: "",
									}),
									readBytesBase64: async () => ({
										base64: "",
										mime: "text/plain",
										size: 0,
										mtimeMs: 2000,
									}),
									listDirectory: async (args) => ({
										machine: testMachine,
										resolvedPath: args.path,
										entries: [
											{ name: "housing.step", relPath: "housing.step", kind: "file" as const },
											{ name: "README.md", relPath: "README.md", kind: "file" as const },
										],
										truncated: false,
									}),
									revokeCapability: async () => ({ revoked: true as const }),
									bumpReload: async () => ({ revision: 2 }),
								};
							},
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
			facets: [{ name: "rcarmo.viewer", facet: viewerWeb }],
			address: "/",
		},
		context,
	);

	page.render(<SidePaneHarness />);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-viewer-waiting]") !== null);
	});

	fileReady = true;
	fireEvent.click(document.querySelector<HTMLButtonElement>("[data-viewer-reload-btn]")!);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-viewer-tree]") !== null);
	});
	assert.equal(document.querySelectorAll("[data-viewer-tree-item]").length, 2);

	const filterInput = document.querySelector<HTMLInputElement>("[data-viewer-tree-filter]")!;
	fireEvent.change(filterInput, { target: { value: ".step" } });
	await waitFor(() => {
		assert.equal(document.querySelectorAll("[data-viewer-tree-item]").length, 1);
		assert.equal(document.querySelector("[data-viewer-tree-item]")?.getAttribute("data-kind"), "cad");
	});

	try {
		const input = document.querySelector<HTMLInputElement>("[data-workspace-finder-input]")!;
		const type = (value: string) => fireEvent.change(input, { target: { value } });
		const key = (name: string) => page!.user.keyboard(name);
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
		assert.equal(option("stale.step"), null);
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
		assert.equal(option("stale.step"), null);
		assert.deepEqual(page.errors, []);
	} finally {
		const empty = { machine: testMachine, rootFolder: "/work", items: [], truncated: false };
		slow.resolve(empty);
		pendingScope.resolve(empty);
	}
});

it("mounts ViewerCadFileViewer with Canvas2D fallback, triangle summary, and Wire/Spin controls", async () => {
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
	const dataUrl = `data:model/stl;base64,${Buffer.from(stlText, "utf8").toString("base64")}`;

	page = await pageStandIns(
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
			facets: [{ name: "rcarmo.viewer", facet: viewerWeb }],
			address: "/",
		},
		context,
	);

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
		assert.ok(document.querySelector("[data-viewer-cad]") !== null);
	});
	assert.match(document.querySelector("[data-viewer-cad-summary]")?.textContent ?? "", /1 tris · 12×18×4/);
	const wireBtn = document.querySelector<HTMLButtonElement>("[data-viewer-wire]")!;
	assert.equal(wireBtn.getAttribute("aria-pressed"), "false");
	fireEvent.click(wireBtn);
	await waitFor(() => {
		assert.equal(wireBtn.getAttribute("aria-pressed"), "true");
	});
});
