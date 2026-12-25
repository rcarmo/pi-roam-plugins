import {
	arr,
	Caller,
	type Ctx,
	callerKeyOf,
	forbidden,
	int,
	invalid,
	obj,
	type PiRoamPrincipal,
	type Static,
	sessionOf,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { Gives, OneThing, OwnerAccess, Things, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { foldersNow, PlaceFoldersOf } from "@earendil-works/pi-roam/v1/server/files";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { cards } from "../../shared/system-map/interaction.ts";
import { MapId, type Snapshot } from "./contract.ts";
import { FeedBridge } from "./feed.bridge.ts";
import { type FeedAction, FeedConfig } from "./feed.ts";
import { systemmapPlugin } from "./plugin.ts";
import { sampleCharts } from "./sample.ts";
import { endpoint, fileParts, pinFolder, readEndpoint, readWorkspaceFile } from "./sources.server.ts";
import { validateSpec } from "./validate.ts";

export const scope = { map: MapId, workspace: WorkspaceId, by: Caller };
const Job = obj({
	...scope,
	config: FeedConfig,
	credential: str(),
	folder: str(),
	pin: str(),
	failures: int(),
	due: int(),
});
export type Job = Static<typeof Job>;
const Jobs = obj({ items: arr(Job) });
export const Feeds = systemmapPlugin.document("chart-feeds", {
	schema: Jobs,
	version: 1,
	persist: true,
	initial: (): Static<typeof Jobs> => ({ items: [] }),
	checkpointWhen: () => true,
});
type Context = Ctx<PiRoamPrincipal>;
export async function localMap({ map, workspace, by }: Pick<Job, "map" | "workspace" | "by">, ctx: Context) {
	const callerKey = callerKeyOf(by);
	const kind = (await ctx.get(WorkspaceKindOf, { workspace })).kind.value;
	const answers = (await ctx.get(Gives, { workspace, callerKey })).answers.value;
	const row = answers[map];
	if (kind !== SessionWorkspace.name || !row || row.depth !== 0 || !row.ticks.includes("edit"))
		throw forbidden("Chart scripts require a map in its own session.");
	return by.kind === "person" && (await ctx.get(OwnerAccess, { callerKey })).owner.value;
}
async function folderOf(job: Job, ctx: Context) {
	const machine = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
	const answers = (await ctx.get(Gives, { workspace: job.workspace, callerKey: callerKeyOf(job.by) })).answers.value;
	if (!machine || !answers[machine]?.ticks.includes("use"))
		throw forbidden("Choose a workspace on This device with Use access.");
	const folders = await foldersNow(await ctx.get(PlaceFoldersOf, { workspace: job.workspace, machine }), ctx);
	const folder = folders[0];
	if (folders.length !== 1 || !folder) throw forbidden("A single local session folder is required.");
	return folder;
}

export async function prepare(job: Job, action: Extract<FeedAction, { action: "save" }>, ctx: Context) {
	const url = action.url ? endpoint(action.url) : "";
	const path = action.path;
	if (path) fileParts(path);
	const folder = path ? await folderOf(job, ctx) : "";
	const pin = path ? await pinFolder(folder) : "";
	// A credential can only be kept on the identical endpoint of the same script.
	let credential = url === job.config.url && action.token === undefined ? job.credential : "";
	if (action.token) {
		if (!url || !/^[\x21-\x7e]+$/.test(action.token))
			throw invalid("args", "A bearer token needs an HTTPS endpoint and cannot contain spaces.");
		const value = new TextEncoder().encode(action.token);
		try {
			credential = await (await ctx.get(Secrets, {})).put({ thing: job.map, value }, ctx);
		} finally {
			value.fill(0);
		}
	}
	return {
		...job,
		folder,
		pin,
		credential,
		config: { ...job.config, code: action.code, seconds: action.seconds, url, path, hasToken: !!credential },
	};
}

export async function evaluate(job: Job, snapshot: Snapshot, ctx: Context) {
	if (!(await localMap(job, ctx))) throw forbidden("Only a Pi owner can run chart scripts.");
	const [place] = await (await ctx.get(Things, {})).archivedOf({ workspaces: [job.workspace] }, ctx);
	if (!place || place.archived) throw forbidden("Inactive session");
	const { url, path, code } = job.config;
	let file: string | null = null;
	if (path) {
		if ((await folderOf(job, ctx)) !== job.folder) throw forbidden("Workspace changed");
		file = await readWorkspaceFile(job.folder, job.pin, path);
	}
	const timeout = AbortSignal.timeout(5000);
	const signal = ctx.abortSignal ? AbortSignal.any([timeout, ctx.abortSignal]) : timeout;
	const api = !url
		? null
		: job.credential
			? await withSecret(
					await ctx.get(Secrets, {}),
					{ thing: job.map, token: job.credential },
					(bytes) => readEndpoint(url, new TextDecoder().decode(bytes), signal),
					ctx,
				)
			: await readEndpoint(url, "", signal);
	const charts = Object.fromEntries(
		cards(snapshot.spec)
			.filter((card) => card.chart)
			.map((card) => [card.id, card.chart]),
	);
	const bridge = await ctx.get(FeedBridge, { session: sessionOf(job.workspace) }, { readyTimeout: 5000 });
	const samples = await bridge.compute({ code, input: JSON.stringify({ now: Date.now(), api, file, charts }) }, ctx);
	// A grant may have been withdrawn while the request or sandbox was running.
	if (!(await localMap(job, ctx))) throw forbidden("Script permission changed");
	if (path && (await folderOf(job, ctx)) !== job.folder) throw forbidden("Workspace changed");
	const spec = sampleCharts(snapshot.spec, samples);
	validateSpec(spec);
	return { spec, samples };
}
