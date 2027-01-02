import {
	allow,
	appendedPath,
	type Ctx,
	callerKeyOf,
	constant,
	defineFacet,
	deny,
	forbidden,
	idOf,
	invalid,
	isFullPath,
	lastName,
	type PiRoamPrincipal,
	parentPath,
	resolvedPath,
	ThingsList,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import {
	callerOfPrincipal,
	type ExecutionEnv,
	Gives,
	SessionAccess,
	Things,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import {
	foldersNow,
	inFolders,
	outsideFolders,
	PlaceFoldersOf,
	placeReachNow,
	reachablePath,
	sameFolders,
} from "@earendil-works/pi-roam/v1/server/files";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import {
	createFileRevisionGuard,
	decodeStrictUtf8,
	fileRevision,
	readRevisionText,
} from "../../shared/file-revision/server.ts";
import { checkThingText, serialThingCommits, thingRevision } from "../../shared/thing-editor/revision.server.ts";
import { WorkspaceSearchPool } from "../../shared/workspace-finder/file-search.ts";
import {
	Canvas,
	FileService,
	type FileTarget,
	PuckTools,
	type Saved,
	Snapshot,
	SWITCHES,
	type Switch,
} from "./contract.ts";
import { landFile } from "./file-land.server.ts";
import { apply, decode, emptyDesign, encode, isDesignPath, MAX_BYTES, type Operation } from "./model.ts";
import { puckPlugin } from "./plugin.ts";

type Call = Ctx<PiRoamPrincipal>;
const refusal = "Puck file access requires this session and its configured workspace folder.";
function contentOf(content: string) {
	checkThingText(content, MAX_BYTES);
	try {
		return decode(content);
	} catch (error) {
		throw invalid("args", error instanceof Error ? error.message : "Invalid design.");
	}
}
function changeOf(content: string, operations: Operation[]) {
	try {
		return encode(apply(contentOf(content), operations));
	} catch (error) {
		throw invalid("args", error instanceof Error ? error.message : "Invalid design operations.");
	}
}
const Content = puckPlugin.thingValue(Canvas, "content", {
	version: 1,
	schema: Snapshot,
	empty: { content: encode(emptyDesign("Untitled")), revision: "0".repeat(64), mtimeMs: 0 },
});
function bounded(limit: number) {
	let active = 0;
	return async <T>(run: () => Promise<T>): Promise<T> => {
		if (active >= limit) throw invalid("args", "Puck is busy. Try again after an operation finishes.");
		active++;
		try {
			return await run();
		} finally {
			active--;
		}
	};
}

const switches = puckPlugin.thingValue(PuckTools, "switches", switchesValue(SWITCHES));

export default defineFacet((host) => {
	serveToolSwitches(host, PuckTools, SWITCHES, switches);
	const serial = serialThingCommits();
	const runThing = bounded(12);
	thingServer(host, Canvas, {
		values: [Content],
		making: async ({ thing, input }, ctx) => {
			const content = input.content ?? encode(emptyDesign(input.name ?? "Untitled"));
			contentOf(content);
			await Content.start(thing, { content, revision: thingRevision(content), mtimeMs: Date.now() }, ctx);
		},
		implement: ({ thing, workspace, caller, self }) => {
			const stored = Content.at(self, thing);
			const grants = self.get(Gives, { workspace, callerKey: callerKeyOf(caller) }).answers;
			const requireTick = (tick: "read" | "write") => {
				if (!grants.value[thing]?.ticks.includes(tick)) throw forbidden(`Canvas ${tick} access changed.`);
			};
			const mutate = (expected: string, make: (content: string) => string, ctx: Call): Promise<Saved> =>
				runThing(() =>
					serial(thing, async () => {
						let result: Saved | undefined;
						await stored.update((current) => {
							ctx.abortSignal?.throwIfAborted();
							requireTick("write");
							if (current.revision !== expected) {
								result = { ok: false, reason: "stale", revision: current.revision };
								return current;
							}
							const content = make(current.content);
							const snapshot =
								content === current.content
									? current
									: { content, revision: thingRevision(content), mtimeMs: Date.now() };
							result = { ok: true, snapshot };
							return snapshot;
						}, ctx);
						if (!result) throw invalid("args", "Canvas did not save.");
						return result;
					}),
				);
			return {
				content: () => stored.value,
				readContent: async () => {
					requireTick("read");
					return stored.value.value;
				},
				save: ({ expectedRevision, content }, ctx) =>
					mutate(
						expectedRevision,
						() => {
							contentOf(content);
							return content;
						},
						ctx,
					),
				change: ({ expectedRevision, operations }, ctx) =>
					mutate(expectedRevision, (current) => changeOf(current, operations), ctx),
			};
		},
	});

	const guard = createFileRevisionGuard();
	const busy = new Set<string>();
	const runFile = bounded(20);
	const search = new WorkspaceSearchPool();
	host.serve(
		FileService,
		({ session }, principal, _admitted, self) => {
			const things = self.get(Things, {});
			const keep = self.registry(MachineConnections);
			const caller = callerOfPrincipal(principal);
			const callerKey = callerKeyOf(caller);
			async function settings(tool: Switch, ctx: Call) {
				const list = await ctx.get(ThingsList, { workspace: session, kind: PuckTools.name, from: "" });
				const followed = await list.list.watch(ctx);
				try {
					const row = list.list.value.rows.findLast((item) => !item.hidden);
					const thing = row && idOf(PuckTools, row);
					if (!thing) throw forbidden("Configure Puck agent tools in the session before accessing files.");
					const answer = await things.answerOf({ workspace: session, thing, callerKey }, ctx);
					if (
						!answer?.ticks.includes("use") ||
						(tool === "change" && (answer.depth !== 0 || !answer.ticks.includes("changeFiles")))
					)
						throw forbidden("Agent changes require a session-local Puck File editor grant.");
					const ref = await ctx.get(PuckTools.contract, { workspace: session, thing });
					try {
						const can = withTicks(ref, "use");
						if (!can) throw forbidden("Puck tool access changed.");
						const off = await can.disabled.watch(ctx);
						try {
							if (
								ref.state.value.kind !== "live" ||
								!withTicks(ref, "use") ||
								can.disabled.value.includes(tool) ||
								list.list.value.rows.findLast((item) => !item.hidden)?.thing !== thing ||
								(tool === "change" && !withTicks(ref, "changeFiles"))
							)
								throw forbidden("Puck tool access changed or the operation is switched off.");
						} finally {
							await off.stop();
						}
					} finally {
						ref.release();
					}
				} finally {
					await followed.stop();
					list.release();
				}
			}
			async function access(machine: MachineId, write: boolean, ctx: Call) {
				const actor = ctx.principal;
				if (
					!actor ||
					actor.kind !== principal.kind ||
					callerKeyOf(callerOfPrincipal(actor)) !== callerKey ||
					(actor.kind === "worker" && actor.session !== session)
				)
					throw forbidden(refusal);
				const sessionRef =
					actor.kind === "person" ? await ctx.get(SessionAccess, { session, callerKey }) : undefined;
				const given = await sessionRef?.answer.watch(ctx);
				try {
					if (sessionRef && !sessionRef.answer.value?.ticks.includes("read"))
						throw forbidden("Puck requires Read on this session.");
					const reach = await placeReachNow(things, { workspace: session, machine }, caller, ctx);
					if (reach.kind === "none" || ((write || actor.kind === "worker") && reach.kind !== "use"))
						throw forbidden("Puck requires Use to save or Work for an agent on this machine.");
					const host = await reachMachine(things, keep.value, session, machine, ctx);
					if (!host) throw forbidden("Puck cannot reach the requested machine.");
					const place = await ctx.get(PlaceFoldersOf, { workspace: session, machine });
					const folders = await foldersNow(place, ctx).finally(() => place.release());
					if (!folders.length) throw forbidden("Puck needs a configured workspace folder on this machine.");
					if (sessionRef && !sessionRef.answer.value?.ticks.includes("read"))
						throw forbidden("Puck requires Read on this session.");
					return { host, folders, reach };
				} finally {
					await given?.stop();
					sessionRef?.release();
				}
			}
			async function target({ machine, path: requested }: FileTarget, ctx: Call, tool: Switch, create = false) {
				const where = await access(machine, tool === "change", ctx);
				const { host, folders } = where;
				if (principal.kind === "worker") await settings(tool, ctx);
				const path = requested.startsWith("~/") ? appendedPath(host.home, requested.slice(2)) : requested;
				if (!path || !isFullPath(path) || resolvedPath(path, "") !== path || !isDesignPath(path))
					throw invalid("args", "Specify a normalized, full .puck.json path.");
				if (!inFolders(folders, path) || inFolders(host.hidden, path)) throw outsideFolders(path);
				const checked = create ? parentPath(path) : path;
				if (!checked) throw invalid("args", "Choose an existing parent folder.");
				const canonical = await reachablePath(host, { kind: "read", folders }, session, checked, ctx);
				if (canonical !== checked || (create && appendedPath(canonical, lastName(path)) !== path))
					throw invalid("args", "Use the canonical path, not a symbolic link.");
				if (create) {
					const info = await host.env.fileInfo(checked, ctx);
					if (!info.ok || info.value.kind !== "directory")
						throw invalid("args", "Choose an existing parent folder.");
				}
				return { ...where, path };
			}
			const recheck = async (
				spot: FileTarget,
				initial: Awaited<ReturnType<typeof target>>,
				ctx: Call,
				tool: Switch,
				create = false,
			) => {
				const next = await target({ ...spot, path: initial.path }, ctx, tool, create);
				if (
					initial.host.env.id !== next.host.env.id ||
					next.reach.kind !== initial.reach.kind ||
					!sameFolders(next.folders, initial.folders)
				)
					throw forbidden("Puck file access changed. Open the design again.");
				ctx.abortSignal?.throwIfAborted();
				return next;
			};
			// Like the host File editor, use flushFile's non-truncating read/write open to test OS access.
			async function writableFile(env: Pick<ExecutionEnv, "flushFile">, path: string, ctx: Call) {
				return (await env.flushFile(path, ctx)).ok;
			}
			async function write(
				spot: FileTarget,
				expectedRevision: string,
				make: (current: string) => string,
				ctx: Call,
			): Promise<Saved> {
				const current = await target(spot, ctx, "change");
				const {
					path,
					host: { env },
				} = current;
				const key = `${env.id}\0${path}`;
				if (busy.has(key)) return { ok: false, reason: "busy" };
				busy.add(key);
				try {
					const result = await guard.checkAndWrite({
						env,
						path,
						expectedRevision,
						maxBytes: MAX_BYTES,
						ctx,
						write: async (snapshot) => {
							const before = decodeStrictUtf8(snapshot.bytes, MAX_BYTES);
							contentOf(before);
							const content = make(before);
							await recheck(spot, current, ctx, "change");
							if (!(await writableFile(env, path, ctx))) throw forbidden("The design file is read-only.");
							if (before === content) return { content, revision: snapshot.revision, mtimeMs: snapshot.mtimeMs };
							const encoded = new TextEncoder().encode(content);
							const landed = await landFile(
								env,
								path,
								encoded,
								async () => {
									const live = await recheck(spot, current, ctx, "change");
									const final = await readRevisionText(live.host.env, path, MAX_BYTES, ctx);
									if (final?.revision !== expectedRevision) return false;
									if (!(await writableFile(env, path, ctx))) throw forbidden("The design file is read-only.");
									await recheck(spot, current, ctx, "change");
									return true;
								},
								ctx,
							);
							if (!landed) return undefined;
							return { content, revision: fileRevision(path, encoded), mtimeMs: Date.now() };
						},
					});
					if (!result.ok && result.reason === "stale")
						return { ok: false, reason: "stale", revision: result.current.revision };
					if (!result.ok) return { ok: false, reason: result.reason };
					return result.value ? { ok: true, snapshot: result.value } : { ok: false, reason: "stale" };
				} finally {
					busy.delete(key);
				}
			}
			return {
				findFiles: ({ workspace, machine, folder, query, limit }, ctx) =>
					runFile(async () => {
						if (workspace !== session || principal.kind !== "person" || !machine) throw forbidden(refusal);
						const current = await access(machine, false, ctx);
						const rootFolder = folder && inFolders(current.folders, folder) ? folder : current.folders[0]!;
						const allowed = { kind: "read" as const, folders: current.folders };
						const root = await reachablePath(current.host, allowed, session, rootFolder, ctx);
						if (!inFolders(current.folders, root) || inFolders(current.host.hidden, root))
							throw outsideFolders(root);
						const expanded = query.startsWith("~/")
							? (appendedPath(current.host.home, query.slice(2)) ?? query)
							: query;
						const found = await search.searchWorkspace({
							host: current.host,
							reach: allowed,
							workspace: session,
							rootFolder: root,
							query: expanded || ".puck.json",
							limit: 50,
							context: ctx,
						});
						const latest = await access(machine, false, ctx);
						if (
							latest.host.env.id !== current.host.env.id ||
							!sameFolders(current.folders, latest.folders) ||
							current.reach.kind !== latest.reach.kind
						)
							throw forbidden("Puck file access changed. Search again.");
						const items = found.items
							.filter(
								(item) =>
									inFolders(current.folders, item.path) &&
									!inFolders(current.host.hidden, item.path) &&
									(item.kind === "directory" || isDesignPath(item.path)),
							)
							.slice(0, limit ?? 20);
						return { ...found, machine, items };
					}),
				read: ({ tool = "inspect", ...spot }, ctx) =>
					runFile(async () => {
						const current = await target(spot, ctx, tool);
						const snapshot = await readRevisionText(current.host.env, current.path, MAX_BYTES, ctx);
						if (!snapshot) throw invalid("args", "The design file was not found.");
						const live = await recheck(spot, current, ctx, tool);
						contentOf(snapshot.content);
						return {
							machine: spot.machine,
							path: live.path,
							writable:
								principal.kind === "person" &&
								live.reach.kind === "use" &&
								(await writableFile(live.host.env, live.path, ctx)),
							snapshot: { content: snapshot.content, revision: snapshot.revision, mtimeMs: snapshot.mtimeMs },
						};
					}),
				create: ({ content, ...spot }, ctx) =>
					runFile(async () => {
						contentOf(content);
						const current = await target(spot, ctx, "change", true);
						const {
							path,
							host: { env },
						} = current;
						const key = `${env.id}\0${path}`;
						if (busy.has(key)) throw invalid("args", "A save is already in progress on this path.");
						busy.add(key);
						const ensureAbsent = async () => {
							const live = await recheck(spot, current, ctx, "change", true);
							const found = await live.host.env.openBinaryReader(path, { noFollow: true }, ctx);
							if (found.ok) {
								await found.value.close(ctx);
								throw invalid("args", "The target already exists.");
							}
							if (found.error.code !== "not_found")
								throw invalid("args", "Choose a new file, not a directory or link.");
							const check = await env.fileInfo(path, ctx);
							if (check.ok || check.error.code !== "not_found")
								throw invalid("args", "The target already exists or could not be inspected.");
						};
						try {
							await ensureAbsent();
							const bytes = new TextEncoder().encode(content);
							await landFile(
								env,
								path,
								bytes,
								async () => {
									await ensureAbsent();
									await recheck(spot, current, ctx, "change", true);
									return true;
								},
								ctx,
							);
							return {
								machine: spot.machine,
								path,
								writable: principal.kind === "person",
								snapshot: { content, revision: fileRevision(path, bytes), mtimeMs: Date.now() },
							};
						} finally {
							busy.delete(key);
						}
					}),
				save: ({ expectedRevision, content, ...spot }, ctx) =>
					runFile(() =>
						write(
							spot,
							expectedRevision,
							() => {
								contentOf(content);
								return content;
							},
							ctx,
						),
					),
				change: ({ expectedRevision, operations, ...spot }, ctx) =>
					runFile(() => write(spot, expectedRevision, (before) => changeOf(before, operations), ctx)),
			};
		},
		{
			admit: ({ session }, principal, self) => {
				const accepted = allow({});
				const refused = deny(refusal);
				if (principal.kind === "worker") return constant(principal.session === session ? accepted : refused);
				if (principal.kind !== "person") return constant(refused);
				const { answer } = self.get(SessionAccess, {
					session,
					callerKey: callerKeyOf(callerOfPrincipal(principal)),
				});
				return self.derive([answer], ([read]) => (read?.ticks.includes("read") ? accepted : refused));
			},
		},
	);
});
