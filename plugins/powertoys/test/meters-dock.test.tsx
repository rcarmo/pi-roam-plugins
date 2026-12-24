import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor } from "@testing-library/dom";
import { renderToStaticMarkup } from "react-dom/server";
import { PowertoysSystemMetrics, SystemMetersPreference, type SystemMetricsSnapshot } from "../contract.ts";
import { SystemMetersPopoverContent } from "../meters-dock.tsx";
import powertoysWeb from "../web.tsx";

const pi = ids.workspace("pi");

function SidebarRailHarness() {
	const Page = useRegistry(PageRoot);
	return (
		<>
			<aside data-coding-sidebar="">
				<div data-rcarmo-rail-dock="">
					<div data-rcarmo-rail-slot="subscriptions" style={{ order: 10 }}>
						Subscriptions stub
					</div>
				</div>
				<footer data-coding-rail-foot="">Inbox</footer>
			</aside>
			{Page === undefined ? null : <Page />}
		</>
	);
}

let page: PageStandIns | undefined;

beforeEach(() => {
	page = undefined;
	window.localStorage.clear();
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("docks System resource meters directly below Subscriptions (order 20), renders live I/O + Node/Bun runtime & worker fleet details in Popover, and obeys SystemMetersPreference", async () => {
	const fakeSnapshot: SystemMetricsSnapshot = {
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

	const ownerPerson = ids.person("owner");
	page = await pageStandIns(
		{
			as: { person: ownerPerson, name: "Alex", owner: true },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: [[SystemMetersPreference, true]],
			serve: [
				{
					serve: (host) => {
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
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [{ name: "rcarmo.powertoys", facet: powertoysWeb }],
			address: "/?modal=pi.chrome.me/powertoys",
		},
		context,
	);
	page.render(<SidebarRailHarness />);

	// 1. Verify slot mounts inside `[data-rcarmo-rail-dock]` with order `20` and live `I/O` throughput value.
	await waitFor(() => {
		const subSlot = document.querySelector<HTMLElement>('[data-rcarmo-rail-slot="subscriptions"]');
		const metersSlot = document.querySelector<HTMLElement>('[data-rcarmo-rail-slot="powertoys-meters"]');
		assert.ok(subSlot !== null && metersSlot !== null);
		assert.ok(subSlot.parentElement === metersSlot.parentElement);
		assert.equal(Number(metersSlot.style.order), 20);
		assert.ok(Number(metersSlot.style.order) > Number(subSlot.style.order));
		assert.equal(document.querySelector('[data-powertoys-meter-value="cpu"]')?.textContent, "24%");
		assert.equal(document.querySelector('[data-powertoys-meter-value="ram"]')?.textContent, "38%");
		assert.equal(document.querySelector('[data-powertoys-meter-value="storage"]')?.textContent, "210G");
		assert.equal(document.querySelector('[data-powertoys-meter-value="io"]')?.textContent, "24M/s");
		assert.equal(document.querySelector('[data-powertoys-meter-value="rss"]')?.textContent, "412M");
		assert.equal(document.querySelector('[data-powertoys-meter-value="gpu-renderD128"]')?.textContent, "14%");
	});

	// 2. Click rows trigger to open Elanor diagnostic Popover and verify I/O + Node runtime + worker fleet stats.
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-powertoys-meters-rows]")!);
	await waitFor(() => {
		const pop = document.querySelector("[data-powertoys-meters-popover]");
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

	// 3. Toggle preference off in `Your preferences -> PowerToys` and verify sidebar meters unmount cleanly.
	const checkbox = document.querySelector<HTMLElement>(
		'[data-powertoys-system-meters-checkbox][role="checkbox"], [data-powertoys-system-meters-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(checkbox);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-powertoys-meters]") === null);
	});

	assert.deepEqual(page.errors, []);
});
