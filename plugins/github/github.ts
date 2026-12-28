import type { Cli } from "./api.ts";
import { DAY, type Daily, type Item, type Repo } from "./contract.ts";

export const fullName = /^[a-z\d-]+\/[a-z\d_.-]+$/i;
export async function discover(cli: Cli, signal?: AbortSignal) {
	const names = await cli(
		[
			"user/repos?per_page=100&affiliation=owner,collaborator,organization_member",
			"--paginate",
			"--jq",
			".[].full_name",
		],
		signal,
	);
	return [...new Set(names.split(/\r?\n/).filter((name) => fullName.test(name)))].sort((a, b) => a.localeCompare(b));
}

interface Page {
	pageInfo: { hasNextPage: boolean; endCursor: string | null };
}
interface Work extends Page {
	nodes: { number: number; title: string; state: string; createdAt: string; updatedAt: string }[];
}
interface Result {
	pushedAt: string | null;
	stargazerCount: number;
	visibility?: string;
	issues?: Work;
	pulls?: Work;
	stars?: Page & { edges: { starredAt: string }[] };
}
const keys = ["issues", "pulls", "stars"] as const;
const midnight = (at: number) => Math.floor(at / DAY) * DAY;
export const historyStart = (at: number) => midnight(at) - 29 * DAY;
// Keep closed work for daily counts, but never send it (or old titles) to the browser.
type RecordOfWork = Item & { open: boolean };
export type CachedRepo = Omit<Repo, "items"> & { work: RecordOfWork[] };
export function overview({ work, ...row }: CachedRepo, now: number): Repo {
	return {
		...row,
		items: work
			.filter((item) => item.open && item.updated >= now - DAY)
			.map(({ number, title, created, updated, pr }) => ({ number, title, created, updated, pr })),
	};
}

type Cursors = Record<(typeof keys)[number], string | null>;
const fields = {
	issues: "issues",
	pulls: "pullRequests",
	stars: "stargazers",
};
// One bounded request at a time. Only aliases and field names come from here;
// pass repository names and opaque cursors as raw GraphQL variables.
function query(batch: { name: string; cursors: Cursors }[]) {
	const args = ["graphql"];
	const variables: string[] = [];
	const parts = batch.map(({ name, cursors }, i) => {
		const variable = (key: string, value: string) => {
			const id = `${key}${i}`;
			args.push("-f", `${id}=${value}`);
			variables.push(`$${id}:String!`);
			return `$${id}`;
		};
		const connections = keys.map((key) => {
			const cursor = cursors[key];
			if (cursor === null) return "";
			const after = cursor ? `after:${variable(key, cursor)},` : "";
			const order = key === "stars" ? "STARRED_AT" : "UPDATED_AT";
			const selection = key === "stars" ? "edges{starredAt}" : "nodes{number title state createdAt updatedAt}";
			return `${key}:${fields[key]}(first:100,${after}orderBy:{field:${order},direction:DESC}){pageInfo{hasNextPage endCursor} ${selection}}`;
		});
		const [owner, repo] = name.split("/");
		return `r${i}:repository(owner:${variable("owner", owner!)},name:${variable("name", repo!)}){pushedAt stargazerCount visibility ${connections.join(" ")}}`;
	});
	args.push("-f", `query=query(${variables.join(",")}){${parts.join(" ")}}`);
	return args;
}

// Feed each repository's independent pagination loop one response at a time.
// A missing result (including a failed continuation) leaves the old row stale.
export async function collect(
	names: Set<string>,
	at: number,
	previous: Map<string, CachedRepo>,
	cli: Cli,
	signal?: AbortSignal,
) {
	const rows = new Map<string, CachedRepo>();
	const queue = [...names]
		.filter((name) => fullName.test(name))
		.map((name) => {
			const pages = history(name, at, previous.get(name));
			const first = pages.next();
			if (first.done) throw new Error("Missing initial request");
			return { name, pages, cursors: first.value };
		});
	while (queue.length) {
		signal?.throwIfAborted();
		const batch = queue.splice(0, 5).filter(({ name }) => names.has(name));
		if (!batch.length) continue;
		let reply: { data?: Record<string, Result | null>; errors?: { path?: unknown[] }[] };
		try {
			reply = JSON.parse(await cli(query(batch), signal));
			if (!reply.data || reply.errors?.some((e) => !batch.some((_, i) => e.path?.[0] === `r${i}`))) continue;
		} catch {
			signal?.throwIfAborted();
			continue;
		}
		signal?.throwIfAborted();
		for (const [i, job] of batch.entries()) {
			const alias = `r${i}`;
			const result = reply.data[alias];
			if (!result || reply.errors?.some((e) => e.path?.[0] === alias) || !names.has(job.name)) continue;
			try {
				const next = job.pages.next(result);
				if (next.done) rows.set(job.name, next.value);
				else queue.push({ ...job, cursors: next.value });
			} catch {
				/* Incomplete page: fail this repository only. */
			}
		}
	}
	signal?.throwIfAborted();
	return rows;
}

function* history(repo: string, at: number, previous?: CachedRepo): Generator<Cursors, CachedRepo, Result> {
	const start = historyStart(at);
	// Reconcile once each UTC day (deletions, transfers, missed updates). Between
	// reconciliations overlap the last successful poll by a minute for clock skew.
	let incremental = !!previous && !previous.partial && midnight(previous.at) === midnight(at);
	let since = start;
	const work = new Map<number, RecordOfWork>();
	const counts = Array.from({ length: 30 }, () => ({ issues: 0, pulls: 0, stars: 0 }));
	const byTime = (time: number) => counts[Math.floor((time - start) / DAY)];

	let active = previous?.active ?? 0,
		total = 0,
		isPublic = true;
	const cursors: Cursors = { issues: "", pulls: "", stars: "" };
	const covered = { issues: Infinity, pulls: Infinity, stars: Infinity };
	for (let page = 0; page < 10 && keys.some((k) => cursors[k] !== null); page++) {
		const data = yield cursors;
		if (
			!Number.isInteger(data.stargazerCount) ||
			(data.pushedAt !== null && !Number.isFinite(Date.parse(data.pushedAt)))
		)
			throw new Error("Incomplete repository");
		isPublic &&= data.visibility === "PUBLIC";
		if (page === 0) {
			// Once a repository is public, discard private or unverified cached references before sharing any of them.
			incremental &&= !isPublic || previous?.public === true;
			if (incremental && previous) {
				since = previous.at - 60_000;
				for (const item of previous.work) work.set(item.number, item);
			}
			total = data.stargazerCount;
			active = Math.max(active, data.pushedAt ? Date.parse(data.pushedAt) : 0);
		}
		for (const key of keys) {
			if (cursors[key] === null) continue;
			const connection = data[key];
			if (
				!connection ||
				typeof connection.pageInfo?.hasNextPage !== "boolean" ||
				(connection.pageInfo.hasNextPage && !connection.pageInfo.endCursor)
			)
				throw new Error("Incomplete response");
			if ("edges" in connection) {
				for (const edge of connection.edges) {
					const time = Date.parse(edge.starredAt);
					if (!Number.isFinite(time)) throw new Error("Invalid star");
					covered.stars = time;
					active = Math.max(active, time);
					const bucket = byTime(time);
					if (bucket) bucket.stars++;
				}
			} else {
				for (const node of connection.nodes) {
					const updated = Date.parse(node.updatedAt),
						created = Date.parse(node.createdAt);
					if (
						!Number.isInteger(node.number) ||
						typeof node.title !== "string" ||
						typeof node.state !== "string" ||
						!Number.isFinite(created) ||
						!Number.isFinite(updated)
					)
						throw new Error("Incomplete item");
					covered[key] = updated;
					active = Math.max(active, updated);
					if (updated < start) continue;
					const old = work.get(node.number);
					if (!old || updated >= old.updated)
						work.set(node.number, {
							number: node.number,
							pr: key === "pulls",
							title: node.title,
							updated,
							created,
							open: node.state === "OPEN",
						});
				}
			}
			cursors[key] = connection.pageInfo.hasNextPage && covered[key] >= since ? connection.pageInfo.endCursor : null;
		}
	}
	// Limit the server cache even when a busy day spans many incremental polls.
	const records = [...work.values()].sort((a, b) => b.updated - a.updated);
	const lengths = { issues: 0, pulls: 0 };
	const truncated = { issues: false, pulls: false, stars: false };
	const saved = records.filter((item) => {
		const key = item.pr ? "pulls" : "issues";
		if (++lengths[key] > 1000) {
			if (!truncated[key]) covered[key] = item.updated;
			truncated[key] = true;
			return false;
		}
		const bucket = byTime(item.created);
		if (bucket) bucket[key]++;
		return true;
	});
	// Work backwards from today's total. Older observations take precedence over estimates
	// from surviving stars, since GitHub omits accounts which have since unstarred.
	const days: Daily[] = [];
	for (let i = 29; i >= 0; i--) {
		const day = start + i * DAY,
			bucket = counts[i]!;
		const old = previous?.days.find((d) => d.day === day);
		const known = (key: (typeof keys)[number]) =>
			(!cursors[key] && !truncated[key]) || day + (key === "stars" ? DAY : 0) > covered[key];
		days.unshift({
			day,
			observed: i === 29 || !!old?.observed,
			stars: i !== 29 && old && (old.observed || incremental) ? old.stars : known("stars") ? total : null,
			issues: known("issues") ? bucket.issues : null,
			pulls: known("pulls") ? bucket.pulls : null,
		});
		total -= bucket.stars;
	}
	if (previous && (previous.days.at(-1)?.stars ?? 0) > (days.at(-1)?.stars ?? 0)) active = Math.max(active, at);
	return {
		name: repo,
		active: active >= start ? active : 0,
		at,
		days,
		work: saved,
		public: isPublic,
		partial: keys.some((k) => !!cursors[k] || truncated[k]),
	};
}
