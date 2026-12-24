import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor } from "@testing-library/dom";
import { PowertoysSystemMetrics, SystemMetersPreference, type SystemMetricsSnapshot } from "../contract.ts";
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

it("docks System resource meters directly below Subscriptions (order 20), opens diagnostic Popover, and obeys SystemMetersPreference", async () => {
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
		ioPressureSomePercent: 0.8,
		ioPressureFullPercent: 0.1,
		ioPressureSomeSeries: [0.2, 0.8],
		ioPressureFullSeries: [0.0, 0.1],
		processMemory: {
			rssBytes: 412 * 1024 ** 2,
			heapTotalBytes: 196 * 1024 ** 2,
			heapUsedBytes: 148 * 1024 ** 2,
			externalBytes: 10 * 1024 ** 2,
			arrayBuffersBytes: 4 * 1024 ** 2,
			vmRssBytes: 412 * 1024 ** 2,
			vmHwmBytes: 440 * 1024 ** 2,
			pssBytes: 390 * 1024 ** 2,
			cgroupMemoryBytes: null,
			threads: 16,
		},
		processRssSeriesBytes: [400 * 1024 ** 2, 412 * 1024 ** 2],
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

	// 1. Verify slot mounts inside `[data-rcarmo-rail-dock]` with order `20` (below Subscriptions order `10`).
	await waitFor(() => {
		const subSlot = document.querySelector<HTMLElement>('[data-rcarmo-rail-slot="subscriptions"]');
		const metersSlot = document.querySelector<HTMLElement>('[data-rcarmo-rail-slot="powertoys-meters"]');
		assert.ok(subSlot !== null && metersSlot !== null);
		assert.equal(subSlot.parentElement, metersSlot.parentElement);
		assert.equal(Number(metersSlot.style.order), 20);
		assert.ok(Number(metersSlot.style.order) > Number(subSlot.style.order));
		assert.equal(document.querySelector('[data-powertoys-meter-value="cpu"]')?.textContent, "24%");
		assert.equal(document.querySelector('[data-powertoys-meter-value="ram"]')?.textContent, "38%");
		assert.equal(document.querySelector('[data-powertoys-meter-value="storage"]')?.textContent, "210G");
		assert.equal(document.querySelector('[data-powertoys-meter-value="rss"]')?.textContent, "412M");
		assert.equal(document.querySelector('[data-powertoys-meter-value="gpu-renderD128"]')?.textContent, "14%");
	});

	// 2. Click rows trigger to open Elanor diagnostic Popover.
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-powertoys-meters-rows]")!);
	await waitFor(() => {
		const pop = document.querySelector("[data-powertoys-meters-popover]");
		assert.ok(pop !== null, "opens System diagnostic Popover");
		assert.match(pop.textContent ?? "", /helios-host/);
		assert.match(pop.textContent ?? "", /ARM Mali GPU \(Panthor\)/);
	});

	// 3. Toggle preference off in `Your preferences -> PowerToys` and verify sidebar meters unmount cleanly.
	const checkbox = document.querySelector<HTMLElement>(
		'[data-powertoys-system-meters-checkbox][role="checkbox"], [data-powertoys-system-meters-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(checkbox);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-powertoys-meters]"), null);
	});

	assert.deepEqual(page.errors, []);
});
