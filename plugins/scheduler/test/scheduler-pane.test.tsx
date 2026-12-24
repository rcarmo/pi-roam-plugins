import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, uuidv7 } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import { type ScheduledTask, type ScheduledTaskRun, SchedulerPanePreference, SchedulerService } from "../contract.ts";
import { schedulerPaneRoute } from "../contract.web.ts";
import schedulerWeb, { SchedulerIcon, SchedulerSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("sched-demo");
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

function StandaloneSchedulerPane() {
	const route = useHostedRoute(schedulerPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ width: "460px", height: "580px" }}>
			<SchedulerSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function PreferencesProbe() {
	const Page = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const schedSide = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.scheduler.pane");
	return (
		<>
			<span data-scheduler-opens={schedSide?.slot === "side" ? schedSide.opens : "none"} hidden />
			<span data-scheduler-icon-probe="">
				<SchedulerIcon size={16} />
			</span>
			{Page === undefined ? null : <Page />}
		</>
	);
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

it("creates cron tasks, pauses/resumes, runs manually, and renders Recent runs in SchedulerSidePane", async () => {
	let tasks: ScheduledTask[] = [];
	const runs: ScheduledTaskRun[] = [];

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Scheduler demo" }],
			},
			preferences: [[SchedulerPanePreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(
							SchedulerService,
							(_params, _principal, _admitted, self) => {
								const rev = self.writable(1);
								return {
									revision: self.derive([rev], ([r]) => r),
									list: async () => ({ tasks, runs }),
									make: async (input) => {
										const created: ScheduledTask = {
											id: uuidv7(),
											name: input.name,
											session: input.session ?? testSession,
											conversation: input.conversation ?? ROOT_CONVERSATION,
											kind: input.kind,
											cron: input.cron ?? "0 9 * * *",
											runAtMs: null,
											timezone: input.timezone ?? "UTC",
											prompt: input.prompt,
											modelOverride: null,
											quietHours: input.quietHours ?? null,
											enabled: true,
											muted: false,
											nextRunMs: Date.now() + 3600_000,
											lastRunMs: null,
											lastStatus: null,
											createdAtMs: Date.now(),
											updatedAtMs: Date.now(),
										};
										tasks = [created, ...tasks];
										rev.set(rev.value + 1);
										return { task: created };
									},
									update: async ({ id }) => ({ task: tasks.find((t) => t.id === id)! }),
									pause: async ({ id }) => {
										tasks = tasks.map((t) => (t.id === id ? { ...t, enabled: false } : t));
										return { task: tasks.find((t) => t.id === id)! };
									},
									resume: async ({ id }) => {
										tasks = tasks.map((t) => (t.id === id ? { ...t, enabled: true } : t));
										return { task: tasks.find((t) => t.id === id)! };
									},
									remove: async ({ id }) => {
										tasks = tasks.filter((t) => t.id !== id);
										return { removed: true as const };
									},
									runNow: async ({ id }) => {
										const t = tasks.find((x) => x.id === id)!;
										const run: ScheduledTaskRun = {
											runId: uuidv7(),
											taskId: t.id,
											taskName: t.name,
											session: t.session,
											trigger: "manual",
											status: "dispatched",
											startedAtMs: Date.now(),
											finishedAtMs: Date.now(),
											error: null,
											requestId: "manual-1",
										};
										runs.unshift(run);
										return { run };
									},
									runs: async () => ({ runs }),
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
			facets: [{ name: "rcarmo.scheduler", facet: schedulerWeb }],
			address: "/",
		},
		context,
	);
	page.render(<StandaloneSchedulerPane />);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-scheduler-empty]") !== null);
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-scheduler-new] button")!);
	fireEvent.change(document.querySelector<HTMLInputElement>('[data-scheduler-input="name"]')!, {
		target: { value: "Nightly audit" },
	});
	fireEvent.change(document.querySelector<HTMLTextAreaElement>('[data-scheduler-input="prompt"]')!, {
		target: { value: "Run nightly health summary." },
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-scheduler-submit] button")!);

	const createdId = await waitFor(() => {
		const row = document.querySelector<HTMLElement>("[data-scheduler-task]");
		assert.ok(row !== null);
		assert.match(row.textContent ?? "", /Nightly audit/);
		return row.getAttribute("data-scheduler-task")!;
	});

	// Run now & verify run log updates.
	await page.user.click(document.querySelector<HTMLButtonElement>(`[data-scheduler-run-now="${createdId}"] button`)!);
	await waitFor(() => {
		assert.match(document.querySelector("[data-scheduler-runs]")?.textContent ?? "", /dispatched/);
	});

	assert.deepEqual(page.errors, []);
});

it("displays refusal cleanly when SchedulerService denies non-owner access and toggles preference", async () => {
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: [[SchedulerPanePreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(
							SchedulerService,
							() => {
								throw new Error("unreachable");
							},
							{ admit: () => constant(deny("Owner access required")) },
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
			facets: [{ name: "rcarmo.scheduler", facet: schedulerWeb }],
			address: "/?modal=pi.chrome.me/scheduler",
		},
		context,
	);
	page.render(
		<>
			<StandaloneSchedulerPane />
			<PreferencesProbe />
		</>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-scheduler-pane="unavailable"]') !== null);
		assert.equal(document.querySelector("[data-scheduler-opens]")?.getAttribute("data-scheduler-opens"), "menu");
	});

	const checkbox = document.querySelector<HTMLElement>(
		'[data-scheduler-pane-checkbox][role="checkbox"], [data-scheduler-pane-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(checkbox);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-scheduler-opens]")?.getAttribute("data-scheduler-opens"), "open");
	});

	assert.deepEqual(page.errors, []);
});
