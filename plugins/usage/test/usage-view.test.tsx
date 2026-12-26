import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { allow, type Context, constant, BACKGROUND_CONTEXT as context, PluginError } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor, within } from "@testing-library/dom";
import type { ReactNode } from "react";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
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

let page: PageStandIns | undefined;

afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

async function mountUsage(
	initialStatus: UsageLiveStatus,
	queryUsage: (query: Query, call: Context) => Promise<UsageReport> = async (query) => sampleFor(initialStatus, query),
	content: ReactNode = <UsageSidePane conversation={ROOT_CONVERSATION} />,
	address = "/",
) {
	let updateStatus: ((status: UsageLiveStatus) => void) | undefined;
	const mounted = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Fixture session" }],
			},
			preferences: [[UsagePanePreference, true]],
			serve: [
				sendStandIn(session),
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
			builtIns: ["things", "chrome", "preferences", "sessions", "transcript", "mentions", "layout", "coding"],
			facets: [{ name: "rcarmo.usage", facet: usageWeb }],
			address,
		},
		context,
	);
	page = mounted;
	mounted.render(content);
	return {
		...mounted,
		setStatus(status: UsageLiveStatus) {
			assert.ok(updateStatus);
			updateStatus(status);
		},
	};
}

it("selects a window by keyboard without Telemetry and keeps chart focus and route details", async () => {
	const { screen, user, errors } = await mountUsage(absent);
	await screen.findByRole("heading", { name: "Token usage" });

	assert.ok(!screen.queryByRole("group", { name: "Instance scope" }));
	assert.equal(screen.queryByRole("button", { name: "Send to Agent" }), null);
	assert.ok(!screen.queryByRole("button", { name: "Open Telemetry remote export settings" }));
	assert.ok(!screen.queryByText(remoteLabel));
	assert.equal(screen.queryByRole("heading", { name: "Usage" }), null, "does not repeat the tab title");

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
	await user.tab();
	assert.ok(document.activeElement === screen.getByRole("button", { name: "Refresh usage charts" }));
	await user.tab();
	assert.ok(document.activeElement === swatch);
	assert.equal(otherSegment.getAttribute("opacity"), "0.25");

	const summary = within(chart).getByText("Provider / model (4)");
	assert.ok(within(chart).getByRole("table"));
	await user.click(summary);
	assert.equal(summary.closest("details")?.open, false);
	assert.equal(otherSegment.getAttribute("opacity"), "1", "blurring the swatch clears its highlight");
	await user.click(summary);
	assert.equal(summary.closest("details")?.open, true);
	const route = within(within(chart).getByRole("table")).getByRole("button", { name: /anthropickle.*clawed-sonnet/ });
	await user.click(route);
	assert.ok(document.activeElement === route);
	assert.equal(otherSegment.getAttribute("opacity"), "1");
	assert.equal(chart.querySelector('[data-usage-segment="fauxpenai/chat-geppetto"]')?.getAttribute("opacity"), "0.25");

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

it("keeps the Usage pane menu preference wired to the session part", async () => {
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

it("keeps stored all-instance scope when the export is unconfigured or disappears", async () => {
	const queries: Query[] = [];
	const { screen, user, history, setStatus, errors } = await mountUsage(configured, async (query) => {
		queries.push(query);
		return sampleFor(configured, query);
	});
	const scope = () => within(screen.getByRole("group", { name: "Instance scope" }));
	await screen.findByRole("group", { name: "Instance scope" });
	assert.ok(screen.getByText(remoteLabel));
	await user.click(scope().getByRole("button", { name: "This instance", pressed: true }));
	await user.keyboard("{ArrowRight}{Enter}");
	await screen.findByText("Compatible instances in this metric prefix");
	assert.ok(document.querySelector('[data-usage-instance-panel="piroam.alpha"]'));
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
	await user.click(screen.getByRole("button", { name: "Open Telemetry remote export settings" }));
	await waitFor(() => assert.match(history.url, /[?&]modal=pi\.chrome\.me(?:\/|%2F)telemetry/));
	assert.deepEqual(errors, []);
});

it("cancels superseded queries and ignores late successes and failures during rapid switches", async () => {
	const calls: { query: Query; signal: AbortSignal | undefined; report: PromiseWithResolvers<UsageReport> }[] = [];
	let deferQueries = false;
	const { screen, user, render, errors } = await mountUsage(configured, async (query, call) => {
		if (!deferQueries) return sampleFor(configured, query);
		const report = Promise.withResolvers<UsageReport>();
		calls.push({ query, signal: call.abortSignal, report });
		return report.promise;
	});
	await screen.findByRole("heading", { name: "Token usage" });
	const ready = await screen.findByRole("region", { name: "Usage", busy: false });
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
		await setImmediate();
		assert.equal(ready.getAttribute("aria-busy"), "true");
		assert.ok(!screen.queryByText("Compatible instances in this metric prefix"));
		assert.ok(!screen.queryByText(/Late offline response/));

		latest.report.resolve(sampleFor(configured, latest.query));
		await screen.findByText("Compatible instances in this metric prefix");
		oldWindow.report.resolve(sampleFor(configured, oldWindow.query));
		await setImmediate();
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

it("shows an empty window, reports configured remote query failure, and retries the same scope and window", async () => {
	const queries: Query[] = [];
	const failure = "Could not reach query endpoint https://metrics.example.test";
	const retry = Promise.withResolvers<UsageReport>();
	const empty = (windowDays: UsageWindowDays) =>
		emptyUsageReport({ ...configured, now: Date.UTC(2026, 11, 24), windowDays });
	const { screen, user, errors } = await mountUsage(configured, async (query) => {
		if (query.scope === "instance") return empty(query.windowDays);
		queries.push(query);
		if (queries.length === 1) throw new PluginError("rcarmo.telemetry.query-unreachable", failure);
		return retry.promise;
	});
	try {
		await screen.findByText("No token usage recorded in this window yet.");
		await user.click(screen.getByRole("button", { name: "30d" }));
		await user.click(screen.getByRole("button", { name: "All instances" }));
		await screen.findByText(failure, { exact: false });
		assert.ok(screen.getByRole("button", { name: "All instances", pressed: true }));

		const refresh = screen.getByRole<HTMLButtonElement>("button", { name: "Refresh usage charts" });
		await user.click(refresh);
		await waitFor(() => assert.equal(queries.length, 2));
		const requested = { scope: "all", windowDays: 30 } as const;
		assert.deepEqual(queries, [requested, requested]);
		assert.equal(refresh.disabled, true);
		assert.ok(!screen.queryByText(failure, { exact: false }));
		retry.resolve(sampleFor(configured, requested));
		await screen.findByText("Compatible instances in this metric prefix");
		assert.equal(refresh.disabled, false);
		assert.ok(!screen.queryByText("No token usage recorded in this window yet."));
		assert.deepEqual(errors, []);
	} finally {
		retry.resolve(empty(30));
	}
});

it("previews only the completed report's actual scope and aggregate readings in the session pane", async () => {
	const remote = Promise.withResolvers<UsageReport>();
	const { screen, user, errors } = await mountUsage(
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
