import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { fireEvent, getByRole, waitFor, within } from "@testing-library/dom";
import { DAY, type Snapshot, Tracker } from "../contract.ts";
import web, { TrackerPane } from "../web.tsx";

let page: PageStandIns | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});
async function mount(preferences = false, refuse = false) {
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
		settings: { repos: ["team/one", "team/quiet", "team/second"], start: 0, end: 0, enabled: true },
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
									discover: async () => ["team/one", "team/quiet", "team/new", "team/other"],
									configure: async (settings) => {
										saved = settings;
										cell.set({ ...snapshot, settings });
										return true;
									},
									refresh: async () => {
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
	const available = within(getByRole(document.body, "region", { name: "Available" }));
	fireEvent.input(available.getByPlaceholderText("Search available repositories"), { target: { value: "new" } });
	await waitFor(() => assert.ok(!document.body.textContent?.includes("team/other")));
	fireEvent.click(available.getByRole("checkbox", { name: "team/new" }));
	fireEvent.click(button("Add selected (1)"));
	await waitFor(() => assert.ok(settings().repos.includes("team/new")));
	const tracked = within(getByRole(document.body, "region", { name: "Tracked" }));
	await waitFor(() =>
		assert.notEqual(tracked.getByRole("checkbox", { name: "team/new" }).getAttribute("aria-disabled"), "true"),
	);
	fireEvent.click(tracked.getByRole("checkbox", { name: "team/new" }));
	fireEvent.click(button("Remove selected (1)"));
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
it("does not render a refused tracker", async () => {
	await mount(false, true);
	await waitFor(() => assert.match(document.body.textContent ?? "", /Only Pi owners/));
	assert.ok(!document.querySelector("table"));
});
