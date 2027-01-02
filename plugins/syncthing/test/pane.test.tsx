// roam-test: server shared/test/scheme.node.ts
// roam-test: server plugins/syncthing/test/screenshot.node.ts

import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, invalid } from "@earendil-works/pi-roam/v1";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { waitFor } from "@testing-library/dom";
import { CloseReady } from "../../../shared/pane-close/test/close-request.tsx";
import {
	sidePaneId,
	TabNameReporters,
	TestSessionTabsProvider,
	tabArea,
} from "../../../shared/pane-close/test/tabs.tsx";
import { fixturePage } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import { type Change, type Snapshot, SyncService, SyncthingPaneClose } from "../contract.ts";
import { SyncthingPane } from "../contract.web.ts";
import { Management } from "../pane.tsx";
import web from "../web.tsx";
import { capture } from "./screenshot.node.ts";

const device = "S3FNM6H-QZ5MKPS-W7TYZSN-DZQLE4F-IHXJGRD-LPBK6RU-A3TEKX4-MTV4RNY";
async function open(preferences = false, firstRun = false, closeTest = false) {
	const session = ids.session("syncthing");
	const part = SyncthingPane.part;
	const tab = sidePaneId(part);
	const draftArea = tabArea(tab, []);
	const cleanArea = tabArea(tab, []);
	let emitClose: ((value: { id: number }) => void) | undefined;
	const changes: Change[] = [];
	const fixture = { offline: false, entries: 3 };
	const state: Snapshot = {
		localID: "6SDYJLU-ZE2QKIL-D5AZCUK-YXUG6RQ-3C2J2BS-QVIW4GA-Z3S2PWT-RXYRPF4",
		version: "v2.2.0",
		listen: ["tcp://0.0.0.0:22000"],
		settings: { name: "Pi", upload: 0, download: 0, global: false, nat: false, relays: false, local: true },
		folders: [],
		revision: "1",
		root: "/private/Sync",
		pending: [],
		offers: firstRun ? [] : [{ id: "photos", label: "Photos", device, encrypted: false }],
		peers: firstRun ? [] : [{ peer: { id: device, name: "Studio" }, paused: false, connected: true }],
	};
	const page = await fixturePage(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: closeTest
					? [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Syncthing" }]
					: [],
			},
			serve: [
				...(closeTest
					? [
							{
								session,
								serve: (host: Parameters<import("../../../shared/test/component.ts").StandIn["serve"]>[0]) =>
									host.serve(
										SyncthingPaneClose,
										(_params, _principal, _admitted, self) => {
											const event = self.events<{ id: number }>();
											emitClose = (value) => event.emit(value);
											return { requested: () => event };
										},
										{ admit: () => constant(allow({ granted: ["read"] })) },
									),
							},
						]
					: []),
				{
					serve: (host) =>
						host.serve(
							SyncService,
							() => ({
								status: async () => {
									if (fixture.offline) throw invalid("args", "Daemon unavailable");
									return state;
								},
								browse: async ({ path }) => ({
									directories: path ? [] : ["Family"],
									entries: fixture.entries,
									absolute: `/private/Sync/${path}`,
								}),
								apply: async ({ revision, change }) => {
									if (revision !== state.revision) throw invalid("args", "Stale");
									if (
										change.kind === "folder" &&
										change.source !== "edit" &&
										change.entries !== fixture.entries
									) {
										throw invalid(
											"args",
											"The destination changed. Review its current contents before saving.",
										);
									}
									changes.push(change);
									return { saved: true as const };
								},
							}),
							{ admit: () => constant(allow({})) },
						),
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
			],
			facets: [{ name: "rcarmo.syncthing", facet: web }],
			address: "/",
		},
		context,
	);
	page.render(
		<div
			style={{
				width: "min(640px, 100vw)",
				height: "100vh",
				display: "flex",
				flexDirection: "column",
				overflow: "auto",
			}}
		>
			{closeTest ? (
				<>
					<TabNameReporters part={part} pieces={[[]]} session={session} tabs={draftArea.tabs} />
					<TabNameReporters part={part} pieces={[[]]} session={session} tabs={cleanArea.tabs} />
					<CloseReady contract={SyncthingPaneClose} session={session} />
					<TestSessionTabsProvider value={draftArea.tabs}>
						<Management closeKey="" />
					</TestSessionTabsProvider>
				</>
			) : (
				<Management preferences={preferences} />
			)}
		</div>,
	);
	const click = async (name: string) => page.user.click(await page.screen.findByRole("button", { name }));
	return {
		page,
		click,
		changes,
		state,
		fixture,
		tab,
		draftArea,
		cleanArea,
		requestClose: (id: number) => {
			assert.ok(emitClose);
			emitClose({ id });
		},
	};
}

it("reviews a pending folder, warns before merge and keeps keyboard focus and the draft through live theme changes", async (test) => {
	const { page, click, changes } = await open();
	test.after(() => page.close(context));
	await click("Review folder");
	const destination = await page.screen.findByRole<HTMLInputElement>("textbox", {
		name: "Directory under the sync root",
	});
	await click("Browse directories");
	await click("Family/");
	await page.screen.findByText("/private/Sync/Family", { selector: "p" });
	assert.equal(destination.value, "");
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(page.screen.queryByText("/private/Sync/Family", { selector: "p" }) === null, true));
	assert.equal(destination.value, "");
	await click("Browse directories");
	await click("Family/");
	await waitFor(() =>
		assert.equal(page.screen.getByRole<HTMLButtonElement>("button", { name: "Use this directory" }).disabled, false),
	);
	await click("Use this directory");
	assert.equal(destination.value, "Family");
	const field = (await page.screen.findByRole("textbox", { name: "Folder label" })) as HTMLInputElement;
	await page.user.click(field);
	await page.user.keyboard(" 2026");
	for (const size of [PHONE, DESKTOP])
		for (const scheme of ["dark", "light"] as const) {
			await page.behavior.setViewport(size, scheme);
			assert.ok(document.activeElement === field);
			await capture("form", size.width, scheme);
			assert.equal(field.value, "Photos 2026");
			assert.ok(document.documentElement.scrollWidth <= window.innerWidth);
		}
	await click("Choose versioning");
	const days = await page.screen.findByRole<HTMLInputElement>("spinbutton", { name: "Maximum age (days)" });
	assert.equal(days.value, "30");
	await page.user.click(days);
	await page.behavior.setViewport(PHONE, "dark");
	assert.equal(document.activeElement === days, true);
	await click("Review changes");
	await page.screen.findByText(/contains 3 entries/);
	assert.equal(changes.length, 0);
	await click("Accept folder");
	await page.screen.findByText("Saved");
	assert.deepEqual(changes, [
		{
			kind: "folder",
			source: "offer",
			from: device,
			entries: 3,
			folder: {
				id: "photos",
				label: "Photos 2026",
				path: "Family",
				direction: "receiveonly",
				policy: "trashcan",
				days: 30,
				keep: 5,
				peers: [device],
			},
		},
	]);
});
it("refuses stale changes without dropping the peer draft", async (test) => {
	const { page, click, state, changes } = await open();
	test.after(() => page.close(context));
	await click("Add device");
	const field = (await page.screen.findByRole("textbox", { name: "Device name" })) as HTMLInputElement;
	await page.user.type(field, "Studio");
	state.revision = "2";
	await click("Refresh");
	await page.screen.findByText(/Another change was saved/);
	assert.equal(field.value, "Studio");
	await click("Cancel");
	assert.equal(changes.length, 0);
});
it("edits daemon preferences without sending identifiers", async (test) => {
	const { page, click, changes } = await open(true);
	test.after(() => page.close(context));
	await click("Edit settings");
	const field = await page.screen.findByRole("textbox", { name: "Device name" });
	await page.user.type(field, " 2");
	await click("Save");
	await waitFor(() => assert.equal(changes.length, 1));
	assert.deepEqual(changes[0], {
		kind: "settings",
		settings: { name: "Pi 2", local: true, global: false, nat: false, relays: false, upload: 0, download: 0 },
	});
});
for (const preferences of [false, true])
	it(`shows ${preferences ? "settings" : "folders and devices"} at phone and desktop widths`, async (test) => {
		const { page, click, state } = await open(preferences);
		test.after(() => page.close(context));
		state.offers = [];
		state.folders = [
			{
				completion: [{ id: device, state: "valid", percent: 100 }],
				folder: {
					id: "docs-2026",
					path: "Projects",
					label: "Projects",
					peers: [device],
					policy: "simple",
					direction: "sendreceive",
					days: 30,
					keep: 5,
				},
				paused: false,
				errors: 0,
				error: "",
				needed: 0,
				state: "idle",
			},
		];
		await page.screen.findByRole("button", { name: "Refresh" });
		await click("Refresh");
		if (preferences) await click("Edit settings");
		else await page.screen.findByText("Up to date locally");
		for (const width of [390, 580])
			for (const scheme of ["light", "dark"] as const) {
				await page.behavior.setViewport({ width, height: 700, phone: width < 500 }, scheme);
				assert.ok(document.documentElement.scrollWidth <= width);
				await capture(preferences ? "settings" : "pane", width, scheme);
			}
	});

it("offers device identity and a pairing action on the first run", async (test) => {
	const { page, click, state, changes } = await open(false, true);
	test.after(() => page.close(context));
	await page.screen.findByRole("heading", { name: "Pair your first device" });
	await page.screen.findByText(state.localID);
	await page.screen.findByRole("button", { name: "Copy device ID" });
	await click("Add device");
	await page.screen.findByRole("textbox", { name: "Device ID" });
	await click("Cancel");
	assert.equal(document.activeElement?.textContent?.trim(), "Add device");
	assert.equal(changes.length, 0);
});

it("opens device identity on demand and returns keyboard focus on Escape", async (test) => {
	const { page, state } = await open();
	test.after(() => page.close(context));
	const trigger = await page.screen.findByRole("button", { name: "Device ID" });
	assert.equal(page.screen.queryByText(state.localID) === null, true);
	trigger.focus();
	await page.user.keyboard("{Enter}");
	await page.screen.findByText(state.localID);
	await page.screen.findByRole("button", { name: "Copy device ID" });
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(page.screen.queryByText(state.localID) === null, true));
	assert.equal(document.activeElement === trigger, true);
	const refresh = page.screen.getByRole("button", { name: "Refresh" });
	await checkPaneChrome(page, refresh.parentElement!, [
		refresh,
		page.screen.getByRole("button", { name: "Syncthing preferences" }),
	]);
});

it("rechecks a changed destination and keeps the selected path and versioning", async (test) => {
	const { page, click, changes, fixture } = await open();
	test.after(() => page.close(context));
	await click("Review folder");
	await page.user.type(await page.screen.findByRole("textbox", { name: "Directory under the sync root" }), "Family");
	await click("Choose versioning");
	await click("Review changes");
	await page.screen.findByText(/contains 3 entries/);
	fixture.entries = 9;
	await click("Accept folder");
	await page.screen.findByText(/The destination changed/);
	assert.equal(changes.length, 0);
	assert.equal(
		(await page.screen.findByRole<HTMLInputElement>("spinbutton", { name: "Maximum age (days)" })).value,
		"30",
	);
	await click("Review changes");
	await page.screen.findByText(/contains 9 entries/);
	await click("Accept folder");
	await page.screen.findByText("Saved");
	assert.equal(changes[0]?.kind === "folder" && changes[0].folder.path, "Family");
});

it("keeps a preferences draft when the daemon fails, then re-enables save on refresh", async (test) => {
	const { page, click, changes, fixture } = await open(true);
	test.after(() => page.close(context));
	await click("Edit settings");
	const field = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Device name" });
	await page.user.type(field, " offline");
	const save = await page.screen.findByRole<HTMLButtonElement>("button", { name: "Save" });
	fixture.offline = true;
	await click("Refresh");
	await page.screen.findByText(/Showing the last successful check/);
	assert.equal(save.disabled, true);
	assert.equal(field.value, "Pi offline");
	assert.equal(changes.length, 0);
	fixture.offline = false;
	await click("Refresh");
	await waitFor(() => assert.equal(save.disabled, false));
	await click("Cancel");
	assert.equal(document.activeElement?.textContent?.trim(), "Edit settings");
});

it("separates local folder status from waiting, transferring and synced recipients", async (test) => {
	const { page, click, state } = await open();
	test.after(() => page.close(context));
	const entry: Snapshot["folders"][number] = {
		completion: [{ id: device, state: "notSharing", percent: 0 }],
		folder: {
			id: "docs-2026",
			path: "Projects",
			label: "Projects",
			peers: [device],
			policy: "simple",
			direction: "sendreceive",
			days: 30,
			keep: 5,
		},
		paused: false,
		errors: 0,
		error: "",
		needed: 0,
		state: "idle",
	};
	state.folders = [entry];
	await click("Refresh");
	await page.screen.findByText("Up to date locally");
	await page.screen.findByText("Studio · Waiting for acceptance");
	assert.equal(page.screen.queryByRole("progressbar") === null, true);
	entry.completion = [{ id: device, state: "valid", percent: 64 }];
	await click("Refresh");
	const meter = await page.screen.findByRole<HTMLProgressElement>("progressbar", { name: "Sync progress for Studio" });
	assert.equal(meter.value, 64);
	entry.completion = [{ id: device, state: "valid", percent: 100 }];
	await click("Refresh");
	await page.screen.findByText("Studio · Up to date");
	assert.equal(page.screen.queryByRole("progressbar") === null, true);
});

it("keeps a folder draft open while honouring agent close requests in a clean area", async (test) => {
	const { page, click, tab, draftArea, cleanArea, requestClose, changes } = await open(false, false, true);
	test.after(() => page.close(context));
	await click("Review folder");
	const label = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Folder label" });
	await page.user.type(label, " 2026");
	await waitFor(() => assert.equal(document.querySelector("[data-close-ready]") !== null, true));
	requestClose(1);
	await waitFor(() => assert.equal(cleanArea.closed.length, 1));
	assert.equal(draftArea.closed.length, 0);
	assert.equal(label.value, "Photos 2026");
	assert.equal(changes.length, 0);
	await click("Cancel");
	requestClose(2);
	await waitFor(() => assert.equal(draftArea.closed.length, 1));
	assert.deepEqual(draftArea.closed[0], [tab]);
});
