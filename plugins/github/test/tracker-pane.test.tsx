import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { fireEvent, getByRole, waitFor, within } from "@testing-library/dom";
import { DAY, LIMIT, type Snapshot, Tracker } from "../contract.ts";
import web, { TrackerPane } from "../web.tsx";

let page: PageStandIns | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});
async function mount(
	preferences = false,
	refuse = false,
	repos = ["team/one", "team/quiet", "team/second"],
	beforeSave?: () => Promise<void>,
	calls?: string[],
) {
	const now = Date.now();
	const row = {
		name: "team/one",
		active: now,
		at: now,
		partial: false,
		days: Array.from({ length: 30 }, (_, i) => ({
			day: now - (29 - i) * DAY,
			stars: i,
			observed: i === 29,
			issues: 4,
			pulls: 2,
		})),
		items: [
			{ pr: true, title: "Fresh work", number: 3, created: now, updated: now },
			{ pr: false, title: "Old work", number: 2, created: now - 2 * DAY, updated: now - DAY - 5000 },
			...Array.from({ length: 6 }, (_, i) => ({
				pr: false,
				title: `Other work ${i}`,
				number: 10 + i,
				created: now - 2 * DAY,
				updated: now - (i + 1) * 1000,
			})),
		],
	};
	const snapshot: Snapshot = {
		zone: "UTC",
		settings: { repos, start: 0, end: 0, enabled: true },
		busy: false,
		last: now,
		failed: [],
		rows: [
			{
				...row,
				name: "team/second",
				active: now - 120,
				items: [
					{
						...row.items[0]!,
						pr: false,
						number: 8,
						title: "Updated issue",
						created: now - 4 * DAY,
						updated: now - 120,
					},
				],
			},
			row,
			{ ...row, active: now - DAY - 5000, name: "team/quiet" },
		],
	};
	let saved = snapshot.settings;
	page = await pageStandIns(
		{
			tree: { workspace: ids.workspace("pi"), kind: ids.kind("pi.things.pi"), name: "Root" },
			address: "/",
			builtIns: ["things", "chrome", "commands", "preferences", "sessions", "transcript", "layout"],
			facets: [{ name: "rcarmo.github", facet: web }],
			serve: [
				{
					serve: (host) =>
						host.serve(
							Tracker,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(snapshot);
								return {
									snapshot: self.derive([cell], ([value]) => value),
									discover: async ({ force }) => {
										calls?.push(force ? "force" : "list");
										return ["team/one", "team/quiet", "team/new", "team/other"];
									},
									configure: async (settings) => {
										await beforeSave?.();
										saved = settings;
										cell.set({ ...snapshot, settings });
										return true;
									},
									refresh: async () => {
										calls?.push("refresh");
										cell.set({ ...snapshot, rows: [] });
										return true;
									},
								};
							},
							{ admit: () => constant(refuse ? deny("Owner only") : allow({})) },
						),
				},
			],
		},
		context,
	);
	page.render(<TrackerPane preferences={preferences} />);
	return () => saved;
}
const button = (name: string) => getByRole(document.body, "button", { name });
it("links recent open work, hides inactive rows, provides exact daily values and clears on refresh", async () => {
	await mount();
	await waitFor(() => assert.ok(document.querySelector("tbody")));
	assert.equal(document.querySelector("tbody a")?.getAttribute("href"), "https://github.com/team/one/pull/3");
	assert.doesNotMatch(document.body.textContent ?? "", /Old work|team\/quiet/);
	const groups = document.querySelectorAll("section");
	assert.equal(groups.length, 2);
	assert.equal(groups[0]?.querySelectorAll("tbody tr").length, 5);
	fireEvent.click(button("Show 2 more"));
	await waitFor(() => assert.equal(groups[0]?.querySelectorAll("tbody tr").length, 7));
	assert.equal(groups[1]?.querySelectorAll("tbody tr").length, 1);
	fireEvent.click(button("Show fewer"));
	await waitFor(() => assert.equal(groups[0]?.querySelectorAll("tbody tr").length, 5));
	assert.equal(groups[0]?.getAttribute("aria-label"), "team/one");
	assert.equal(groups[1]?.querySelector("tbody a")?.getAttribute("href"), "https://github.com/team/second/issues/8");
	assert.equal(document.querySelectorAll("section svg").length, 6);
	assert.ok(!document.querySelector("details"));
	const chart = getByRole(document.body, "slider", { name: "team/one: Stars, last 30 days" });
	assert.match(chart.getAttribute("aria-valuetext") ?? "", /Stars · 29 · Today so far/);
	fireEvent.change(chart, { target: { value: "0" } });
	await waitFor(() =>
		assert.match(
			getByRole(document.body, "tooltip").textContent ?? "",
			/Stars · 0.*Estimate from current stargazers/,
		),
	);
	fireEvent.keyDown(chart, { key: "Escape" });
	fireEvent.click(button("Refresh now"));
	await waitFor(() => assert.match(document.body.textContent ?? "", /No repository activity/));
	assert.ok(!document.querySelector("table"));
});
it("filters available repositories, transfers selections both ways and pauses the schedule", async () => {
	const settings = await mount(true);
	await waitFor(() => assert.ok(document.body.textContent?.includes("team/new")));
	const available = within(getByRole(document.body, "region", { name: "Available repositories" }));
	const tracked = within(getByRole(document.body, "region", { name: "Tracked repositories" }));
	const search = available.getByLabelText<HTMLInputElement>("Search available repositories…");
	const add = button("Track selected repositories");
	const remove = button("Stop tracking selected repositories");
	assert.ok(add.matches(":disabled") && remove.matches(":disabled"));
	const user = page!.user;
	await user.type(search, "NEW");
	assert.ok(!available.queryByRole("option", { name: "team/other" }));
	const select = available.getByRole("button", { name: "Select visible" });
	select.focus();
	await user.keyboard("{Enter}");
	assert.equal(available.getByRole("option", { name: "team/new" }).getAttribute("aria-selected"), "true");
	add.focus();
	await user.keyboard("{Enter}");
	await waitFor(() => assert.ok(settings().repos.includes("team/new")));
	assert.equal(search.value, "NEW");
	assert.ok(!settings().repos.includes("team/other"));
	await user.type(tracked.getByLabelText("Search tracked repositories…"), "new");
	await user.click(tracked.getByRole("option", { name: "team/new" }));
	await user.click(remove);
	await waitFor(() => assert.ok(!settings().repos.includes("team/new")));
	await user.dblClick(available.getByRole("option", { name: "team/new" }));
	await waitFor(() => assert.ok(settings().repos.includes("team/new")));
	await user.dblClick(tracked.getByRole("option", { name: "team/new" }));
	await waitFor(() => assert.ok(!settings().repos.includes("team/new")));
	await waitFor(() =>
		assert.notEqual(
			getByRole(document.body, "checkbox", { name: "Refresh hourly" }).getAttribute("aria-disabled"),
			"true",
		),
	);
	fireEvent.click(getByRole(document.body, "checkbox", { name: "Refresh hourly" }));
	await waitFor(() => assert.equal(settings().enabled, false));
});
it("blocks oversized and pending transfers and retains selections after a failed save", async () => {
	const gate = Promise.withResolvers<void>();
	let attempts = 0;
	const settings = await mount(
		true,
		false,
		Array.from({ length: LIMIT - 1 }, (_, i) => `org/repo${i}`),
		async () => {
			if (++attempts === 1) {
				await gate.promise;
				throw new Error("Save refused");
			}
		},
	);
	await waitFor(() => assert.ok(document.body.textContent?.includes("team/new")));
	const available = within(getByRole(document.body, "region", { name: "Available repositories" }));
	const add = button("Track selected repositories");
	const user = page!.user;
	await user.click(available.getByRole("button", { name: "Select visible" }));
	assert.ok(add.matches(":disabled"));
	assert.match(document.body.textContent ?? "", /Select fewer/);
	await user.click(available.getByRole("button", { name: "Clear selection" }));
	const option = available.getByRole("option", { name: "team/new" });
	await user.click(option);
	await user.click(add);
	await waitFor(() => assert.ok(add.matches(":disabled")));
	fireEvent.dblClick(available.getByRole("option", { name: "team/one" }));
	assert.equal(attempts, 1);
	gate.resolve();
	await waitFor(() => assert.ok(!add.matches(":disabled")));
	assert.equal(option.getAttribute("aria-selected"), "true");
	await user.click(add);
	await waitFor(() => assert.equal(settings().repos.length, LIMIT));
	await user.dblClick(available.getByRole("option", { name: "team/one" }));
	assert.equal(attempts, 2);
});
it("does not render a refused tracker", async () => {
	await mount(false, true);
	await waitFor(() => assert.match(document.body.textContent ?? "", /Only Pi owners/));
	assert.ok(!document.querySelector("table"));
});

it("opens dashboards without requests and lists repositories only on preferences entry or explicit reload", async () => {
	const calls: string[] = [];
	await mount(false, false, undefined, undefined, calls);
	await waitFor(() => assert.ok(document.querySelector("tbody")));
	page!.render(<TrackerPane />);
	fireEvent.click(button("Show 2 more"));
	await waitFor(() => assert.ok(button("Show fewer")));
	assert.deepEqual(calls, []);
	page!.render(<TrackerPane preferences />);
	await waitFor(() => assert.ok(document.body.textContent?.includes("team/new")));
	fireEvent.click(getByRole(document.body, "checkbox", { name: "Refresh hourly" }));
	await waitFor(() =>
		assert.equal(
			getByRole(document.body, "checkbox", { name: "Refresh hourly" }).getAttribute("aria-checked"),
			"false",
		),
	);
	assert.deepEqual(calls, ["list"]);
	fireEvent.click(button("Reload repositories"));
	await waitFor(() => assert.deepEqual(calls, ["list", "force"]));
});
