import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FileViewers, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { fireEvent, waitFor } from "@testing-library/dom";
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
const SLOT_PIECE: readonly string[] = ["slot", "preview"];
const NOOP = () => {};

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

function SidePaneHarness() {
	const route = useHostedRoute(viewerPaneRoute, SLOT_PIECE, NOOP);
	return (
		<div style={{ width: "560px", height: "420px", display: "flex" }}>
			<ViewerSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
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

it("renders Waiting for file… state and filtered directory pinboard in ViewerSidePane", async () => {
	let fileReady = false;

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
									setSlot: async (args) => ({ ...args, revision: 2 }),
									openCapability: async (args) => ({
										token: "tok_dir",
										frameUrl: "/x/rcarmo.viewer/frame/tok_dir/",
										machine: testMachine,
										resolvedPath: args.path,
										rootPath: args.path,
										entryRelPath: "",
										status: fileReady ? ("ready" as const) : ("missing" as const),
										kind: "directory" as const,
										mime: "text/html; charset=utf-8",
										size: 0,
										mtimeMs: fileReady ? 2000 : 0,
									}),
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
