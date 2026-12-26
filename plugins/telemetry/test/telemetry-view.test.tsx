import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as context,
	deny,
	invalid,
	RequestInbox,
} from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { ControlPlugins } from "@earendil-works/pi-roam/v1/control";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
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

const SETTINGS_SHELL: StandIn = {
	serve: (host) => {
		// The settings shell also opens these holds. Answer them even when the form test runs slowly.
		const unused = () => {
			throw new Error("Outside the Telemetry settings fixture");
		};
		const unavailable = { admit: () => constant(deny("Outside the Telemetry settings fixture")) };
		host.serve(ControlPlugins, unused, unavailable);
		host.serve(SessionModels, unused, unavailable);
		host.serve(RequestInbox, unused, unavailable);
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
			serve: [SETTINGS_SHELL, service],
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

function telemetryFixture({
	beforeRead,
	beforeSave,
	beforeDiscard,
}: {
	beforeRead?: Promise<void>;
	beforeSave?: (attempt: number) => Promise<void>;
	beforeDiscard?: (attempt: number) => Promise<void>;
} = {}) {
	const status = standInValue(INITIAL_STATUS);
	const calls = {
		configure: [] as TelemetryConfig[],
		test: [] as TelemetryConfig[],
		flush: 0,
		discard: [] as boolean[],
	};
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
							await beforeSave?.(calls.configure.length);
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
						discard: async ({ confirmed }) => {
							calls.discard.push(confirmed);
							await beforeDiscard?.(calls.discard.length);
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

	assert.equal(ui.getByRole<HTMLInputElement>("spinbutton", { name: "Query HTTP port" }).value, "8086");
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

function fields(section: HTMLElement) {
	const ui = within(section);
	return {
		host: ui.getByRole<HTMLInputElement>("textbox", { name: "Graphite / VictoriaMetrics host" }),
		port: ui.getByRole<HTMLInputElement>("spinbutton", { name: "Carbon TCP port" }),
		queryPort: ui.getByRole<HTMLInputElement>("spinbutton", { name: "Query HTTP port" }),
		interval: ui.getByRole<HTMLInputElement>("spinbutton", { name: "Export interval (minutes)" }),
		prefix: ui.getByRole<HTMLInputElement>("textbox", { name: "Metric prefix" }),
		instance: ui.getByRole<HTMLInputElement>("textbox", { name: "Instance name" }),
	};
}

async function replaceValue(activePage: PageStandIns, input: HTMLInputElement, value: string) {
	await activePage.user.clear(input);
	if (value !== "") await activePage.user.type(input, value);
}

const discardDialog = { name: "Discard pending exports?" };

for (const viewport of [DESKTOP, PHONE]) {
	const back = viewport === DESKTOP;
	it(`cancels discard via ${back ? "Back" : "Cancel"} and restores focus without saving the draft`, async () => {
		const { service, calls } = telemetryFixture();
		const activePage = await openSettings(service);
		activePage.behavior.setViewport(viewport, "light");
		const section = await waitFor(() => settings("ready"));
		const { instance } = fields(section);
		await replaceValue(activePage, instance, "draft");
		const trigger = within(section).getByRole("button", { name: "Discard pending exports" });
		trigger.focus();
		await activePage.user.keyboard("{Enter}");
		const dialog = await activePage.screen.findByRole("dialog", discardDialog);
		assert.match(dialog.textContent ?? "", /permanently deletes pending telemetry series and queued Carbon batches/);
		const cancel = within(dialog).getByRole("button", { name: "Cancel" });
		cancel.focus();
		activePage.behavior.setViewport(viewport, "dark");
		assert.ok(document.activeElement === cancel);
		if (back) activePage.back();
		else await activePage.user.click(cancel);
		await waitFor(() => {
			assert.ok(!activePage.screen.queryByRole("dialog", discardDialog));
			assert.ok(document.activeElement === trigger);
		});
		assert.equal(fields(section).instance.value, "draft");
		assert.deepEqual(calls.configure, []);
		assert.deepEqual(calls.discard, []);
		assert.deepEqual(activePage.errors, []);
	});
}

it("retries a refused discard once, keeps the unsaved draft and focuses status when the queue empties", async () => {
	const finishDiscard = Promise.withResolvers<void>();
	const { service, calls } = telemetryFixture({
		beforeDiscard: async (attempt) => {
			if (attempt === 1) throw invalid("args", "Fixture could not discard exports.");
			await finishDiscard.promise;
		},
	});
	const activePage = await openSettings(service);
	const section = await waitFor(() => settings("ready"));
	const ui = within(section);
	const { prefix } = fields(section);
	await replaceValue(activePage, prefix, "Draft.Pi");
	const trigger = ui.getByRole<HTMLButtonElement>("button", { name: "Discard pending exports" });
	await activePage.user.click(trigger);
	const dialog = within(await activePage.screen.findByRole("dialog", discardDialog));
	const confirm = dialog.getByRole<HTMLButtonElement>("button", { name: "Discard exports" });
	assert.deepEqual(calls.discard, []);
	assert.equal(confirm.form, null);
	prefix.form?.requestSubmit();
	await activePage.user.click(confirm);
	assert.equal((await dialog.findByRole("alert")).textContent, "Fixture could not discard exports.");
	assert.equal(confirm.disabled, false);
	assert.equal(prefix.value, "Draft.Pi");
	assert.deepEqual(calls.discard, [true]);

	try {
		await activePage.user.dblClick(confirm);
		await waitFor(() => assert.deepEqual(calls.discard, [true, true]));
		assert.equal(trigger.disabled, true);
		assert.equal(confirm.disabled, true);
		assert.equal(dialog.getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled, true);
		assert.ok(!dialog.queryByRole("alert"));
	} finally {
		finishDiscard.resolve();
	}
	await waitFor(() => {
		assert.ok(!activePage.screen.queryByRole("dialog", discardDialog));
		assert.ok(!ui.queryByRole("button", { name: "Discard pending exports" }));
		assert.equal(document.activeElement?.textContent, "Delivery status");
	});
	assert.match(section.querySelector("[data-telemetry-notice]")?.textContent ?? "", /Discarded pending telemetry/);
	assert.match(section.textContent ?? "", /Queued Carbon batches\s*0 \(0 B\)/);
	assert.equal(fields(section).prefix.value, "Draft.Pi");
	assert.deepEqual(calls.discard, [true, true]);
	assert.deepEqual(calls.configure, []);
	assert.deepEqual(activePage.errors, []);
});

it("retains the text limits and blocks empty, non-integral and out-of-range numbers from saving", async () => {
	const { service, calls } = telemetryFixture();
	const activePage = await openSettings(service);
	const section = await waitFor(() => settings("ready"));
	const ui = within(section);
	const { host, port, queryPort, interval, prefix, instance } = fields(section);
	const save = ui.getByRole<HTMLButtonElement>("button", { name: "Save settings" });

	for (const [input, name, maxLength, required] of [
		[host, "host", 253, false],
		[prefix, "prefix", 64, true],
		[instance, "instance", 80, true],
	] as const) {
		assert.equal(input.name, name);
		assert.equal(input.type, "text");
		assert.equal(input.autocomplete, "off");
		assert.equal(input.maxLength, maxLength);
		assert.equal(input.required, required);
	}

	for (const [input, name, max] of [
		[port, "port", 65535],
		[queryPort, "queryPort", 65535],
		[interval, "intervalMinutes", 60],
	] as const) {
		assert.equal(input.name, name);
		assert.equal(input.type, "number");
		assert.equal(input.getAttribute("autocomplete"), null);
		assert.equal(input.required, true);
		for (const [value, violation] of [
			["", "valueMissing"],
			["0", "rangeUnderflow"],
			[String(max + 1), "rangeOverflow"],
			["1.5", "stepMismatch"],
		] as const) {
			await replaceValue(activePage, input, value);
			assert.equal(input.value, value);
			assert.equal(input.validity[violation], true, `${name}: ${value || "blank"}`);
			await activePage.user.click(save);
			assert.equal(calls.configure.length, 0);
		}
		for (const boundary of ["1", String(max)]) {
			await replaceValue(activePage, input, boundary);
			assert.equal(input.value, boundary);
			assert.equal(input.validity.valid, true);
		}
	}

	assert.equal(calls.configure.length, 0, "valid inputs are still drafts until submitted");
	await activePage.user.keyboard("{Enter}");
	await waitFor(() =>
		assert.deepEqual(calls.configure, [
			{ ...INITIAL_STATUS.config, port: 65535, queryPort: 65535, intervalMinutes: 60 },
		]),
	);
	assert.deepEqual(activePage.errors, []);
});

it("previews an unsaved draft, keeps it through a refused batch save, and writes it on retry", async () => {
	const finishSave = Promise.withResolvers<void>();
	const { service, status, calls } = telemetryFixture({
		beforeSave: async (attempt) => {
			if (attempt !== 1) return;
			await finishSave.promise;
			throw invalid("args", "Fixture could not save Telemetry settings.");
		},
	});
	const activePage = await openSettings(service);
	const section = await waitFor(() => settings("ready"));
	const ui = within(section);
	const { host, port, queryPort, interval, prefix, instance } = fields(section);
	const save = ui.getByRole<HTMLButtonElement>("button", { name: "Save settings" });
	const testConnection = ui.getByRole<HTMLButtonElement>("button", { name: "Test connection" });
	const enable = ui.getByRole("checkbox", { name: /Export token usage/ });
	const draft = [
		[host, " carbon.example.invalid "],
		[port, "1"],
		[queryPort, "65535"],
		[interval, "60"],
		[prefix, " Lab.Pi "],
		[instance, " North Box "],
	] as const;
	const expected = {
		enabled: true,
		host: "carbon.example.invalid",
		port: 1,
		queryPort: 65535,
		intervalMinutes: 60,
		prefix: "Lab.Pi",
		instance: "North Box",
	};
	const preview = () => section.querySelector("[data-telemetry-preview]")?.textContent;
	const notice = () => section.querySelector("[data-telemetry-notice]")?.textContent;

	await activePage.user.click(enable);
	await activePage.user.tab();
	assert.ok(document.activeElement === host, "the first text field follows the enable control");
	for (const [input, value] of draft) await replaceValue(activePage, input, value);
	assert.equal(preview(), "lab.pi.north_box.usage.<provider>.<model>");
	assert.deepEqual(calls.configure, []);

	await activePage.user.click(testConnection);
	await waitFor(() => assert.match(notice() ?? "", /were not saved/));
	assert.deepEqual(calls.test, [expected]);
	assert.deepEqual(calls.configure, []);
	assert.equal(status.value.config.host, INITIAL_STATUS.config.host);
	// A status refresh updates diagnostics, not the dirty draft, even if it reports a new saved config.
	status.set({ ...status.value, droppedBatches: 3, config: { ...status.value.config, prefix: "remote" } });
	await waitFor(() => assert.match(section.textContent ?? "", /Dropped batches\s*3/));
	for (const [input, value] of draft) assert.equal(input.value, value);

	try {
		await activePage.user.click(save);
		await waitFor(() => assert.deepEqual(calls.configure, [expected]));
		assert.equal(notice(), undefined);
		for (const [input] of draft) assert.equal(input.disabled, true);
		assert.equal(save.getAttribute("aria-disabled"), "true");
		assert.equal(testConnection.disabled, true);
		assert.equal(enable.getAttribute("aria-disabled"), "true");
	} finally {
		finishSave.resolve();
	}
	await waitFor(() => assert.equal(ui.getByRole("alert").textContent, "Fixture could not save Telemetry settings."));
	assert.equal(notice(), undefined);
	assert.equal(preview(), "lab.pi.north_box.usage.<provider>.<model>");
	for (const [input, value] of draft) {
		assert.equal(input.value, value);
		assert.equal(input.disabled, false);
	}
	assert.equal(status.value.config.prefix, "remote");

	await activePage.user.click(save);
	await waitFor(() => assert.equal(notice(), "Telemetry settings saved."));
	assert.deepEqual(calls.configure, [expected, expected]);
	assert.deepEqual(status.value.config, expected);
	assert.equal(ui.getByRole("alert").textContent, INITIAL_STATUS.lastError);
	status.set({ ...status.value, config: { ...expected, instance: "Updated fixture" } });
	await waitFor(() => assert.equal(instance.value, "Updated fixture"));
	assert.equal(preview(), "lab.pi.updated_fixture.usage.<provider>.<model>");
	await activePage.user.clear(instance);
	assert.equal(notice(), undefined, "editing clears save feedback");
	assert.equal(preview(), "lab.pi.piroam.usage.<provider>.<model>");
	assert.deepEqual(calls.configure, [expected, expected]);
	assert.deepEqual(activePage.errors, []);
});
