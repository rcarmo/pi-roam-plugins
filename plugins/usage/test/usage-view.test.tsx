// Usage charts, navigation and sharing in Chromium, with fixture ledger responses.
// catalogue-test: preferences
// roam-test: server shared/test/scheme.node.ts

import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { allow, type Context, constant, BACKGROUND_CONTEXT as context, PluginError } from "@earendil-works/pi-roam/v1";
import { DESKTOP, ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts, WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor, within } from "@testing-library/dom";
import type { ReactNode } from "react";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { fixturePage } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import {
	emptyUsageReport,
	UsageAdmin,
	type UsageLiveStatus,
	UsagePanePreference,
	type UsageReport,
	type UsageScope,
	type UsageWindowDays,
} from "../contract.ts";
import usageWeb, { assignRouteColors, UsageSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const session = ids.session("usage-preview");
const remoteLabel = "VictoriaMetrics · metrics.local:8086";
const absent: UsageLiveStatus = { revision: 1, remoteAvailable: false, remoteConfigured: false, remoteLabel: null };
const configured: UsageLiveStatus = { revision: 1, remoteAvailable: true, remoteConfigured: true, remoteLabel };

type Query = { readonly scope: UsageScope; readonly windowDays: UsageWindowDays };
const sampleFor = (status: UsageLiveStatus, query: Query) => makeSampleReport({ ...status, ...query });

function makeSampleReport(options: {
	remoteAvailable: boolean;
	remoteConfigured: boolean;
	scope?: "instance" | "all";
	windowDays?: 7 | 30;
}): UsageReport {
	const now = Date.UTC(2026, 11, 24, 12, 0, 0);
	const windowDays = options.windowDays ?? 7;
	const base = emptyUsageReport({
		now,
		scope: options.scope ?? "instance",
		windowDays,
		source: options.scope === "all" ? "victoriametrics" : "local",
		remoteAvailable: options.remoteAvailable,
		remoteConfigured: options.remoteConfigured,
		remoteLabel: options.remoteAvailable ? remoteLabel : null,
		targetLabel: "This instance",
	});

	const days = base.days.map((d, idx) =>
		idx >= windowDays - 2
			? {
					...d,
					observed: true,
					batches: 4,
					cacheReportedBatches: 4,
					input: 20_000,
					output: 8_000,
					cacheRead: 160_000,
					cacheWrite: 12_000,
					reasoning: 2_000,
					total: 200_000,
					promptTokens: 192_000,
					cost: 0.42,
					hitRatePercent: 83.3,
					writeRatePercent: 6.25,
				}
			: d,
	);

	const mkDaily = (v: number) => days.map((_, i) => (i >= windowDays - 2 ? v : 0));

	return {
		...base,
		days,
		series: [
			{
				provider: "fauxpenai",
				model: "chat-geppetto",
				batches: 3,
				input: 12_000,
				output: 4_000,
				cacheRead: 80_000,
				cacheWrite: 4_000,
				reasoning: 1_000,
				total: 200_000,
				promptTokens: 96_000,
				cost: 0.24,
				hitRatePercent: 83.3,
				dailyTokens: mkDaily(100_000),
			},
			{
				provider: "fauxpenai",
				model: "chat-geppetto-mini",
				batches: 2,
				input: 4_000,
				output: 2_000,
				cacheRead: 40_000,
				cacheWrite: 4_000,
				reasoning: 500,
				total: 100_000,
				promptTokens: 48_000,
				cost: 0.08,
				hitRatePercent: 83.3,
				dailyTokens: mkDaily(50_000),
			},
			{
				provider: "anthropickle",
				model: "clawed-sonnet",
				batches: 2,
				input: 2_500,
				output: 1_200,
				cacheRead: 25_000,
				cacheWrite: 2_500,
				reasoning: 300,
				total: 60_000,
				promptTokens: 30_000,
				cost: 0.06,
				hitRatePercent: 83.3,
				dailyTokens: mkDaily(30_000),
			},
			{
				provider: "anthropickle",
				model: "clawed-haiku",
				batches: 1,
				input: 1_500,
				output: 800,
				cacheRead: 15_000,
				cacheWrite: 1_500,
				reasoning: 200,
				total: 40_000,
				promptTokens: 18_000,
				cost: 0.04,
				hitRatePercent: 83.3,
				dailyTokens: mkDaily(20_000),
			},
		],
		instances:
			options.scope === "all"
				? [
						{
							id: "piroam.alpha",
							prefix: "piroam",
							instance: "alpha",
							batches: 4,
							input: 10_000,
							output: 4_000,
							cacheRead: 80_000,
							cacheWrite: 6_000,
							total: 200_000,
							promptTokens: 96_000,
							cost: 0.21,
							hitRatePercent: 83.3,
							observedDays: days.map((d) => d.observed),
							dailyTokens: mkDaily(100_000),
							dailyHitRate: days.map((d) => d.hitRatePercent),
							byRoute: [{ routeKey: "fauxpenai/chat-geppetto", dailyTokens: mkDaily(100_000) }],
						},
					]
				: [],
		totals: {
			batches: 8,
			cacheReportedBatches: 8,
			input: 40_000,
			output: 16_000,
			cacheRead: 320_000,
			cacheWrite: 24_000,
			reasoning: 4_000,
			total: 400_000,
			promptTokens: 384_000,
			cost: 0.84,
			hitRatePercent: 83.3,
			writeRatePercent: 6.25,
		},
		cacheRebills: [
			{
				id: "s1:1:42",
				session: "s1",
				conversation: "1",
				entryId: 42,
				timestamp: now - 120_000,
				provider: "anthropickle",
				model: "clawed-sonnet",
				prevPromptTokens: 28_000,
				reBilledTokens: 26_400,
				cacheReadTokens: 0,
				estimatedExtraCost: 0.071,
			},
		],
	};
}

async function mountUsage(
	t: TestContext,
	initialStatus: UsageLiveStatus,
	queryUsage: (query: Query, call: Context) => Promise<UsageReport> = async (query) => sampleFor(initialStatus, query),
	content: ReactNode = <UsageSidePane conversation={ROOT_CONVERSATION} />,
	address = "/",
) {
	let updateStatus: ((status: UsageLiveStatus) => void) | undefined;
	const sent: { content: string; key: string }[] = [];
	const mounted = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Fixture session" }],
			},
			preferences: [[UsagePanePreference, true]],
			serve: [
				sendStandIn(session, (args, key) => {
					sent.push({ content: String(args.parts[0]), key });
				}),
				{
					serve: (host) => {
						host.serve(
							UsageAdmin,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(initialStatus);
								updateStatus = (status) => cell.set(status);
								return { status: self.derive([cell], ([s]) => s), queryUsage };
							},
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"preferences",
				"providers",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [{ name: "rcarmo.usage", facet: usageWeb }],
			address,
		},
		context,
	);
	t.after(() => mounted.close(context));
	mounted.render(content);
	return {
		...mounted,
		sent,
		setStatus(status: UsageLiveStatus) {
			assert.ok(updateStatus);
			updateStatus(status);
		},
	};
}

it("selects a window by keyboard without Telemetry and keeps chart focus and route details", async (t) => {
	const { screen, user, errors } = await mountUsage(t, absent);
	await screen.findByRole("heading", { name: "Token usage" });

	assert.ok(!screen.queryByRole("group", { name: "Instance scope" }));
	assert.ok(!screen.queryByRole("button", { name: "Send to Agent" }));
	assert.ok(!screen.queryByRole("button", { name: "Open Telemetry remote export settings" }));
	assert.ok(!screen.queryByText(remoteLabel));
	assert.ok(!screen.queryByRole("heading", { name: "Usage" }), "does not repeat the tab title");

	const windows = within(screen.getByRole("group", { name: "Time window" }));
	const short = windows.getByRole("button", { name: "7d", pressed: true });
	const long = windows.getByRole("button", { name: "30d", pressed: false });
	await user.tab();
	assert.ok(document.activeElement === short);
	await user.keyboard("{ArrowRight}");
	assert.ok(document.activeElement === long);
	assert.equal(short.getAttribute("aria-pressed"), "true", "arrow keys move focus without committing a value");
	await user.keyboard("[Space]");
	const chart = document.querySelector<HTMLElement>('[data-usage-chart="tokens"]')!;
	await within(chart).findByText(/UTC \(30d\)$/);
	assert.ok(windows.getByRole("button", { name: "30d", pressed: true }) === long);
	assert.ok(document.activeElement === long);

	const swatch = chart.querySelector<HTMLButtonElement>('[data-usage-swatch="fauxpenai/chat-geppetto"]')!;
	const otherSegment = chart.querySelector<SVGRectElement>('[data-usage-segment="anthropickle/clawed-sonnet"]')!;
	const dimmed = () =>
		chart.hasAttribute("data-usage-highlight-active") && !otherSegment.hasAttribute("data-usage-highlighted");
	await user.tab();
	assert.ok(document.activeElement === screen.getByRole("button", { name: "Refresh usage charts" }));
	await user.tab();
	assert.ok(document.activeElement === swatch);
	assert.ok(dimmed());

	const otherSwatch = chart.querySelector('[data-usage-swatch="anthropickle/clawed-sonnet"]')!;
	assert.ok(swatch.hasAttribute("data-usage-highlighted"));
	await user.hover(otherSegment);
	assert.ok(!dimmed());
	assert.ok(otherSwatch.hasAttribute("data-usage-highlighted"));
	assert.ok(!swatch.hasAttribute("data-usage-highlighted"));
	await user.mouse.move({ x: 0, y: 0 });
	assert.ok(swatch.hasAttribute("data-usage-highlighted"), "leaving a bar restores keyboard focus highlight");
	assert.ok(dimmed());

	const summary = within(chart).getByText("Provider / model (4)");
	assert.ok(within(chart).getByRole("table"));
	await user.click(summary);
	assert.equal(summary.closest("details")?.open, false);
	assert.ok(!dimmed(), "blurring the swatch clears its highlight");
	await user.click(summary);
	assert.equal(summary.closest("details")?.open, true);
	const route = within(within(chart).getByRole("table")).getByRole("button", { name: /anthropickle.*clawed-sonnet/ });
	await user.click(route);
	assert.ok(document.activeElement === route);
	assert.ok(!dimmed());
	assert.ok(
		!chart.querySelector('[data-usage-segment="fauxpenai/chat-geppetto"]')?.hasAttribute("data-usage-highlighted"),
	);

	// Verify same-provider models (`fauxpenai/chat-geppetto` vs `fauxpenai/chat-geppetto-mini`, and `anthropickle/clawed-sonnet` vs `clawed-haiku`)
	// compute distinct OKLCH luminance fills and react to theme token changes.
	const segGeppetto = document.querySelector<SVGRectElement>('rect[data-usage-segment="fauxpenai/chat-geppetto"]')!;
	const segMini = document.querySelector<SVGRectElement>('rect[data-usage-segment="fauxpenai/chat-geppetto-mini"]')!;
	const segSonnet = document.querySelector<SVGRectElement>('rect[data-usage-segment="anthropickle/clawed-sonnet"]')!;
	const segHaiku = document.querySelector<SVGRectElement>('rect[data-usage-segment="anthropickle/clawed-haiku"]')!;

	document.documentElement.style.setProperty("--semantic-color-background-fill-data-viz-100", "rgb(45, 125, 235)");
	document.documentElement.style.setProperty("--semantic-color-background-fill-data-viz-400", "rgb(220, 80, 75)");
	const fillGeppetto = getComputedStyle(segGeppetto).fill;
	const fillMini = getComputedStyle(segMini).fill;
	const fillSonnet = getComputedStyle(segSonnet).fill;
	const fillHaiku = getComputedStyle(segHaiku).fill;

	assert.notEqual(fillGeppetto, fillMini, "separates models from the same provider via stepped luminance");
	assert.notEqual(fillSonnet, fillHaiku, "separates second provider's models via stepped luminance");
	assert.notEqual(fillGeppetto, fillSonnet, "assigns distinct hues across providers");

	document.documentElement.style.setProperty("--semantic-color-background-fill-data-viz-100", "rgb(20, 180, 140)");
	assert.notEqual(getComputedStyle(segGeppetto).fill, fillGeppetto, "adapts live to active theme CSS variables");
	document.documentElement.style.removeProperty("--semantic-color-background-fill-data-viz-100");
	document.documentElement.style.removeProperty("--semantic-color-background-fill-data-viz-400");

	// Verify `Cache re-billed` diagnostic row is rendered.
	assert.ok(document.querySelector('[data-usage-rebill-row="s1:1:42"]') !== null);

	// Also verify pure `assignRouteColors` groups models by provider!
	const assigned = assignRouteColors(makeSampleReport({ remoteAvailable: false, remoteConfigured: false }).series);
	assert.equal(assigned.colors.size, 4);

	assert.deepEqual(errors, []);
});

it("keeps the Usage pane menu preference wired to the session part", async (t) => {
	function RootWithProbe() {
		const Page = useRegistry(PageRoot);
		const parts = useRegistry(SessionParts);
		const usageSide = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.usage.pane");
		return (
			<>
				<span data-usage-opens={usageSide?.slot === "side" ? usageSide.opens : "none"} hidden />
				{Page === undefined ? null : <Page />}
				<div style={{ width: "680px", height: "640px" }}>
					<UsageSidePane conversation={ROOT_CONVERSATION} />
				</div>
			</>
		);
	}

	const { screen, user, errors } = await mountUsage(
		t,
		configured,
		undefined,
		<RootWithProbe />,
		"/?modal=pi.chrome.me/usage",
	);
	const checkbox = await screen.findByRole("checkbox", { name: "Enable usage pane" });
	await waitFor(() =>
		assert.equal(document.querySelector("[data-usage-opens]")?.getAttribute("data-usage-opens"), "menu"),
	);
	await user.click(checkbox);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-usage-opens]")?.getAttribute("data-usage-opens"), "open");
	});

	assert.deepEqual(errors, []);
});

it("keeps stored all-instance scope when the export is unconfigured or disappears", async (t) => {
	const queries: Query[] = [];
	const page = await mountUsage(
		t,
		configured,
		async (query) => {
			queries.push(query);
			return sampleFor(configured, query);
		},
		<UsageSidePane session={session} conversation={ROOT_CONVERSATION} />,
	);
	const { screen, user, setStatus, errors } = page;
	const scope = () => within(screen.getByRole("group", { name: "Instance scope" }));
	await screen.findByRole("group", { name: "Instance scope" });
	assert.ok(screen.getByText(remoteLabel));
	await user.click(scope().getByRole("button", { name: "This instance", pressed: true }));
	await user.keyboard("{ArrowRight}{Enter}");
	await screen.findByText("Compatible instances in this metric prefix");
	const mini = document.querySelector('[data-usage-instance-panel="piroam.alpha"]')!;
	const miniBar = mini.querySelector("[data-usage-segment]")!;
	const legend = [...document.querySelectorAll("[data-usage-swatch]")].find(
		(button) => button.getAttribute("data-usage-swatch") === miniBar.getAttribute("data-usage-segment"),
	);
	await user.hover(miniBar);
	assert.ok(legend?.hasAttribute("data-usage-highlighted"));
	await user.mouse.move({ x: 0, y: 0 });
	assert.ok(!legend?.hasAttribute("data-usage-highlighted"));
	assert.ok(document.activeElement === scope().getByRole("button", { name: "All instances", pressed: true }));

	setStatus({ ...configured, revision: 2, remoteConfigured: false, remoteLabel: "Host not configured" });
	await screen.findByText("Host not configured");
	const local = scope().getByRole("button", { name: "This instance", pressed: true });
	const unavailable = scope().getByRole<HTMLButtonElement>("button", { name: "All instances", pressed: false });
	assert.equal(unavailable.disabled, true);
	await waitFor(() => assert.ok(!screen.queryByText("Compatible instances in this metric prefix")));
	const before = queries.length;
	await user.click(local);
	await user.keyboard("{ArrowRight}");
	assert.ok(document.activeElement === local, "roving focus skips the disabled item");
	assert.equal(local.getAttribute("aria-pressed"), "true");
	assert.equal(queries.length, before, "disabled or already selected items do not issue queries");

	setStatus({ ...absent, revision: 3 });
	await waitFor(() => {
		assert.ok(!screen.queryByRole("group", { name: "Instance scope" }));
		assert.ok(!screen.queryByRole("button", { name: "Open Telemetry remote export settings" }));
		assert.equal(queries.length, before + 1);
	});
	setStatus({ ...configured, revision: 4 });
	await screen.findByText("Compatible instances in this metric prefix");
	assert.ok(scope().getByRole("button", { name: "All instances", pressed: true }));
	assert.deepEqual(
		queries.slice(-4).map((query) => query.scope),
		["all", "instance", "instance", "all"],
	);
	const gear = screen.getByRole("button", { name: "Open Telemetry remote export settings" });
	const refresh = screen.getByRole("button", { name: "Refresh usage charts" });
	await checkPaneChrome(page, gear.closest("header")!, [
		screen.getByRole("button", { name: "Send to Agent" }),
		refresh,
		gear,
	]);
	await user.click(gear);
	await waitFor(() => assert.match(location.search, /[?&]modal=pi\.chrome\.me(?:\/|%2F)telemetry/));
	assert.deepEqual(errors, []);
});

it("reuses completed reports for a recent scope and window but refreshes on request or revision", async (t) => {
	const calls: Query[] = [];
	const { screen, user, setStatus, errors } = await mountUsage(t, configured, async (query) => {
		calls.push(query);
		return sampleFor(configured, query);
	});
	const button = (name: string) => screen.getByRole("button", { name });
	await within(
		await screen.findByRole("heading", { name: "Token usage" }).then((el) => el.closest("section")!),
	).findByText(/UTC \(7d\)$/);
	assert.deepEqual(calls, [{ scope: "instance", windowDays: 7 }]);
	await user.click(button("30d"));
	await within(document.querySelector<HTMLElement>('[data-usage-chart="tokens"]')!).findByText(/UTC \(30d\)$/);
	assert.equal(calls.length, 2);
	await user.click(button("All instances"));
	await screen.findByText("Compatible instances in this metric prefix");
	assert.equal(calls.length, 3);
	for (const name of ["This instance", "7d", "30d", "All instances"]) await user.click(button(name));
	await screen.findByText("Compatible instances in this metric prefix");
	assert.equal(calls.length, 3, "switching between three warm reports does not query again");

	await user.click(button("Refresh usage charts"));
	await waitFor(() => assert.equal(calls.length, 4));
	setStatus({ ...configured, revision: configured.revision + 1 });
	await waitFor(() => assert.equal(calls.length, 5));
	await user.click(button("This instance"));
	await waitFor(() => assert.equal(calls.length, 6));
	assert.deepEqual(calls.slice(3), [
		{ scope: "all", windowDays: 30 },
		{ scope: "all", windowDays: 30 },
		{ scope: "instance", windowDays: 30 },
	]);
	assert.deepEqual(errors, []);
});

it("shares the same report across two panes and keeps the remaining reader live", { timeout: 20_000 }, async (t) => {
	const first = Promise.withResolvers<UsageReport>();
	const second = Promise.withResolvers<UsageReport>();
	const calls: { query: Query; signal: AbortSignal | undefined }[] = [];
	const content = (includeFirst: boolean) => (
		<>
			{includeFirst ? (
				<div data-fixture-pane="one">
					<UsageSidePane conversation={ROOT_CONVERSATION} />
				</div>
			) : null}
			<div data-fixture-pane="two">
				<UsageSidePane conversation={ROOT_CONVERSATION} />
			</div>
		</>
	);
	const page = await mountUsage(
		t,
		configured,
		(query, call) => {
			calls.push({ query, signal: call.abortSignal });
			return calls.length === 1 ? first.promise : second.promise;
		},
		content(true),
	);
	const paneElement = (name: string) => document.querySelector<HTMLElement>(`[data-fixture-pane="${name}"]`);
	const pane = async (name: string) =>
		within(
			await waitFor(() => {
				const element = paneElement(name);
				assert.ok(element);
				return element;
			}),
		);
	try {
		await waitFor(() => assert.equal(calls.length, 1));
		await (await pane("one")).findByText("Loading usage ledger…");
		await (await pane("two")).findByText("Loading usage ledger…");
		page.render(content(false));
		await waitFor(() => assert.ok(!paneElement("one")));
		assert.equal(calls[0]?.signal?.aborted, false);
		first.resolve(sampleFor(configured, calls[0]!.query));
		await (await pane("two")).findByRole("heading", { name: "Token usage" });
		page.render(content(true));
		await (await pane("one")).findByRole("heading", { name: "Token usage" });
		assert.equal(calls.length, 1, "remount uses the completed report");
		page.setStatus({ ...configured, revision: configured.revision + 1 });
		await waitFor(() => assert.equal(calls.length, 2));
		await waitFor(() => {
			assert.equal(paneElement("one")?.querySelector("[data-usage-report]")?.getAttribute("aria-busy"), "true");
			assert.equal(paneElement("two")?.querySelector("[data-usage-report]")?.getAttribute("aria-busy"), "true");
		});
		assert.equal(calls.length, 2, "both instances share the new revision");
		page.render(null);
		await waitFor(() => assert.equal(calls[1]?.signal?.aborted, true));
	} finally {
		first.resolve(sampleFor(configured, { scope: "instance", windowDays: 7 }));
		second.resolve(sampleFor(configured, { scope: "instance", windowDays: 7 }));
	}
});

it("shows a loading status until the first Usage report settles, including after failure", async (t) => {
	const query = Promise.withResolvers<UsageReport>();
	const mounted = await mountUsage(
		t,
		absent,
		() => query.promise,
		<>
			<UsageSidePane conversation={ROOT_CONVERSATION} />
			<div data-native-working-mark="">
				<WorkingMark working />
			</div>
		</>,
	);
	const { screen, behavior } = mounted;
	try {
		await waitFor(() =>
			assert.equal(document.querySelector("[data-usage-report]")?.getAttribute("aria-busy"), "true"),
		);
		const loading = await screen.findByText("Loading usage ledger…");
		assert.ok(loading.closest("output"));
		const native = document.querySelector("[data-native-working-mark] [data-working]");
		const mark = loading.querySelector('[aria-hidden="true"][data-working]');
		assert.ok(native && mark, "the loading indicator is the active native WorkingMark");
		assert.equal(mark.className, native.className);
		assert.ok(!loading.closest('[aria-busy="true"]'), "announces outside the busy content");
		assert.ok(!screen.queryByRole("heading", { name: "Token usage" }));
		await behavior.setViewport(PHONE, "dark");
		assert.ok(loading.isConnected && mark.isConnected);
		await behavior.setViewport(DESKTOP, "light");
		query.reject(new PluginError("rcarmo.usage.query-unavailable", "Ledger offline"));
		await screen.findByText(/Ledger offline/);
		assert.ok(!screen.queryByText("Loading usage ledger…"));
	} finally {
		query.resolve(sampleFor(absent, { scope: "instance", windowDays: 7 }));
	}
});

it("keeps a tablet report still across ledger updates and manual refresh", async (t) => {
	const requests: PromiseWithResolvers<UsageReport>[] = [];
	let total = 400_000;
	const updatedReport = () => {
		const report = sampleFor(configured, { scope: "instance", windowDays: 7 });
		return { ...report, totals: { ...report.totals, total } };
	};
	let defer = false;
	const { screen, setStatus, behavior, errors } = await mountUsage(
		t,
		configured,
		async () => {
			if (!defer) return updatedReport();
			const request = Promise.withResolvers<UsageReport>();
			requests.push(request);
			return request.promise;
		},
		<div style={{ inlineSize: "55vw", blockSize: "55vh" }}>
			<UsageSidePane conversation={ROOT_CONVERSATION} />
		</div>,
	);
	const pane = await screen.findByRole("region", { name: "Usage" });
	const report = pane.querySelector("[data-usage-report]")!;
	await screen.findByText("400K tokens");
	const chart = report.querySelector<HTMLElement>('[data-usage-chart="tokens"]')!;
	const graph = within(chart).getByRole("img");
	const details = chart.querySelector("details")!;
	const refresh = screen.getByRole<HTMLButtonElement>("button", { name: "Refresh usage charts" });
	const swatch = within(chart).getByRole<HTMLButtonElement>("button", { name: /chat-geppetto 200K/ });
	const position = () => [pane.scrollTop, chart.getBoundingClientRect().top, graph.getBoundingClientRect().height];
	const narrow = { width: 768, height: 1024, phone: true };
	const wide = { width: 1180, height: 820, phone: true };
	const displays = [
		[narrow, "light"],
		[narrow, "dark"],
		[wide, "dark"],
		[wide, "light"],
	] as const;
	defer = true;
	try {
		details.open = false;
		for (const [index, [viewport, scheme]] of displays.entries()) {
			await behavior.setViewport(viewport, scheme);
			pane.scrollTop = index === 0 ? 0 : 80;
			swatch.focus({ preventScroll: true });
			await waitFor(() => assert.ok(swatch.hasAttribute("data-usage-highlighted")));
			const before = position();
			if (index > 0) assert.ok(pane.scrollTop > 0, "test must scroll inside the pane");
			setStatus({ ...configured, revision: configured.revision + index + 1 });
			await waitFor(() => assert.equal(report.getAttribute("aria-busy"), "true"));
			assert.deepEqual(position(), before, "a pending ledger update must not move or resize the chart");
			assert.notEqual(refresh.getAttribute("aria-disabled"), "true", "automatic updates leave Refresh usable");
			assert.ok(!refresh.querySelector("[data-working]"), "automatic updates also leave its icon alone");
			assert.ok(document.activeElement === swatch);
			assert.equal(details.open, false);
			const request = requests[index];
			assert.ok(request);
			total += 100_000;
			request.resolve(updatedReport());
			await screen.findByText(`${total / 1000}K tokens`);
			assert.deepEqual(position(), before, "settling the update must not move or resize the chart");
			assert.ok(document.activeElement === swatch);
			assert.ok(swatch.hasAttribute("data-usage-highlighted"));
			assert.equal(details.open, false);
		}

		pane.scrollTop = 0;
		refresh.focus({ preventScroll: true });
		const before = position();
		refresh.click();
		await screen.findByText("Refreshing usage ledger…");
		assert.ok(refresh.querySelector("[data-working]"), "show progress in the existing Refresh button");
		assert.deepEqual(position(), before, "manual refresh progress must not move the chart");
		assert.ok(document.activeElement === refresh);
		await waitFor(() => assert.equal(requests.length, displays.length + 1));
		refresh.click();
		assert.equal(requests.length, displays.length + 1, "a repeated click does not restart a manual refresh");
		requests[displays.length]!.resolve(updatedReport());
		await waitFor(() => assert.equal(report.getAttribute("aria-busy"), "false"));
		assert.ok(!refresh.querySelector("[data-working]"));
		assert.ok(document.activeElement === refresh);
		assert.deepEqual(position(), before);
		assert.deepEqual(errors, []);
	} finally {
		for (const request of requests) request.resolve(updatedReport());
	}
});

it("cancels superseded queries and ignores late successes and failures during rapid switches", async (t) => {
	const calls: { query: Query; signal: AbortSignal | undefined; report: PromiseWithResolvers<UsageReport> }[] = [];
	let deferQueries = false;
	const { screen, user, render, loaded, errors } = await mountUsage(t, configured, async (query, call) => {
		if (!deferQueries) return sampleFor(configured, query);
		const report = Promise.withResolvers<UsageReport>();
		calls.push({ query, signal: call.abortSignal, report });
		return report.promise;
	});
	await screen.findByRole("heading", { name: "Token usage" });
	const ready = await screen.findByRole("region", { name: "Usage" });
	deferQueries = true;
	const button = (name: string) => within(ready).getByRole("button", { name });
	try {
		await user.click(button("7d"));
		assert.equal(button("7d").getAttribute("aria-pressed"), "true");
		assert.equal(calls.length, 0, "the already selected window cannot be cleared");

		for (const [index, name] of ["30d", "All instances", "7d"].entries()) {
			await user.click(button(name));
			await waitFor(() => {
				assert.equal(calls.length, index + 1);
				if (index > 0) assert.equal(calls[index - 1]?.signal?.aborted, true);
			});
		}
		assert.deepEqual(
			calls.map(({ query }) => query),
			[
				{ scope: "instance", windowDays: 30 },
				{ scope: "all", windowDays: 30 },
				{ scope: "all", windowDays: 7 },
			],
		);
		const [oldWindow, oldScope, latest] = calls;
		assert.ok(oldWindow && oldScope && latest);
		oldScope.report.reject(new PluginError("rcarmo.telemetry.query-unreachable", "Late offline response"));
		await oldScope.report.promise.catch(() => undefined);
		assert.equal(ready.querySelector("[data-usage-report]")?.getAttribute("aria-busy"), "true");
		assert.ok(screen.getByText("Refreshing usage ledger…"));
		assert.ok(!screen.queryByText("Compatible instances in this metric prefix"));
		assert.ok(!screen.queryByText(/Late offline response/));

		latest.report.resolve(sampleFor(configured, latest.query));
		await screen.findByText("Compatible instances in this metric prefix");
		oldWindow.report.resolve(sampleFor(configured, oldWindow.query));
		await oldWindow.report.promise;
		await loaded();
		assert.ok(!screen.queryByText(/Late offline response/));
		assert.ok(screen.getByText("Compatible instances in this metric prefix"));
		assert.match(document.querySelector('[data-usage-chart="tokens"]')?.textContent ?? "", /UTC \(7d\)/);
		assert.ok(document.activeElement === button("7d"));

		await user.click(button("Refresh usage charts"));
		await waitFor(() => assert.equal(calls.length, 4));
		render(null);
		await waitFor(() => assert.equal(calls[3]?.signal?.aborted, true));
		assert.deepEqual(errors, []);
	} finally {
		for (const { query, report } of calls) report.resolve(sampleFor(configured, query));
	}
});

it("shows an empty window, reports configured remote query failure, and retries the same scope and window", async (t) => {
	const queries: Query[] = [];
	const failure = "Could not reach query endpoint https://metrics.example.test";
	const retry = Promise.withResolvers<UsageReport>();
	const automaticRetry = Promise.withResolvers<UsageReport>();
	const empty = (windowDays: UsageWindowDays) =>
		emptyUsageReport({ ...configured, now: Date.UTC(2026, 11, 24), windowDays });
	const { screen, user, setStatus, errors } = await mountUsage(t, configured, async (query) => {
		if (query.scope === "instance") return empty(query.windowDays);
		queries.push(query);
		if (queries.length === 1) throw new PluginError("rcarmo.telemetry.query-unreachable", failure);
		return queries.length === 2 ? automaticRetry.promise : retry.promise;
	});
	try {
		await screen.findByText("No token usage recorded in this window yet.");
		await user.click(screen.getByRole("button", { name: "30d" }));
		await user.click(screen.getByRole("button", { name: "All instances" }));
		await screen.findByText(failure, { exact: false });
		assert.ok(screen.getByRole("button", { name: "All instances", pressed: true }));

		setStatus({ ...configured, revision: configured.revision + 1 });
		await waitFor(() => assert.equal(queries.length, 2));
		assert.ok(screen.getByText(failure, { exact: false }), "automatic retries keep the visible error in place");
		automaticRetry.reject(new PluginError("rcarmo.telemetry.query-unreachable", failure));
		const refresh = screen.getByRole<HTMLButtonElement>("button", { name: "Refresh usage charts" });
		await waitFor(() => assert.notEqual(refresh.getAttribute("aria-disabled"), "true"));
		await user.click(refresh);
		await waitFor(() => assert.equal(queries.length, 3));
		const requested = { scope: "all", windowDays: 30 } as const;
		assert.deepEqual(queries, [requested, requested, requested]);
		assert.equal(refresh.getAttribute("aria-disabled"), "true");
		assert.ok(!screen.queryByText(failure, { exact: false }));
		retry.resolve(sampleFor(configured, requested));
		await screen.findByText("Compatible instances in this metric prefix");
		assert.notEqual(refresh.getAttribute("aria-disabled"), "true");
		assert.ok(!screen.queryByText("No token usage recorded in this window yet."));
		assert.deepEqual(errors, []);
	} finally {
		automaticRetry.resolve(empty(30));
		retry.resolve(empty(30));
	}
});

it("previews only the completed report's actual scope and aggregate readings in the session pane", async (t) => {
	const remote = Promise.withResolvers<UsageReport>();
	const { screen, user, errors } = await mountUsage(
		t,
		configured,
		async (query) => (query.scope === "all" ? remote.promise : sampleFor(configured, query)),
		<UsageSidePane conversation={ROOT_CONVERSATION} session={session} />,
	);
	const sendButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send to Agent" });
	const openPreview = async () => {
		await waitFor(() => assert.equal(sendButton().disabled, false));
		await user.click(sendButton());
		const dialog = await screen.findByRole("dialog", { name: "Send to Agent" });
		return dialog.querySelector("[data-pane-send-preview]")?.textContent ?? "";
	};
	await screen.findByRole("heading", { name: "Token usage" });
	try {
		const local = await openPreview();
		assert.match(local, /^This instance · 7 days \(UTC\)\n/);
		assert.match(local, /tokens across .* batches/);
		assert.doesNotMatch(local, /VictoriaMetrics|metrics\.local|re-bill|piroam\./i);
		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("button", { name: "All instances" }));
		await waitFor(() => assert.equal(sendButton().disabled, true));
	} finally {
		// A configured exporter that returns no aggregate can fall back to the local ledger.
		remote.resolve(sampleFor(configured, { scope: "instance", windowDays: 7 }));
	}
	assert.match(await openPreview(), /^This instance · 7 days \(UTC\)\n/);
	assert.deepEqual(errors, []);
});

it("shares each chart's aggregate separately to the pane's conversation", async (t) => {
	const remote = Promise.withResolvers<UsageReport>();
	const { screen, user, sent, errors } = await mountUsage(
		t,
		configured,
		async (query) => (query.scope === "all" ? remote.promise : sampleFor(configured, query)),
		<UsageSidePane conversation={ROOT_CONVERSATION} session={session} />,
	);
	const chartButton = (title: string) =>
		screen.getByRole<HTMLButtonElement>("button", { name: `Send ${title} to Agent` });
	await screen.findByRole("heading", { name: "Token usage" });
	try {
		let count = 0;
		for (const [title, includes, excludes] of [
			["Token usage", /tokens across .* batches/, /hit rate|Cache reads|re-bills:/i],
			[
				"Prompt caching",
				/cache reads, .* cache writes, .* uncached input/,
				/tokens across|Estimated cost|re-bills:/i,
			],
			[
				"Prompt-cache re-bill diagnostics",
				/Possible prompt-cache re-bills: \d+/,
				/hit rate|tokens across|Estimated cost/i,
			],
		] as const) {
			await user.click(chartButton(title));
			const dialog = await screen.findByRole("dialog", { name: "Send to Agent" });
			const text = dialog.querySelector("[data-pane-send-preview]")?.textContent ?? "";
			assert.match(text, /^This instance · 7 days \(UTC\)\n/);
			assert.ok(text.includes(title));
			assert.match(text, includes);
			assert.doesNotMatch(text, excludes);
			assert.doesNotMatch(
				text,
				/VictoriaMetrics|metrics\.local|piroam\.|clawed-sonnet|chat-geppetto|Fixture session/i,
			);
			assert.equal(sent.length, count);
			await user.click(within(dialog).getByRole("button", { name: "Send" }));
			count++;
			await waitFor(() => assert.equal(sent.length, count));
			assert.equal(sent.at(-1)?.key, ROOT_CONVERSATION);
			assert.deepEqual(JSON.parse(sent.at(-1)?.content.split("\n")[1] ?? "{}"), { source: "Usage", context: text });
			await waitFor(() => assert.ok(!screen.queryByRole("dialog", { name: "Send to Agent" })));
		}
		await user.click(screen.getByRole("button", { name: "All instances" }));
		assert.ok(chartButton("Token usage").disabled);
		assert.ok(chartButton("Prompt caching").disabled);
		assert.ok(chartButton("Prompt-cache re-bill diagnostics").disabled);
		assert.deepEqual(errors, []);
	} finally {
		remote.resolve(sampleFor(configured, { scope: "all", windowDays: 7 }));
	}
});
