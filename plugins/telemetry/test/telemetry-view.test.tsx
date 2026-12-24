import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import { assignRouteColors, CACHE_COLORS, extrapolateThemeColor } from "../charts.tsx";
import {
	DEFAULT_QUERY_PORT,
	emptyWeeklyReport,
	TelemetryAdmin,
	type TelemetryConfig,
	TelemetryPanePreference,
	type TelemetryQueryScope,
	type TelemetryStatus,
	type TelemetryWeekly,
	telemetryMetricPrefix,
	type WeeklyModelSeries,
} from "../contract.ts";
import telemetryWeb, { TelemetrySidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const ownerPerson = ids.person("owner");
const viewerPerson = ids.person("viewer");

const SAMPLE_NOW = Date.UTC(2026, 11, 23, 18, 0, 0);

function buildSampleWeekly(scope: TelemetryQueryScope): TelemetryWeekly {
	const base = emptyWeeklyReport({
		now: SAMPLE_NOW,
		scope,
		backend: "victoriametrics",
		queryEndpoint: "http://192.168.1.250:8086",
		targetLabel: scope === "all" ? "All compatible instances" : "piroam.cix",
	});
	const mult = scope === "all" ? 3 : 1;
	const days = base.days.map((d, idx) => {
		// Index 2 (2026-12-19) has no exported batches (`observed: false`) to verify `?` gap markers & disjoint rate paths.
		if (idx === 2) return d;
		const cacheRead = (idx + 1) * 40_000 * mult;
		const cacheWrite = (idx + 1) * 5_000 * mult;
		const input = (idx + 1) * 10_000 * mult;
		const output = (idx + 1) * 6_000 * mult;
		const promptTokens = input + cacheRead + cacheWrite;
		const total = promptTokens + output;
		return {
			...d,
			observed: true,
			batches: 4 * mult,
			cacheReportedBatches: 4 * mult,
			input,
			output,
			cacheRead,
			cacheWrite,
			reasoning: 1_000 * mult,
			total,
			promptTokens,
			cost: (idx + 1) * 0.14 * mult,
			hitRatePercent: (100 * cacheRead) / promptTokens,
			writeRatePercent: (100 * cacheWrite) / promptTokens,
		};
	});

	const copilotDaily = days.map((d) => Math.round(d.total * 0.55));
	const codexDaily = days.map((d) => Math.round(d.total * 0.25));
	const claudeDaily = days.map((d, i) => Math.max(0, d.total - copilotDaily[i]! - codexDaily[i]!));
	const sum = (arr: readonly number[]) => arr.reduce((a, b) => a + b, 0);

	const totalTokens = sum(days.map((d) => d.total));
	const totalInput = sum(days.map((d) => d.input));
	const totalOutput = sum(days.map((d) => d.output));
	const totalCacheRead = sum(days.map((d) => d.cacheRead));
	const totalCacheWrite = sum(days.map((d) => d.cacheWrite));
	const totalPrompt = totalInput + totalCacheRead + totalCacheWrite;

	const instances =
		scope === "all"
			? [
					{
						id: "piroam.cix",
						prefix: "piroam",
						instance: "cix",
						batches: 36,
						input: Math.round(totalInput * 0.6),
						output: Math.round(totalOutput * 0.6),
						cacheRead: Math.round(totalCacheRead * 0.6),
						cacheWrite: Math.round(totalCacheWrite * 0.6),
						total: Math.round(totalTokens * 0.6),
						promptTokens: Math.round(totalPrompt * 0.6),
						cost: 2.0,
						hitRatePercent: 72.7,
						observedDays: days.map((d) => d.observed),
						dailyTokens: days.map((d) => Math.round(d.total * 0.6)),
						dailyHitRate: days.map((d) => d.hitRatePercent),
						byRoute: [
							{
								routeKey: "github-copilot/gpt-6_2-sol",
								dailyTokens: copilotDaily.map((n) => Math.round(n * 0.6)),
							},
							{
								routeKey: "anthropic/claude-opus-5_5",
								dailyTokens: claudeDaily.map((n) => Math.round(n * 0.6)),
							},
						],
					},
					{
						id: "alpha.node2",
						prefix: "alpha",
						instance: "node2",
						batches: 24,
						input: Math.round(totalInput * 0.4),
						output: Math.round(totalOutput * 0.4),
						cacheRead: Math.round(totalCacheRead * 0.4),
						cacheWrite: Math.round(totalCacheWrite * 0.4),
						total: Math.round(totalTokens * 0.4),
						promptTokens: Math.round(totalPrompt * 0.4),
						cost: 1.4,
						hitRatePercent: 72.7,
						observedDays: days.map((d, i) => d.observed && i !== 4),
						dailyTokens: days.map((d, i) => (i === 4 ? 0 : Math.round(d.total * 0.4))),
						dailyHitRate: days.map((d, i) => (i === 4 ? null : d.hitRatePercent)),
						byRoute: [
							{
								routeKey: "openai-codex/gpt-5_4",
								dailyTokens: codexDaily.map((n, i) => (i === 4 ? 0 : Math.round(n * 0.4))),
							},
						],
					},
				]
			: [
					{
						id: "piroam.cix",
						prefix: "piroam",
						instance: "cix",
						batches: 24,
						input: totalInput,
						output: totalOutput,
						cacheRead: totalCacheRead,
						cacheWrite: totalCacheWrite,
						total: totalTokens,
						promptTokens: totalPrompt,
						cost: 1.1,
						hitRatePercent: 72.7,
						observedDays: days.map((d) => d.observed),
						dailyTokens: days.map((d) => d.total),
						dailyHitRate: days.map((d) => d.hitRatePercent),
						byRoute: [{ routeKey: "github-copilot/gpt-6_2-sol", dailyTokens: copilotDaily }],
					},
				];

	return {
		...base,
		days,
		series: [
			{
				provider: "github-copilot",
				model: "gpt-6_2-sol",
				batches: 12,
				input: Math.round(totalInput * 0.55),
				output: Math.round(totalOutput * 0.55),
				cacheRead: Math.round(totalCacheRead * 0.55),
				cacheWrite: Math.round(totalCacheWrite * 0.55),
				reasoning: 3_000,
				total: sum(copilotDaily),
				promptTokens: Math.round(totalPrompt * 0.55),
				cost: 1.9,
				hitRatePercent: 72.7,
				dailyTokens: copilotDaily,
			},
			{
				provider: "openai-codex",
				model: "gpt-5_4",
				batches: 7,
				input: Math.round(totalInput * 0.25),
				output: Math.round(totalOutput * 0.25),
				cacheRead: Math.round(totalCacheRead * 0.25),
				cacheWrite: Math.round(totalCacheWrite * 0.25),
				reasoning: 1_500,
				total: sum(codexDaily),
				promptTokens: Math.round(totalPrompt * 0.25),
				cost: 0.85,
				hitRatePercent: 72.7,
				dailyTokens: codexDaily,
			},
			{
				provider: "anthropic",
				model: "claude-opus-5_5",
				batches: 5,
				input: Math.round(totalInput * 0.2),
				output: Math.round(totalOutput * 0.2),
				cacheRead: Math.round(totalCacheRead * 0.2),
				cacheWrite: Math.round(totalCacheWrite * 0.2),
				reasoning: 1_500,
				total: sum(claudeDaily),
				promptTokens: Math.round(totalPrompt * 0.2),
				cost: 0.65,
				hitRatePercent: 72.7,
				dailyTokens: claudeDaily,
			},
		],
		instances,
		totals: {
			batches: 24 * mult,
			cacheReportedBatches: 24 * mult,
			input: totalInput,
			output: totalOutput,
			cacheRead: totalCacheRead,
			cacheWrite: totalCacheWrite,
			reasoning: 6_000 * mult,
			total: totalTokens,
			promptTokens: totalPrompt,
			cost: 3.4 * mult,
			hitRatePercent: (100 * totalCacheRead) / totalPrompt,
			writeRatePercent: (100 * totalCacheWrite) / totalPrompt,
		},
	};
}

function Root() {
	const Page = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const telemetrySide = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.telemetry.pane");
	return (
		<>
			<span data-telemetry-part-opens={telemetrySide?.slot === "side" ? telemetrySide.opens : "none"} hidden />
			{Page === undefined ? null : <Page />}
		</>
	);
}

let page: PageStandIns | undefined;

async function startTelemetryPage(options?: {
	readonly isOwner?: boolean;
	readonly pendingSeries?: number;
	readonly renderPane?: boolean;
}) {
	const isOwner = options?.isOwner ?? true;
	let currentStatus: TelemetryStatus = {
		config: {
			enabled: false,
			host: "192.168.1.250",
			port: 2003,
			queryPort: DEFAULT_QUERY_PORT,
			prefix: "piroam",
			instance: "cix",
			intervalMinutes: 15,
		},
		metricPrefix: "piroam.cix.usage",
		pendingSeries: options?.pendingSeries ?? 2,
		queuedBatches: 1,
		queuedBytes: 512,
		lastSuccess: null,
		lastError: null,
		droppedBatches: 0,
	};
	const savedConfigs: TelemetryConfig[] = [];
	const queriedScopes: TelemetryQueryScope[] = [];
	let testCalls = 0;
	let flushCalls = 0;
	let discardCalls = 0;

	page = await pageStandIns(
		{
			as: { person: isOwner ? ownerPerson : viewerPerson, name: isOwner ? "Owner" : "Viewer", owner: isOwner },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			serve: [
				{
					serve: (host) => {
						host.serve(
							TelemetryAdmin,
							(_params, _principal, _admitted, self) => {
								const statusCell = self.writable(currentStatus);
								return {
									status: self.derive([statusCell], ([val]) => val),
									configure: async (next) => {
										savedConfigs.push(next);
										currentStatus = {
											...currentStatus,
											config: next,
											metricPrefix: telemetryMetricPrefix(next),
										};
										statusCell.set(currentStatus);
										return currentStatus;
									},
									test: async () => {
										testCalls += 1;
										return { ok: true, queryBackend: "victoriametrics" };
									},
									flushNow: async () => {
										flushCalls += 1;
										currentStatus = {
											...currentStatus,
											pendingSeries: 0,
											queuedBatches: 0,
											queuedBytes: 0,
											lastSuccess: "2026-12-23T20:30:00.000Z",
										};
										statusCell.set(currentStatus);
										return { flushedBatches: 1, status: currentStatus };
									},
									discard: async () => {
										discardCalls += 1;
										currentStatus = {
											...currentStatus,
											pendingSeries: 0,
											queuedBatches: 0,
											queuedBytes: 0,
											droppedBatches: currentStatus.droppedBatches + 1,
										};
										statusCell.set(currentStatus);
										return currentStatus;
									},
									queryWeekly: async ({ scope }) => {
										queriedScopes.push(scope);
										return buildSampleWeekly(scope);
									},
								};
							},
							{
								admit: () => constant(isOwner ? allow({}) : deny("telemetry: owner only")),
							},
						);
					},
				},
			],
			preferences: [[TelemetryPanePreference, true]],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"providers",
				"sessions",
				"transcript",
				"mentions",
				"layout",
			],
			facets: [{ name: "rcarmo.telemetry", facet: telemetryWeb }],
			address: options?.renderPane ? "/" : "/?modal=pi.chrome.me/telemetry",
		},
		context,
	);
	page.render(
		options?.renderPane ? (
			<>
				<Root />
				<div style={{ width: "520px", height: "900px" }}>
					<TelemetrySidePane />
				</div>
			</>
		) : (
			<Root />
		),
	);
	return {
		page,
		savedConfigs,
		queriedScopes,
		counts: () => ({ testCalls, flushCalls, discardCalls }),
	};
}

beforeEach(() => {
	page = undefined;
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("renders Telemetry preferences with queryPort defaulting to 8086, previews metric paths, and runs actions", async () => {
	const harness = await startTelemetryPage({ isOwner: true, pendingSeries: 2 });

	await waitFor(() => {
		assert.ok(document.querySelector('[data-telemetry-settings="ready"]') !== null);
		assert.equal(
			document.querySelector("[data-telemetry-part-opens]")?.getAttribute("data-telemetry-part-opens"),
			"menu",
		);
	});

	const paneCheckbox = document.querySelector<HTMLElement>(
		'[data-telemetry-pane-checkbox][role="checkbox"], [data-telemetry-pane-checkbox] [role="checkbox"]',
	);
	assert.ok(paneCheckbox !== null, "renders Enable telemetry pane checkbox");
	await harness.page.user.click(paneCheckbox);
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-telemetry-part-opens]")?.getAttribute("data-telemetry-part-opens"),
			"open",
		);
	});
	await harness.page.user.click(paneCheckbox);
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-telemetry-part-opens]")?.getAttribute("data-telemetry-part-opens"),
			"menu",
		);
	});

	const queryPortInput = document.querySelector<HTMLInputElement>('input[name="queryPort"]');
	assert.equal(queryPortInput?.value, "8086");

	const preview = document.querySelector<HTMLElement>("[data-telemetry-preview]");
	assert.equal(preview?.textContent, "piroam.cix.usage.<provider>.<model>");

	const prefixInput = document.querySelector<HTMLInputElement>('input[name="prefix"]');
	const instanceInput = document.querySelector<HTMLInputElement>('input[name="instance"]');
	assert.ok(prefixInput !== null && instanceInput !== null && queryPortInput !== null);

	fireEvent.change(prefixInput, { target: { value: "fleet" } });
	fireEvent.change(instanceInput, { target: { value: "ms-r1" } });
	fireEvent.change(queryPortInput, { target: { value: "8428" } });
	assert.equal(preview?.textContent, "fleet.ms-r1.usage.<provider>.<model>");

	const enableToggle = document.querySelector<HTMLElement>("[data-telemetry-enable-checkbox]");
	assert.ok(enableToggle !== null);
	fireEvent.click(enableToggle);

	const testBtn = document.querySelector<HTMLButtonElement>("[data-telemetry-test]");
	assert.ok(testBtn !== null);
	fireEvent.click(testBtn);
	await waitFor(() => {
		assert.equal(harness.counts().testCalls, 1);
		assert.equal(document.querySelector<HTMLButtonElement>("[data-telemetry-save]")?.disabled, false);
	});

	const saveBtn = document.querySelector<HTMLButtonElement>("[data-telemetry-save]");
	assert.ok(saveBtn !== null);
	fireEvent.click(saveBtn);
	await waitFor(() => {
		assert.equal(harness.savedConfigs.length, 1);
		assert.equal(document.querySelector<HTMLButtonElement>("[data-telemetry-flush]")?.disabled, false);
	});
	assert.equal(harness.savedConfigs[0]?.enabled, true);
	assert.equal(harness.savedConfigs[0]?.queryPort, 8428);
	assert.equal(harness.savedConfigs[0]?.prefix, "fleet");
	assert.equal(harness.savedConfigs[0]?.instance, "ms-r1");

	const flushBtn = document.querySelector<HTMLButtonElement>("[data-telemetry-flush]");
	assert.ok(flushBtn !== null);
	fireEvent.click(flushBtn);
	await waitFor(() => assert.equal(harness.counts().flushCalls, 1));

	assert.deepEqual(harness.page.errors, []);
});

it("queries This instance vs All instances in the Telemetry pane and renders small-multiple SVGs without overlaps", async () => {
	const harness = await startTelemetryPage({ isOwner: true, renderPane: true });

	await waitFor(() => {
		assert.ok(document.querySelector('[data-telemetry-chart="tokens"] svg') !== null);
	});
	assert.equal(harness.queriedScopes[0], "instance");
	assert.equal(document.querySelector('[data-telemetry-instance-grid="tokens"]'), null);

	// Switch to `All instances` and verify per-instance small-multiple grids appear for both charts.
	const allBtn = document.querySelector<HTMLButtonElement>('[data-telemetry-scope="all"]');
	assert.ok(allBtn !== null);
	fireEvent.click(allBtn);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-telemetry-instance-grid="tokens"]') !== null);
		assert.ok(document.querySelector('[data-telemetry-instance-grid="caching"]') !== null);
	});
	assert.ok(harness.queriedScopes.includes("all"));

	// Verify gap handling (`?` marker on unobserved day + 2 disjoint `M` subpaths on main hit-rate line).
	const cachingSvg = document.querySelector('[data-telemetry-chart="caching"] > svg') as SVGSVGElement | null;
	assert.ok(cachingSvg !== null);
	const ratePath = cachingSvg.querySelector("path[d]")?.getAttribute("d") ?? "";
	assert.equal(
		(ratePath.match(/M/g) ?? []).length,
		2,
		`expected 2 disjoint subpaths across gap day, got: ${ratePath}`,
	);

	// SVG coordinate & bounds verification across BOTH main SVGs and ALL per-instance mini SVGs!
	const allSvgs = [...document.querySelectorAll<SVGSVGElement>("[data-telemetry-chart] svg")];
	assert.equal(allSvgs.length, 6, "expected 2 main charts + 4 instance small-multiple SVGs");

	for (const svg of allSvgs) {
		const [, , vbW, vbH] = (svg.getAttribute("viewBox") ?? "0 0 0 0").split(/\s+/).map(Number);
		assert.ok((vbW ?? 0) > 100 && (vbH ?? 0) > 80);
		for (const rect of svg.querySelectorAll("rect")) {
			const x = Number(rect.getAttribute("x") ?? 0);
			const y = Number(rect.getAttribute("y") ?? 0);
			const w = Number(rect.getAttribute("width") ?? 0);
			const h = Number(rect.getAttribute("height") ?? 0);
			assert.ok(x >= 0 && y >= 0 && w >= 0 && h >= 0 && x + w <= vbW! + 0.5 && y + h <= vbH! + 0.5);
		}
		for (const textEl of svg.querySelectorAll("text")) {
			const x = Number(textEl.getAttribute("x") ?? 0);
			const y = Number(textEl.getAttribute("y") ?? 0);
			assert.ok(x >= 0 && x <= vbW! && y >= 0 && y <= vbH!, `text out of viewBox: ${textEl.textContent}`);
		}
	}

	assert.deepEqual(harness.page.errors, []);
});

it("shows a read-only owner notice when opened by a non-owner", async () => {
	const harness = await startTelemetryPage({ isOwner: false });

	await waitFor(() => {
		const el = document.querySelector('[data-telemetry-settings="unavailable"]');
		assert.ok(el !== null);
		assert.match(el.textContent ?? "", /owner/i);
	});

	assert.equal(document.querySelector('input[name="host"]'), null);
	assert.deepEqual(harness.page.errors, []);
});

it("extrapolates distinct theme-derived OKLCH colours across >16 routes and adapts live to theme CSS variables", async () => {
	const harness = await startTelemetryPage({ isOwner: true, renderPane: true });
	await waitFor(() => {
		assert.ok(document.querySelector('[data-telemetry-chart="tokens"]') !== null);
	});

	const makeRoute = (provider: string, model: string, idx: number): WeeklyModelSeries => ({
		provider,
		model,
		batches: 1,
		input: 100,
		output: 50,
		cacheRead: 200,
		cacheWrite: 20,
		reasoning: 0,
		total: 10_000 - idx * 100,
		promptTokens: 320,
		cost: 0.01,
		hitRatePercent: 62.5,
		dailyTokens: [100, 100, 100, 100, 100, 100, 100],
	});

	const routes: WeeklyModelSeries[] = [
		makeRoute("github-copilot", "gpt-6_2-sol", 0),
		makeRoute("openai-codex", "gpt-6_2-sol", 1),
		makeRoute("azure-openai", "gpt-6_2-sol", 2),
		...Array.from({ length: 17 }, (_, i) => makeRoute(`provider-${i % 4}`, `custom-model-${i}`, i + 3)),
	];

	const palette = assignRouteColors(routes);
	assert.equal(palette.size, 20);
	assert.equal(new Set(palette.values()).size, 20, "all 20 route CSS colour expressions should be distinct");

	for (const cssExpr of [...palette.values(), ...Object.values(CACHE_COLORS), extrapolateThemeColor(27)]) {
		assert.equal(cssExpr.includes("#"), false, `expected zero hardcoded hex values in ${cssExpr}`);
	}

	// Verify in Chromium that computed swatch fill adapts dynamically when `:root` theme variables change.
	const paneEl = document.querySelector<HTMLElement>('[data-telemetry-chart="tokens"]');
	assert.ok(paneEl !== null);
	const probe = document.createElement("span");
	probe.style.backgroundColor = palette.get("openai-codex/gpt-6_2-sol")!;
	paneEl.append(probe);

	document.documentElement.style.setProperty("--semantic-color-background-fill-data-viz-100", "#d79921");
	const warmComputed = getComputedStyle(probe).backgroundColor;
	document.documentElement.style.setProperty("--semantic-color-background-fill-data-viz-100", "#5e81ac");
	const coolComputed = getComputedStyle(probe).backgroundColor;

	assert.notEqual(warmComputed, "rgba(0, 0, 0, 0)");
	assert.notEqual(warmComputed, coolComputed, "extrapolated route colour should update when theme token changes");
	probe.remove();
	document.documentElement.style.removeProperty("--semantic-color-background-fill-data-viz-100");
	assert.deepEqual(harness.page.errors, []);
});
