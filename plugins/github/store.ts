import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { invalid } from "@earendil-works/pi-roam/v1";
import { DAY, type Settings, type Snapshot } from "./contract.ts";
import { type CachedRepo, collect, discover, historyStart, overview } from "./github.ts";

export function due({ enabled, repos, start, end }: Settings, last: number, now: number) {
	const time = new Date(now),
		hour = time.getHours();
	const inside = start === end || (start < end ? hour >= start && hour < end : hour >= start || hour < end);
	return (
		enabled &&
		repos.length > 0 &&
		inside &&
		last < now - time.getMinutes() * 60000 - time.getSeconds() * 1000 - time.getMilliseconds()
	);
}

export class Store {
	readonly listeners = new Set<(state: Snapshot) => void>();
	readonly file: string;
	state: Snapshot;
	private available = new Set<string>();
	private catalogUntil = 0;
	private cache: CachedRepo[] = [];
	private prunedAt = 0;
	private readonly github: { collect: typeof collect; discover: typeof discover };
	constructor(dir: string, github = { collect, discover }, now = Date.now()) {
		this.github = github;
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		this.file = join(dir, "tracker.json");
		const saved = existsSync(this.file)
			? JSON.parse(readFileSync(this.file, "utf8"))
			: { settings: { enabled: true, start: 0, end: 0, repos: [] }, last: 0, cache: [], failed: [] };
		this.cache = saved.cache;
		this.state = {
			settings: saved.settings,
			failed: saved.failed,
			last: saved.last,
			busy: false,
			zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
			rows: [],
		};
		this.expire(now);
	}
	private publish(next: Snapshot, cache: CachedRepo[] | null = null, now = Date.now()) {
		if (cache) {
			const { settings, failed, last } = next;
			// Sharing eligibility comes from a successful refresh in this process, never from disk.
			const saved = cache.map(({ public: _public, ...row }) => row);
			writeFileSync(`${this.file}.tmp`, JSON.stringify({ settings, failed, last, cache: saved }), { mode: 0o600 });
			renameSync(`${this.file}.tmp`, this.file);
			this.cache = cache;
		}
		this.state = {
			...next,
			rows: this.cache.filter((row) => row.active >= now - DAY).map((row) => overview(row, now)),
		};
		for (const listener of this.listeners) listener(this.state);
	}
	// Local housekeeping also runs with hourly network checks switched off.
	private expire(now: number) {
		if (now >= this.catalogUntil) this.available.clear();
		const start = historyStart(now);
		if (this.prunedAt === start) return;
		const cache = this.cache
			.filter((row) => row.at >= start)
			.map((row) => ({
				...row,
				active: row.active >= start ? row.active : 0,
				days: row.days.filter((day) => day.day >= start),
				work: row.work.filter((item) => item.updated >= start),
			}));
		const changed =
			cache.length !== this.cache.length ||
			cache.some(
				(row, i) =>
					row.days.length !== this.cache[i]?.days.length ||
					row.work.length !== this.cache[i]?.work.length ||
					row.active !== this.cache[i]?.active,
			);
		this.publish(this.state, changed ? cache : null, now);
		this.prunedAt = start;
	}
	async discover(signal?: AbortSignal, force = false) {
		if (!force && Date.now() < this.catalogUntil) return [...this.available];
		try {
			const names = await this.github.discover(undefined, signal);
			this.available = new Set(names);
			this.catalogUntil = Date.now() + 60 * 60_000;
			return names;
		} catch {
			throw invalid("args", "Cannot list repositories. Check gh auth status and GitHub access on this Pi.");
		}
	}
	configure(settings: Settings) {
		const keep = new Set(settings.repos);
		const current = this.state;
		if (
			keep.size !== settings.repos.length ||
			settings.repos.some((name) => !this.available.has(name) && !current.settings.repos.includes(name))
		)
			throw invalid("args", "Choose repositories from the available list.");
		const added = settings.repos.some((name) => !current.settings.repos.includes(name));
		this.publish(
			{
				...current,
				settings,
				last: added ? 0 : current.last,
				failed: current.failed.filter((name) => keep.has(name)),
			},
			this.cache.filter((row) => keep.has(row.name)),
		);
		return true;
	}
	async refresh(manual: boolean, signal?: AbortSignal, now = Date.now()) {
		if (this.state.busy) return false;
		this.expire(now);
		const before = this.state;
		if (!before.settings.repos.length || (!manual && !due(before.settings, before.last, now))) return false;
		this.publish({ ...before, busy: true }, null, now);
		const rows: CachedRepo[] = [],
			failed: string[] = [];
		try {
			for (const name of before.settings.repos) {
				if (signal?.aborted) return false;
				if (!this.state.settings.repos.includes(name)) continue;
				const old = this.cache.find((row) => row.name === name);
				try {
					rows.push(await this.github.collect(name, now, old, signal));
				} catch {
					failed.push(name);
					if (old) rows.push(old);
				}
			}
			if (signal?.aborted) return false;
			const keep = (name: string) => this.state.settings.repos.includes(name);
			this.publish(
				{
					...this.state,
					last: this.state.settings.repos.some((name) => !before.settings.repos.includes(name)) ? 0 : now,
					busy: false,
					failed: failed.filter(keep),
				},
				rows.filter((row) => keep(row.name)),
				now,
			);
			return true;
		} finally {
			if (this.state.busy) this.publish({ ...this.state, busy: false }, null, now);
		}
	}
}
