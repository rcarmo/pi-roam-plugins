import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { invalid, type PersonId, PluginError, type SessionId } from "@earendil-works/pi-roam/v1";
import type { Sealed } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	ApiError,
	type Collected,
	type CommentTarget,
	GiteaApi,
	inspectCertificate,
	normalizeOrigin,
	type Trust,
	type Write,
} from "./api.ts";
import {
	COMMENT_LIMIT,
	COMMENT_QUEUE_LIMIT,
	COMMENT_TTL,
	type CommentInput,
	type CommentOutcome,
	type CommentPreview,
	literalCommentText,
	type PendingComment,
} from "./comments-contract.ts";
import {
	type BrowsePage,
	type BrowseQuery,
	DAY,
	type Daily,
	type DiffTarget,
	type Feed,
	type Repo,
	recentActivity,
	type Selection,
	type Settings,
	type Snapshot,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { giteaPlugin } from "./plugin.ts";
import { operatorCa } from "./trust.ts";

export type Vault = { seal(value: Uint8Array): Promise<Sealed>; unseal(value: Sealed): Promise<Uint8Array> };
type Connection = { origin: string; account: string; binding: string; sealed: Sealed; ca?: string };
type Disk = {
	connection: Connection | null;
	settings: Settings;
	settingsRevision: number;
	activityVersion?: number;
	last: number;
	rows: Repo[];
	failed: string[];
};
type Client = Pick<
	GiteaApi,
	| "account"
	| "collect"
	| "discover"
	| "write"
	| "publicItem"
	| "browse"
	| "details"
	| "diff"
	| "commentTarget"
	| "postComment"
	| "validateCommentText"
> & {
	readonly rateUntil?: number;
};
export type CommentAccess = {
	readonly session: SessionId;
	readonly agent: string;
	readonly label: string;
	readonly signal: AbortSignal;
	allowed(): boolean;
	fresh(): Promise<boolean>;
	close(): void;
};
type CommentScope = Readonly<{ binding: string; selection: number; repo: string }>;
type ReviewedComment = Readonly<{ reviewer: PersonId; access: CommentAccess; target: CommentTarget }>;
type PendingProposal = Readonly<{
	id: string;
	input: Readonly<CommentInput>;
	scope: CommentScope;
	requester: CommentAccess;
	expires: number;
	timer: ReturnType<typeof setTimeout>;
	reviews: Map<string, ReviewedComment>;
}>;
const sameCommentTarget = (a: CommentTarget, b: CommentTarget) =>
	(Object.keys(a) as (keyof CommentTarget)[]).every((key) => a[key] === b[key]);
const hour = 3_600_000;
const ACTIVITY_VERSION = 1;
const defaults = (): Settings => ({ repos: [], enabled: true, start: 0, end: 0 });
const zero = (): Disk => ({
	connection: null,
	settings: defaults(),
	settingsRevision: 0,
	activityVersion: ACTIVITY_VERSION,
	last: 0,
	rows: [],
	failed: [],
});
const keyFor = (name: string) => name.toLowerCase();
const metadataConflict = () =>
	new PluginError(
		giteaPlugin.id("metadata-conflict"),
		"Repository metadata changed. Review the current values before saving.",
		{ message: messages.message("editConflict") },
	);
const utcDay = (at: number) => Math.floor(at / DAY) * DAY;

export function due({ enabled, repos, start, end }: Settings, last: number, now: number) {
	const time = new Date(now);
	const h = time.getHours();
	const inside = start === end || (start < end ? h >= start && h < end : h >= start || h < end);
	// Subtract elapsed minutes rather than rounding epoch time; schedules follow local DST and fractional offsets.
	const boundary = now - time.getMinutes() * 60_000 - time.getSeconds() * 1000 - time.getMilliseconds();
	return enabled && repos.length > 0 && inside && (!last || last < boundary);
}

export function rowFor(now: number, find: Collected, previous?: Repo): Repo {
	const today = utcDay(now);
	const prior = new Map(previous?.days.map((day) => [day.day, day]));
	const days: Daily[] = Array.from({ length: 30 }, (_, index) => {
		const day = today - (29 - index) * DAY;
		const old = prior.get(day);
		const stars = day === today ? find.stars : (old?.stars ?? null);
		const observed = day === today ? find.stars !== null : (old?.observed ?? false);
		const created = find.items.filter((item) => utcDay(item.created) === day);
		return {
			day,
			stars,
			observed,
			issues: find.partial ? null : created.filter((item) => !item.pr).length,
			pulls: find.partial ? null : created.filter((item) => item.pr).length,
			commits: find.commitTimes ? find.commitTimes.filter((at) => utcDay(at) === day).length : null,
		};
	});
	const commits = find.code.commits.status === "failed" ? previous?.commits : find.commits;
	const pushes = find.code.pushes.status === "failed" ? previous?.pushes : find.pushes;
	const feed = (current: Feed, last: number | undefined): Feed =>
		current.status === "failed" && last !== undefined ? { ...current, at: last } : current;
	return {
		name: find.repo.name,
		description: find.repo.description,
		website: find.repo.website,
		public: find.repo.public,
		at: now,
		active: Math.max(
			0,
			...find.items.map(({ updated }) => updated),
			...(commits?.rows.map(({ at }) => at) ?? []),
			...(pushes?.rows.map(({ at }) => at) ?? []),
			...(find.releases?.map(({ at }) => at) ?? []),
		),
		partial: find.partial,
		clipped: find.items.length > 300,
		items: find.items.slice(0, 300),
		code: {
			commits: feed(find.code.commits, previous?.code?.commits.at ?? (previous?.commits ? previous.at : undefined)),
			pushes: feed(find.code.pushes, previous?.code?.pushes.at),
		},
		...(commits && { commits }),
		...(pushes && { pushes }),
		...(find.releases && { releases: find.releases }),
		days,
	};
}

export class Store {
	readonly listeners = new Set<(state: Snapshot) => void>();
	readonly file: string;
	readonly #trustFile: string;
	#disk: Disk;
	#busy = false;
	#changing = false;
	#writing = false;
	#reading = 0;
	#listing?: Promise<string[]>;
	#available = new Set<string>();
	#catalogUntil = 0;
	#reloadAfter = 0;
	#manualAfter = 0;
	#rateUntil = 0;
	#selection = 0;
	#comments = new Map<string, PendingProposal>();
	#commentGeneration = new AbortController();
	readonly commentListeners = new Set<() => void>();
	// Items an owner actually saw on a browse page, so older items can be
	// inspected without opening details/diff to arbitrary item numbers.
	// In-memory only, short-lived, and bound to connection + selection.
	#browsed = new Map<string, { binding: string; selection: number; expires: number }>();
	#fresh = new Set<string>();
	#active = new AbortController();
	state: Snapshot;

	readonly #client: (origin: string, token: string, ca?: Trust) => Client;

	constructor(
		dir: string,
		client: (origin: string, token: string, ca?: Trust) => Client = (o, t, ca) => new GiteaApi(o, t, undefined, ca),
		now = Date.now(),
	) {
		this.#client = client;
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		this.file = join(dir, "tracker.json");
		this.#trustFile = join(dir, "trust.json");
		try {
			this.#disk = JSON.parse(readFileSync(this.file, "utf8"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			this.#disk = zero();
		}
		this.state = this.#snapshot(now);
	}

	#snapshot(now: number): Snapshot {
		const { connection, settings, last, failed, rows } = this.#disk;
		return {
			origin: connection?.origin ?? "",
			account: connection?.account ?? "",
			binding: connection?.binding ?? "",
			settings,
			settingsRevision: this.#disk.settingsRevision ?? 0,
			selectionRevision: this.#selection,
			last,
			failed,
			busy: this.#busy,
			rateUntil: this.#rateUntil,
			customCa: Boolean(connection?.ca),
			zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
			rows: rows
				.filter((row) => row.at >= now - 30 * DAY)
				.map((row) => ({
					...recentActivity(row, now),
					clipped: row.clipped ?? false,
					public: row.public === true && this.#fresh.has(keyFor(row.name)) && now - row.at < hour,
				})),
		};
	}

	#publish(now = Date.now()) {
		this.state = this.#snapshot(now);
		for (const listener of this.listeners) listener(this.state);
	}

	#commit(disk: Disk, now = Date.now()) {
		writeFileSync(`${this.file}.tmp`, JSON.stringify(disk), { mode: 0o600 });
		renameSync(`${this.file}.tmp`, this.file);
		this.#disk = disk;
		this.#publish(now);
	}

	close() {
		this.#active.abort();
		this.#commentGeneration.abort();
		for (const proposal of this.#comments.values()) this.#dropComment(proposal);
	}

	#replace(connection: Connection | null) {
		this.#commit({ ...zero(), connection });
		this.#active.abort();
		this.#active = new AbortController();
		this.#busy = false;
		this.#writing = false;
		this.#listing = undefined;
		this.#available.clear();
		this.#fresh.clear();
		this.#catalogUntil = this.#reloadAfter = this.#manualAfter = this.#rateUntil = 0;
		this.#invalidateSelection();
		this.#publish();
	}

	#invalidateSelection() {
		this.#selection++;
		this.#browsed.clear();
		this.#commentGeneration.abort();
		this.#commentGeneration = new AbortController();
		for (const proposal of this.#comments.values()) this.#dropComment(proposal);
	}

	async connect(
		origin: string,
		token: string,
		vault: Vault,
		binding: string,
		signal?: AbortSignal,
		allowInsecureTls = false,
	) {
		if ((this.#disk.connection?.binding ?? "") !== binding)
			throw invalid("args", "The Gitea connection changed. Open the action again.");
		if (this.#writing || this.#changing) throw invalid("args", "Wait for the current Gitea change to finish.");
		this.#changing = true;
		try {
			const canonical = normalizeOrigin(origin);
			if (!/^[!-~]{1,4096}$/.test(token)) throw new Error("Invalid token");
			const check = signal ? AbortSignal.any([signal, this.#active.signal]) : this.#active.signal;
			const authority = operatorCa(this.#trustFile, canonical);
			const certificate =
				!authority && allowInsecureTls ? (await inspectCertificate(canonical, check)).ca : undefined;
			const client = this.#client(canonical, token, authority ?? certificate);
			const account = await client.account(check);
			if ((this.#disk.connection?.binding ?? "") !== binding)
				throw invalid("args", "The Gitea connection changed. Open the action again.");
			const value = new TextEncoder().encode(JSON.stringify({ origin: canonical, account, token, ca: certificate }));
			try {
				const sealed = await vault.seal(value);
				check.throwIfAborted();
				if ((this.#disk.connection?.binding ?? "") !== binding)
					throw invalid("args", "The Gitea connection changed. Open the action again.");
				this.#replace({ origin: canonical, account, binding: randomUUID(), sealed, ca: certificate });
				if (client.rateUntil && client.rateUntil > Date.now()) {
					this.#rateUntil = client.rateUntil;
					this.#publish();
				}
			} finally {
				value.fill(0);
			}
			return true;
		} catch {
			throw invalid(
				"args",
				"Could not connect to Gitea. Check the HTTPS origin, certificate, token and account access.",
			);
		} finally {
			this.#changing = false;
		}
	}

	disconnect(binding?: string) {
		this.#connection(binding);
		if (this.#writing || this.#changing) throw invalid("args", "Wait for the current Gitea change to finish.");
		this.#replace(null);
		return true;
	}

	#connection(binding?: string) {
		const connection = this.#disk.connection;
		if (!connection || (binding !== undefined && binding !== connection.binding))
			throw invalid("args", "The Gitea connection changed. Open the action again.");
		return connection;
	}

	#connectedClient(connection: Connection, token: string) {
		return this.#client(connection.origin, token, operatorCa(this.#trustFile, connection.origin) ?? connection.ca);
	}

	async #withApi<T>(connection: Connection, vault: Vault, run: (api: Client) => Promise<T>): Promise<T> {
		const bytes = await vault.unseal(connection.sealed);
		try {
			this.#connection(connection.binding);
			const record = JSON.parse(new TextDecoder().decode(bytes));
			if (
				record.origin !== connection.origin ||
				record.account !== connection.account ||
				record.ca !== connection.ca ||
				typeof record.token !== "string"
			)
				throw new Error("Credential binding mismatch");
			const api = this.#connectedClient(connection, record.token);
			try {
				return await run(api);
			} finally {
				if (
					this.#disk.connection?.binding === connection.binding &&
					api.rateUntil &&
					api.rateUntil > this.#rateUntil
				) {
					this.#rateUntil = api.rateUntil;
					this.#publish();
				}
			}
		} finally {
			bytes.fill(0);
		}
	}

	#rate(error: unknown, binding: string) {
		if (error instanceof ApiError && error.kind === "rate" && this.#disk.connection?.binding === binding) {
			this.#rateUntil = Math.max(this.#rateUntil, error.retryAt ?? Date.now() + 60_000);
			this.#publish();
		}
	}

	async discover(vault: Vault, signal?: AbortSignal, force = false) {
		const connection = this.#connection();
		const now = Date.now();
		if (!this.#listing && now < this.#catalogUntil && (!force || now < this.#reloadAfter))
			return [...this.#available];
		if (this.#rateUntil > now)
			throw invalid("args", "Gitea is rate limiting requests. Try again after the listed time.");
		const active = this.#active.signal;
		if (!this.#listing) {
			const job = this.#withApi(connection, vault, (api) => api.discover(active))
				.then((repos) => {
					active.throwIfAborted();
					this.#available = new Set(repos.map(({ name }) => name));
					this.#catalogUntil = Date.now() + hour;
					if (force) this.#reloadAfter = Date.now() + 30_000;
					return [...this.#available];
				})
				.catch((error) => {
					this.#rate(error, connection.binding);
					throw invalid(
						"args",
						"Could not list accessible repositories. Check the Gitea connection and token scopes.",
					);
				})
				.finally(() => {
					if (this.#listing === job) this.#listing = undefined;
				});
			this.#listing = job;
		}
		const names = await this.#listing;
		signal?.throwIfAborted();
		this.#connection(connection.binding);
		return names;
	}

	configure(settings: Settings, binding: string | undefined, revision: number) {
		this.#connection(binding);
		if (revision !== (this.#disk.settingsRevision ?? 0))
			throw invalid("args", "Settings changed. Review the current settings before saving.");
		const keep = new Set(settings.repos.map(keyFor));
		if (
			keep.size !== settings.repos.length ||
			settings.repos.some(
				(name) =>
					!this.#disk.settings.repos.some((tracked) => keyFor(tracked) === keyFor(name)) &&
					(this.#catalogUntil <= Date.now() ||
						![...this.#available].some((available) => keyFor(available) === keyFor(name))),
			)
		)
			throw invalid("args", "Choose repositories from the accessible list.");
		this.#invalidateSelection();
		for (const name of this.#fresh) if (!keep.has(name)) this.#fresh.delete(name);
		this.#commit({
			...this.#disk,
			settings,
			settingsRevision: (this.#disk.settingsRevision ?? 0) + 1,
			rows: this.#disk.rows.filter(({ name }) => keep.has(keyFor(name))),
			failed: this.#disk.failed.filter((name) => keep.has(keyFor(name))),
		});
		return true;
	}

	housekeep(now = Date.now()) {
		const rows = this.#disk.rows.filter((row) => row.at >= now - 30 * DAY).map((row) => recentActivity(row, now));
		if (
			rows.length !== this.#disk.rows.length ||
			rows.some((row, i) => {
				const before = this.#disk.rows[i];
				return (
					row.items.length !== before?.items.length ||
					row.commits?.rows.length !== before?.commits?.rows.length ||
					row.pushes?.rows.length !== before?.pushes?.rows.length ||
					row.releases?.length !== before?.releases?.length
				);
			})
		)
			this.#commit({ ...this.#disk, rows }, now);
	}

	async refresh(manual: boolean, vault: Vault, signal?: AbortSignal, now = Date.now()) {
		this.housekeep(now);
		const before = this.#disk;
		const connection = before.connection;
		if (!connection || this.#busy || (manual && signal?.aborted) || this.#active.signal.aborted) return false;
		if (!before.settings.repos.length) return false;
		if (this.#rateUntil > now) {
			if (manual) throw invalid("args", "Gitea is rate limiting requests. Try again after the listed time.");
			return false;
		}
		// A pre-push cache needs one full collection at the next allowed tick,
		// even if 0.2.0 already refreshed this hour. Record the attempt (not
		// success per feed) so denied or unsupported feeds keep normal pacing.
		const backfill = before.activityVersion !== ACTIVITY_VERSION && due(before.settings, 0, now);
		const all = manual || backfill || due(before.settings, before.last, now);
		const run = all
			? before.settings.repos
			: due(before.settings, 0, now)
				? before.settings.repos.filter(
						(name) =>
							!before.rows.some((row) => keyFor(row.name) === keyFor(name)) &&
							!before.failed.some((failed) => keyFor(failed) === keyFor(name)),
					)
				: [];
		if (!run.length) {
			this.#publish(now);
			return false;
		}
		if (manual && this.#manualAfter > now) throw invalid("args", "Wait a few seconds before refreshing again.");
		if (manual) this.#manualAfter = now + 5000;
		const selection = this.#selection;
		const active = AbortSignal.any([this.#active.signal, AbortSignal.timeout(90_000), ...(signal ? [signal] : [])]);
		this.#busy = true;
		this.#publish(now);
		try {
			const outcome = new Map<string, Collected | "lost" | "failed">();
			try {
				await this.#withApi(connection, vault, async (api) => {
					const pending = [...run];
					await Promise.all(
						Array.from({ length: Math.min(3, pending.length) }, async () => {
							for (let name = pending.shift(); name && !active.aborted; name = pending.shift()) {
								if (this.#rateUntil > now) break;
								try {
									outcome.set(name, await api.collect(name, now, active));
								} catch (error) {
									this.#rate(error, connection.binding);
									outcome.set(
										name,
										error instanceof ApiError && (error.kind === "denied" || error.kind === "missing")
											? "lost"
											: "failed",
									);
								}
							}
						}),
					);
				});
			} catch {
				/* An unavailable vault leaves the existing rows stale. */
			}
			if (this.#disk.connection?.binding !== connection.binding || selection !== this.#selection || signal?.aborted)
				return false;
			const old = new Map(before.rows.map((row) => [keyFor(row.name), row]));
			const failed = new Map(before.failed.map((name) => [keyFor(name), name]));
			let invalidated = false;
			for (const name of run) {
				const result = outcome.get(name);
				if (result && typeof result !== "string") {
					old.set(keyFor(name), { ...rowFor(now, result, old.get(keyFor(name))), name });
					failed.delete(keyFor(name));
					this.#fresh.add(keyFor(name));
				} else {
					invalidated ||= !failed.has(keyFor(name));
					failed.set(keyFor(name), name);
					this.#fresh.delete(keyFor(name));
					if (result === "lost") {
						old.delete(keyFor(name));
						for (const available of this.#available)
							if (keyFor(available) === keyFor(name)) this.#available.delete(available);
						this.#catalogUntil = 0;
					}
				}
			}
			// A failed refresh revokes old browse grants and in-flight reads. A later
			// successful refresh cannot make a pre-failure result current again.
			if (invalidated) this.#invalidateSelection();
			this.#commit(
				{
					...this.#disk,
					...(all && { activityVersion: ACTIVITY_VERSION }),
					last: all ? now : before.last,
					failed: [...failed.values()],
					rows: [...old.values()].filter((row) => row.at >= now - 30 * DAY),
				},
				now,
			);
			return true;
		} finally {
			if (this.#disk.connection?.binding === connection.binding) {
				this.#busy = false;
				this.#publish(now);
			}
		}
	}

	async write(binding: string, change: Write, vault: Vault, signal?: AbortSignal) {
		const connection = this.#connection(binding);
		if (this.#writing || this.#changing) throw invalid("args", "Wait for the current Gitea change to finish.");
		if (this.#rateUntil > Date.now())
			throw invalid("args", "Gitea is rate limiting requests. Try again after the listed time.");
		if (
			(change.kind === "edit" &&
				!this.#disk.settings.repos.some((name) => keyFor(name) === keyFor(`${change.owner}/${change.name}`))) ||
			(change.kind === "fork" &&
				!this.#disk.settings.repos.some((name) => keyFor(name) === keyFor(change.source ?? "")))
		)
			throw invalid("args", "Choose the source repository from your tracked repositories.");
		if (change.kind === "edit") {
			const row = this.#disk.rows.find((row) => keyFor(row.name) === keyFor(`${change.owner}/${change.name}`));
			if (
				!row ||
				(change.description !== undefined &&
					(change.expectedDescription === undefined || row.description !== change.expectedDescription)) ||
				(change.website !== undefined &&
					(change.expectedWebsite === undefined || row.website !== change.expectedWebsite))
			)
				throw metadataConflict();
		}
		this.#writing = true;
		try {
			const active = signal ? AbortSignal.any([this.#active.signal, signal]) : this.#active.signal;
			const result = await this.#withApi(connection, vault, (api) => api.write(change, active));
			this.#catalogUntil = this.#reloadAfter = 0;
			if (change.kind === "edit") {
				// Force a new sample and a fresh public eligibility decision after changing metadata.
				this.#invalidateSelection();
				this.#fresh.delete(keyFor(result));
				this.#commit({
					...this.#disk,
					last: 0,
					rows: this.#disk.rows.map((row) =>
						keyFor(row.name) === keyFor(result)
							? {
									...row,
									description: change.description ?? row.description,
									website: change.website ?? row.website,
								}
							: row,
					),
				});
			}
			return result;
		} catch (error) {
			this.#rate(error, connection.binding);
			if (error instanceof ApiError) {
				if (error.kind === "conflict") {
					if (change.kind === "edit") throw metadataConflict();
					throw invalid("args", "Gitea reported a conflict. Check the destination before retrying.");
				}
				if (error.kind === "denied" || error.kind === "missing")
					throw invalid("args", "Gitea refused the change. Check repository permissions.");
				if (error.kind === "invalid")
					throw invalid("args", "Gitea rejected the repository details. Check the proposed change.");
			}
			throw invalid("args", "Gitea did not confirm the change. Check the destination before trying again.");
		} finally {
			this.#writing = false;
		}
	}

	// Every on-demand read is owner-only (admitOwner in server.ts), scoped to a
	// tracked repository on the current connection, and rechecked before the
	// request, inside it and after it, so untracking or reconnecting mid-read
	// discards the result instead of returning or caching it.
	async #readGuarded<T>(
		binding: string,
		repo: string,
		allowed: (row: Repo | undefined, cutoff: number) => boolean,
		vault: Vault,
		signal: AbortSignal | undefined,
		read: (api: Client, name: string, active: AbortSignal) => Promise<T>,
		failure: string,
		denied = "Choose a current item from a tracked repository.",
		accept?: (result: T, revision: number) => void,
	): Promise<T> {
		const connection = this.#connection(binding);
		const key = keyFor(repo);
		const revision = this.#selection;
		const tracked = () => this.#disk.settings.repos.find((name) => keyFor(name) === key);
		const selected = () => {
			if (
				this.#disk.connection?.binding !== binding ||
				revision !== this.#selection ||
				this.#disk.failed.some((name) => keyFor(name) === key)
			)
				return undefined;
			const name = tracked();
			if (!name) return undefined;
			const row = this.#disk.rows.find((candidate) => keyFor(candidate.name) === key);
			return allowed(row, Date.now() - DAY) ? (row?.name ?? name) : undefined;
		};
		const name = selected();
		if (!name) throw invalid("args", denied);
		if (this.#rateUntil > Date.now())
			throw invalid("args", "Gitea is rate limiting requests. Try again after the listed time.");
		if (this.#reading >= 4) throw invalid("args", "Wait for an open Gitea read to finish.");
		const active = AbortSignal.any([this.#active.signal, AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]);
		this.#reading++;
		try {
			const result = await this.#withApi(connection, vault, (api) => {
				active.throwIfAborted();
				if (!selected()) throw new ApiError("missing");
				return read(api, name, active);
			});
			active.throwIfAborted();
			if (!selected()) throw new ApiError("missing");
			accept?.(result, revision);
			return result;
		} catch (error) {
			this.#rate(error, binding);
			if (error instanceof ApiError && error.kind === "rate")
				throw invalid("args", "Gitea is rate limiting requests. Try again after the listed time.");
			throw invalid("args", failure);
		} finally {
			this.#reading--;
		}
	}

	#browsedKey(repo: string, number: number, pr: boolean) {
		return `${keyFor(repo)}:${pr ? "pr" : "issue"}:${number}`;
	}

	#wasBrowsed(binding: string, repo: string, number: number, pr: boolean) {
		const entry = this.#browsed.get(this.#browsedKey(repo, number, pr));
		if (!entry) return false;
		if (entry.expires <= Date.now()) {
			this.#browsed.delete(this.#browsedKey(repo, number, pr));
			return false;
		}
		return entry.binding === binding && entry.selection === this.#selection;
	}

	// Bounded, explicit paging beyond the recent window. Results are returned
	// to the owner pane only and are not written to the tracker cache or
	// polled by refresh; only the item identities are remembered briefly so
	// the owner can inspect an item they just saw.
	browse(query: BrowseQuery, vault: Vault, signal?: AbortSignal): Promise<BrowsePage> {
		return this.#readGuarded(
			query.binding,
			query.repo,
			() => true,
			vault,
			signal,
			(api, name, active) => api.browse(name, query, active),
			"Could not browse older Gitea items.",
			"Choose a tracked repository to browse.",
			(page, selection) => {
				const now = Date.now();
				for (const [key, entry] of this.#browsed) if (entry.expires <= now) this.#browsed.delete(key);
				for (const item of page.items) {
					const key = this.#browsedKey(page.repo.name, item.number, item.pr);
					this.#browsed.delete(key);
					this.#browsed.set(key, { binding: query.binding, selection, expires: now + 15 * 60_000 });
				}
				while (this.#browsed.size > 500) {
					const oldest = this.#browsed.keys().next().value;
					if (oldest === undefined) break;
					this.#browsed.delete(oldest);
				}
			},
		);
	}

	details({ binding, repo, number, pr }: Selection, vault: Vault, signal?: AbortSignal) {
		return this.#readGuarded(
			binding,
			repo,
			(row, cutoff) =>
				this.#wasBrowsed(binding, repo, number, pr) ||
				row?.items.some((item) => item.number === number && item.pr === pr && item.updated >= cutoff) === true,
			vault,
			signal,
			(api, name, active) => api.details(name, number, pr, active),
			"Could not read the selected Gitea item.",
		);
	}

	diff(target: DiffTarget, vault: Vault, signal?: AbortSignal) {
		return this.#readGuarded(
			target.binding,
			target.repo,
			(row, cutoff) =>
				"pull" in target
					? this.#wasBrowsed(target.binding, target.repo, target.pull, true) ||
						row?.items.some((item) => item.number === target.pull && item.pr && item.updated >= cutoff) === true
					: row?.commits?.rows.some((commit) => commit.sha === target.commit && commit.at >= cutoff) === true,
			vault,
			signal,
			(api, repo, active) => api.diff({ ...target, repo }, active),
			"Could not read the selected Gitea item.",
		);
	}

	// Called before the worker's live authority is resolved. Never consult
	// Gitea, open the vault or return a target-dependent answer to the worker.
	commentScope(input: CommentInput): CommentScope | undefined {
		const connection = this.#disk.connection;
		const repo = this.#disk.settings.repos.find((name) => keyFor(name) === keyFor(input.repo));
		if (
			!connection ||
			!repo ||
			this.#active.signal.aborted ||
			!Number.isSafeInteger(input.number) ||
			input.number < 1 ||
			input.body.length > COMMENT_LIMIT ||
			!literalCommentText(input.body)
		)
			return undefined;
		return { binding: connection.binding, selection: this.#selection, repo };
	}

	#hasCommentScope(scope: CommentScope) {
		return (
			!this.#active.signal.aborted &&
			this.#disk.connection?.binding === scope.binding &&
			scope.selection === this.#selection &&
			this.#disk.settings.repos.includes(scope.repo) &&
			!this.#disk.failed.some((name) => keyFor(name) === keyFor(scope.repo))
		);
	}

	#commentsChanged() {
		for (const listener of this.commentListeners) listener();
	}

	#dropComment(proposal: PendingProposal, approving?: ReviewedComment) {
		if (!this.#comments.delete(proposal.id)) return;
		clearTimeout(proposal.timer);
		for (const review of proposal.reviews.values()) if (review !== approving) review.access.close();
		proposal.reviews.clear();
		if (!approving) proposal.requester.close();
		this.#commentsChanged();
	}

	#commentCurrent(proposal: PendingProposal) {
		return this.#hasCommentScope(proposal.scope) && proposal.requester.allowed() && Date.now() < proposal.expires;
	}

	async enqueueComment(input: CommentInput, scope: CommentScope, requester: CommentAccess, vault: Vault) {
		const mayQueue = () =>
			requester.allowed() &&
			this.#hasCommentScope(scope) &&
			this.#comments.size < COMMENT_QUEUE_LIMIT &&
			[...this.#comments.values()].filter((row) => row.requester.session === requester.session).length < 4;
		try {
			if (!mayQueue()) {
				requester.close();
				return;
			}
			// Check for a credential echo before retaining the body. This opens the
			// local vault only; it performs no Gitea request.
			await this.#withApi(this.#connection(scope.binding), vault, async (api) =>
				api.validateCommentText(input.body, requester.label),
			);
			if (!mayQueue()) {
				requester.close();
				return;
			}
		} catch {
			requester.close();
			return;
		}
		const proposal: PendingProposal = {
			id: randomUUID(),
			input: Object.freeze({ ...input, repo: scope.repo }),
			scope,
			requester,
			expires: Date.now() + COMMENT_TTL,
			timer: setTimeout(() => this.#dropComment(proposal), COMMENT_TTL),
			reviews: new Map(),
		};
		proposal.timer.unref();
		this.#comments.set(proposal.id, proposal);
		requester.signal.addEventListener("abort", () => this.#dropComment(proposal), { once: true });
		this.#commentsChanged();
	}

	pendingComments(session: SessionId): PendingComment[] {
		return [...this.#comments.values()]
			.filter((row) => row.requester.session === session && this.#commentCurrent(row))
			.map(({ id, requester, expires }) => ({ id, requester: requester.label, expires }));
	}

	cancelComment(session: SessionId, id: string) {
		const proposal = this.#comments.get(id);
		if (!proposal || proposal.requester.session !== session) return false;
		this.#dropComment(proposal);
		return true;
	}

	async previewComment(
		id: string,
		reviewer: PersonId,
		access: CommentAccess,
		vault: Vault,
		signal?: AbortSignal,
	): Promise<CommentPreview | null> {
		const proposal = this.#comments.get(id);
		const current = (row: PendingProposal) =>
			this.#comments.get(id) === row &&
			this.#commentCurrent(row) &&
			access.allowed() &&
			access.session === row.requester.session &&
			access.agent === row.requester.agent;
		if (
			!proposal ||
			!current(proposal) ||
			proposal.reviews.size >= 4 ||
			this.#reading >= 4 ||
			this.#rateUntil > Date.now()
		) {
			access.close();
			return null;
		}
		this.#reading++;
		let keep = false;
		try {
			const active = AbortSignal.any([
				access.signal,
				proposal.requester.signal,
				this.#commentGeneration.signal,
				AbortSignal.timeout(45_000),
				...(signal ? [signal] : []),
			]);
			const connection = this.#connection(proposal.scope.binding);
			if (!(await access.fresh()) || !(await proposal.requester.fresh())) return null;
			const target = await this.#withApi(connection, vault, async (api) => {
				if (active.aborted || !current(proposal)) throw new ApiError("denied");
				return api.commentTarget(proposal.input, proposal.requester.label, active);
			});
			if (
				active.aborted ||
				!current(proposal) ||
				target.account !== connection.account ||
				proposal.reviews.size >= 4
			)
				return null;
			const ticket = randomUUID();
			proposal.reviews.set(ticket, Object.freeze({ reviewer, access, target: Object.freeze({ ...target }) }));
			access.signal.addEventListener(
				"abort",
				() => {
					if (proposal.reviews.has(ticket)) this.#dropComment(proposal);
				},
				{ once: true },
			);
			keep = true;
			const { origin, account, repo, repoPrivate, repoInternal, number, pr, title, state, updatedAt } = target;
			const visibility = repoPrivate
				? repoInternal === true
					? "private-internal"
					: "private"
				: repoInternal === true
					? "internal"
					: repoInternal === false
						? "public"
						: "unknown";
			return {
				ticket,
				requester: proposal.requester.label,
				session: access.session,
				origin,
				account,
				repo,
				visibility,
				number,
				pr,
				title,
				state,
				updatedAt,
				body: proposal.input.body,
				expires: proposal.expires,
			};
		} catch (error) {
			this.#rate(error, proposal.scope.binding);
			return null;
		} finally {
			this.#reading--;
			if (!keep) access.close();
		}
	}

	async approveComment(
		session: SessionId,
		reviewer: PersonId,
		ticket: string,
		vault: Vault,
		signal?: AbortSignal,
	): Promise<CommentOutcome> {
		const proposal = [...this.#comments.values()].find(
			(row) => row.requester.session === session && row.reviews.has(ticket),
		);
		const review = proposal?.reviews.get(ticket);
		if (!proposal || !review || review.reviewer !== reviewer) return "refused";
		// Consume the whole proposal before any await, including every competing preview.
		this.#dropComment(proposal, review);
		const allowed = () => this.#commentCurrent(proposal) && review.access.allowed();
		if (!allowed() || signal?.aborted || this.#writing || this.#changing || this.#rateUntil > Date.now()) {
			review.access.close();
			proposal.requester.close();
			return "refused";
		}
		this.#writing = true;
		let posting = false;
		try {
			const active = AbortSignal.any([
				review.access.signal,
				proposal.requester.signal,
				this.#commentGeneration.signal,
				AbortSignal.timeout(60_000),
				...(signal ? [signal] : []),
			]);
			const connection = this.#connection(proposal.scope.binding);
			return await this.#withApi(connection, vault, async (api) => {
				if (!allowed() || active.aborted) return "refused";
				const current = await api.commentTarget(proposal.input, proposal.requester.label, active);
				if (
					!sameCommentTarget(review.target, current) ||
					!(await review.access.fresh()) ||
					!(await proposal.requester.fresh())
				)
					return "refused";
				// No awaits between the final local checks in postComment and dispatch.
				posting = true;
				return api.postComment(current, proposal.input.body, allowed, active);
			});
		} catch (error) {
			this.#rate(error, proposal.scope.binding);
			return posting ? "uncertain" : "refused";
		} finally {
			this.#writing = false;
			review.access.close();
			proposal.requester.close();
		}
	}

	async checkPublic(binding: string, name: string, number: number, pr: boolean, signal?: AbortSignal) {
		const connection = this.#connection(binding);
		const allowed = () =>
			this.#disk.connection?.binding === binding &&
			this.#fresh.has(keyFor(name)) &&
			this.#disk.rows.some(
				(row) =>
					keyFor(row.name) === keyFor(name) &&
					row.public === true &&
					Date.now() - row.at < hour &&
					row.items.some((item) => item.number === number && item.pr === pr && Date.now() - item.updated < DAY),
			);
		if (!allowed()) return false;
		try {
			return (await this.#connectedClient(connection, "").publicItem(name, number, pr, signal)) && allowed();
		} catch {
			return false;
		}
	}
}
