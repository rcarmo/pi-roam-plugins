import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, invalid } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useState } from "react";
import {
	WebtermBidiPreference,
	WebtermFontSizePreference,
	WebtermPanePreference,
	WebtermRendererPreference,
	WebtermService,
	type WebtermSummary,
} from "../contract.ts";
import { webtermRoute } from "../contract.web.ts";
import webtermWeb, { WebtermIcon, WebtermSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("webterm-demo");
const testMachine = ids.thing("dev-host", Machine);
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

function PaneHarness() {
	const [piece, setPiece] = useState(EMPTY_PIECE);
	const route = useHostedRoute(webtermRoute, piece, setPiece);
	return (
		<div style={{ width: "680px", height: "420px", display: "flex" }}>
			<span data-icon-probe="">
				<WebtermIcon size={20} />
				<WebtermIcon aria-label="Webterm tile" size={48} />
			</span>
			<WebtermSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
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

const sampleSummary: WebtermSummary = {
	id: "wt_demo_1",
	session: testSession,
	windowNumber: 1,
	name: "cargo",
	machine: testMachine,
	cwd: "/work",
	reportedCwd: "/work/crates/api",
	title: "cargo test",
	running: true,
	exitCode: null,
	cols: 100,
	rows: 30,
	bellCount: 2,
	programStatus: "building",
	progressPercent: 75,
	promptCount: 3,
	promptLines: [0, 12, 28],
	opener: "person",
	createdAtMs: 1000,
};

function openWebtermPane({
	rows = [sampleSummary],
	access = "use",
	failFirstAttach = false,
	allowOpen = false,
}: {
	rows?: WebtermSummary[];
	access?: "use" | "read";
	failFirstAttach?: boolean;
	allowOpen?: boolean;
} = {}) {
	return pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Webterm demo" }],
			},
			preferences: [
				[WebtermPanePreference, true],
				[WebtermFontSizePreference, 14],
				[WebtermRendererPreference, "canvas"],
				[WebtermBidiPreference, false],
			],
			serve: [
				{
					serve: (host, calls) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
						host.serve(
							WebtermService,
							(params, _principal, _admitted, self) => {
								const list = self.writable(rows);
								let ticketCount = 0;
								const record = (method: string, args: unknown) =>
									calls.record({ contract: WebtermService.name, params, method, args });
								const unexpected = (method: string) => async (args: unknown) => {
									record(method, args);
									throw invalid("args", "Unexpected Webterm pane action");
								};
								return {
									terminals: self.derive([list], ([v]) => v),
									openTerminal: async (args) => {
										record("openTerminal", args);
										if (!allowOpen) throw invalid("args", "Unexpected terminal open");
										list.set([sampleSummary]);
										return sampleSummary;
									},
									mintAttachTicket: async (args) => {
										record("mintAttachTicket", args);
										const count = ++ticketCount;
										if (failFirstAttach && count === 1) throw invalid("args", "Attach ticket refused");
										return {
											socketPath: `/x/rcarmo.webterm/pty/fixture_${count}`,
											access,
											cols: 100,
											rows: 30,
										};
									},
									listTerminals: unexpected("listTerminals"),
									sendInput: unexpected("sendInput"),
									readOutput: unexpected("readOutput"),
									exportCapture: unexpected("exportCapture"),
									uploadFiles: unexpected("uploadFiles"),
									closeTerminal: unexpected("closeTerminal"),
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
			],
			facets: [{ name: "rcarmo.webterm", facet: webtermWeb }],
			address: "/",
		},
		context,
	);
}

function terminalCalls(activePage: PageStandIns) {
	return activePage.log.calls
		.filter(({ contract }) => contract === WebtermService.name)
		.map(({ method, args }) => ({ method, args }));
}

function attachCall(takeover = false, terminal = sampleSummary.id) {
	return { method: "mintAttachTicket", args: { session: testSession, terminal, takeover } };
}

it("retains terminal switching, bell and progress badges, and the find field's focus and keys", async () => {
	const second = { ...sampleSummary, id: "wt_demo_2", windowNumber: 2, bellCount: 0, running: false };
	page = await openWebtermPane({ rows: [sampleSummary, second] });
	const { screen, user } = page;
	page.render(<PaneHarness />);

	const terminal = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Webterm input" });
	assert.equal(document.querySelectorAll("[data-webterm-icon]").length, 2);
	const upload = document.querySelector<HTMLInputElement>("[data-webterm-pane] input[type=file]");
	assert.ok(upload?.hidden && upload.multiple, "keeps the hidden file picker for use access");
	assert.ok(document.querySelector("[data-webterm-key='C-c']") !== null, "keeps the touch keys for use access");
	assert.ok(document.querySelector("[data-webterm-bell]") !== null, "shows unread bell badge");
	assert.equal(document.querySelector("[data-webterm-program-status]")?.textContent, "building 75%");
	const list = within(screen.getByRole("complementary", { name: "Terminal windows" }));
	assert.equal(list.getAllByRole("button").length, 3, "New and two terminal tabs; exports stay in the palette");
	const tab1 = list.getByRole("button", { name: /^1: cargo test/ });
	const tab2 = list.getByRole("button", { name: "2: cargo test" });
	await user.click(tab1);
	assert.ok(document.querySelector("[data-webterm-bell]") === null, "acknowledges the bell");

	terminal.focus();
	await user.keyboard("{Control>}f{/Control}");
	const search = await screen.findByRole<HTMLInputElement>("textbox", { name: "Search scrollback…" });
	await waitFor(() => assert.ok(document.activeElement === search, "Mod+F focuses find"));
	await user.type(search, "error.*42");
	for (const name of ["Aa", "Word", ".*"]) {
		await user.click(screen.getByRole("button", { name, pressed: false }));
		screen.getByRole("button", { name, pressed: true });
	}
	await waitFor(() => assert.equal(document.querySelector("[data-webterm-search-count]")?.textContent, "1 / 1"));
	search.focus();
	for (const shiftKey of [false, true]) {
		assert.equal(fireEvent.keyDown(search, { key: "Enter", shiftKey }), false, "find consumes Enter");
		assert.ok(document.activeElement === search, "find retains focus while stepping through matches");
	}
	await user.keyboard("{Escape}");
	assert.ok(!search.isConnected, "Escape closes find");
	assert.ok(document.activeElement === terminal, "Escape returns focus to the terminal");
	assert.equal(terminal.value, "", "find did not type into the terminal");
	assert.deepEqual(terminalCalls(page), [attachCall()]);

	await user.click(tab2);
	await waitFor(() => assert.equal(tab2.getAttribute("aria-current"), "true"));
	await waitFor(() => assert.deepEqual(terminalCalls(page!), [attachCall(), attachCall(false, second.id)]));
	assert.ok(document.activeElement === tab2, "switching preserves tab focus");
	assert.deepEqual(page.errors, []);
});

it("retries a refused attach into read-only mode without issuing terminal commands", async () => {
	page = await openWebtermPane({ access: "read", failFirstAttach: true });
	const { screen, user } = page;
	page.render(<PaneHarness />);

	const retry = await screen.findByRole("button", { name: "Retry connection" });
	assert.match(screen.getByRole("alert").textContent ?? "", /Attach ticket refused/);
	assert.deepEqual(terminalCalls(page), [attachCall()]);
	retry.focus();
	await user.keyboard("{Enter}");
	const area = screen.getByRole("region", { name: "Terminal area" });
	const terminal = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Webterm input" });
	assert.ok(document.activeElement === area, "focus stays in the pane when Retry disappears");
	assert.ok(!retry.isConnected);
	await screen.findByText("Watching only");
	assert.equal(terminal.readOnly, true);
	assert.ok(screen.queryByRole("button", { name: "New Ghostty terminal" }) === null);
	assert.ok(document.querySelector("[data-webterm-pane] input[type=file]") === null);
	assert.ok(document.querySelector("[data-webterm-keybar]") === null);

	await user.keyboard("{Control>}f{/Control}");
	const search = await screen.findByRole("textbox", { name: "Search scrollback…" });
	await waitFor(() => assert.ok(document.activeElement === search));
	await user.keyboard("{Escape}");
	assert.ok(document.activeElement === area, "Escape returns read-only focus without activating PTY input");
	assert.equal(terminal.value, "");
	assert.deepEqual(terminalCalls(page), [attachCall(), attachCall()]);
	assert.deepEqual(page.errors, []);
});

it("resumes without taking over, and takes over only on explicit activation", async (test) => {
	page = await openWebtermPane();
	const { screen, user } = page;
	// Use a local BroadcastChannel peer for driver handoff, keeping Ghostty's jsdom renderer fallback.
	const fixtureNavigator = { ...navigator, userAgent: "Webterm driver fixture" };
	test.mock.getter(globalThis, "navigator", () => fixtureNavigator);
	const peer = new BroadcastChannel(`rcarmo.webterm:driver:${testSession}:${sampleSummary.id}`);
	test.after(() => peer.close());
	page.render(<PaneHarness />);
	const input = () => screen.findByRole("textbox", { name: "Webterm input" });
	const pause = () => peer.postMessage({ type: "claim", id: "fixture-peer", at: Date.now() + 1_000 });
	await input();

	pause();
	const resume = await screen.findByRole("button", { name: "Resume here" });
	resume.focus();
	await user.keyboard(" ");
	const area = screen.getByRole("region", { name: "Terminal area" });
	await input();
	assert.ok(document.activeElement === area, "focus stays in the pane when Resume disappears");
	assert.ok(!resume.isConnected);
	assert.deepEqual(terminalCalls(page), [attachCall(), attachCall()]);

	pause();
	const takeover = await screen.findByRole("button", { name: "Take over" });
	takeover.focus();
	await user.keyboard("{Enter}");
	await input();
	assert.ok(document.activeElement === area);
	assert.deepEqual(terminalCalls(page), [attachCall(), attachCall(), attachCall(true)]);
	assert.deepEqual(page.errors, []);
});

it("opens one terminal with no startup command from the empty state and keeps focus in the pane", async () => {
	page = await openWebtermPane({ rows: [], allowOpen: true });
	const { screen, user } = page;
	page.render(<PaneHarness />);

	const open = await screen.findByRole("button", { name: "New" });
	assert.deepEqual(terminalCalls(page), []);
	open.focus();
	await user.keyboard("{Enter}");
	const terminal = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Webterm input" });
	assert.ok(document.activeElement === screen.getByRole("region", { name: "Terminal area" }));
	assert.ok(!open.isConnected);
	assert.equal(terminal.value, "");
	assert.deepEqual(terminalCalls(page), [
		{ method: "openTerminal", args: { session: testSession, scheme: "light" } },
		attachCall(),
	]);
	assert.deepEqual(page.errors, []);
});

function WebtermSettings() {
	const Section = useRegistry(PreferenceSections)?.find(({ name }) => name === "webterm")?.component;
	return Section === undefined ? null : <Section onPiece={NOOP} piece={EMPTY_PIECE} />;
}

function openWebtermPreferences() {
	return pageStandIns(
		{
			builtIns: ["things", "preferences", "transcript"],
			facets: [{ name: "rcarmo.webterm", facet: webtermWeb }],
			preferences: [
				[WebtermRendererPreference, "canvas"],
				[WebtermBidiPreference, false],
			],
			viewport: PHONE,
		},
		context,
	);
}

it("keeps the renderer dropdown on phones and persists one pick without changing BiDi", async () => {
	page = await openWebtermPreferences();
	const { screen, user, frames, log } = page;
	page.render(<WebtermSettings />);
	const writes = () => log.calls.filter(({ contract }) => contract === MyPreferences.name);
	const trigger = await screen.findByRole("combobox", { name: "Terminal renderer Canvas 2D" });
	const bidi = screen.getByRole("checkbox", { name: "Enable row-local RTL / BiDi ordering", checked: false });
	trigger.focus();
	await user.keyboard("{Enter}");
	const list = within(await screen.findByRole("listbox"));
	list.getByRole("option", { name: "Canvas 2D", selected: true });
	const webgpu = list.getByRole("option", { name: "WebGPU (fallback to Canvas)", selected: false });
	await user.keyboard("{ArrowDown}");
	await waitFor(() => assert.ok(document.activeElement === webgpu, "focus moves to WebGPU"));
	await user.keyboard("{Escape}");
	await waitFor(() => {
		assert.ok(screen.queryByRole("listbox") === null, "picker is closed");
		assert.ok(document.activeElement === trigger, "focus returns to the picker");
	});
	assert.deepEqual(writes(), []);

	frames.gate("");
	try {
		await user.click(trigger);
		await user.click(await screen.findByRole("option", { name: "WebGPU (fallback to Canvas)" }));
		await waitFor(() => {
			assert.equal(frames.held().filter(({ kind }) => kind === "call").length, 1);
			assert.equal(trigger.getAttribute("aria-readonly"), "true");
			assert.ok(screen.queryByRole("listbox") === null, "picker is closed");
			assert.ok(document.activeElement === trigger, "focus returns to the picker");
		});
		await user.click(trigger);
		await user.keyboard("w{Enter}");
		await waitFor(() => assert.ok(screen.queryByRole("listbox") === null, "picker is closed"));
		assert.equal(frames.held().filter(({ kind }) => kind === "call").length, 1);
		assert.deepEqual(writes(), []);
	} finally {
		frames.release();
	}

	const savedName = "Terminal renderer WebGPU (fallback to Canvas)";
	assert.ok((await screen.findByRole("combobox", { name: savedName })) === trigger, "keeps the picker mounted");
	assert.ok(document.activeElement === trigger, "focus returns to the picker");
	assert.equal(bidi.getAttribute("aria-checked"), "false");
	assert.deepEqual(
		writes().map(({ params, args }) => ({ params, args })),
		[
			{
				params: { key: WebtermRendererPreference.name },
				args: { version: WebtermRendererPreference.version, value: "webgpu" },
			},
		],
	);
	page.render(<WebtermSettings key="reopened" />);
	await waitFor(() =>
		assert.ok(screen.getByRole("combobox", { name: savedName }) !== trigger, "settings are remounted"),
	);
	assert.deepEqual(page.errors, []);
});

it("keeps the previous renderer and reports a failed save when preferences are unavailable", async () => {
	page = await openWebtermPreferences();
	page.behavior.failHolds(MyPreferences, "Preferences unavailable");
	page.render(<WebtermSettings />);
	const { screen, user } = page;
	const trigger = await screen.findByRole("combobox", { name: "Terminal renderer Canvas 2D" });
	await user.click(trigger);
	await user.click(await screen.findByRole("option", { name: "WebGPU (fallback to Canvas)" }));
	const alert = await screen.findByRole("alert");
	assert.equal(alert.textContent, "Couldn't save your preference. Try again.");
	assert.ok(
		screen.getByRole("combobox", { name: "Terminal renderer Canvas 2D" }) === trigger,
		"keeps the previous choice",
	);
	await waitFor(() => assert.ok(document.activeElement === trigger, "focus returns to the picker"));
	assert.deepEqual(
		page.log.calls.filter(({ contract }) => contract === MyPreferences.name),
		[],
	);
	assert.deepEqual(page.errors, []);
});
