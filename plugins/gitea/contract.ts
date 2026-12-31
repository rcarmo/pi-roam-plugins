import {
	arr,
	bool,
	evolve,
	int,
	lit,
	method,
	nul,
	obj,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { giteaPlugin } from "./plugin.ts";

const displayPreference = (key: string) =>
	giteaPlugin.preference<boolean>(`show-${key}`, { version: 1, schema: bool(), default: true });
export const GiteaStarsPreference = displayPreference("stars");
export const GiteaIssuesPreference = displayPreference("issues");
export const GiteaPullsPreference = displayPreference("pull-requests");
export const GiteaCommitsPreference = displayPreference("commits");
export const GiteaCommitChartPreference = displayPreference("commit-chart");

export const DAY = 86_400_000;
export const LIMIT = 30;
const hour = int({ min: 0, max: 23 });
const settingsFields = { repos: arr(str({ max: 201 }), { max: LIMIT }), enabled: bool(), start: hour, end: hour };
const settings = obj(settingsFields);
const binding = str({ max: 64 });
export type Settings = Static<typeof settings>;
export const ACTIVITY_LIMIT = 5;
export const DETAIL_LIMIT = 12;
export const DIFF_BYTES = 128 * 1024;
export const DIFF_LINES = 2000;
const count = int({ min: 0 });
const itemState = union([lit("open"), lit("closed"), lit("draft"), lit("merged")]);
const item = obj({
	number: int(),
	pr: bool(),
	title: str(),
	updated: int(),
	created: int(),
	state: opt(itemState),
	comments: opt(count),
});
export type Item = Static<typeof item>;
const commits = obj({
	branch: str({ max: 1024 }),
	rows: arr(obj({ sha: str({ max: 64 }), author: opt(str({ max: 100 })), title: str({ max: 280 }), at: int() }), {
		max: ACTIVITY_LIMIT,
	}),
});
const pushes = obj({
	rows: arr(
		obj({ id: int({ min: 1 }), branch: str({ max: 1024 }), author: opt(str({ max: 100 })), count, at: int() }),
		{ max: ACTIVITY_LIMIT },
	),
	limited: bool(),
});
export type Pushes = Static<typeof pushes>;
const feed = obj({
	status: union([lit("ready"), lit("failed"), lit("unavailable"), lit("no-code"), lit("no-branch"), lit("empty")]),
	at: opt(int()), // last successful read; preserved only for retryable failures
});
export type Feed = Static<typeof feed>;
const codeActivity = obj({ commits: feed, pushes: feed });
export type CodeActivity = Static<typeof codeActivity>;
const releases = arr(obj({ id: int(), tag: str({ max: 280 }), title: str({ max: 280 }), at: int() }), {
	max: ACTIVITY_LIMIT,
});
export type Commits = Static<typeof commits>;
export type Releases = Static<typeof releases>;
const selection = obj({ binding, repo: str({ max: 201 }), number: int({ min: 1 }), pr: bool() });
export type Selection = Static<typeof selection>;
// Owner browsing beyond the recent window: one bounded page per explicit
// request, never polled. The page cap keeps a single browse session finite.
export const BROWSE_PAGE_SIZE = 25;
export const BROWSE_MAX_PAGE = 100;
const browseQuery = obj({
	binding,
	repo: str({ max: 201 }),
	kind: union([lit("all"), lit("issues"), lit("pulls")]),
	state: union([lit("all"), lit("open"), lit("closed")]),
	page: int({ min: 1, max: BROWSE_MAX_PAGE }),
});
export type BrowseQuery = Static<typeof browseQuery>;
const browsePage = obj({
	repo: obj({
		name: str({ max: 201 }),
		// Authenticated visibility only; never a public-sharing decision.
		visibility: union([lit("public"), lit("internal"), lit("private"), lit("unknown")]),
		archived: bool(),
		description: str({ max: 1000 }),
		website: str({ max: 2048 }),
		defaultBranch: opt(str({ max: 1024 })),
		openIssues: opt(count),
		stars: opt(count),
	}),
	items: arr(item, { max: BROWSE_PAGE_SIZE }),
	page: int({ min: 1, max: BROWSE_MAX_PAGE }),
	hasNext: bool(),
	total: opt(count),
});
export type BrowsePage = Static<typeof browsePage>;
const diffTarget = union([
	obj({ binding, repo: str({ max: 201 }), pull: int({ min: 1 }) }),
	obj({ binding, repo: str({ max: 201 }), commit: str({ min: 40, max: 64 }) }),
]);
export type DiffTarget = Static<typeof diffTarget>;
const gitRef = obj({ ref: opt(str({ max: 1024 })), sha: opt(str({ max: 64 })), repo: opt(str({ max: 201 })) });
const details = obj({
	pull: opt(
		obj({
			base: opt(gitRef),
			head: opt(gitRef),
			mergeBase: opt(str({ max: 64 })),
			files: opt(count),
			additions: opt(count),
			deletions: opt(count),
		}),
	),
	description: str({ max: 4000 }),
	comments: opt(
		obj({
			rows: arr(obj({ id: int(), author: opt(str({ max: 100 })), body: str({ max: 1200 }), at: int() }), {
				max: DETAIL_LIMIT,
			}),
			total: opt(count),
		}),
	),
	reviews: opt(
		obj({
			rows: arr(
				obj({
					id: int(),
					author: opt(str({ max: 100 })),
					state: str({ max: 40 }),
					at: opt(int()),
					comments: opt(count),
					dismissed: bool(),
				}),
				{ max: DETAIL_LIMIT },
			),
			total: opt(count),
		}),
	),
	files: opt(
		obj({
			rows: arr(
				obj({
					name: str({ max: 512 }),
					status: opt(str({ max: 40 })),
					additions: opt(count),
					deletions: opt(count),
				}),
				{ max: DETAIL_LIMIT },
			),
			total: opt(count),
		}),
	),
});
export type ItemDetails = Static<typeof details>;
const sample = union([int(), nul()]);
// Older caches have no commit samples; the chart shows them as gaps until the next refresh.
const daily = obj({ day: int(), stars: sample, observed: bool(), issues: sample, pulls: sample, commits: opt(sample) });
export type Daily = Static<typeof daily>;
const repo = obj({
	name: str(),
	at: int(),
	active: int(),
	items: arr(item),
	commits: opt(commits),
	pushes: opt(pushes),
	code: opt(codeActivity),
	releases: opt(releases),
	days: arr(daily),
	partial: bool(),
	clipped: bool(),
	public: opt(bool()),
	description: str(),
	website: str(),
});
export type Repo = Static<typeof repo>;
const snapshotFields = {
	settings,
	settingsRevision: int({ min: 0 }),
	zone: str(),
	last: int(),
	busy: bool(),
	failed: arr(str()),
	rows: arr(repo),
	origin: str(),
	account: str(),
	binding: str(),
	rateUntil: int(),
	customCa: bool(),
};
const snapshot = obj(snapshotFields);
// Keep the released v1 contract for panes that are still open during an upgrade.
export const Tracker = giteaPlugin.remote("tracker", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { snapshot },
	methods: {
		connect: method(
			obj({ origin: str({ max: 300 }), token: str({ min: 1, max: 4096 }), binding, allowInsecureTls: bool() }),
			bool(),
		),
		disconnect: method(obj({ binding }), bool()),
		write: method(
			obj({
				binding: str({ max: 64 }),
				kind: union([lit("create"), lit("fork"), lit("edit")]),
				owner: str({ min: 1, max: 100 }),
				name: str({ min: 1, max: 100 }),
				source: opt(str({ max: 201 })),
				description: opt(str({ max: 255 })),
				website: opt(str({ max: 2048 })),
				expectedDescription: opt(str({ max: 2048 })),
				expectedWebsite: opt(str({ max: 2048 })),
			}),
			str(),
		),
		checkPublic: method(selection, bool()),
		details: method(selection, details),
		diff: method(diffTarget, str({ max: DIFF_BYTES })),
		discover: method(obj({ force: bool() }), arr(str())),
		configure: method(obj({ ...settingsFields, binding, revision: int({ min: 0 }) }), bool()),
		refresh: method(obj({}), bool()),
	},
});

const snapshotV2 = obj({ ...snapshotFields, selectionRevision: int({ min: 0 }) });
export type Snapshot = Static<typeof snapshotV2>;
export const TrackerV2 = evolve(Tracker, (tracker) =>
	tracker.state("snapshot", snapshotV2).addMethod("browse", browseQuery, browsePage),
);

// A live request, not layout state. An old request must not close a tab reopened later.
export const GiteaPaneCloseEvent = obj({});
export const GiteaPaneClose = giteaPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: GiteaPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export function recentActivity(row: Repo, now: number): Repo {
	return {
		...row,
		items: row.items.filter((item) => item.updated >= now - DAY),
		...(row.commits && { commits: { ...row.commits, rows: row.commits.rows.filter(({ at }) => at >= now - DAY) } }),
		...(row.pushes && { pushes: { ...row.pushes, rows: row.pushes.rows.filter(({ at }) => at >= now - DAY) } }),
		...(row.releases && { releases: row.releases.filter(({ at }) => at >= now - DAY) }),
	};
}

export function recent(rows: readonly Repo[], now: number) {
	return rows
		.filter((row) => row.active >= now - DAY)
		.sort((a, b) => b.active - a.active)
		.map((row) => recentActivity(row, now));
}
