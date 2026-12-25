import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { fireEvent, waitFor, within } from "@testing-library/dom";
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
	const route = useHostedRoute(webtermRoute, EMPTY_PIECE, NOOP);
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

it("renders Webterm windows, bell & OSC 7501 badges, Mod+F regex search bar, and Watching only read-only mode", async () => {
	const attachAccess: "use" | "read" = "use";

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

	page = await pageStandIns(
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
					serve: (host) => {
						host.serve(
							WebtermService,
							(_params, _principal, _admitted, self) => {
								const list = self.writable<WebtermSummary[]>([sampleSummary]);
								return {
									terminals: self.derive([list], ([v]) => v),
									listTerminals: async () => ({ terminals: [sampleSummary] }),
									openTerminal: async () => sampleSummary,
									mintAttachTicket: async () => ({
										socketPath: "/x/rcarmo.webterm/pty/ticket_1",
										access: attachAccess,
										cols: 100,
										rows: 30,
									}),
									sendInput: async () => ({ sent: true as const, running: true }),
									readOutput: async () => ({
										terminal: sampleSummary.id,
										windowNumber: 1,
										output: "ok\n",
										cursor: 3,
										running: true,
										exitCode: null,
									}),
									exportCapture: async ({ format }) => {
										return {
											filename: `webterm-1.${format}`,
											mime: "text/plain; charset=utf-8",
											content: "captured",
										};
									},
									uploadFiles: async () => ({
										paths: ["/uploads/a.png"],
										quotedText: "/uploads/a.png",
									}),
									closeTerminal: async () => ({ closed: true as const }),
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

	page.render(<PaneHarness />);

	await waitFor(() => {
		assert.equal(document.querySelectorAll("[data-webterm-icon]").length, 2);
		assert.ok(document.querySelector("[data-webterm-tab='wt_demo_1']") !== null);
		assert.ok(document.querySelector("[data-webterm-bell]") !== null, "shows unread bell badge");
		assert.equal(
			document.querySelector("[data-webterm-program-status]")?.textContent,
			"building 75%",
			"renders OSC 7501 status & progress pill",
		);
		assert.ok(document.querySelector("[data-webterm-fallback='use']") !== null);
	});

	// Clicking the terminal tab acknowledges and clears the bell indicator.
	fireEvent.click(document.querySelector<HTMLButtonElement>("[data-webterm-tab='wt_demo_1']")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-webterm-bell]") === null, true);
	});

	// Toggle search bar, enter regex query, and verify match count.
	fireEvent.keyDown(document.querySelector<HTMLElement>("[data-webterm-pane]")!, { key: "f", ctrlKey: true });
	await waitFor(() => {
		assert.ok(document.querySelector("[data-webterm-search-bar]") !== null);
	});
	fireEvent.click(document.querySelector<HTMLButtonElement>("[data-webterm-search-regex]")!);
	const searchInput = document.querySelector<HTMLInputElement>("[data-webterm-search-input]")!;
	fireEvent.change(searchInput, { target: { value: "error.*42" } });
	await waitFor(() => {
		assert.equal(document.querySelector("[data-webterm-search-count]")?.textContent, "1 / 1");
	});

	const header = document.querySelector("[data-webterm-list]");
	assert.ok(header);
	assert.equal(
		header.querySelectorAll("button").length,
		2,
		"window tab and New terminal are the only terminal-list buttons",
	);
	assert.equal(header.querySelector("select") === null, true, "exports stay in the command palette");
});

it("enforces Watching only read-only mode when machine Use access is absent", async () => {
	const sampleSummary: WebtermSummary = {
		id: "wt_demo_ro",
		session: testSession,
		windowNumber: 1,
		name: "logs",
		machine: testMachine,
		cwd: "/work",
		reportedCwd: "/work",
		title: "tail -f app.log",
		running: true,
		exitCode: null,
		cols: 100,
		rows: 30,
		bellCount: 0,
		programStatus: "",
		progressPercent: null,
		promptCount: 0,
		promptLines: [],
		opener: "agent",
		createdAtMs: 1000,
	};

	page = await pageStandIns(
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
					serve: (host) => {
						host.serve(
							WebtermService,
							(_params, _principal, _admitted, self) => {
								const list = self.writable<WebtermSummary[]>([sampleSummary]);
								return {
									terminals: self.derive([list], ([v]) => v),
									listTerminals: async () => ({ terminals: [sampleSummary] }),
									openTerminal: async () => sampleSummary,
									mintAttachTicket: async () => ({
										socketPath: "/x/rcarmo.webterm/pty/ticket_ro",
										access: "read" as const,
										cols: 100,
										rows: 30,
									}),
									sendInput: async () => ({ sent: true as const, running: true }),
									readOutput: async () => ({
										terminal: sampleSummary.id,
										windowNumber: 1,
										output: "",
										cursor: 0,
										running: true,
										exitCode: null,
									}),
									exportCapture: async () => ({
										filename: "webterm-1.txt",
										mime: "text/plain; charset=utf-8",
										content: "",
									}),
									uploadFiles: async () => ({ paths: [], quotedText: "" }),
									closeTerminal: async () => ({ closed: true as const }),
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

	page.render(<PaneHarness />);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-webterm-watching]") !== null, "shows Watching only pill");
		assert.equal(document.querySelector("[data-webterm-new]") === null, true, "hides New button in read-only mode");
		assert.equal(
			document.querySelector("[data-webterm-upload]") === null,
			true,
			"hides Upload button in read-only mode",
		);
		assert.equal(
			document.querySelector("[data-webterm-close]") === null,
			true,
			"hides Close button in read-only mode",
		);
		assert.equal(document.querySelector("[data-webterm-keybar]") === null, true, "hides keybar in read-only mode");
	});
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
