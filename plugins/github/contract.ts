import {
	arr,
	bool,
	int,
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
import { githubPlugin } from "./plugin.ts";

export const DAY = 86_400_000;
export const LIMIT = 30;
const hour = int({ min: 0, max: 23 });
export const SettingsSchema = obj({ repos: arr(str(), { max: LIMIT }), enabled: bool(), start: hour, end: hour });
export type Settings = Static<typeof SettingsSchema>;
export const itemFields = { number: int(), pr: bool(), title: str(), updated: int(), created: int() };
const item = obj(itemFields);
export type Item = Static<typeof item>;
const sample = union([int(), nul()]);
export const DailySchema = obj({ day: int(), stars: sample, observed: bool(), issues: sample, pulls: sample });
export type Daily = Static<typeof DailySchema>;
const repo = obj({
	name: str(),
	at: int(),
	active: int(),
	items: arr(item),
	days: arr(DailySchema),
	partial: bool(),
	public: opt(bool()),
});
export type Repo = Static<typeof repo>;
const snapshot = obj({
	settings: SettingsSchema,
	zone: str(),
	last: int(),
	busy: bool(),
	failed: arr(str()),
	rows: arr(repo),
});
export type Snapshot = Static<typeof snapshot>;
export const Tracker = githubPlugin.remote("tracker", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { snapshot },
	methods: {
		discover: method(obj({ force: bool() }), arr(str())),
		configure: method(SettingsSchema, bool()),
		refresh: method(obj({}), bool()),
	},
});

// A live request, not layout state. An old request must not close a tab reopened later.
export const GithubPaneCloseEvent = obj({});
export const GithubPaneClose = githubPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: GithubPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export function recent(rows: readonly Repo[], now: number) {
	return rows
		.filter((row) => row.active >= now - DAY)
		.sort((a, b) => b.active - a.active)
		.map((row) => ({
			...row,
			items: row.items.filter((item) => item.updated >= now - DAY).sort((a, b) => b.updated - a.updated),
		}));
}
