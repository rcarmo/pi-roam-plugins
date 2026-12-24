import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute } from "@earendil-works/pi-roam/v1/web";
import { fireEvent, waitFor } from "@testing-library/dom";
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
	const exportedFormats: string[] = [];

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
										exportedFormats.push(format);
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
	fireEvent.click(document.querySelector<HTMLButtonElement>("[data-webterm-find]")!);
	await waitFor(() => {
		assert.ok(document.querySelector("[data-webterm-search-bar]") !== null);
	});
	fireEvent.click(document.querySelector<HTMLButtonElement>("[data-webterm-search-regex]")!);
	const searchInput = document.querySelector<HTMLInputElement>("[data-webterm-search-input]")!;
	fireEvent.change(searchInput, { target: { value: "error.*42" } });
	await waitFor(() => {
		assert.equal(document.querySelector("[data-webterm-search-count]")?.textContent, "1 / 1");
	});

	// Trigger HTML export from the Export dropdown.
	const exportSelect = document.querySelector<HTMLSelectElement>("[data-webterm-export-select]")!;
	fireEvent.change(exportSelect, { target: { value: "html" } });
	await waitFor(() => {
		assert.deepEqual(exportedFormats, ["html"]);
	});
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
