import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { invalid } from "@earendil-works/pi-roam/v1";
import { api, type Cli } from "./api.ts";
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
	private reloadAfter = 0;
	private cache: CachedRepo[] = [];
	private prunedAt = 0;
	private readonly cli: Cli;
	private listing?: Promise<string[]>;
	private inFlight = new Set<string>();
	private manualAfter = 0;
	constructor(dir: string, cli?: Cli, now = Date.now()) {
		this.cli = api(cli);
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		this.file = join(dir, "tracker.json");
		const saved = existsSync(this.file)
			? JSON.parse(readFileSync(this.file, "utf8"))
			: { settings: { enabled: true, start: 0, end: 0, repos: [] }, last: 0, cache: [], failed: [] };
		this.cache = saved.cache.map(({ public: _public, ...row }: CachedRepo) => row);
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
		signal?.throwIfAborted();
		const now = Date.now();
		if (!this.listing && now < this.catalogUntil && (!force || now < this.reloadAfter)) return [...this.available];
		// One short-lived job shared by all viewers. Closing the first picker
		// must not cancel another owner's request or start a second listing.
		this.listing ??= this.list(force).finally(() => {
			this.listing = undefined;
		});
		const names = await this.listing;
		signal?.throwIfAborted();
		return names;
	}
	private async list(force: boolean) {
		try {
			const names = await discover(this.cli);
			this.available = new Set(names);
			this.catalogUntil = Date.now() + 60 * 60_000;
			if (force) this.reloadAfter = Date.now() + 30_000;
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
			settings.repos.some(
				(name) =>
					!current.settings.repos.includes(name) && (Date.now() >= this.catalogUntil || !this.available.has(name)),
			)
		)
			throw invalid("args", "Choose repositories from the available list.");

		this.publish(
			{
				...current,
				settings,
				failed: current.failed.filter((name) => keep.has(name)),
			},
			this.cache.filter((row) => keep.has(row.name)),
		);
		for (const name of this.inFlight) if (!keep.has(name)) this.inFlight.delete(name);
		return true;
	}
	async refresh(manual: boolean, signal?: AbortSignal, now = Date.now()) {
		if (this.state.busy) return false;
		this.expire(now);
		const before = this.state;
		if (signal?.aborted || !before.settings.repos.length || (!manual && !due(before.settings, 0, now))) return false;
		const previous = new Map(this.cache.map((row) => [row.name, row]));
		const all = manual || due(before.settings, before.last, now);
		// A new selection needs a first sample. Keep the current hour's results
		// (including failures) for repositories that have already been checked.
		const pending = new Set(
			before.settings.repos.filter((name) => all || (!previous.has(name) && !before.failed.includes(name))),
		);
		if (!pending.size) return false;
		if (manual && now < this.manualAfter) throw invalid("args", "Wait a few seconds before refreshing again.");
		this.inFlight = pending;
		this.publish({ ...before, busy: true }, null, now);
		try {
			const fresh = await collect(pending, now, previous, this.cli, signal);
			if (signal?.aborted) return false;
			const failed: string[] = [];
			const rows: CachedRepo[] = [];
			// Merge with the current selection so removal (even followed by a
			// re-addition) cannot resurrect data from an in-flight request.
			for (const name of this.state.settings.repos) {
				const row = fresh.get(name);
				if (pending.has(name) && row) {
					rows.push(row);
					continue;
				}
				const stale = pending.has(name) || this.state.failed.includes(name);
				if (stale) failed.push(name);
				const old = this.cache.find((r) => r.name === name);
				if (old) rows.push(stale ? { ...old, public: false } : old);
			}
			this.publish({ ...this.state, last: all ? now : before.last, busy: false, failed }, rows, now);
			if (manual) this.manualAfter = now + 5000;
			return true;
		} finally {
			this.inFlight.clear();
			if (this.state.busy) this.publish({ ...this.state, busy: false }, null, now);
		}
	}
}
