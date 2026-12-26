import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DAY, type Daily, type Item, type Repo } from "./contract.ts";

const run = promisify(execFile);
export type Cli = (args: string[], signal?: AbortSignal) => Promise<string>;
const gh: Cli = async (args, signal) => {
	const { stdout } = await run("gh", ["api", "--hostname", "github.com", ...args], {
		signal,
		timeout: 30_000,
		maxBuffer: 4 * 1024 * 1024,
		env: { ...process.env, GH_PROMPT_DISABLED: "1" },
	});
	return stdout;
};
const fullName = /^[a-z\d-]+\/[a-z\d_.-]+$/i;
export async function discover(cli = gh, signal?: AbortSignal) {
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

// Stop each connection independently once its newest-first cursor crosses the window.
const query = `query($owner:String!,$name:String!,$issues:String,$pulls:String,$stars:String,$getIssues:Boolean!,$getPulls:Boolean!,$getStars:Boolean!){
 repository(owner:$owner,name:$name){
 pushedAt stargazerCount visibility
 issues(first:100,after:$issues,orderBy:{field:UPDATED_AT,direction:DESC}) @include(if:$getIssues){
 pageInfo{hasNextPage endCursor} nodes{number title state createdAt updatedAt}}
 pulls:pullRequests(first:100,after:$pulls,orderBy:{field:UPDATED_AT,direction:DESC}) @include(if:$getPulls){
 pageInfo{hasNextPage endCursor} nodes{number title state createdAt updatedAt}}
 stars:stargazers(first:100,after:$stars,orderBy:{field:STARRED_AT,direction:DESC}) @include(if:$getStars){
 pageInfo{hasNextPage endCursor} edges{starredAt}}
 }} `;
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

export async function collect(
	repo: string,
	at: number,
	previous?: CachedRepo,
	signal?: AbortSignal,
	cli = gh,
): Promise<CachedRepo> {
	if (!fullName.test(repo)) throw new Error("Invalid repository");
	const [owner, name] = repo.split("/");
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
	const cursors: Record<(typeof keys)[number], string | null> = { issues: "", pulls: "", stars: "" };
	const covered = { issues: Infinity, pulls: Infinity, stars: Infinity };
	for (let page = 0; page < 10 && keys.some((k) => cursors[k] !== null); page++) {
		const args = ["graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
		for (const key of keys) {
			args.push("-F", `get${key[0]?.toUpperCase()}${key.slice(1)}=${cursors[key] !== null}`);
			if (cursors[key]) args.push("-f", `${key}=${cursors[key]}`);
		}
		const data: Result = JSON.parse(await cli(args, signal)).data.repository;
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
			if (!connection) throw new Error("Incomplete response");
			if ("edges" in connection) {
				for (const edge of connection.edges) {
					const time = Date.parse(edge.starredAt);
					covered.stars = time;
					active = Math.max(active, time);
					const bucket = byTime(time);
					if (bucket) bucket.stars++;
				}
			} else {
				for (const node of connection.nodes) {
					const updated = Date.parse(node.updatedAt),
						created = Date.parse(node.createdAt);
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
