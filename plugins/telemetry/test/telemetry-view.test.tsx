import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor } from "@testing-library/dom";
import {
	DEFAULT_CARBON_PORT,
	DEFAULT_INTERVAL_MINUTES,
	DEFAULT_METRIC_PREFIX,
	DEFAULT_QUERY_PORT,
	emptyWeeklyReport,
	TelemetryAdmin,
	type TelemetryConfig,
	type TelemetryStatus,
	telemetryMetricPrefix,
} from "../contract.ts";
import telemetryWeb from "../web.tsx";

const pi = ids.workspace("pi");

function Root() {
	const Page = useRegistry(PageRoot);
	return Page === undefined ? null : <Page />;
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

it("renders Telemetry remote shipping preferences with 30-day retention note, metric preview, and actions", async () => {
	const savedConfigs: TelemetryConfig[] = [];
	let testCalls = 0;
	let flushCalls = 0;

	let currentStatus: TelemetryStatus = {
		config: {
			enabled: false,
			host: "metrics.local",
			port: DEFAULT_CARBON_PORT,
			queryPort: DEFAULT_QUERY_PORT,
			prefix: DEFAULT_METRIC_PREFIX,
			instance: "msr1",
			intervalMinutes: DEFAULT_INTERVAL_MINUTES,
		},
		metricPrefix: "piroam.msr1.usage",
		pendingSeries: 2,
		queuedBatches: 1,
		queuedBytes: 512,
		lastSuccess: null,
		lastError: null,
		droppedBatches: 0,
	};

	page = await pageStandIns(
		{
			as: { person: ids.person("owner"), name: "Owner", owner: true },
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			serve: [
				{
					serve: (host) => {
						host.serve(
							TelemetryAdmin,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(currentStatus);
								return {
									status: self.derive([cell], ([s]) => s),
									configure: async (next) => {
										savedConfigs.push(next);
										currentStatus = {
											...currentStatus,
											config: next,
											metricPrefix: telemetryMetricPrefix(next),
										};
										cell.set(currentStatus);
										return currentStatus;
									},
									test: async () => {
										testCalls += 1;
										return { ok: true, queryBackend: "victoriametrics" as const };
									},
									flushNow: async () => {
										flushCalls += 1;
										return { flushedBatches: 1, status: currentStatus };
									},
									discard: async () => {
										currentStatus = { ...currentStatus, pendingSeries: 0, queuedBatches: 0, queuedBytes: 0 };
										cell.set(currentStatus);
										return currentStatus;
									},
									queryWeekly: async ({ scope, windowDays }) =>
										emptyWeeklyReport({ scope, windowDays: windowDays ?? 7 }),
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
			facets: [{ name: "rcarmo.telemetry", facet: telemetryWeb }],
			address: "/?modal=pi.chrome.me/telemetry",
		},
		context,
	);
	page.render(<Root />);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-telemetry-settings='ready']") !== null);
	});

	assert.equal(
		document.querySelector<HTMLInputElement>('input[name="queryPort"]')?.value,
		"8086",
		"defaults queryPort to 8086",
	);
	assert.equal(
		document.querySelector("[data-telemetry-preview]")?.textContent,
		"piroam.msr1.usage.<provider>.<model>",
	);
	assert.match(document.body.textContent ?? "", /30 days/, "advertises 30-day local spool retention");

	const enableCheck = document.querySelector<HTMLElement>(
		'[data-telemetry-enable-checkbox][role="checkbox"], [data-telemetry-enable-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(enableCheck);

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-telemetry-test] button")!);
	await waitFor(() => assert.equal(testCalls, 1));

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-telemetry-save] button")!);
	await waitFor(() => assert.equal(savedConfigs.length, 1));
	assert.equal(savedConfigs[0]?.enabled, true);

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-telemetry-flush] button")!);
	await waitFor(() => assert.equal(flushCalls, 1));

	assert.deepEqual(page.errors, []);
});

it("shows a read-only owner notice when opened by a non-owner", async () => {
	page = await pageStandIns(
		{
			as: { person: ids.person("viewer"), name: "Viewer", owner: false },
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			serve: [
				{
					serve: (host) => {
						host.serve(
							TelemetryAdmin,
							() => {
								throw new Error("should not be reached");
							},
							{ admit: () => constant(deny("owner only")) },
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
			facets: [{ name: "rcarmo.telemetry", facet: telemetryWeb }],
			address: "/?modal=pi.chrome.me/telemetry",
		},
		context,
	);
	page.render(<Root />);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-telemetry-settings='readonly']") !== null);
	});
	assert.deepEqual(page.errors, []);
});
