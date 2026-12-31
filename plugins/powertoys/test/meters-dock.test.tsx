// catalogue-test: preferences subscriptions
// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, type KindName } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { ControlPlugins } from "@earendil-works/pi-roam/v1/control";
import { ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute, PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor } from "@testing-library/dom";
import { Profiler } from "react";
import { createPortal } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { useRailSlots } from "../../../shared/rail-slot/rail-slot.ts";
// A fresh module instance stands in for the copy compiled into a separate plugin web bundle.
// @ts-expect-error The browser bundler resolves this suffix as a distinct module.
import { useRailSlots as independentSlots } from "../../../shared/rail-slot/rail-slot.ts?independent";
import { fixturePage } from "../../../shared/test/component.ts";
import { RailPanelPreference, type SubscriptionAccount, Subscriptions } from "../../subscriptions/contract.ts";
import subscriptionsWeb from "../../subscriptions/web.tsx";
import {
	PowertoysModelCatalog,
	PowertoysSystemMetrics,
	PowertoysTerminalUpload,
	SystemMetersPreference,
	type SystemMetricsSnapshot,
} from "../contract.ts";
import { SystemMetersDockController, SystemMetersPopoverContent, SystemMetersRailSection } from "../meters-dock.tsx";
import powertoysWeb from "../web.tsx";

const pi = ids.workspace("pi");

function Root({ settingsAction }: { readonly settingsAction: boolean }) {
	const Page = useRegistry(PageRoot);
	return (
		<>
			{settingsAction ? (
				<button
					style={{ position: "fixed", top: 8, right: 8, zIndex: 1 }}
					onClick={() => openModalRoute(MeModalRoute, ["powertoys"])}
					type="button"
				>
					Open PowerToys preferences
				</button>
			) : null}
			{Page === undefined ? null : <Page />}
		</>
	);
}

const ACCOUNT: SubscriptionAccount = {
	providerId: ids.thing("radius", ModelProvider),
	thingKind: "pi.providers.radius" as KindName,
	accountName: "Test credits",
	provider: "radius",
	stale: false,
	error: null,
	usage: {
		plan: null,
		checkedAt: "2026-12-23T16:00:00Z",
		allowed: null,
		limitReached: null,
		windows: [],
		balance: { currency: "USD", available: 20, monthSpend: null },
	},
};

function sample(): SystemMetricsSnapshot {
	return {
		hostname: "helios-host",
		platform: "linux",
		arch: "arm64",
		logicalCores: 12,
		loadAvg: [0.85, 0.62, 0.44],
		sampleIntervalMs: 60_000,
		cpuPercent: 24,
		cpuSeries: [12, 18, 29, 24],
		ramPercent: 38,
		ramUsedBytes: 24 * 1024 ** 3,
		ramTotalBytes: 64 * 1024 ** 3,
		ramSeries: [36, 37, 38],
		bufferCacheBytes: 2 * 1024 ** 3,
		bufferCacheSeriesBytes: [2 * 1024 ** 3],
		swapPercent: null,
		swapUsedBytes: 0,
		swapTotalBytes: 0,
		swapSeries: [],
		storageAvailableBytes: 210 * 1024 ** 3,
		storageTotalBytes: 512 * 1024 ** 3,
		storageAvailablePercentSeries: [41, 41],
		ioPressureSomePercent: 0,
		ioPressureFullPercent: 0,
		ioPressureSomeSeries: [0, 0],
		ioPressureFullSeries: [0, 0],
		cpuPsi: {
			someAvg10: 6.4,
			someAvg60: 3.1,
			someAvg300: 1.2,
			fullAvg10: 0,
			fullAvg60: 0,
			fullAvg300: 0,
			windowStallPercent: 7.5,
		},
		ioPsi: {
			someAvg10: 0,
			someAvg60: 0.02,
			someAvg300: 0.45,
			fullAvg10: 0,
			fullAvg60: 0.01,
			fullAvg300: 0.3,
			windowStallPercent: 0.4,
		},
		io: {
			source: "block",
			deviceCount: 1,
			readBytesPerSec: 6 * 1024 ** 2,
			writeBytesPerSec: 18 * 1024 ** 2,
			totalBytesPerSec: 24 * 1024 ** 2,
			totalBytesPerSecSeries: [2 * 1024 ** 2, 24 * 1024 ** 2],
			readIops: 95,
			writeIops: 215,
			busyPercent: 8.5,
			busySeries: [1.2, 8.5],
			dirtyBytes: 4 * 1024 ** 2,
			writebackBytes: 0,
			processReadBytes: 2 * 1024 ** 3,
			processWriteBytes: 320 * 1024 ** 2,
			processReadChars: 3 * 1024 ** 3,
			processWriteChars: 800 * 1024 ** 2,
			processFsReads: 420,
			processFsWrites: 180,
		},
		processMemory: {
			rssBytes: 412 * 1024 ** 2,
			heapTotalBytes: 196 * 1024 ** 2,
			heapUsedBytes: 148 * 1024 ** 2,
			externalBytes: 96 * 1024 ** 2,
			arrayBuffersBytes: 64 * 1024 ** 2,
			vmRssBytes: 412 * 1024 ** 2,
			vmHwmBytes: 440 * 1024 ** 2,
			pssBytes: 390 * 1024 ** 2,
			cgroupMemoryBytes: 1536 * 1024 ** 2,
			threads: 16,
		},
		processRssSeriesBytes: [400 * 1024 ** 2, 412 * 1024 ** 2],
		runtime: {
			engine: "node",
			runtimeVersion: "26.15.1",
			vmName: "V8",
			vmVersion: "14.6.202",
			allocatorName: null,
			sqliteVersion: "3.54.1",
			uptimeSec: 7320,
			cpuPercent: 4.8,
			cpuUserPercent: 3.6,
			cpuSysPercent: 1.2,
			eventLoopUtilizationPercent: 6.2,
			eventLoopLagP50Ms: 0.12,
			eventLoopLagP95Ms: 0.85,
			eventLoopLagP99Ms: 1.4,
			eventLoopLagMaxMs: 2.1,
			heapLimitBytes: 4 * 1024 ** 3,
			mallocedBytes: 8 * 1024 ** 2,
			peakMallocedBytes: 16 * 1024 ** 2,
			allocRateBytesPerSec: 3 * 1024 ** 2,
			nativeContexts: 2,
			detachedContexts: 0,
			heapOldUsedBytes: 118 * 1024 ** 2,
			heapNewUsedBytes: 14 * 1024 ** 2,
			heapCodeBytes: 16 * 1024 ** 2,
			jscObjectCount: null,
			jscProtectedObjectCount: null,
			mimallocCommittedBytes: null,
			mimallocAbandonedPages: null,
			availableMemoryBytes: 40 * 1024 ** 3,
			constrainedMemoryBytes: 8 * 1024 ** 3,
			gcCountDelta: 2,
			gcMajorCountDelta: 0,
			gcPauseMsDelta: 3.4,
			gcMaxPauseMs: 2.1,
			majorPageFaults: 0,
			majorPageFaultsDelta: 0,
			minorPageFaultsDelta: 120,
			voluntaryCtxSwitchesDelta: 80,
			involuntaryCtxSwitchesDelta: 2,
			openFds: 58,
			maxFds: 1024,
			activeResourcesTotal: 19,
			activeResourcesSummary: "8 sockets · 6 children · 5 timers",
		},
		workers: {
			running: 6,
			starting: 0,
			stopping: 0,
			failed: 0,
			rssBytes: 940 * 1024 ** 2,
			threads: 66,
			readBytes: 12 * 1024 ** 3,
			writeBytes: 1500 * 1024 ** 2,
			readChars: 14 * 1024 ** 3,
			writeChars: 4 * 1024 ** 3,
		},
		gpus: [
			{
				id: "renderD128",
				name: "ARM Mali GPU (Panthor)",
				driver: "panthor",
				busyPercent: 14,
				busySeries: [6, 10, 14],
				memoryUsedBytes: 192 * 1024 ** 2,
				memoryTotalBytes: null,
				memorySeries: [],
				clockCurMhz: 350,
				clockMaxMhz: 1000,
				engines: [{ name: "panthor", busyPercent: 14 }],
			},
		],
	};
}

async function startPage(
	includeSubscriptions = false,
	address = "/?modal=pi.chrome.me/powertoys",
	fakeSnapshot = sample(),
) {
	const ownerPerson = ids.person("owner");
	const page = await fixturePage(
		{
			as: { person: ownerPerson, name: "Alex", owner: true },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: includeSubscriptions
				? [
						[SystemMetersPreference, true],
						[RailPanelPreference, true],
					]
				: [[SystemMetersPreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
						host.serve(
							ControlPlugins,
							() => {
								throw new Error("Plugin management is outside this fixture");
							},
							{ admit: () => constant(deny("Plugin management is outside this fixture")) },
						);
						host.serve(PowertoysModelCatalog, () => ({ list: async () => ({ rows: [] }) }), {
							admit: () => constant(allow({})),
						});
						host.serve(
							PowertoysTerminalUpload,
							() => {
								throw new Error("Terminal upload is outside this fixture");
							},
							{ admit: () => constant(deny("Terminal upload is outside this fixture")) },
						);
						if (includeSubscriptions) {
							const admitFixtureScope = ({ agents }: { agents: "own" | "new" }) =>
								constant(agents === "new" ? allow({}) : deny("Outside the fixture scope"));
							host.serve(Subscriptions, () => ({ list: async () => ({ accounts: [ACCOUNT] }) }), {
								admit: admitFixtureScope,
							});
							host.serve(
								SessionModels,
								() => ({
									complete: constant(true),
									providers: constant([ACCOUNT.providerId]),
									listed: constant({
										rows: [{ provider: ACCOUNT.providerId, name: ACCOUNT.accountName, at: 0 }],
										moreAfter: false,
									}),
									definition: async () => {
										throw new Error("Unexpected definition");
									},
									list: async () => [],
									typed: async () => [],
								}),
								{ admit: admitFixtureScope },
							);
						}
						host.serve(
							PowertoysSystemMetrics,
							() => ({
								read: async () => fakeSnapshot,
							}),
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
				...(includeSubscriptions ? ["providers" as const] : []),
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [
				{ name: "rcarmo.powertoys", facet: powertoysWeb },
				...(includeSubscriptions ? [{ name: "rcarmo.subscriptions", facet: subscriptionsWeb }] : []),
			],
			address,
		},
		context,
	);
	page.render(<Root settingsAction={includeSubscriptions} />);
	return { activePage: page, fakeSnapshot };
}

const DOCK = "[data-rcarmo-rail-dock]";
const SUBSCRIPTIONS = '[data-rcarmo-rail-slot="subscriptions"]';
const METERS_SLOT = '[data-rcarmo-rail-slot="powertoys-meters"]';

function metersPreference() {
	const checkbox = document.querySelector<HTMLElement>(
		'[data-powertoys-system-meters-checkbox][role="checkbox"], [data-powertoys-system-meters-checkbox] [role="checkbox"]',
	);
	assert.ok(checkbox);
	return checkbox;
}

it("uses one read for both system meter rails and paints the same snapshot", async (t) => {
	const gate = Promise.withResolvers<SystemMetricsSnapshot>();
	let reads = 0;
	const page = await fixturePage(
		{
			serve: [
				{
					serve: (host) => {
						host.serve(
							PowertoysSystemMetrics,
							() => ({
								read: () => {
									reads++;
									return gate.promise;
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
		},
		context,
	);
	t.after(() => page.close(context));
	const { rail: sidebar } = addRail("data-coding-sidebar");
	const { rail: drawer } = addRail("data-coding-drawer-kept");
	t.after(() => {
		sidebar.remove();
		drawer.remove();
	});
	page.render(<SystemMetersDockController />);
	try {
		await waitFor(() => assert.equal(reads, 1));
		gate.resolve(sample());
		const cpu = (rail: HTMLElement) => rail.querySelector('[data-powertoys-meter-value="cpu"]')?.textContent;
		await waitFor(() => assert.deepEqual([cpu(sidebar), cpu(drawer)], ["24%", "24%"]));
		assert.equal(reads, 1);
	} finally {
		gate.resolve(sample());
	}
});

it("commits once per background sample and shares pending reads with manual refresh", async (t) => {
	let reads = 0;
	let renders = 0;
	const onRender = () => {
		renders++;
	};
	const snapshot = sample();
	let pending = Promise.withResolvers<SystemMetricsSnapshot>();
	const page = await fixturePage(
		{
			serve: [
				{
					serve: (host) => {
						host.serve(
							PowertoysSystemMetrics,
							() => ({
								read: async () => {
									reads++;
									return reads === 1 ? snapshot : pending.promise;
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
		},
		context,
	);
	const timers = t.mock.method(window, "setInterval");
	const { rail } = addRail("data-coding-sidebar");
	page.render(
		<Profiler id="meters" onRender={onRender}>
			<SystemMetersDockController />
		</Profiler>,
	);
	try {
		const cpu = () => rail.querySelector('[data-powertoys-meter-value="cpu"]')?.textContent;
		await waitFor(() => assert.equal(cpu(), "24%"));
		const refresh = rail.querySelector<HTMLButtonElement>("[data-powertoys-meters-refresh]");
		assert.ok(refresh);
		const tick = await waitFor(() => {
			const handler = timers.mock.calls.find((call) => call.arguments[1] === snapshot.sampleIntervalMs)
				?.arguments[0];
			assert.ok(typeof handler === "function");
			return handler;
		});
		assert.equal(reads, 1, "learning the interval does not trigger a second read");
		const before = renders;
		const resume = () => document.dispatchEvent(new Event("visibilitychange"));
		tick();
		await waitFor(() => assert.equal(reads, 2));
		assert.equal(renders, before, "no render for the start of a background read");
		resume();
		pending.resolve({ ...snapshot, cpuPercent: 33 });
		await waitFor(() => assert.equal(cpu(), "33%"));
		assert.equal(reads, 2, "no additional read on resuming while busy");
		assert.equal(renders, before + 1);

		pending = Promise.withResolvers<SystemMetricsSnapshot>();
		await page.user.click(refresh);
		await waitFor(() => assert.ok(refresh.disabled));
		tick();
		resume();
		pending.resolve({ ...snapshot, cpuPercent: 42 });
		await waitFor(() => assert.equal(cpu(), "42%"));
		assert.equal(reads, 3);
		assert.ok(!refresh.disabled);
		assert.deepEqual(page.errors, []);
	} finally {
		pending.resolve(snapshot);
	}
});

it("keeps collapsed readings fresh without repeating the System label", async (t) => {
	const initial = sample();
	let reads = 0;
	const page = await fixturePage(
		{
			serve: [
				{
					serve: (host) => {
						host.serve(
							PowertoysSystemMetrics,
							() => ({ read: async () => ({ ...initial, cpuPercent: ++reads === 1 ? 24 : 52 }) }),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
		},
		context,
	);
	t.after(() => page.close(context));
	const { rail } = addRail("data-coding-sidebar");
	t.after(() => {
		rail.remove();
		window.localStorage.removeItem("rcarmo.powertoys.meters.collapsed");
	});
	const timers = t.mock.method(window, "setInterval");
	page.render(<SystemMetersDockController />);
	await waitFor(() => assert.equal(rail.querySelector('[data-powertoys-meter-value="cpu"]')?.textContent, "24%"));
	const toggle = page.screen.getByRole("button", { name: "System" });
	await page.user.click(toggle);
	assert.equal(toggle.textContent, "CPU 24% · RAM 38% · 210G free");
	assert.equal(toggle.getAttribute("aria-expanded"), "false");
	const tick = timers.mock.calls.find((call) => call.arguments[1] === initial.sampleIntervalMs)?.arguments[0];
	assert.equal(typeof tick, "function");
	if (typeof tick === "function") tick();
	await waitFor(() => assert.equal(toggle.textContent, "CPU 52% · RAM 38% · 210G free"));
	assert.equal(document.activeElement === toggle, true);
	assert.ok(!rail.querySelector("[data-powertoys-meters-rows]"));
	assert.equal(reads, 2);
});

it("formats a collapsed summary without visiting sparkline history", async () => {
	const page = await componentPage({ builtIns: [] });
	let historyReads = 0;
	page.render(
		<SystemMetersRailSection
			collapsed
			loading={false}
			onRefresh={() => {}}
			onToggleCollapsed={() => {}}
			snapshot={{
				...sample(),
				get cpuSeries() {
					historyReads++;
					return [24];
				},
			}}
		/>,
	);
	await waitFor(() =>
		assert.equal(
			document.querySelector("[data-powertoys-meters-summary]")?.textContent,
			"CPU 24% · RAM 38% · 210G free",
		),
	);
	assert.equal(historyReads, 0);
	assert.deepEqual(page.errors, []);
});

it("opens named System meter details from the keyboard and returns focus on Escape", async () => {
	const { activePage, fakeSnapshot } = await startPage(false, "/");

	await waitFor(() => {
		const slot = document.querySelector<HTMLElement>(METERS_SLOT);
		const foot = document.querySelector("[data-coding-rail-foot]");
		assert.ok(slot && foot);
		assert.equal(document.querySelectorAll(DOCK).length, 1);
		assert.ok(slot.parentElement?.nextElementSibling === foot);
		assert.equal(slot.style.order, "20");
		assert.ok(document.querySelector(SUBSCRIPTIONS) === null);
		assert.equal(document.querySelector('[data-powertoys-meter-value="cpu"]')?.textContent, "24%");
		assert.equal(document.querySelector('[data-powertoys-meter-value="ram"]')?.textContent, "38%");
		assert.equal(document.querySelector('[data-powertoys-meter-value="storage"]')?.textContent, "210G");
		assert.equal(document.querySelector('[data-powertoys-meter-value="io"]')?.textContent, "24M/s");
		assert.equal(document.querySelector('[data-powertoys-meter-value="rss"]')?.textContent, "412M");
		assert.equal(document.querySelector('[data-powertoys-meter-value="gpu-renderD128"]')?.textContent, "14%");
	});

	// Inspect the live readings with the keyboard.
	const trigger = activePage.screen.getByRole("button", { name: "Inspect host, process, and GPU metrics" });
	trigger.focus();
	await activePage.user.keyboard("{Enter}");
	await waitFor(() => {
		const pop = activePage.screen.queryByRole("dialog", { name: "System metrics" });
		assert.ok(pop !== null, "opens System diagnostic Popover");
		const text = pop.textContent ?? "";
		assert.match(text, /helios-host/);
		assert.match(text, /CPU wait \(PSI\)/);
		assert.match(text, /6\.4% partial/);
		assert.match(text, /Disk throughput/);
		assert.match(text, /R 6\.0M\/s · W 18M\/s/);
		assert.match(text, /Disk IOPS/);
		assert.match(text, /R 95 · W 215 · 8\.5% busy/);
		assert.match(text, /I\/O stall \(PSI\)/);
		assert.match(text, /0\.4% burst/);
		assert.match(text, /Node 26\.15\.1 · up 2h 2m/);
		assert.match(text, /6 running · 940M RSS/);
		assert.match(text, /ELU 6\.2% · p95 0\.8ms · p99 1\.4ms/);
		assert.match(text, /V8 spaces/);
		assert.match(text, /96M \(64M ArrayBuffers\)/);
		assert.match(text, /3\.0M\/s alloc · 2 GC/);
		assert.match(text, /8 sockets · 6 children · 5 timers/);
		assert.match(text, /ARM Mali GPU \(Panthor\)/);
	});

	await activePage.user.keyboard("{Escape}");
	await waitFor(() => {
		assert.ok(document.querySelector("[data-powertoys-meters-popover]") === null);
		assert.ok(document.activeElement === trigger, "Escape returns focus to the meters trigger");
	});

	// Also verify Bun/JSC + mimalloc rendering branch statically.
	const bunHtml = renderToStaticMarkup(
		<SystemMetersPopoverContent
			snapshot={{
				...fakeSnapshot,
				runtime: {
					...fakeSnapshot.runtime!,
					engine: "bun",
					runtimeVersion: "1.5.0",
					vmName: "JavaScriptCore",
					allocatorName: "mimalloc 3.6",
					eventLoopUtilizationPercent: null,
					heapOldUsedBytes: null,
					heapNewUsedBytes: null,
					heapCodeBytes: null,
					jscObjectCount: 48_250,
					mimallocCommittedBytes: 64 * 1024 ** 2,
					gcCountDelta: null,
				},
			}}
		/>,
	);
	assert.match(bunHtml, /Bun 1\.5\.0/);
	assert.match(bunHtml, /JSC · mimalloc 3\.6/);
	assert.match(bunHtml, /48,250 objs · 64M committed/);

	assert.deepEqual(activePage.errors, []);
});

function gridSample(): SystemMetricsSnapshot {
	const snapshot = sample();
	return {
		...snapshot,
		network: {
			interface: "eth0",
			available: true,
			rxBytesPerSec: 8.99 * 1024 ** 2,
			txBytesPerSec: 1024 ** 2,
			// The formatter rounds this up to the seven-character 10.0M/s.
			totalBytesPerSec: 9.99 * 1024 ** 2,
			rxBytesPerSecSeries: [1024 ** 2, 8.99 * 1024 ** 2],
			txBytesPerSecSeries: [1024 ** 2, 1024 ** 2],
		},
		gpus: Array.from({ length: 11 }, (_, i) => ({
			...snapshot.gpus[0]!,
			id: `device${i}`,
			busyPercent: null,
			clockCurMhz: 1200,
		})),
	};
}

function meterGrid(host: string, chrome: number) {
	const rail = document.querySelector<HTMLElement>(host);
	const pane = rail?.querySelector<HTMLElement>("[data-powertoys-meters]");
	const trigger = pane?.querySelector<HTMLButtonElement>("[data-powertoys-meters-rows]");
	assert.ok(rail && pane && trigger);
	const rows = [...trigger.querySelectorAll<HTMLElement>("[data-powertoys-meter-row]")];
	assert.deepEqual(
		rows.map((row) => row.dataset.powertoysMeterRow),
		["cpu", "ram", "storage", "io", "net", "rss", ...Array.from({ length: 11 }, (_, i) => `gpu-device${i}`)],
	);
	assert.equal(rows[2]?.firstElementChild?.textContent, "Free");
	assert.equal(rows[4]?.lastElementChild?.textContent, "10.0M/s");
	assert.equal(rows.at(-1)?.firstElementChild?.textContent, "GPU10");
	assert.equal(rows.at(-1)?.lastElementChild?.textContent, "1200MHz");
	const trace = rows[0]?.querySelector("path[vector-effect='non-scaling-stroke']");
	assert.ok(trace);

	const check = (width: number, columns: number, layout: "inline" | "compact" | "stacked" = "inline") => {
		// Include the sidebar's keyline, and bypass the host's minimum to exercise the plugin's own threshold.
		const railStyle = getComputedStyle(rail);
		const borders = parseFloat(railStyle.borderInlineStartWidth) + parseFloat(railStyle.borderInlineEndWidth);
		rail.style.minInlineSize = "0";
		rail.style.inlineSize = `${width + borders}px`;
		assert.equal(pane.getBoundingClientRect().width, width);
		const bounds = rows.map((row) => row.getBoundingClientRect());
		assert.equal(new Set(bounds.map(({ left }) => left)).size, columns, `columns at ${width}px`);
		const style = getComputedStyle(trigger);
		const trackArea =
			parseFloat(style.width) - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd);
		assert.equal(width - trackArea, chrome);
		const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
		for (const [index, row] of rows.entries()) {
			const tile = bounds[index]!;
			assert.equal(tile.left, bounds[index % columns]!.left, "row-major placement");
			assert.equal(tile.top, bounds[index - (index % columns)]!.top, "odd count keeps the last track aligned");
			if (index >= columns) assert.ok(tile.top >= bounds[index - columns]!.bottom);
			const [label, svg, value] = [...row.children];
			assert.ok(label && svg && value && svg.tagName === "svg");
			const spark = svg.getBoundingClientRect();
			assert.equal(spark.height, layout === "compact" ? 10 : 11);
			const textRect = (element: Element) => {
				const range = document.createRange();
				range.selectNodeContents(element);
				assert.equal(range.getClientRects().length, 1, `whole ${element.textContent} at ${width}px`);
				return range.getBoundingClientRect();
			};
			const left = textRect(label);
			const right = textRect(value);
			for (const rect of [left, right]) {
				assert.ok(rect.left >= tile.left && rect.right <= tile.right + 0.5, `text fits ${row.textContent}`);
			}
			assert.equal(getComputedStyle(value).fontVariantNumeric, "tabular-nums");
			if (layout !== "stacked")
				assert.ok(left.right <= right.left, `label and value do not collide in ${row.textContent}`);
			if (layout === "inline") {
				assert.equal(tile.height, rootSize * 0.8125, "keeps 13px row height at default size");
				assert.ok(spark.width >= (width === 140 ? 22 : 24), `room for chart in ${row.textContent} at ${width}px`);
				assert.ok(left.right <= spark.left && spark.right <= right.left, `chart is beside ${row.textContent}`);
			} else {
				assert.ok(Math.abs(spark.width - tile.width) < 0.5 && spark.width >= 82);
				const captionBottom = Math.max(label.getBoundingClientRect().bottom, value.getBoundingClientRect().bottom);
				const captionGap = spark.top - captionBottom;
				assert.ok(captionGap >= 0 && captionGap <= 1, `chart is grouped with its caption in ${row.textContent}`);
				if (layout === "compact") {
					const next = rows[index + columns]?.firstElementChild?.getBoundingClientRect();
					if (next) assert.ok(next.top - spark.bottom > captionGap, "more space between tiles than within tiles");
				} else {
					assert.ok(label.getBoundingClientRect().bottom <= value.getBoundingClientRect().top);
				}
			}
		}
		assert.equal(trigger.scrollWidth, trigger.clientWidth, `no trigger overflow at ${width}px`);
		return trigger.getBoundingClientRect().height;
	};

	return { trigger, trace, check };
}

it("fits System meter histories to the desktop and drawer widths without moving focus or closing details", async () => {
	const desktop = { width: 1280, height: 800, phone: false };
	const phone = { width: 390, height: 844, phone: true };
	const { activePage: page } = await startPage(false, "/", gridSample());
	const ready = (host: string) =>
		waitFor(() => assert.ok(document.querySelector(`${host} [data-powertoys-meter-row="gpu-device10"]`)));
	const sidebar = "[data-coding-sidebar]";
	const drawer = "[data-coding-drawer]";
	await page.behavior.setViewport(desktop, "light");
	await ready(sidebar);
	await document.fonts.ready;
	const rail = meterGrid(sidebar, 38);
	const lightStroke = getComputedStyle(rail.trace).stroke;
	const path = rail.trace.getAttribute("d");
	rail.trigger.focus();
	const compactHeight = rail.check(210, 2, "compact");
	assert.ok(compactHeight < rail.check(209, 1));
	rail.check(140, 1);
	rail.check(281, 2, "compact");
	rail.check(282, 2);
	rail.check(408, 3);
	rail.check(534, 4);
	rail.check(210, 2, "compact");
	assert.ok(document.activeElement === rail.trigger);
	assert.equal(getComputedStyle(rail.trigger).outlineStyle, "solid");
	await page.user.keyboard("{Enter}");
	const details = await page.screen.findByRole("dialog", { name: "System metrics" });
	const focused = document.activeElement;
	assert.match(details.textContent ?? "", /Network \(eth0\)/);

	await page.behavior.setViewport(desktop, "dark");
	await waitFor(() => assert.notEqual(getComputedStyle(rail.trace).stroke, lightStroke));
	rail.check(209, 1);
	rail.check(210, 2, "compact");
	rail.check(281, 2, "compact");
	rail.check(282, 2);
	rail.check(407, 2);
	rail.check(408, 3);
	rail.check(534, 4);
	assert.equal(rail.trace.getAttribute("d"), path);
	assert.ok(page.screen.getByRole("dialog", { name: "System metrics" }) === details);
	assert.ok(document.activeElement === focused);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(document.activeElement === rail.trigger));

	const root = document.documentElement;
	const fontSize = root.style.fontSize;
	try {
		for (const [size, chrome, firstPair, firstInline, threeColumns] of [
			[20, 47.5, 262.5, 350.5, 506],
			[24, 57, 315, 419, 604],
		] as const) {
			root.style.fontSize = `${size}px`;
			await document.fonts.ready;
			const scaled = meterGrid(sidebar, chrome);
			const singleHeight = scaled.check(firstPair - 0.5, 1);
			assert.ok(scaled.check(firstPair, 2, "compact") < singleHeight);
			scaled.check(firstInline - 0.5, 2, "compact");
			scaled.check(firstInline, 2);
			scaled.check(threeColumns, 3);
			scaled.check(140, 1, "stacked");
			assert.ok(document.activeElement === rail.trigger);
		}
	} finally {
		root.style.fontSize = fontSize;
	}

	await page.behavior.setViewport(phone, "dark");
	await page.user.click(
		await waitFor(() => {
			const open = document.querySelector<HTMLElement>("[data-coding-rail-open]");
			assert.ok(open);
			return open;
		}),
	);
	await ready(drawer);
	const phoneRail = meterGrid(drawer, 32);
	phoneRail.check(209, 1);
	phoneRail.check(210, 2, "compact");
	phoneRail.check(275, 2, "compact");
	phoneRail.check(276, 2);
	phoneRail.trigger.focus();
	await page.behavior.setViewport(phone, "light");
	await waitFor(() => assert.equal(getComputedStyle(phoneRail.trace).stroke, lightStroke));
	phoneRail.check(210, 2, "compact");
	phoneRail.check(276, 2);
	assert.ok(document.activeElement === phoneRail.trigger);
	assert.deepEqual(page.errors, []);
});

it("removes the last dock when System meters are disabled", async () => {
	const { activePage } = await startPage();
	await waitFor(() => assert.ok(document.querySelector(METERS_SLOT)));
	await activePage.user.click(await waitFor(metersPreference));
	await waitFor(() => {
		assert.ok(document.querySelector(METERS_SLOT) === null);
		assert.ok(document.querySelector(DOCK) === null, "the last owner removes the empty dock");
	});
	assert.deepEqual(activePage.errors, []);
});

it("shares a dock with Subscriptions and leaves its panel and permanent gauge mounted when meters are disabled", async () => {
	const { activePage } = await startPage(true, "/");
	const { dock, sub, meters, gauge } = await waitFor(() => {
		const dock = document.querySelector<HTMLElement>(DOCK);
		const sub = dock?.querySelector<HTMLElement>(SUBSCRIPTIONS);
		const meters = dock?.querySelector<HTMLElement>(METERS_SLOT);
		const gauge = document.querySelector("[data-subscriptions-foot-gauge]");
		assert.ok(dock && sub && meters && gauge);
		assert.ok(sub.querySelector("[data-subscriptions-rail]"));
		assert.ok(meters.querySelector("[data-powertoys-meters]"));
		assert.equal(document.querySelectorAll(DOCK).length, 1);
		assert.deepEqual(
			[...dock.children].map((slot) => slot.getAttribute("data-rcarmo-rail-slot")),
			["subscriptions", "powertoys-meters"],
		);
		return { dock, sub, meters, gauge };
	});

	const collapse = document.querySelector<HTMLElement>("[data-coding-rail-collapse]");
	assert.ok(collapse);
	await activePage.user.click(collapse);
	await waitFor(() => {
		assert.ok(meters.parentElement === dock);
		assert.ok(meters.querySelector("[data-powertoys-meters]") === null);
		assert.ok(sub.querySelector("[data-subscriptions-rail]") === null);
		assert.ok(document.querySelector("[data-subscriptions-foot-gauge]") === gauge);
		assert.ok(document.activeElement === collapse);
	});
	await activePage.user.click(collapse);
	await waitFor(() => assert.ok(meters.querySelector("[data-powertoys-meters]")));

	await activePage.user.click(activePage.screen.getByRole("button", { name: "Open PowerToys preferences" }));
	await activePage.user.click(await waitFor(metersPreference));
	await waitFor(() => {
		assert.ok(!meters.isConnected);
		assert.ok(dock.isConnected && sub.parentElement === dock);
		assert.ok(document.querySelector("[data-subscriptions-foot-gauge]") === gauge);
	});
	await activePage.user.click(metersPreference());
	await waitFor(() => {
		const remounted = dock.querySelector(METERS_SLOT);
		assert.ok(remounted && remounted !== meters);
		assert.ok(sub.nextElementSibling === remounted);
		assert.ok(document.querySelector("[data-subscriptions-foot-gauge]") === gauge);
	});
	assert.deepEqual(activePage.errors, []);
});

const useIndependentSlots: typeof useRailSlots = independentSlots;

const SUB_NAME = "subscriptions";
const METERS_NAME = "powertoys-meters";
type SlotName = typeof SUB_NAME | typeof METERS_NAME;

function SlotProbe({ name, independent = name === METERS_NAME }: { name: SlotName; independent?: boolean }) {
	const useSlots = independent ? useIndependentSlots : useRailSlots;
	return useSlots(name, name === SUB_NAME ? 10 : 20).map(({ slot, collapsed, id }) =>
		createPortal(<button type="button">{collapsed ? "Compact" : name}</button>, slot, String(id)),
	);
}

function addRail(marker: string) {
	const rail = document.createElement("div");
	rail.setAttribute(marker, "");
	const host = rail.appendChild(document.createElement("div"));
	const foot = host.appendChild(document.createElement("footer"));
	foot.setAttribute("data-coding-rail-foot", "");
	document.body.append(rail);
	return { rail, host, foot };
}

function expectDock(host: HTMLElement, names: readonly SlotName[]) {
	const docks = host.querySelectorAll<HTMLElement>(`:scope > ${DOCK}`);
	assert.equal(docks.length, names.length > 0 ? 1 : 0);
	const dock = docks[0];
	if (dock) {
		assert.ok(dock.nextElementSibling?.hasAttribute("data-coding-rail-foot"));
		assert.deepEqual(
			[...dock.children].map((slot) => slot.getAttribute("data-rcarmo-rail-slot")),
			names,
		);
	}
	return dock;
}

for (const [first, second] of [
	[SUB_NAME, METERS_NAME],
	[METERS_NAME, SUB_NAME],
] as const) {
	it(`mounts and releases ${first} before ${second} across separate bundles and rails`, async () => {
		const activePage = await componentPage({ builtIns: [] });
		const sidebar = addRail("data-coding-sidebar");
		const drawer = addRail("data-coding-drawer-kept");
		const draw = (...names: SlotName[]) =>
			activePage.render(names.map((name) => <SlotProbe key={name} name={name} />));

		draw(first);
		const initial = await waitFor(() => {
			const dock = expectDock(sidebar.host, [first]);
			const button = dock?.querySelector("button");
			assert.ok(button);
			return { dock, button };
		});
		initial.button.focus();
		draw(first, second);
		await waitFor(() => {
			assert.ok(expectDock(sidebar.host, [SUB_NAME, METERS_NAME]) === initial.dock);
			expectDock(drawer.host, [SUB_NAME, METERS_NAME]);
			assert.ok(document.activeElement === initial.button);
		});

		// Move the footer to a different position in the same host, then lose it completely.
		const replacement = sidebar.foot.cloneNode() as HTMLElement;
		sidebar.foot.remove();
		sidebar.host.append(document.createElement("div"), replacement);
		await waitFor(() => {
			assert.ok(initial.dock.nextElementSibling === replacement);
			assert.ok(initial.dock.contains(initial.button));
			assert.ok(document.activeElement === initial.button, "reanchoring preserves focus within the dock");
		});
		sidebar.rail.setAttribute("data-collapsed", "");
		await waitFor(() => {
			assert.equal(initial.button.textContent, "Compact");
			assert.equal(drawer.host.querySelector(`${SUBSCRIPTIONS} button`)?.textContent, SUB_NAME);
		});
		replacement.remove();
		await waitFor(() => {
			expectDock(sidebar.host, []);
			expectDock(drawer.host, [SUB_NAME, METERS_NAME]);
		});
		sidebar.host.append(replacement);
		await waitFor(() => expectDock(sidebar.host, [SUB_NAME, METERS_NAME]));

		const surviving = drawer.host.querySelector(`[data-rcarmo-rail-slot="${second}"]`);
		const survivingButton = surviving?.querySelector("button");
		assert.ok(surviving && survivingButton);
		survivingButton.focus();
		draw(second);
		await waitFor(() => {
			expectDock(sidebar.host, [second]);
			assert.ok(expectDock(drawer.host, [second]) === surviving.parentElement);
			assert.ok(drawer.host.contains(survivingButton));
			assert.ok(document.activeElement === survivingButton);
		});
		drawer.rail.remove();
		await waitFor(() => expectDock(drawer.host, []));
		draw();
		await waitFor(() => expectDock(sidebar.host, []));
		assert.deepEqual(activePage.errors, []);
	});
}

it("does not borrow a live name or let a stale observer recreate its slot after cleanup", async () => {
	const activePage = await componentPage({ builtIns: [] });
	const { host } = addRail("data-coding-sidebar");
	const observers: { deliver: () => void; disconnected: boolean }[] = [];
	const Original = window.MutationObserver;
	window.MutationObserver = class extends Original {
		constructor(callback: MutationCallback) {
			super(callback);
			const entry = { deliver: () => callback([], this), disconnected: false };
			const observe = this.observe.bind(this);
			this.observe = (target, options) => {
				if (options?.attributeFilter?.includes("data-coding-rail-foot")) observers.push(entry);
				observe(target, options);
			};
			const disconnect = this.disconnect.bind(this);
			this.disconnect = () => {
				entry.disconnected = true;
				disconnect();
			};
		}
	};
	try {
		function draw(original: boolean, replacement: boolean) {
			activePage.render(
				<>
					{original ? <SlotProbe name={SUB_NAME} /> : null}
					{replacement ? <SlotProbe independent name={SUB_NAME} /> : null}
				</>,
			);
		}
		assert.ok(useRailSlots !== useIndependentSlots);
		draw(true, true);
		const slot = await waitFor(() => {
			const slot = expectDock(host, [SUB_NAME])?.querySelector(SUBSCRIPTIONS);
			assert.ok(slot);
			assert.equal(slot.querySelectorAll("button").length, 1, "only the live owner renders into the slot");
			return slot;
		});
		assert.equal(observers.filter((entry) => !entry.disconnected).length, 2);
		draw(false, true);
		const next = await waitFor(() => {
			const next = expectDock(host, [SUB_NAME])?.querySelector(SUBSCRIPTIONS);
			assert.ok(next && next !== slot && !slot.isConnected);
			assert.equal(next.querySelectorAll("button").length, 1);
			return next;
		});
		assert.equal(observers.filter((entry) => !entry.disconnected).length, 1);
		for (const entry of observers) if (entry.disconnected) entry.deliver();
		assert.ok(host.querySelector(SUBSCRIPTIONS) === next);
		draw(false, false);
		await waitFor(() => expectDock(host, []));
		assert.ok(observers.every((entry) => entry.disconnected));
		for (const entry of observers) entry.deliver();
		expectDock(host, []);
		assert.deepEqual(activePage.errors, []);
	} finally {
		window.MutationObserver = Original;
	}
});
