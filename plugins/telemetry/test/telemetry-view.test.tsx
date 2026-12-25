import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, type StandIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor, within } from "@testing-library/dom";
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
const INITIAL_STATUS: TelemetryStatus = {
	config: {
		enabled: false,
		host: "metrics.example.invalid",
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
	lastError: "Fixture delivery was refused.",
	droppedBatches: 0,
};

const PI_KEYS: StandIn = {
	serve: (host) => {
		host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out")),
		});
	},
};

function Root() {
	const Page = useRegistry(PageRoot);
	return Page === undefined ? null : <Page />;
}

let page: PageStandIns | undefined;

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

async function openSettings(
	service: StandIn,
	{ owner = true, holdError }: { owner?: boolean; holdError?: string } = {},
) {
	page = await pageStandIns(
		{
			as: { person: ids.person(owner ? "owner" : "viewer"), name: owner ? "Owner" : "Viewer", owner },
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			serve: [PI_KEYS, service],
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
	if (holdError !== undefined) page.behavior.failHolds(TelemetryAdmin, holdError);
	page.render(<Root />);
	return page;
}

function telemetryFixture({ beforeRead }: { beforeRead?: Promise<void> } = {}) {
	const status = standInValue(INITIAL_STATUS);
	const calls = { configure: [] as TelemetryConfig[], test: [] as TelemetryConfig[], flush: 0, discard: 0 };
	const service: StandIn = {
		serve: (host) => {
			host.serve(
				TelemetryAdmin,
				(_params, _principal, _admitted, self) => {
					const watchedStatus = status.watch(self);
					const readGate =
						beforeRead === undefined
							? undefined
							: self.follow(async () => {
									await beforeRead;
									return { value: true, detach() {} };
								});
					return {
						status: readGate ? self.derive([readGate, watchedStatus], ([, current]) => current) : watchedStatus,
						configure: async (next) => {
							calls.configure.push(next);
							status.set({ ...status.value, config: next, metricPrefix: telemetryMetricPrefix(next) });
							return status.value;
						},
						test: async (next) => {
							calls.test.push(next);
							return { ok: true, queryBackend: "victoriametrics" as const };
						},
						flushNow: async () => {
							calls.flush += 1;
							return { flushedBatches: 1, status: status.value };
						},
						discard: async () => {
							calls.discard += 1;
							status.set({ ...status.value, pendingSeries: 0, queuedBatches: 0, queuedBytes: 0 });
							return status.value;
						},
						queryWeekly: async ({ scope, windowDays }) =>
							emptyWeeklyReport({ scope, windowDays: windowDays ?? 7 }),
					};
				},
				{ admit: () => constant(allow({})) },
			);
		},
	};
	return { status, service, calls };
}

function settings(state: "loading" | "ready" | "failed" | "readonly") {
	const section = document.querySelector<HTMLElement>(`[data-telemetry-settings='${state}']`);
	assert.ok(section !== null, `missing ${state} Telemetry settings`);
	return section;
}

it("shows loading, then Telemetry preview, diagnostics, and action feedback", async () => {
	const load = Promise.withResolvers<void>();
	const { service, calls } = telemetryFixture({ beforeRead: load.promise });
	const activePage = await openSettings(service);
	const loading = await waitFor(() => settings("loading"));
	assert.match(loading.textContent ?? "", /Ship token and cost metrics/);
	assert.equal(loading.querySelectorAll("input, button").length, 0);
	load.resolve();
	const section = await waitFor(() => settings("ready"));
	const ui = within(section);

	assert.equal(section.querySelector<HTMLInputElement>('input[name="queryPort"]')?.value, "8086");
	assert.equal(section.querySelector("[data-telemetry-preview]")?.textContent, "piroam.msr1.usage.<provider>.<model>");
	assert.match(section.textContent ?? "", /30 days/, "advertises 30-day local spool retention");
	assert.match(section.textContent ?? "", /Delivery status/);
	assert.match(section.textContent ?? "", /Carbon export\s*Disabled/);
	assert.match(section.textContent ?? "", /Pending provider\/model series\s*2/);
	assert.match(section.textContent ?? "", /Queued Carbon batches\s*1 \(512 B\)/);
	assert.match(section.textContent ?? "", /Dropped batches\s*0/);
	assert.match(section.textContent ?? "", /Last delivery\s*None yet/);
	assert.equal(ui.getByRole("alert").textContent, "Fixture delivery was refused.");

	await activePage.user.click(ui.getByRole("checkbox", { name: /Export token usage/ }));
	await activePage.user.click(ui.getByRole("button", { name: "Test connection" }));
	await waitFor(() =>
		assert.match(section.querySelector("[data-telemetry-notice]")?.textContent ?? "", /were not saved/),
	);
	assert.equal(calls.test.length, 1);
	assert.equal(calls.test[0]?.enabled, true);
	assert.equal(calls.configure.length, 0);

	await activePage.user.click(ui.getByRole("button", { name: "Save settings" }));
	await waitFor(() =>
		assert.equal(section.querySelector("[data-telemetry-notice]")?.textContent, "Telemetry settings saved."),
	);
	assert.equal(calls.configure.length, 1);
	assert.equal(calls.configure[0]?.enabled, true);
	await waitFor(() => assert.match(section.textContent ?? "", /Carbon export\s*Enabled/));

	await activePage.user.click(ui.getByRole("button", { name: "Flush now" }));
	await waitFor(() =>
		assert.match(section.querySelector("[data-telemetry-notice]")?.textContent ?? "", /Delivered queued metrics/),
	);
	assert.equal(calls.flush, 1);

	await activePage.user.click(ui.getByRole("button", { name: "Discard pending exports" }));
	assert.equal(calls.discard, 0);
	await activePage.user.click(ui.getByRole("button", { name: "Confirm discard" }));
	await waitFor(() =>
		assert.match(section.querySelector("[data-telemetry-notice]")?.textContent ?? "", /Discarded pending telemetry/),
	);
	assert.equal(calls.discard, 1);
	await waitFor(() => assert.match(section.textContent ?? "", /Queued Carbon batches\s*0 \(0 B\)/));

	assert.deepEqual(activePage.errors, []);
});

it("shows a failed status hold without mounting the form", async () => {
	const { service } = telemetryFixture();
	const activePage = await openSettings(service, { holdError: "Fixture could not read delivery status." });
	const section = await waitFor(() => settings("failed"));
	assert.match(within(section).getByRole("alert").textContent ?? "", /Fixture could not read delivery status/);
	assert.equal(section.querySelectorAll("input, button").length, 0);
	assert.deepEqual(activePage.errors, []);
});

for (const owner of [false, true]) {
	it(`shows a read-only owner notice ${owner ? "when the owner hold is denied" : "to a non-owner"}`, async () => {
		let admissionChecks = 0;
		const activePage = await openSettings(
			{
				serve: (host) => {
					host.serve(
						TelemetryAdmin,
						() => {
							throw new Error("should not be reached");
						},
						{
							admit: () => {
								admissionChecks += 1;
								return constant(deny("owner only"));
							},
						},
					);
				},
			},
			{ owner },
		);
		if (owner) await waitFor(() => assert.ok(admissionChecks > 0));
		const section = await waitFor(() => settings("readonly"));
		assert.match(section.textContent ?? "", /Only the Pi owner/);
		assert.equal(section.querySelectorAll("input, button").length, 0);
		assert.equal(admissionChecks > 0, owner);
		assert.deepEqual(activePage.errors, []);
	});
}
