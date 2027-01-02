// catalogue-test: preferences
// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny } from "@earendil-works/pi-roam/v1";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { fireEvent, getByRole, waitFor, within } from "@testing-library/dom";
import { fixturePage } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import {
	DAY,
	FreshnessPreference,
	freshness,
	LIMIT,
	recent,
	type Snapshot,
	Tracker,
	TrackerHistory,
} from "../contract.ts";
import web, { TrackerPane } from "../web.tsx";

async function mount(
	test: TestContext,
	preferences = false,
	refuse = false,
	repos = ["team/one", "team/quiet", "team/second"],
	beforeSave?: () => Promise<void>,
	calls?: string[],
	{ both = false, fallback }: { both?: boolean; fallback?: Promise<void> | "unavailable" } = {},
) {
	const now = Date.now();
	const quietAt = now - DAY + (fallback ? 60_000 : -5_000);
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
			{ pr: false, title: "Old work", number: 2, created: now - 2 * DAY, updated: quietAt },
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
		settings: { repos, start: 0, end: 0, enabled: !fallback },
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
			{ ...row, active: quietAt, name: "team/quiet", items: [row.items[1]!] },
		],
	};
	let saved = snapshot.settings;
	const requested: string[] = [];
	const page = await fixturePage(
		{
			tree: { workspace: ids.workspace("pi"), kind: ids.kind("pi.things.pi"), name: "Root" },
			address: "/",
			builtIns: ["things", "chrome", "commands", "preferences", "sessions", "transcript", "mentions", "layout"],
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
				{
					serve: (host) =>
						host.serve(
							TrackerHistory,
							({ window }, _principal, _admitted, self) => {
								requested.push(window);
								if (fallback && fallback !== "unavailable")
									self.open(
										() => fallback,
										() => {},
									);
								const cell = self.writable(recent(snapshot.rows, now, freshness[window]));
								return { rows: self.derive([cell], ([rows]) => rows) };
							},
							{ admit: () => constant(fallback === "unavailable" ? deny("History unavailable") : allow({})) },
						),
				},
			],
		},
		context,
	);
	test.after(() => page.close(context));
	page.render(
		both ? (
			<div style={{ blockSize: "100dvh", display: "grid", gridTemplateRows: "repeat(2, minmax(0, 1fr))" }}>
				<div style={{ display: "flex", minBlockSize: 0 }}>
					<TrackerPane />
				</div>
				<div style={{ overflow: "auto" }}>
					<TrackerPane preferences />
				</div>
			</div>
		) : (
			<TrackerPane preferences={preferences} />
		),
	);
	return { page, settings: () => saved, requested, sampledAt: now };
}
const button = (name: string) => getByRole(document.body, "button", { name });
it("links recent open work, hides inactive rows, provides exact daily values and clears on refresh", async (test) => {
	const { page } = await mount(test);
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
	for (const group of groups) {
		const repo = group.getAttribute("aria-label")!;
		const table = within(group).getByRole("table");
		const charts = within(group).getAllByRole("slider");
		assert.equal(charts.length, 3);
		assert.ok(
			charts.every((chart) => chart.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING),
			`${repo}: all history charts precede the recent work table`,
		);
	}
	assert.equal(document.querySelectorAll("section svg").length, 6);
	assert.ok(!document.querySelector("details"));
	const chart = getByRole(document.body, "slider", { name: "team/one: Stars, last 30 days" });
	assert.match(chart.getAttribute("aria-valuetext") ?? "", /Stars · 29 · Today so far/);
	chart.focus();
	await page.user.keyboard("{Home}");
	await waitFor(() =>
		assert.match(
			getByRole(document.body, "tooltip").textContent ?? "",
			/Stars · 0.*Estimate from current stargazers/,
		),
	);
	await page.user.keyboard("{Escape}");
	fireEvent.click(button("Refresh now"));
	await waitFor(() => assert.match(document.body.textContent ?? "", /No repository activity/));
	assert.ok(!document.querySelector("table"));
	const refresh = button("Refresh now");
	const settings = button("GitHub Tracker preferences");
	await checkPaneChrome(page, refresh.parentElement!, [refresh, settings]);
	settings.focus();
	await page.screen.findByRole("tooltip", { name: "GitHub Tracker preferences" });
	assert.ok(document.activeElement === settings);
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.match(location.search, /[?&]modal=pi\.chrome\.me(?:\/|%2F)github/));
});
it("filters available repositories, transfers selections both ways and pauses the schedule", async (test) => {
	const { page, settings } = await mount(test, true);
	await waitFor(() => assert.ok(document.body.textContent?.includes("team/new")));
	const available = within(getByRole(document.body, "region", { name: "Available repositories" }));
	const tracked = within(getByRole(document.body, "region", { name: "Tracked repositories" }));
	const search = available.getByLabelText<HTMLInputElement>("Search available repositories…");
	const add = button("Track selected repositories");
	const remove = button("Stop tracking selected repositories");
	assert.ok(add.matches(":disabled") && remove.matches(":disabled"));
	const user = page.user;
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
it("blocks oversized and pending transfers and retains selections after a failed save", async (test) => {
	const gate = Promise.withResolvers<void>();
	let attempts = 0;
	const { page, settings } = await mount(
		test,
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
	const user = page.user;
	await user.click(available.getByRole("button", { name: "Select visible" }));
	assert.ok(add.matches(":disabled"));
	assert.match(document.body.textContent ?? "", /Select fewer/);
	await user.click(available.getByRole("button", { name: "Clear selection" }));
	const option = available.getByRole("option", { name: "team/new" });
	await user.click(option);
	try {
		await user.click(add);
		await waitFor(() => assert.equal(attempts, 1));
		assert.ok(add.matches(":disabled"));
		fireEvent.dblClick(available.getByRole("option", { name: "team/one" }));
		assert.equal(attempts, 1);
	} finally {
		gate.resolve();
	}
	await waitFor(() => assert.ok(!add.matches(":disabled")));
	assert.equal(option.getAttribute("aria-selected"), "true");
	await user.click(add);
	await waitFor(() => assert.equal(settings().repos.length, LIMIT));
	await user.dblClick(available.getByRole("option", { name: "team/one" }));
	assert.equal(attempts, 2);
});
it("does not render a refused tracker", async (test) => {
	await mount(test, false, true);
	await waitFor(() => assert.match(document.body.textContent ?? "", /Only Pi owners/));
	assert.ok(!document.querySelector("table"));
});

it("opens dashboards without requests and lists repositories only on preferences entry or explicit reload", async (test) => {
	const calls: string[] = [];
	const { page } = await mount(test, false, false, undefined, undefined, calls);
	await waitFor(() => assert.ok(document.querySelector("tbody")));
	page.render(<TrackerPane />);
	fireEvent.click(button("Show 2 more"));
	await waitFor(() => assert.ok(button("Show fewer")));
	assert.deepEqual(calls, []);
	page.render(<TrackerPane preferences />);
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

for (const viewport of [DESKTOP, PHONE]) {
	it(`chooses and saves a personal activity window at ${viewport.width}px`, async (test) => {
		const calls: string[] = [];
		const { page, requested, settings } = await mount(test, false, false, undefined, undefined, calls, {
			both: true,
		});
		await page.behavior.setViewport(viewport, "light");
		const { screen, user } = page;
		await screen.findByRole("table", { name: "Open changes in team/one · Last 24 hours" });
		assert.equal(screen.queryByRole("region", { name: "team/quiet" }), null);
		assert.deepEqual(requested, []);
		const pick = await screen.findByRole("combobox", { name: /Show activity from/ });
		pick.focus();
		await user.keyboard("{Enter}");
		await screen.findByRole("option", { name: "Last 7 days" });
		await user.keyboard("{End}{Enter}");
		await screen.findByRole("table", { name: "Open changes in team/one · Last 7 days" });
		assert.deepEqual(await page.readPreference(FreshnessPreference), { version: 1, value: "7d" });
		const quiet = within(await screen.findByRole("region", { name: "team/quiet" }));
		assert.ok(quiet.getByRole("link", { name: /Old work/ }));
		assert.ok(quiet.getByRole("slider", { name: "team/quiet: Stars, last 30 days" }));
		pick.focus();
		await page.behavior.setViewport(viewport, "dark");
		assert.equal(document.activeElement === pick, true);
		await user.keyboard("{Enter}{Home}{Enter}");
		await screen.findByRole("table", { name: "Open changes in team/one · Last hour" });
		assert.equal(screen.queryByRole("region", { name: "team/quiet" }), null);
		assert.deepEqual(await page.readPreference(FreshnessPreference), { version: 1, value: "1h" });
		assert.deepEqual(requested, ["7d"]);
		assert.deepEqual(calls, ["list"]);
		assert.deepEqual(settings(), {
			repos: ["team/one", "team/quiet", "team/second"],
			start: 0,
			end: 0,
			enabled: true,
		});
	});
}

for (const status of ["loading", "unavailable"] as const) {
	it(`ages paused activity out of the 24-hour fallback while wide history is ${status}`, async (test) => {
		const gate = Promise.withResolvers<void>();
		const calls: string[] = [];
		const browserWindow: Window = window;
		const realInterval = browserWindow.setInterval;
		const ticks = new Set<() => void>();
		browserWindow.setInterval = (handler, delay, ...args) => {
			if (delay === 30_000 && typeof handler === "function") ticks.add(() => handler(...args));
			return realInterval.call(browserWindow, handler, delay, ...args);
		};
		try {
			const { page, sampledAt } = await mount(test, false, false, undefined, undefined, calls, {
				fallback: status === "loading" ? gate.promise : "unavailable",
			});
			const { screen } = page;
			await screen.findByText(/Schedule paused/);
			await page.behavior.setPreference(FreshnessPreference, "7d");
			await screen.findByText(
				status === "loading" ? /Loading activity for the selected window/ : /Could not load the selected window/,
			);
			const quiet = within(await screen.findByRole("region", { name: "team/quiet" }));
			assert.ok(quiet.getByRole("link", { name: /Old work/ }));
			assert.ok(ticks.size > 0, "a pane age tick is registered");
			const clock = test.mock.method(Date, "now", () => sampledAt + 60_001);
			try {
				for (const tick of [...ticks]) tick();
			} finally {
				clock.mock.restore();
			}
			await waitFor(() => assert.equal(screen.queryByRole("region", { name: "team/quiet" }) === null, true), {
				onTimeout: (error) => error,
			});
			assert.ok(screen.getByRole("table", { name: "Open changes in team/one · Last 24 hours" }));
			assert.deepEqual(calls, []);
		} finally {
			browserWindow.setInterval = realInterval;
			gate.resolve();
		}
	});
}
