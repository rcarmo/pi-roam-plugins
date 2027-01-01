// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, type PersonId } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { fireEvent, waitFor } from "@testing-library/dom";
import { fixturePage, standIn, standInValue } from "../../../shared/test/component.ts";
import {
	RepositoryKind,
	type RepositorySummary,
	ResticDraft,
	type ScheduleAudit,
	type ScheduleStatus,
} from "../contract.ts";
import web, { RepositorySettings } from "../web.tsx";

const workspace = ids.workspace("schedule-preview");
const repository = ids.thing("restic-schedule-fixture", RepositoryKind);
const revision = "3d7de86d-ea8a-40c8-81f1-ae76713d22d7";
const paused = "30587777-96c8-4de6-aa9b-87ea77a93151";
const nextAt = Date.parse("2026-12-29T04:30:00Z");
const summary: RepositorySummary = {
	configRevision: 7,
	repository: "/srv/restic/projects",
	machine: ids.thing("build-box", Machine),
	paths: ["/srv/projects"],
	excludes: [],
	tags: [],
	retention: { keepLast: 1, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 },
	credentialConfigured: true,
	running: null,
	progress: null,
	snapshotsAt: null,
	snapshots: [],
	history: [],
};

function SettingsFixture({ generation = 0 }: { generation?: number }) {
	const hold = useThing(RepositoryKind, workspace, repository, ["summary", "schedule"] as const);
	return hold.kind === "ready" ? (
		<RepositorySettings
			key={generation}
			held={hold.held}
			workspace={workspace}
			thing={repository}
			readOnly={false}
			kept={null}
			route={{ value: undefined, inner: [], go: () => {}, replace: () => {} }}
		/>
	) : null;
}

it("updates schedule Settings without losing the draft, and hides editing when Edit is withdrawn", async (test) => {
	const sample = standInValue(summary);
	const timing = standInValue<ScheduleStatus | null>(null);
	const authorizer = "schedule-editor-fixture" as PersonId;
	const audit = standInValue<ScheduleAudit>([{ at: nextAt, outcome: "missed", authorizer }]);
	const submitted: unknown[] = [];
	const unexpected = async () => {
		throw new Error("This fixture only changes the backup schedule");
	};
	const page = await fixturePage(
		{
			viewport: DESKTOP,
			builtIns: ["things", "chrome", "preferences", "transcript", "mentions", "environments"],
			facets: [{ name: "rcarmo.restic", facet: web }],
			tree: {
				workspace,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [
					{
						thing: repository,
						kind: RepositoryKind.name,
						name: "Project backups",
						ticks: ["read", "run", "destructive", "edit"],
					},
				],
			},
			serve: [
				{
					serve: (host) =>
						host.serve(ResticDraft, () => ({ stageCredential: unexpected, dropCredential: unexpected }), {
							admit: () => constant(allow({})),
						}),
				},
				standIn(RepositoryKind, ({ self }) => ({
					summary: () => sample.watch(self),
					schedule: () => timing.watch(self),
					scheduleAudit: () => audit.watch(self),
					backup: unexpected,
					browseSnapshot: unexpected,
					diffSnapshots: unexpected,
					previewRestore: unexpected,
					check: unexpected,
					listSnapshots: unexpected,
					init: unexpected,
					setRepository: unexpected,
					setCredential: unexpected,
					clearCredential: unexpected,
					restore: unexpected,
					previewPrune: unexpected,
					forgetPrune: unexpected,
					fireScheduledBackup: unexpected,
					setSchedule: async (input) => {
						submitted.push(input);
						timing.set({
							cron: input.cron,
							timezone: input.timezone,
							revision,
							configRevision: 7,
							nextAt,
							last: null,
							running: false,
							autoRotate: input.rotation !== undefined,
							...(input.rotation
								? { rotationHost: input.rotation.host, rotationMaxDeletes: input.rotation.maxDeletes }
								: {}),
						});
						return revision;
					},
					pauseSchedule: async (input) => {
						submitted.push(input);
						timing.set({
							cron: "30 4 * * *",
							timezone: "UTC",
							revision: paused,
							configRevision: 7,
							nextAt: null,
							last: null,
							running: false,
						});
						return paused;
					},
				})),
			],
		},
		context,
	);
	test.after(() => page.close(context));
	await page.render(<SettingsFixture />);
	await page.screen.findByText(authorizer);
	const cron = await page.screen.findByRole("textbox", { name: /Cron expression/ });
	const zone = page.screen.getByRole("textbox", { name: /Time zone/ });
	await page.user.clear(cron);
	await page.user.type(cron, "30 4 * * *");
	await page.user.clear(zone);
	await page.user.type(zone, "UTC");
	await page.behavior.setViewport(PHONE, "dark");
	assert.equal(document.activeElement === zone, true);
	assert.equal((cron as HTMLInputElement).value, "30 4 * * *");
	assert.ok(document.documentElement.scrollWidth <= document.documentElement.clientWidth);
	const rotate = page.screen.getByRole("checkbox", { name: /Automated rotation/ });
	assert.equal(rotate.getAttribute("aria-checked"), "false");
	await page.user.click(rotate);
	assert.equal(rotate.getAttribute("aria-checked"), "true");
	const host = page.screen.getByRole("textbox", { name: "Exact snapshot host" });
	await page.user.type(host, "build-box");
	for (const viewport of [DESKTOP, PHONE]) {
		for (const scheme of ["light", "dark"] as const) {
			await page.behavior.setViewport(viewport, scheme);
			assert.equal(document.activeElement === host, true);
			assert.ok(document.documentElement.scrollWidth <= document.documentElement.clientWidth);
		}
	}
	assert.ok(page.screen.getAllByText("/srv/restic/projects").length);
	assert.ok(page.screen.getAllByText("/srv/projects").length);
	assert.ok(page.screen.getByText("Untagged"));
	assert.ok(page.screen.getByText("32"));
	await page.user.click(page.screen.getByRole("button", { name: "Enable backup schedule" }));
	const pause = await page.screen.findByRole("button", { name: "Pause backup schedule" });
	assert.deepEqual(submitted[0], {
		cron: "30 4 * * *",
		timezone: "UTC",
		expectedRevision: 7,
		expectedSchedule: null,
		rotation: { host: "build-box", maxDeletes: 32 },
	});
	await waitFor(() => assert.equal((pause as HTMLButtonElement).disabled, false));
	await page.user.click(pause);
	await page.screen.findByText("Not scheduled");
	timing.set({
		cron: "30 4 * * *",
		timezone: "UTC",
		revision: "a0b3de91-0f3a-4f0d-b0a8-e1a9c73f94a1",
		configRevision: 7,
		nextAt: null,
		last: { at: nextAt, outcome: "rotation-failed" },
		running: false,
		autoRotate: false,
		rotationDisarmed: "Deletion cap exceeded; rotation needs a fresh review.",
	});
	await page.screen.findByRole("alert");
	assert.ok(page.screen.getByText("Deletion cap exceeded; rotation needs a fresh review."));
	assert.equal((rotate as HTMLInputElement).getAttribute("aria-checked"), "true", "the stale form remains visible");
	assert.ok(page.screen.getByText("Settings or schedule changed. Reopen Settings to review the saved configuration."));
	fireEvent.click(page.screen.getByRole("button", { name: "Enable backup schedule" }));
	assert.equal(submitted.length, 2, "the stale form cannot rearm rotation");
	assert.deepEqual(submitted[1], { expectedSchedule: revision });
	page.render(null);
	await waitFor(() => assert.equal(page.screen.queryByRole("checkbox", { name: /Automated rotation/ }), null));
	page.render(<SettingsFixture generation={1} />);
	const reopened = await page.screen.findByRole("checkbox", { name: /Automated rotation/ });
	assert.equal(reopened.getAttribute("aria-checked"), "false");
	page.behavior.setTicks(repository, ["read"]);
	await waitFor(() => assert.equal(page.screen.queryByRole("button", { name: "Enable backup schedule" }), null));
	assert.ok(page.screen.getByText("Not scheduled"));
	assert.equal(page.screen.queryByText(authorizer), null);
	assert.deepEqual(page.errors, []);
});
