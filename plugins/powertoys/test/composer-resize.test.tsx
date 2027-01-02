// roam-test: server shared/test/scheme.node.ts
// catalogue-test: preferences
import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny } from "@earendil-works/pi-roam/v1";
import { ControlPlugins } from "@earendil-works/pi-roam/v1/control";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import { fixturePage, type StandIn, standIn } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import {
	ComposerResizePreference,
	FocusTitlePreference,
	formatFocusDocumentTitle,
	HideInvitePreference,
	LinkPreviewsPreference,
	LocalImagesPreference,
	PowertoysLinkPreviews,
	PowertoysSettingsKind,
	SystemMetersPreference,
	TimingPanePreference,
} from "../contract.ts";
import { timingPaneRoute } from "../contract.web.ts";
import { SessionTiming, type TimingPage } from "../own.ts";
import powertoysWeb, { TimingSidePane } from "../web.tsx";
import { allowlistPageServices } from "./allowlist-page-services.ts";

const pi = ids.workspace("pi");
const testSession = ids.session("timing-demo");
const settingsThing = ids.thing("powertoys-settings", PowertoysSettingsKind);

const SAMPLE_TIMING_PAGE: TimingPage = {
	more: false,
	firstEntry: 1,
	live: false,
	turns: [
		{
			id: "turn-1",
			number: 1,
			entry: 1,
			kind: "prompt",
			status: "done",
			statusDetail: null,
			prompt: "Pi: Parallel tools and a measured wait",
			received: 99.8,
			start: 100,
			end: 118,
			calls: [
				{
					index: 1,
					key: "call-1",
					entry: 2,
					start: 100,
					end: 102,
					firstToken: 100.9,
					placed: false,
					live: false,
					error: false,
					provider: "anthropic",
					model: "claude-sonnet-4-6",
					responseModel: null,
					api: "anthropic-messages",
					thinkingLevel: "medium",
					stopReason: "toolUse",
					errorMessage: null,
					requestBytes: 12_400,
					toolRequests: 3,
					textChars: 0,
					thinkingChars: 140,
					usage: { input: 1400, output: 210, cacheRead: 9600, cacheWrite: 400, reasoning: 80, cost: 0.03 },
				},
				{
					index: 2,
					key: "call-2",
					entry: 5,
					start: 114.2,
					end: 118,
					firstToken: null,
					placed: false,
					live: false,
					error: false,
					provider: "anthropic",
					model: "claude-sonnet-4-6",
					responseModel: null,
					api: "anthropic-messages",
					thinkingLevel: "medium",
					stopReason: "stop",
					errorMessage: null,
					requestBytes: 15_200,
					toolRequests: 0,
					textChars: 640,
					thinkingChars: 0,
					usage: { input: 1800, output: 310, cacheRead: 11_000, cacheWrite: 0, reasoning: 0, cost: 0.03 },
				},
			],
			tools: [
				{
					key: "t-read",
					name: "read",
					server: null,
					call: 1,
					returnsTo: 2,
					requested: 102,
					start: 102.05,
					end: 104,
					success: true,
					argumentBytes: 48,
					argsSummary: "plugins/powertoys/timing.ts:200",
					argsPreview: '{"path":"plugins/powertoys/timing.ts","offset":200}',
					resultChars: 1280,
					resultImages: 0,
					modelUsage: null,
					waits: [],
					nested: [],
					nestedComplete: true,
				},
				{
					key: "t-code",
					name: "codemode",
					server: null,
					call: 1,
					returnsTo: 2,
					requested: 102,
					start: 102.1,
					end: 114,
					success: true,
					argumentBytes: 320,
					resultChars: 920,
					resultImages: 0,
					modelUsage: null,
					waits: [0],
					nested: [
						{
							key: "n-1",
							name: "pi__subagents__tools__spawn",
							server: null,
							start: 102.2,
							end: 104.4,
							estimatedPlacement: false,
							status: "ok",
							argsPreview: '{"name":"scout"}',
							error: null,
							modelUsage: null,
						},
					],
					nestedComplete: true,
				},
				{
					key: "t-fail",
					name: "bash",
					server: null,
					call: 1,
					returnsTo: 2,
					requested: 102,
					start: 102.12,
					end: 102.3,
					success: false,
					argumentBytes: 64,
					resultChars: 84,
					resultImages: 0,
					modelUsage: null,
					waits: [],
					nested: [],
					nestedComplete: true,
				},
			],
			compactions: [],
			activities: [
				{
					key: "act-prompt",
					kind: "prompt",
					label: "Prompt updated · +2 tool(s)",
					detail: "Added tools: read, codemode",
					at: 100.15,
					durationMs: null,
				},
			],
			waits: [
				{
					index: 0,
					kind: "wait",
					label: "codemode (waiting)",
					requested: 105,
					resolved: 112,
					status: "resolved",
				},
			],
			subagents: [
				{
					key: "sub-2-turn-1",
					conversation: "2",
					name: "scout",
					archived: true,
					parentToolKey: "t-code",
					parentNestedKey: "n-1",
					turn: {
						id: "sub-turn-1",
						number: 1,
						entry: 10,
						kind: "prompt",
						status: "done",
						statusDetail: null,
						prompt: "Main: Check docs",
						received: 102.3,
						start: 102.4,
						end: 104.8,
						calls: [
							{
								index: 1,
								key: "sub-call-1",
								entry: 11,
								start: 102.4,
								end: 104.8,
								firstToken: 103.0,
								placed: false,
								live: false,
								error: false,
								provider: "anthropickle",
								model: "clawed-haiku",
								responseModel: null,
								api: "responses",
								thinkingLevel: null,
								stopReason: "stop",
								errorMessage: null,
								requestBytes: 4200,
								toolRequests: 0,
								textChars: 180,
								thinkingChars: 0,
								usage: { input: 500, output: 80, cacheRead: 1000, cacheWrite: 0, reasoning: 0, cost: 0.01 },
							},
						],
						tools: [],
						compactions: [],
						activities: [],
						waits: [],
						notes: [],
					},
				},
			],
			notes: [],
		},
		{
			id: "turn-2",
			number: 2,
			entry: 20,
			kind: "prompt",
			status: "done",
			statusDetail: null,
			prompt: "Pi: Quick follow-up turn",
			received: 120,
			start: 120.1,
			end: 122.4,
			calls: [
				{
					index: 1,
					key: "t2-call-1",
					entry: 21,
					start: 120.1,
					end: 122.4,
					firstToken: 120.7,
					placed: false,
					live: false,
					error: false,
					provider: "fauxpenai",
					model: "chat-geppetto",
					responseModel: null,
					api: "responses",
					thinkingLevel: "medium",
					stopReason: "stop",
					errorMessage: null,
					requestBytes: 8200,
					toolRequests: 0,
					textChars: 310,
					thinkingChars: 0,
					usage: { input: 900, output: 120, cacheRead: 8000, cacheWrite: 0, reasoning: 0, cost: 0.02 },
				},
			],
			tools: [],
			compactions: [],
			activities: [],
			waits: [],
			notes: [],
		},
	],
	conversations: [
		{ key: "1", name: "Main", main: true, archived: false, live: false },
		{ key: "2", name: "scout", main: false, archived: true, live: false },
	],
};

function Root() {
	const Page = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const timingSide = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.powertoys.timing");
	return (
		<>
			<span data-powertoys-timing-opens={timingSide?.slot === "side" ? timingSide.opens : "none"} hidden />
			<div data-composer-field="">
				<textarea aria-label="Message" data-message="" style={{ boxSizing: "border-box", height: 34 }} />
			</div>
			{Page === undefined ? null : <Page />}
		</>
	);
}

const EMPTY_PIECE: readonly string[] = [];
const NOOP_ON_PIECE = () => {};

function StandaloneTimingPane() {
	const route = useHostedRoute(timingPaneRoute, EMPTY_PIECE, NOOP_ON_PIECE);
	return (
		<div style={{ width: "min(100%, 680px)", height: "620px" }}>
			<TimingSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

async function mountPowertoysPage(options?: {
	readonly requests?: string[];
	readonly renderTimingPane?: boolean;
	readonly customTimingPage?: TimingPage;
	readonly readTiming?: () => Promise<TimingPage>;
	readonly globalSettings?: boolean;
}) {
	document.title = "Pi";

	const page = await fixturePage(
		{
			...(options?.requests ? { as: { person: ids.person("owner"), name: "Alex", owner: true } } : {}),
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				...(options?.globalSettings
					? {
							things: [
								{ thing: settingsThing, kind: PowertoysSettingsKind.name, name: "PowerToys", ticks: ["view"] },
							],
						}
					: {}),
				...(options?.renderTimingPane
					? {
							children: [
								{
									workspace: testSession,
									kind: ids.kind("pi.sessions.session"),
									name: "Timing demo",
								},
							],
						}
					: {}),
			},
			preferences: [
				[TimingPanePreference, true],
				[ComposerResizePreference, true],
				[HideInvitePreference, true],
				[FocusTitlePreference, true],
				[SystemMetersPreference, false],
				[LinkPreviewsPreference, false],
				[LocalImagesPreference, false],
			],
			serve: [
				...(options?.globalSettings ? [standIn(PowertoysSettingsKind, () => ({}))] : []),
				allowlistPageServices([]),
				{
					serve: (host) =>
						host.serve(
							ControlPlugins,
							() => {
								throw new Error("No plugin management");
							},
							{ admit: () => constant(deny("No plugin management")) },
						),
				},
				{
					serve: (host) =>
						host.serve(
							PowertoysLinkPreviews,
							() => ({
								read: async ({ url }) => {
									options?.requests?.push(url);
									return {
										title: "<em>title</em>",
										description: "A test description",
										image: "data:image/png;base64,AA==",
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						),
				},
				...(options?.renderTimingPane
					? [
							{
								session: testSession,
								serve: (host: Parameters<StandIn["serve"]>[0]) => {
									host.serve(
										SessionTiming,
										(_params, _principal, _admitted, self) => {
											const w = self.writable(1);
											const closeW = self.writable(0);
											const pulse = self.derive([w], ([n]) => n);
											const timingCloseSeq = self.derive([closeW], ([n]) => n);
											return {
												pulse: () => pulse,
												timingCloseSeq: () => timingCloseSeq,
												timing: async () =>
													options?.readTiming?.() ?? options?.customTimingPage ?? SAMPLE_TIMING_PAGE,
											};
										},
										{
											admit: () => constant(allow({ granted: ["read"] as const })),
										},
									);
								},
							},
						]
					: []),
			],
			builtIns: ["things", "chrome", "commands", "preferences", "sessions", "transcript", "mentions", "layout"],
			facets: [{ name: "rcarmo.powertoys", facet: powertoysWeb }],
			address: options?.globalSettings
				? `/w/${pi}/t/${settingsThing}/settings`
				: options?.renderTimingPane
					? "/"
					: "/?modal=pi.chrome.me/powertoys",
		},
		context,
	);
	document.title = "Pi";
	page.render(options?.renderTimingPane ? <StandaloneTimingPane /> : <Root />);
	return page;
}

it("renders preferences and the PowerToys icon in the Global settings item", async () => {
	const page = await mountPowertoysPage({ globalSettings: true });
	try {
		await waitFor(() => {
			assert.ok(document.querySelector("[data-powertoys-settings]"), "renders preferences in the Global item");
			assert.ok(
				document.querySelector("[data-powertoys-timing-pane-checkbox]"),
				"renders the existing preference controls",
			);
			assert.ok(document.querySelector("[data-powertoys-icon]"), "uses PowertoysIcon on the Global item");
		});
		assert.ok(
			document.querySelector("[data-powertoys-settings] [data-powertoys-icon]") === null,
			"keeps the icon on the item rather than inside the preference body",
		);
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
});

it("renders PowerToys preferences, resizes the composer, and tears down cleanly", async () => {
	const activePage = await mountPowertoysPage();

	await waitFor(() => {
		assert.ok(document.querySelector("[data-powertoys-settings]") !== null, "renders PowerToys preference section");
		assert.ok(document.querySelector("[data-powertoys-composer-handle]") !== null, "attaches thumb dragger");
		assert.equal(document.documentElement.dataset.powertoysHideInvite, "", "sets hide-invite root attribute");
		assert.equal(
			document.querySelector("[data-powertoys-timing-opens]")?.getAttribute("data-powertoys-timing-opens"),
			"menu",
		);
		assert.ok(
			document.title.startsWith("PowerToys - "),
			`updates browser title with active modal section (got ${JSON.stringify(document.title)})`,
		);
	});
	assert.ok(
		document.querySelector('[role="dialog"] [data-powertoys-icon]') !== null,
		"renders PowertoysIcon on section tab",
	);
	assert.ok(
		document.querySelector("[data-powertoys-settings] [data-powertoys-icon]") === null,
		"omits plugin icon inside dialog content pane",
	);

	const field = document.querySelector<HTMLElement>("[data-composer-field]")!;
	const handle = field.querySelector<HTMLElement>("[data-powertoys-composer-handle]")!;

	fireEvent.mouseDown(handle, { button: 0, clientY: 400 });
	fireEvent.mouseMove(document, { clientY: 280 });
	fireEvent.mouseUp(document);
	assert.equal(field.style.getPropertyValue("--powertoys-composer-height"), "154px");

	fireEvent.mouseDown(handle, { button: 0, clientY: 280 });
	fireEvent.mouseMove(document, { clientY: 500 });
	fireEvent.mouseUp(document);
	assert.equal(field.style.getPropertyValue("--powertoys-composer-height"), "34px");

	const findCheck = (attr: string) =>
		document.querySelector<HTMLElement>(`[${attr}][role="checkbox"], [${attr}] [role="checkbox"]`);

	const timingPaneCheckbox = findCheck("data-powertoys-timing-pane-checkbox");
	const resizeCheckbox = findCheck("data-powertoys-composer-resize-checkbox");
	const hideInviteCheckbox = findCheck("data-powertoys-hide-invite-checkbox");
	const focusTitleCheckbox = findCheck("data-powertoys-focus-title-checkbox");
	assert.ok(
		timingPaneCheckbox !== null &&
			resizeCheckbox !== null &&
			hideInviteCheckbox !== null &&
			focusTitleCheckbox !== null,
	);

	await activePage.user.click(timingPaneCheckbox);
	await activePage.user.click(resizeCheckbox);
	await activePage.user.click(hideInviteCheckbox);
	await activePage.user.click(focusTitleCheckbox);

	await waitFor(
		() => {
			assert.equal(
				document.querySelector("[data-powertoys-timing-opens]")?.getAttribute("data-powertoys-timing-opens"),
				"open",
				"unchecking Enable timing pane hides Timing from the session + menu",
			);
			assert.ok(document.querySelector("[data-powertoys-composer-handle]") === null);
			assert.equal(field.style.getPropertyValue("--powertoys-composer-height"), "");
			assert.equal(document.documentElement.dataset.powertoysHideInvite, undefined);
			assert.equal(document.title, "Pi");
		},
		{ timeout: 5000 },
	);

	assert.deepEqual(activePage.errors, []);
});

it("renders the Timing waterfall pane with per-chart zoom, inline subagent work, and theme-reactive OKLCH colours", async () => {
	const reply = Promise.withResolvers<TimingPage>();
	let reads = 0;
	const activePage = await mountPowertoysPage({
		renderTimingPane: true,
		readTiming: async () => (++reads === 1 ? SAMPLE_TIMING_PAGE : reply.promise),
	});

	await waitFor(() => {
		assert.equal(document.querySelectorAll("[data-timing-svg]").length, 2);
	});

	const turn1Zoom = document.querySelector<HTMLElement>('[data-timing-chart-zoom="turn-1"]')!;
	const turn2Zoom = document.querySelector<HTMLElement>('[data-timing-chart-zoom="turn-2"]')!;
	const scaleBtn1 = turn1Zoom.querySelector<HTMLButtonElement>("[data-timing-scale]")!;
	const zoomInBtn1 = turn1Zoom.querySelector<HTMLButtonElement>("[data-timing-zoom-in]")!;
	const zoomOutBtn1 = turn1Zoom.querySelector<HTMLButtonElement>("[data-timing-zoom-out]")!;
	const scaleBtn2 = turn2Zoom.querySelector<HTMLButtonElement>("[data-timing-scale]")!;

	const svgs = document.querySelectorAll<SVGSVGElement>("[data-timing-svg]");
	const svg1 = svgs[0]!;
	const svg2 = svgs[1]!;

	assert.equal(scaleBtn1.textContent, "Fit", "Turn 1 defaults to horizontal auto-fit");
	assert.equal(scaleBtn2.textContent, "Fit", "Turn 2 defaults to horizontal auto-fit");
	assert.equal(zoomOutBtn1.disabled, true, "zoom-out disabled at Fit");

	const fitWidth = Number(svg1.getAttribute("width"));
	assert.ok(fitWidth >= 240 && fitWidth <= 680, `expected auto-fitted SVG width, got ${fitWidth}`);
	assert.equal(Number(svg2.getAttribute("width")), fitWidth);

	// Verify TTFT split (`wait` + `stream`), `unknown` second call, nested call, subagent `@scout` lane, failed tool, band, and 7 dependency arrows.
	const waitRect = svg1.querySelector<SVGRectElement>('rect[data-role="wait"]')!;
	assert.ok(waitRect !== null);
	assert.ok(svg1.querySelector('rect[data-role="stream"]') !== null);
	assert.ok(svg1.querySelector('rect[data-role="unknown"]') !== null);
	assert.ok(svg1.querySelector('rect[data-role="nested"]') !== null);
	assert.ok(svg1.querySelector('rect[data-role="subagent"]') !== null);
	assert.ok(svg1.querySelector('rect[data-role="fail"]') !== null);
	assert.ok(document.querySelector('[data-timing-row="subagent"]')?.textContent?.includes("@scout"));
	assert.equal(svg1.querySelectorAll("[data-timing-band]").length, 1);
	assert.equal(svg1.querySelectorAll("[data-timing-dep]").length, 7);
	const launch = svg1.querySelector('[data-timing-dep="launch"]');
	assert.equal(launch?.getAttribute("aria-label"), "Model call 1 → @scout");
	assert.match(document.querySelector('[data-timing-row="subagent"]')?.textContent ?? "", /Model call 1/);
	fireEvent.pointerMove(launch!.querySelector("path")!, { clientX: 100, clientY: 100 });
	await waitFor(() => {
		const tip = document.querySelector("[data-timing-tooltip]")?.textContent ?? "";
		assert.match(tip, /Model call 1 → @scout/);
		assert.match(tip, /subagents\.tools\.spawn/);
		assert.match(tip, /Input received/);
	});

	// Verify per-chart zoom: zooming Turn 1 (`Fit` -> `1.5×` -> `2×`) widens ONLY Turn 1 while Turn 2 stays at `Fit`!
	fireEvent.click(zoomInBtn1);
	await waitFor(() => assert.equal(scaleBtn1.textContent, "1.5×"));
	const width15 = Number(svg1.getAttribute("width"));
	assert.ok(width15 > fitWidth, `expected Turn 1 1.5x width (${width15}) > fitWidth (${fitWidth})`);
	assert.equal(scaleBtn2.textContent, "Fit", "Turn 2 zoom remains untouched");
	assert.equal(Number(svg2.getAttribute("width")), fitWidth, "Turn 2 SVG width stays auto-fitted");

	fireEvent.click(zoomInBtn1);
	await waitFor(() => assert.equal(scaleBtn1.textContent, "2×"));
	const width20 = Number(svg1.getAttribute("width"));
	assert.ok(width20 > width15, `expected Turn 1 2x width (${width20}) > 1.5x width (${width15})`);
	assert.equal(Number(svg2.getAttribute("width")), fitWidth);

	fireEvent.click(scaleBtn1);
	await waitFor(() => assert.equal(scaleBtn1.textContent, "Fit"));
	assert.equal(Number(svg1.getAttribute("width")), fitWidth);

	// Verify colours follow the active theme live via `--semantic-color-*` CSS variables.
	document.documentElement.style.setProperty("--semantic-color-background-fill-data-viz-100", "rgb(18, 120, 220)");
	const fillBefore = getComputedStyle(waitRect).fill;
	document.documentElement.style.setProperty("--semantic-color-background-fill-data-viz-100", "rgb(220, 70, 40)");
	const fillAfter = getComputedStyle(waitRect).fill;
	assert.notEqual(fillAfter, fillBefore, "bar fill adapts immediately when theme semantic variables change");
	document.documentElement.style.removeProperty("--semantic-color-background-fill-data-viz-100");

	// Focus first model call row to verify rich tooltip renders TTFT & Streaming metrics.
	const firstRow = document.querySelector<HTMLElement>('[data-timing-row="call"]')!;
	firstRow.focus();
	await waitFor(() => {
		const tip = document.querySelector("[data-timing-tooltip]");
		assert.ok(tip !== null);
		assert.match(tip.textContent ?? "", /Time to first token/);
		assert.match(tip.textContent ?? "", /Streaming/);
	});

	// Old previews and free-text labels must not reach bars, tooltips or accessible names.
	assert.ok(document.querySelector("[data-timing-sticky-axis]") !== null);
	assert.ok(document.querySelector("[data-timing-axis-svg]") !== null);
	const argHints = [...document.querySelectorAll("[data-timing-arg-hint]")].map((el) => el.textContent ?? "");
	assert.ok(argHints.includes("2 arguments"));
	assert.ok(!document.body.textContent?.includes("plugins/powertoys/timing.ts"));
	assert.ok(
		!document.querySelector('[title*="plugins/powertoys/timing.ts"], [aria-label*="plugins/powertoys/timing.ts"]'),
	);

	const firstToolRow = document.querySelector<HTMLElement>('[data-timing-row="tool"]')!;
	firstToolRow.focus();
	await waitFor(() => {
		const tip = document.querySelector("[data-timing-tooltip]");
		assert.ok(tip !== null);
		assert.match(tip.textContent ?? "", /2 arguments/);
		assert.doesNotMatch(tip.textContent ?? "", /plugins\/powertoys\/timing\.ts/);
	});

	const refresh = activePage.screen.getByRole("button", { name: "Refresh timing" });
	const toolbar = refresh.closest("header")!;
	assert.ok(!toolbar.querySelector("h2"));
	await checkPaneChrome(activePage, toolbar, [
		activePage.screen.getByRole("button", { name: "Collapse all" }),
		activePage.screen.getByRole("combobox", { name: "Conversation" }),
		refresh,
	]);
	try {
		refresh.focus();
		await activePage.user.keyboard("{Enter}{Enter}");
		await waitFor(() => assert.equal(reads, 2));
		assert.equal(refresh.getAttribute("aria-busy"), "true");
		assert.ok(refresh.querySelector("[data-working]"));
		assert.ok(document.activeElement === refresh);
	} finally {
		reply.resolve(SAMPLE_TIMING_PAGE);
	}
	await waitFor(() => assert.equal(refresh.getAttribute("aria-busy"), null));
	assert.ok(document.activeElement === refresh);
	assert.deepEqual(activePage.errors, []);
});

it("elides middle rows behind a clickable horizontal sawtooth zigzag band and expands in chunks when clicked", async () => {
	const manyTools = Array.from({ length: 50 }, (_, idx) => ({
		key: `bulk-t-${idx + 1}`,
		name: "bash",
		server: null,
		call: 1,
		returnsTo: 2,
		requested: 100.5,
		start: 100.6 + idx * 0.2,
		end: 100.75 + idx * 0.2,
		success: true,
		argumentBytes: 42,
		argsSummary: `echo step-${idx + 1}`,
		argsPreview: `echo step-${idx + 1}`,
		resultChars: 12,
		resultImages: 0,
		modelUsage: null,
		waits: [],
		nested: [],
		nestedComplete: true,
	}));

	const bigPage: TimingPage = {
		more: false,
		firstEntry: 1,
		live: false,
		turns: [
			{
				...SAMPLE_TIMING_PAGE.turns[1]!,
				id: "turn-big",
				number: 1,
				start: 100,
				end: 112,
				calls: SAMPLE_TIMING_PAGE.turns[0]!.calls,
				tools: manyTools,
			},
		],
	};

	const activePage = await mountPowertoysPage({ renderTimingPane: true, customTimingPage: bigPage });

	await waitFor(() => {
		assert.ok(document.querySelector("[data-timing-elision]") !== null);
	});

	// Total concrete seeds = 2 calls + 50 tools = 52 rows. Initial budget keeps 10 head + 10 tail (2 calls + 18 tools) + 1 elision = 32 elided.
	const elisionBand1 = document.querySelector<SVGGElement>("[data-timing-elision]")!;
	assert.match(elisionBand1.getAttribute("aria-label") ?? "", /32 middle steps elided.*click to show 20 more/);
	assert.equal(document.querySelectorAll('[data-timing-row="tool"]').length, 18);

	const chart = document.querySelector<HTMLElement>("[data-timing-chart-wrap]")!;
	const axis = document.querySelector("[data-timing-axis-svg]")!.parentElement!;
	const zoomIn = document.querySelector<HTMLButtonElement>("[data-timing-zoom-in]")!;
	const labelX = () => document.querySelector("[data-timing-elision] text")?.getAttribute("x");
	// Make the browser's scrollports narrower than the pane's estimated chart width.
	chart.style.inlineSize = "146px";
	axis.style.inlineSize = "146px";
	assert.equal(chart.clientWidth, 146);
	fireEvent.click(zoomIn);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-timing-scale]")?.textContent, "1.5×");
		assert.equal(labelX(), "73");
	});
	chart.scrollLeft = 240;
	fireEvent.scroll(chart);
	await waitFor(() => {
		assert.equal(axis.scrollLeft, 240);
		assert.equal(labelX(), "313");
	});

	// Present a new measurement without a ResizeObserver delivery: the zoom commit itself must read it.
	Object.defineProperty(chart, "clientWidth", { configurable: true, value: 160 });
	fireEvent.click(zoomIn);
	await waitFor(() => assert.equal(labelX(), "320"));

	// First click on the horizontal zigzag band expands +20 rows (leaving 12 elided, 38 tools visible).
	fireEvent.click(elisionBand1);
	await waitFor(() => {
		const band2 = document.querySelector<SVGGElement>("[data-timing-elision]");
		assert.ok(band2 !== null);
		assert.match(band2.getAttribute("aria-label") ?? "", /12 middle steps elided.*click to show all 12/);
		assert.equal(document.querySelectorAll('[data-timing-row="tool"]').length, 38);
		assert.equal(labelX(), "320", "expanding remounts the label at the current scroll offset without a scroll event");
	});

	// Second click reveals the remaining 12 hidden steps and removes the elision break.
	fireEvent.click(document.querySelector<SVGGElement>("[data-timing-elision]")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-timing-elision]") === null, true);
		assert.equal(document.querySelectorAll('[data-timing-row="tool"]').length, 50);
	});

	assert.deepEqual(activePage.errors, []);
});

it("auto-collapses older historical turns on cold open when a session has more than 4 turns", async () => {
	const sevenTurns: TimingPage = {
		more: false,
		firstEntry: 1,
		live: false,
		turns: Array.from({ length: 7 }, (_, idx) => ({
			...SAMPLE_TIMING_PAGE.turns[1]!,
			id: `turn-hist-${idx + 1}`,
			number: idx + 1,
			start: 100 + idx * 10,
			end: 105 + idx * 10,
		})),
	};

	const activePage = await mountPowertoysPage({ renderTimingPane: true, customTimingPage: sevenTurns });

	await waitFor(() => {
		assert.equal(document.querySelectorAll("[data-timing-turn]").length, 7);
	});

	// Oldest 4 turns start collapsed (`data-collapsed="true"`, no SVG mounted), newest 3 render expanded SVGs.
	const cards = [...document.querySelectorAll<HTMLElement>("[data-timing-turn]")];
	assert.deepEqual(
		cards.map((c) => c.getAttribute("data-collapsed") === "true"),
		[true, true, true, true, false, false, false],
	);
	assert.equal(document.querySelectorAll("[data-timing-svg]").length, 3);

	assert.deepEqual(activePage.errors, []);
});

it("formats contextual browser titles across sessions, focused panes, turn statuses, projects, and modals", () => {
	const container = document.createElement("div");
	container.innerHTML = `<div data-coding-session="s1"><div data-focused=""><span data-active=""><span data-pane-title="">Terminals</span></span></div></div>`;

	assert.equal(
		formatFocusDocumentTitle(container, { name: "Refactor auth", status: "idle" }, "Pi"),
		"Refactor auth - Terminals",
	);
	assert.equal(
		formatFocusDocumentTitle(container, { name: "Refactor auth", place: "Backend", status: "working" }, "Pi"),
		"⠧ Refactor auth - Terminals · Backend",
	);
	assert.equal(
		formatFocusDocumentTitle(container, { name: "Refactor auth", status: "needs-you" }, "Pi"),
		"● Refactor auth - Terminals",
	);

	const modal = document.createElement("div");
	modal.setAttribute("role", "dialog");
	modal.innerHTML = "<h2>Themes</h2>";
	container.append(modal);
	assert.equal(
		formatFocusDocumentTitle(container, { name: "Refactor auth", status: "idle" }, "Pi"),
		"Themes - Refactor auth - Terminals",
	);
});

it("keeps local image previews independent of public page, Markdown image and direct image requests", async () => {
	const requests: string[] = [];
	const activePage = await mountPowertoysPage({ requests });
	const chip = (name: string) => {
		const attr = `[data-powertoys-${name}-checkbox]`;
		const item = document.querySelector<HTMLElement>(`${attr}[role="checkbox"], ${attr} [role="checkbox"]`);
		assert.ok(item);
		return item;
	};
	const timeline = document.createElement("div");
	timeline.dataset.transcript = "root";
	timeline.innerHTML = `<article data-transcript-user="own"><p>![test](https://img.site.net/one) https://img.site.net/one#two https://img.site.net/two.jpg</p></article>
 <article data-transcript-answer="final"><section data-transcript-markdown><a href="https://web.site.net/">Website</a></section></article>`;
	document.body.append(timeline);
	const original = window.IntersectionObserver;
	// Control when the two fixture rows become visible, independently of the modal and viewport layout.
	window.IntersectionObserver = class extends original {
		readonly callback: IntersectionObserverCallback;
		constructor(callback: IntersectionObserverCallback) {
			super(callback);
			this.callback = callback;
		}
		override observe(target: Element) {
			this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
		}
	};
	try {
		await waitFor(() => assert.equal(chip("link-previews").getAttribute("aria-checked"), "false"));
		assert.equal(chip("local-images").getAttribute("aria-checked"), "false");
		await activePage.user.click(chip("local-images"));
		await waitFor(() => assert.equal(document.documentElement.dataset.powertoysLocalImages, ""));
		assert.deepEqual(requests, []);
		await activePage.user.click(chip("link-previews"));
		await waitFor(() => assert.equal(timeline.querySelectorAll("[data-powertoys-previews] img").length, 2));
		assert.deepEqual([...new Set(requests)], ["https://img.site.net/one", "https://img.site.net/two.jpg"]);
		const foot = document.createElement("div");
		foot.dataset.transcriptAnswerFoot = "";
		timeline.lastElementChild?.append(foot);
		await waitFor(() => assert.equal(timeline.querySelectorAll("[data-powertoys-previews] img").length, 3));
		assert.equal(requests.at(-1), "https://web.site.net/");
		assert.ok(timeline.querySelector("em") === null);
		assert.equal(timeline.querySelector("strong")?.textContent, "<em>title</em>");
		await activePage.user.click(chip("local-images"));
		await waitFor(() => assert.equal(document.documentElement.dataset.powertoysLocalImages, undefined));
		await waitFor(() => assert.equal(timeline.querySelectorAll("[data-powertoys-previews] img").length, 3));
		timeline.querySelector("p")!.textContent = "https://localhost/a";
		await waitFor(() => assert.equal(timeline.querySelectorAll("[data-powertoys-previews] img").length, 1));
		await activePage.user.click(chip("link-previews"));
		await waitFor(() => assert.equal(timeline.querySelectorAll("[data-powertoys-previews]").length, 0));
		assert.equal(timeline.querySelector("a")?.textContent, "Website");
	} finally {
		window.IntersectionObserver = original;
		timeline.remove();
	}
});
