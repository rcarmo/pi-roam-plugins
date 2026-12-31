// catalogue-test: preferences
// roam-test: server shared/test/scheme.node.ts
// roam-test: server plugins/gitea/test/parity.node.ts
// Renders GitHub Tracker (the reference) and Gitea Tracker side by side from the same synthetic data at equal
// pane widths, in one Chromium page, so their geometry can be compared directly. TRACKER_PARITY=<dir> saves
// matched-scale screenshots and a measurement report; the assertions run either way.
import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { DESKTOP, ids } from "@earendil-works/pi-roam/v1/testing";
import { waitFor } from "@testing-library/dom";
import { type CSSProperties, useState } from "react";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { fixturePage } from "../../../shared/test/component.ts";
import githubWeb, { Dashboard as GithubDashboard } from "../../github/web.tsx";
import { CommentReviews } from "../comments-contract.ts";
import { DAY, type Snapshot } from "../contract.ts";
import web, { Dashboard as GiteaDashboard } from "../web.tsx";
import { saveParityReport, saveParityShot } from "./parity.node.ts";

const session = ids.session("tracker-parity");
const conversation = ids.conversation("1");
const now = Date.now();
const minute = 60_000;
const sha = (n: number) => `${n}a1b2c3d4e5`.padEnd(40, "0");
// Typical counts, and long compact counts ("12.4K") that test how the chart readings wrap.
const history = (scale: number) =>
	Array.from({ length: 30 }, (_, i) => ({
		day: Math.floor(now / DAY) * DAY - (29 - i) * DAY,
		stars: (120 + Math.floor(i / 3)) * scale,
		observed: true,
		issues: ((i * 5) % 4) * scale,
		pulls: (i % 3) * scale,
		commits: ((i * 7) % 11) * scale,
	}));
const days = history(1);
const ready = { status: "ready" as const, at: now };
// One representative tracker: a public repository with every row kind and a history-only private one that both panes omit.
const state: Snapshot = {
	settings: { repos: ["team/activity", "team/private"], enabled: true, start: 0, end: 0 },
	settingsRevision: 0,
	selectionRevision: 0,
	zone: "UTC",
	last: now - 4 * minute,
	busy: false,
	failed: [],
	origin: "https://forge.example",
	account: "operator",
	binding: "parity",
	rateUntil: 0,
	customCa: false,
	rows: [
		{
			name: "team/activity",
			at: now,
			active: now - 3 * minute,
			partial: false,
			clipped: false,
			description: "",
			website: "",
			public: true,
			days,
			items: [
				{
					pr: true,
					number: 128,
					title: "Keep refresh, selection and the repository activity pane responsive with long titles",
					created: now - 20 * minute,
					updated: now - 3 * minute,
					state: "open",
					comments: 4,
				},
				{
					pr: false,
					number: 1042,
					title: "Clarify when a scheduled refresh is paused",
					created: now - 2 * DAY,
					updated: now - 47 * minute,
					state: "closed",
					comments: 12,
				},
				{
					pr: true,
					number: 7,
					title: "Bound requests",
					created: now - 3 * DAY,
					updated: now - 5 * 60 * minute,
					state: "merged",
					comments: 1,
				},
			],
			code: { commits: ready, pushes: ready },
			commits: {
				branch: "main",
				rows: [
					{
						sha: sha(1),
						title: "Bound refresh requests to the hourly window",
						author: "alex",
						at: now - 9 * minute,
					},
					{ sha: sha(2), title: "Fix narrow toolbar wrapping", author: "sam", at: now - 2 * 60 * minute },
				],
			},
			pushes: {
				rows: [
					{ id: 1, branch: "main", author: "alex", at: now - 8 * minute, count: 2 },
					{ id: 2, branch: "feature/narrow-pane-tables", author: "sam", at: now - 70 * minute, count: 5 },
				],
				limited: false,
			},
			releases: [{ id: 3, tag: "v1.4.0", title: "Tabular activity", at: now - 6 * 60 * minute }],
		},
		{
			name: "team/private",
			at: now,
			active: now - 2 * DAY,
			partial: false,
			clipped: false,
			description: "",
			website: "",
			public: false,
			days,
			items: [],
			code: { commits: ready, pushes: ready },
			commits: { branch: "main", rows: [] },
			pushes: { rows: [], limited: false },
		},
	],
};

const withDays = (scale: number): Snapshot => ({
	...state,
	rows: state.rows.map((row) => ({ ...row, days: history(scale) })),
});

// The coding area's side view (`.areaView`): padded column, the tracker scrolls itself.
const pane = (width: number, gutter: number): CSSProperties => ({
	display: "flex",
	flexDirection: "column",
	flex: "none",
	boxSizing: "border-box",
	inlineSize: `${width}px`,
	blockSize: "1000px",
	padding: "var(--semantic-dimension-space-padding-small) var(--semantic-dimension-space-padding-small)",
	// --hide-scrollbars removes the classic scrollbar; the gutter stands in for one where the report asks.
	paddingInlineEnd: `calc(var(--semantic-dimension-space-padding-small) + ${gutter}px)`,
	outline: "1px solid var(--semantic-color-border-secondary)",
	background: "var(--semantic-color-background-canvas)",
});

type Box = [number, number, number, number];
const near = (a: number, b: number, tolerance = 1) => Math.abs(a - b) <= tolerance;
function measure(root: HTMLElement) {
	const base = root.getBoundingClientRect();
	const box = (node: Element | null | undefined): Box | null => {
		if (!node) return null;
		const { x, y, width, height } = node.getBoundingClientRect();
		return [x - base.x, y - base.y, width, height].map((n) => Math.round(n)) as Box;
	};
	const view = root.firstElementChild as HTMLElement;
	const bar = view.firstElementChild as HTMLElement;
	const group = view.querySelector("section")!;
	const charts = group.querySelector("input[type=range]")!.closest(":has(> small)")!;
	const groups = [...view.querySelectorAll(":scope > div > section")].map((section) =>
		[...section.querySelectorAll("input[type=range]")].map((node) => box(node.closest("div:has(> svg)") ?? node)!),
	);
	// The first table is the issue and pull request list (a list in older Gitea Tracker builds, for before shots).
	const work = group.querySelector("table, ul");
	const rows = work ? [...work.querySelectorAll(":scope > tbody > tr:first-child, :scope > li")] : [];
	const cells = (row: Element) => ({
		row: box(row),
		number: box(row.querySelector("small")),
		// GitHub Tracker links the number with the title; Gitea Tracker links the title alone.
		title: box(row.querySelector("a > span:last-child") ?? row.querySelector("a")),
		age: box(row.querySelector("time")),
		share: box(row.querySelector('button[aria-label^="Send to Agent"]')),
	});
	const commits = [...group.querySelectorAll('table[aria-labelledby$="-commits"] tbody > tr:first-child')].map(
		(row) => ({
			hash: box(row.querySelector("code")),
			message: box(row.querySelector("code + span")),
			diff: box(row.querySelector('button[aria-label^="Diff for commit"]')),
			row: box(row),
		}),
	);
	return {
		container: view.clientWidth,
		overflow: Math.max(
			view.scrollWidth - view.clientWidth,
			...[...view.querySelectorAll("section")].map((n) => n.scrollWidth - n.clientWidth),
		),
		bar: box(bar),
		barText: bar.textContent,
		heading: box(group.querySelector("h2")),
		charts: box(charts),
		sparklines: groups,
		rows: rows.map(cells),
		commits,
	};
}
type Measure = ReturnType<typeof measure>;

/** What a person should see the same in both trackers at one width. */
function compare(github: Measure, gitea: Measure, where: string) {
	assert.equal(gitea.container, github.container, where);
	assert.deepEqual(gitea.bar, github.bar, `${where}: toolbar`);
	assert.equal(gitea.barText, github.barText, `${where}: toolbar text`);
	assert.deepEqual(gitea.heading, github.heading, `${where}: repository heading`);
	assert.equal(gitea.overflow <= 0 && github.overflow <= 0, true, `${where}: no sideways scrolling`);
	for (const pane of [github, gitea]) {
		for (const charts of pane.sparklines) {
			// Every sparkline of a repository starts on the same line, whatever its reading's length.
			assert.ok(
				charts.every((chart) => near(chart[1], charts[0]![1])),
				`${where}: sparklines level ${JSON.stringify(charts)}`,
			);
		}
	}
	const narrowest = (pane: Measure) => Math.min(...pane.sparklines[0]!.map((chart) => chart[2]));
	// Four charts keep at least GitHub Tracker's three-chart width once there is room for the stacked readings.
	if (github.container >= 496) assert.ok(narrowest(gitea) >= narrowest(github) * 0.7, `${where}: sparkline width`);
	github.rows.forEach((row, index) => {
		const other = gitea.rows[index]!;
		// Ages and the share action sit in the same columns.
		assert.ok(near(other.age![0] + other.age![2], row.age![0] + row.age![2]), `${where}: age column ${index}`);
		assert.ok(
			near(other.share![0] + other.share![2], row.share![0] + row.share![2]),
			`${where}: share column ${index}`,
		);
		if (github.container >= 608) {
			// One line per row, the title in GitHub Tracker's column.
			assert.equal(other.row![3], row.row![3], `${where}: row height ${index}`);
			assert.ok(near(other.title![0], row.title![0]), `${where}: title column ${index}`);
		}
	});
	for (const commit of gitea.commits) {
		// The message stays beside its hash and the diff action level with the row.
		assert.ok(commit.message![0] >= commit.hash![0] + commit.hash![2], `${where}: message beside hash`);
		assert.ok(commit.message![1] < commit.hash![1] + commit.hash![3], `${where}: message level with hash`);
		assert.ok(commit.diff![1] < commit.hash![1] + commit.hash![3], `${where}: diff level with hash`);
		assert.ok(commit.diff![0] >= commit.message![0], `${where}: diff after message`);
	}
}

it("lays out GitHub and Gitea Tracker panes alike at the same pane widths", async (test) => {
	const page = await fixturePage(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Parity" }],
			},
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
			facets: [
				{ name: "rcarmo.github", facet: githubWeb },
				{ name: "rcarmo.gitea", facet: web },
			],
			serve: [
				sendStandIn(session, undefined, true),
				{
					serve: (host) =>
						host.serve(
							CommentReviews,
							() => ({
								pending: constant([]),
								preview: async () => null,
								cancel: async () => false,
								approve: async () => "refused",
							}),
							{ admit: () => constant(allow({})) },
						),
				},
			],
			viewport: DESKTOP,
			colorScheme: "light",
		},
		context,
	);
	test.after(() => page.close(context));
	const target = { session, conversation };
	const client = {} as never;
	let width = 320;
	let gutter = 0;
	let setData: (next: Snapshot) => void = () => undefined;
	const panes = () => [...document.querySelectorAll<HTMLElement>("[data-parity]")];
	function Panes() {
		const [data, set] = useState(state);
		setData = set;
		return (
			<div style={{ display: "flex", gap: 16, padding: 8, alignItems: "start" }}>
				<div data-parity="github" style={pane(width, gutter)}>
					<GithubDashboard client={client} state={data as never} target={target} />
				</div>
				<div data-parity="gitea" style={pane(width, gutter)}>
					<GiteaDashboard client={client} state={data} target={target} />
				</div>
			</div>
		);
	}
	page.render(<Panes />);
	await waitFor(() => assert.equal(document.querySelectorAll("input[type=range]").length, 3 + 4));
	// Both panes offer the same row action for a public repository's items.
	await waitFor(() =>
		assert.deepEqual(
			panes().map((node) => node.querySelectorAll('button[aria-label^="Send to Agent"]').length),
			[3, 3],
		),
	);
	await document.fonts.ready;
	const settle = async () => {
		await new Promise(requestAnimationFrame);
		await new Promise(requestAnimationFrame);
	};
	const resize = async (next: number, nextGutter = 0) => {
		width = next;
		gutter = nextGutter;
		for (const node of panes()) Object.assign(node.style, pane(width, gutter));
		await settle();
	};
	const report: unknown[] = [];
	const failures: string[] = [];
	for (const scale of [1, 97]) {
		setData(withDays(scale));
		await settle();
		for (const scheme of ["light", "dark"] as const) {
			for (const [outer, scroll] of [
				[280, 0],
				[320, 0],
				[360, 0],
				[390, 0],
				[420, 0],
				[480, 0],
				[507, 0],
				[508, 0],
				[527, 15],
				[560, 0],
				[619, 0],
				[620, 0],
				[640, 15],
				[720, 0],
				[780, 0],
				[900, 0],
			] as const) {
				await page.behavior.setViewport({ ...DESKTOP, width: 2 * outer + 40, height: 1020 }, scheme);
				await resize(outer, scroll);
				const [github, gitea] = panes().map(measure) as [Measure, Measure];
				report.push({ scale, scheme, outer, scroll, github, gitea });
				try {
					compare(github, gitea, `${outer}px${scroll ? " + scrollbar" : ""} ${scheme} ×${scale}`);
				} catch (error) {
					failures.push((error as Error).message);
				}
				if (!scroll && [280, 320, 390, 480, 508, 620, 720, 900].includes(outer))
					await saveParityShot(`${outer}-${scheme}${scale > 1 ? "-long" : ""}`);
			}
		}
	}
	await saveParityReport("report", JSON.stringify(report, null, 1));
	assert.deepEqual(failures, []);
	// GitHub Tracker shows the share action on row hover or keyboard focus; a fine pointer hides it otherwise.
	await resize(390);
	for (const node of panes()) {
		const share = node.querySelector<HTMLButtonElement>('button[aria-label^="Send to Agent"]')!;
		const opacity = () => getComputedStyle(share).opacity;
		assert.equal(opacity(), "0", node.dataset.parity);
		share.focus();
		await settle();
		assert.equal(opacity(), "1", node.dataset.parity);
		await page.behavior.setViewport({ ...DESKTOP, width: 820, height: 1020 }, "dark");
		assert.ok(document.activeElement === share, `${node.dataset.parity}: focus survives the theme change`);
		assert.equal(opacity(), "1", node.dataset.parity);
		await page.behavior.setViewport({ ...DESKTOP, width: 820, height: 1020 }, "light");
		share.blur();
	}
	// Gitea's Details disclosure stays visible: it is not a hover action.
	const details = panes()[1]!.querySelector<HTMLButtonElement>('button[aria-label^="Details:"]')!;
	assert.equal(getComputedStyle(details).opacity, "1");
	assert.equal(details.title, "Show details");
	assert.equal(details.getAttribute("aria-expanded"), "false");
});
