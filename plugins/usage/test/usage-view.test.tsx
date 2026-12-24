import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import {
	emptyUsageReport,
	UsageAdmin,
	type UsageLiveStatus,
	UsagePanePreference,
	type UsageReport,
} from "../contract.ts";
import usageWeb, { assignRouteColors, UsageSidePane } from "../web.tsx";

const pi = ids.workspace("pi");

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
		remoteLabel: options.remoteAvailable ? "VictoriaMetrics · metrics.local:8086" : null,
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

beforeEach(() => {
	page = undefined;
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("hides All instances switch & server badge when Telemetry is absent, and separates same-provider models by luminance", async () => {
	const liveStatus: UsageLiveStatus = {
		revision: 1,
		remoteAvailable: false,
		remoteConfigured: false,
		remoteLabel: null,
	};

	page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			preferences: [[UsagePanePreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(
							UsageAdmin,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(liveStatus);
								return {
									status: self.derive([cell], ([s]) => s),
									queryUsage: async ({ windowDays }) =>
										makeSampleReport({
											remoteAvailable: false,
											remoteConfigured: false,
											windowDays,
										}),
								};
							},
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: ["things", "chrome", "commands", "preferences", "sessions", "transcript", "mentions", "layout"],
			facets: [{ name: "rcarmo.usage", facet: usageWeb }],
			address: "/",
		},
		context,
	);
	page.render(
		<div style={{ width: "680px", height: "780px" }}>
			<UsageSidePane conversation={ROOT_CONVERSATION} />
		</div>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-usage-chart="tokens"]') !== null);
	});

	// Without Telemetry installed, `This instance | All instances` switch and remote server badge are hidden!
	assert.equal(document.querySelector("[data-usage-scope-switch]"), null);
	assert.equal(document.querySelector("[data-usage-remote-server]"), null);

	// `7d | 30d` window switch works cleanly.
	fireEvent.click(document.querySelector<HTMLButtonElement>('[data-usage-window="30"]')!);
	await waitFor(() => {
		assert.match(document.querySelector('[data-usage-chart="tokens"]')?.textContent ?? "", /\(30d\)/);
	});

	// Verify same-provider models (`fauxpenai/chat-geppetto` vs `fauxpenai/chat-geppetto-mini`, and `anthropickle/clawed-sonnet` vs `clawed-haiku`)
	// compute distinct OKLCH luminance fills in Chromium AND react live to theme token changes!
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

	assert.deepEqual(page.errors, []);
});

it("enables This instance | All instances switch and server info when Telemetry is installed, and toggles UsagePanePreference", async () => {
	const liveStatus: UsageLiveStatus = {
		revision: 1,
		remoteAvailable: true,
		remoteConfigured: true,
		remoteLabel: "VictoriaMetrics · metrics.local:8086",
	};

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

	page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			preferences: [[UsagePanePreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(
							UsageAdmin,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(liveStatus);
								return {
									status: self.derive([cell], ([s]) => s),
									queryUsage: async ({ scope, windowDays }) =>
										makeSampleReport({
											remoteAvailable: true,
											remoteConfigured: true,
											scope,
											windowDays,
										}),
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
			facets: [{ name: "rcarmo.usage", facet: usageWeb }],
			address: "/?modal=pi.chrome.me/usage",
		},
		context,
	);
	page.render(<RootWithProbe />);

	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-usage-remote-server]")?.textContent,
			"VictoriaMetrics · metrics.local:8086",
		);
		assert.ok(document.querySelector("[data-usage-scope-switch]") !== null);
		assert.equal(document.querySelector("[data-usage-opens]")?.getAttribute("data-usage-opens"), "menu");
	});

	fireEvent.click(document.querySelector<HTMLButtonElement>('[data-usage-scope="all"]')!);
	await waitFor(() => {
		assert.ok(document.querySelector('[data-usage-instance-panel="piroam.alpha"]') !== null);
	});

	const checkbox = document.querySelector<HTMLElement>(
		'[data-usage-pane-checkbox][role="checkbox"], [data-usage-pane-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(checkbox);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-usage-opens]")?.getAttribute("data-usage-opens"), "open");
	});

	assert.deepEqual(page.errors, []);
});
