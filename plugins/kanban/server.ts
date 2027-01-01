// Server facet for `rcarmo.kanban`: serves `KanbanService` to signed-in persons only,
// enforcing live `placeReachNow` + `reachablePath` checks on every read, link lookup and save,
// verifying `.kanban.md` suffixes both before and after symlink canonicalisation, and using
// `shared/file-revision` for bounded `noFollow` UTF-8 snapshots and SHA-256 revision checks.

import {
	allow,
	appendedPath,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	defineFacet,
	deny,
	forbidden,
	invalid,
	isChordError,
	isFullPath,
	type PiRoamPrincipal,
	pathBelow,
	type Reference,
	resolvedPath,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { callerOfPrincipal, Gives, Things, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import {
	MachineConnections,
	type MachineHost,
	type MachineKeep,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import {
	inFolders,
	PlaceFoldersOf,
	placeReachNow,
	reachablePath,
	sameFolders,
} from "@earendil-works/pi-roam/v1/server/files";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	createFileRevisionGuard,
	decodeStrictUtf8,
	fileRevision,
	readRevisionText,
} from "../../shared/file-revision/server.ts";
import { WorkspaceSearchPool } from "../../shared/workspace-finder/file-search.ts";
import { resolveWorkspaceMachine } from "../../shared/workspace-finder/machine-target.ts";
import { matchFuzzyPath, TYPEAHEAD_LIMIT_DEFAULT } from "../../shared/workspace-finder/typeahead.ts";
import { serveAgent } from "./agent.server.ts";
import { parseKanbanMarkdown } from "./board-format.ts";
import { isKanbanBoardPath, resolveBoardLinkTargetPath } from "./board-links.ts";
import { KANBAN_MAX_BYTES, KanbanBoardFeed, type KanbanResolvedTarget, KanbanService } from "./contract.ts";
import { actor, Rooms } from "./live.server.ts";

const PERSON_ONLY_REASON = "Kanban requires a signed-in person.";

async function valueOnce<T>(member: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await member.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

async function connectMachineInWorkspace(
	things: Reference<typeof Things>,
	keep: MachineKeep,
	workspace: WorkspaceId,
	machine: MachineId,
	ctx: Context,
): Promise<MachineHost> {
	const host = await reachMachine(things, keep, workspace, machine, ctx);
	if (!host) {
		throw forbidden(`Kanban could not reach machine ${machine} in workspace ${workspace}.`);
	}
	return host;
}

async function resolveWorkspaceRootFolder(
	workspace: WorkspaceId,
	machine: MachineId,
	explicitFolder: string | undefined,
	machineHost: MachineHost,
	callCtx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	if (explicitFolder?.trim()) {
		return explicitFolder.trim();
	}
	try {
		const placeRef = await callCtx.get(PlaceFoldersOf, { workspace, machine });
		const folders = await valueOnce(placeRef.folders, callCtx);
		if (folders.length > 0 && folders[0]) {
			return folders[0];
		}
	} catch {
		// Fall back to machine home when place folders are unset.
	}
	return machineHost.home;
}

function expandPathAgainstRoot(rawPath: string, rootFolder: string, homeFolder: string): string {
	const trimmed = rawPath.trim();
	if (trimmed === "~") return homeFolder;
	if (trimmed.startsWith("~/")) return `${homeFolder.replace(/\/+$/, "")}/${trimmed.slice(2)}`;
	if (isFullPath(trimmed)) return trimmed;
	return appendedPath(rootFolder, trimmed) ?? `${rootFolder.replace(/\/+$/, "")}/${trimmed}`;
}

function requireKanbanPath(path: string, contextLabel = "Board path"): void {
	if (!isKanbanBoardPath(path)) {
		throw invalid("args", `${contextLabel} must end with ".kanban.md". Plain Markdown stays in Files.`);
	}
}

function isSdkNotFoundError(err: unknown): boolean {
	if (!isChordError(err) || err.code !== "invalid" || err.reason !== "args") return false;
	const msg = (
		err.details as { readonly message?: { readonly namespace?: unknown; readonly key?: unknown } } | undefined
	)?.message;
	return msg?.namespace === "pi.files" && msg?.key === "notFound";
}

async function reachableOrMissingPath(
	machineHost: MachineHost,
	reach: Exclude<Awaited<ReturnType<typeof placeReachNow>>, { readonly kind: "none" }>,
	workspace: WorkspaceId,
	candidatePath: string,
	callCtx: Ctx<PiRoamPrincipal>,
): Promise<{ readonly exists: true; readonly path: string } | { readonly exists: false; readonly path: string }> {
	try {
		const canonical = await reachablePath(machineHost, reach, workspace, candidatePath, callCtx);
		return { exists: true, path: canonical };
	} catch (err) {
		// Rely strictly on `reachablePath`'s own `pi.files.notFound` classification so outside/dangling paths
		// always receive the same `outsideFolders` refusal without extra `fileInfo` probes.
		if (isSdkNotFoundError(err)) {
			return { exists: false, path: resolvedPath(candidatePath, "") ?? candidatePath };
		}
		throw err;
	}
}

import { serveBoardThings } from "./thing.server.ts";

export default defineFacet((host) => {
	const searchPool = new WorkspaceSearchPool();
	const revisionGuard = createFileRevisionGuard();
	const rooms = new Rooms();
	serveBoardThings(host, rooms);
	serveAgent(host, revisionGuard, rooms);
	host.serve(
		KanbanBoardFeed,
		(scope, p, _admitted, self) => {
			const things = self.get(Things, {});
			const keep = self.registry(MachineConnections);
			const who = actor(p);
			return {
				sync: async (look, ctx) => {
					rooms.budget(who.by, 24);
					const { workspace, machine, path } = scope;
					if (!isFullPath(path)) throw invalid("args", "Board feed requires a canonical path.");
					const ref = await ctx.get(Gives, { workspace, callerKey: callerKeyOf(who.by) });
					const answers = await ref.answers.watch(ctx);
					const room = rooms.find(scope);
					try {
						if (!Object.hasOwn(ref.answers.value, workspace)) throw forbidden("No access to session.");
						const place = await ctx.get(WorkspaceKindOf, { workspace });
						const kind = await valueOnce(place.kind, ctx);
						place.release();
						if (kind !== SessionWorkspace.name) throw forbidden("Board feed is session-only.");
						const reach = await placeReachNow(things, scope, who.by, ctx);
						if (reach.kind === "none") throw forbidden(reach.denial.text, { message: reach.denial.message });
						const machineHost = await connectMachineInWorkspace(things, keep.value, workspace, machine, ctx);
						const canonical = await reachablePath(machineHost, reach, workspace, path, ctx);
						requireKanbanPath(canonical);
						if (canonical !== path) throw invalid("args", "Board canonical target changed.");
						const gen = room?.generation ?? 0;
						const needsRead = !room?.revision || Date.now() - room.checked >= 1000;
						const snapshot = needsRead
							? await readRevisionText(machineHost.env, path, KANBAN_MAX_BYTES, ctx)
							: undefined;
						if (needsRead && !snapshot) throw invalid("args", "Board missing.");
						// A parent directory may have been replaced while reading. Do not
						// publish such bytes or attribute a change to this board.
						if (snapshot && (await reachablePath(machineHost, reach, workspace, path, ctx)) !== path)
							throw invalid("args", "Board canonical target changed.");
						const fresh = await placeReachNow(things, scope, who.by, ctx);
						if (!Object.hasOwn(ref.answers.value, workspace) || fresh.kind === "none")
							throw forbidden("Board access was revoked.");
						if (
							fresh.kind === "read" &&
							!inFolders(fresh.folders, path) &&
							!(reach.kind === "read" && sameFolders(reach.folders, fresh.folders))
						)
							throw forbidden("Board access changed.");
						ctx.abortSignal?.throwIfAborted();
						const active = rooms.at(scope);
						active.touch(machineHost.env, path);
						if (snapshot && gen === active.generation && !revisionGuard.isSaving(machineHost.env.id, path))
							active.observe(snapshot);
						if (!active.revision) throw invalid("args", "Board is changing. Try again.");
						active.look(who, look);
						return {
							revision: active.revision,
							writable: fresh.kind === "use",
							here: active.list(),
							activity: active.activity,
						};
					} catch (error) {
						room?.leave(who.by, look.tab);
						throw error;
					} finally {
						await answers.stop().catch(() => {});
						ref.release();
					}
				},
				leave: async ({ tab }) => {
					rooms.find(scope)?.leave(who.by, tab);
					return null;
				},
			};
		},
		{ admit: (_scope, p) => constant(p?.kind === "person" ? allow({}) : deny(PERSON_ONLY_REASON)) },
	);

	host.serve(
		KanbanService,
		(_params, _principal, _admitted, svcSelf) => {
			const things = svcSelf.get(Things, {});
			const keep = svcSelf.registry(MachineConnections);

			const resolveAuthorizedMachine = async (
				workspace: WorkspaceId,
				machine: MachineId,
				callCtx: Ctx<PiRoamPrincipal>,
			) => {
				if (callCtx.principal?.kind !== "person") {
					throw forbidden(PERSON_ONLY_REASON);
				}
				const caller = callerOfPrincipal(callCtx.principal);
				const reach = await placeReachNow(things, { workspace, machine }, caller, callCtx);
				if (reach.kind === "none") {
					throw forbidden(reach.denial.text, { message: reach.denial.message });
				}
				const machineHost = await connectMachineInWorkspace(things, keep.value, workspace, machine, callCtx);
				return { reach, machineHost };
			};

			type Lookup = Awaited<ReturnType<typeof resolveAuthorizedMachine>>;
			const discover = async <T>(
				workspace: WorkspaceId,
				machine: MachineId,
				ctx: Ctx<PiRoamPrincipal>,
				read: (initial: Lookup) => Promise<T>,
				verify: (value: T, live: Lookup) => Promise<T>,
			): Promise<T> => {
				const initial = await resolveAuthorizedMachine(workspace, machine, ctx);
				const current = async () => {
					const { machineHost } = await resolveAuthorizedMachine(workspace, machine, ctx);
					// The connection lookup can also wait. End on the current access answer.
					const reach = await placeReachNow(
						things,
						{ workspace, machine },
						callerOfPrincipal(ctx.principal!),
						ctx,
					);
					if (
						machineHost.env.id !== initial.machineHost.env.id ||
						reach.kind !== initial.reach.kind ||
						(reach.kind === "read" &&
							initial.reach.kind === "read" &&
							!sameFolders(reach.folders, initial.reach.folders))
					)
						throw forbidden("Board discovery access changed. Try again.");
					ctx.abortSignal?.throwIfAborted();
					return { machineHost, reach };
				};
				let result: T;
				try {
					result = await read(initial);
				} catch (error) {
					await current();
					throw error;
				}
				const live = await current();
				// Recheck even on errors: a failed revalidation can itself include an old path.
				try {
					return await verify(result, live);
				} finally {
					await current();
				}
			};

			return {
				findFiles: async ({ workspace, machine, folder, query, limit }, callCtx) => {
					if (callCtx.principal?.kind !== "person") {
						throw forbidden(PERSON_ONLY_REASON);
					}
					if (!machine) {
						throw invalid("args", "Select a workspace machine before searching for boards.");
					}
					const trimmed = query.trim();
					const isStep = trimmed.startsWith("/") || trimmed === "~" || trimmed.startsWith("~/");
					let inputRoot = "";
					let stepExists = true;
					return discover(
						workspace,
						machine,
						callCtx,
						async ({ reach, machineHost }) => {
							let query = trimmed;
							let rootFolder: string;
							if (isStep) {
								const expanded =
									trimmed === "~"
										? `${machineHost.home.replace(/\/+$/, "")}/`
										: expandPathAgainstRoot(trimmed, machineHost.home, machineHost.home);
								const slash = expanded.lastIndexOf("/");
								inputRoot = slash <= 0 ? "/" : expanded.slice(0, slash);
								const checked = await reachableOrMissingPath(machineHost, reach, workspace, inputRoot, callCtx);
								rootFolder = checked.path;
								stepExists = checked.exists;
								if (!stepExists) return { machine, items: [], rootFolder, truncated: false };
								// Search the exact directory we authorised, not an alias that can move during I/O.
								query = `${rootFolder.replace(/\/+$/, "")}/${expanded.slice(slash + 1)}`;
							} else {
								rootFolder = await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
								inputRoot = rootFolder;
							}

							const wantLimit = Math.max(1, Math.min(50, limit ?? TYPEAHEAD_LIMIT_DEFAULT));

							const search = (q: string) =>
								searchPool.searchWorkspace({
									host: machineHost,
									reach,
									workspace,
									rootFolder,
									query: q,
									limit: 50,
									context: callCtx,
								});
							const primary = await search(query || ".kanban.md");
							const items = primary.items.filter(
								(item) => item.kind === "directory" || isKanbanBoardPath(item.path),
							);
							if (!trimmed)
								return {
									...primary,
									machine,
									items: items.slice(0, wantLimit).map(({ marks: _marks, ...item }) => item),
								};

							// In large repos where generic files crowd the top 50, also check `.kanban.md` matches.
							if (!isStep && !trimmed.endsWith("/") && !items.some((item) => item.kind === "file")) {
								const boardCandidates = await search(".kanban.md");
								const seen = new Set(items.map((item) => item.path));
								for (const item of boardCandidates.items) {
									if (seen.has(item.path) || !isKanbanBoardPath(item.path)) continue;
									const m = matchFuzzyPath(trimmed, item.displayPath);
									if (!m) continue;
									seen.add(item.path);
									items.push({
										path: item.path,
										displayPath: item.displayPath,
										kind: item.kind,
										...(m.marks.length > 0 ? { marks: m.marks } : {}),
									});
								}
							}

							return { ...primary, machine, items: items.slice(0, wantLimit) };
						},
						async (found, { reach, machineHost }) => {
							const verifyRoot = async () => {
								const now = await reachableOrMissingPath(machineHost, reach, workspace, inputRoot, callCtx);
								if (now.exists !== stepExists || now.path !== found.rootFolder)
									throw invalid("args", "Board search folder changed. Try again.");
								return now.path;
							};
							const rootFolder = await verifyRoot();
							const items = await Promise.all(
								found.items.map(async (item) => {
									if (pathBelow(rootFolder, item.path) === undefined) return undefined;
									try {
										return (await reachablePath(machineHost, reach, workspace, item.path, callCtx)) ===
											item.path
											? item
											: undefined;
									} catch {
										callCtx.abortSignal?.throwIfAborted();
										return undefined;
									}
								}),
							);
							// The requested directory can retarget while an item is being checked.
							await verifyRoot();
							return { ...found, rootFolder, items: items.filter((item) => item !== undefined) };
						},
					);
				},

				resolveTarget: async ({ workspace, machine: requestedMachine, folder, baseBoardPath, target }, ctx) => {
					const machine = await resolveWorkspaceMachine(workspace, requestedMachine, ctx);
					let base: string | undefined;
					let candidate: string | undefined;
					let checked: Awaited<ReturnType<typeof reachableOrMissingPath>> | undefined;
					return discover<KanbanResolvedTarget>(
						workspace,
						machine,
						ctx,
						async ({ reach, machineHost }) => {
							if (baseBoardPath !== undefined) {
								if (!isFullPath(baseBoardPath)) throw invalid("args", "Base board path must be a full path.");
								requireKanbanPath(baseBoardPath, "Base board path");
								const canonical = await reachablePath(machineHost, reach, workspace, baseBoardPath, ctx);
								if (canonical !== baseBoardPath)
									throw invalid(
										"args",
										"Base board canonical target changed through a symbolic link; refusing to resolve relative link.",
									);
								base = canonical;
								const resolved = resolveBoardLinkTargetPath(base, target);
								if (!resolved.ok) return { machine, kind: "invalid", error: resolved.error };
								candidate = resolved.path;
								requireKanbanPath(candidate, "Board link");
							} else {
								const input = target.trim();
								const root = isFullPath(input)
									? machineHost.home
									: await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, ctx);
								candidate = expandPathAgainstRoot(input, root, machineHost.home);
							}
							checked = await reachableOrMissingPath(machineHost, reach, workspace, candidate, ctx);
							const resolvedPath = checked.path;
							if (!checked.exists) return { machine, kind: "missing", resolvedPath };
							if (base && !isKanbanBoardPath(resolvedPath))
								return {
									machine,
									kind: "invalid",
									error: "Board link changes file format through a symbolic link.",
								};
							const info = await machineHost.env.fileInfo(resolvedPath, ctx);
							if (!info.ok) {
								if (info.error.code === "not_found") return { machine, kind: "missing", resolvedPath };
								throw invalid("args", `Cannot inspect "${resolvedPath}": ${info.error.message}`);
							}
							if (info.value.kind === "directory")
								return base
									? {
											machine,
											kind: "invalid",
											error: `"${resolvedPath}" is a folder, not a .kanban.md board.`,
										}
									: { machine, kind: "directory", resolvedPath };
							if (info.value.kind !== "file")
								return { machine, kind: "invalid", error: `"${resolvedPath}" is not a regular file.` };
							if (!isKanbanBoardPath(candidate) || !isKanbanBoardPath(resolvedPath))
								return {
									machine,
									kind: "invalid",
									error: "Kanban opens .kanban.md files only. Plain Markdown stays in Files.",
								};
							return { machine, kind: "board", resolvedPath };
						},
						async (result, { reach, machineHost }) => {
							if (base && (await reachablePath(machineHost, reach, workspace, base, ctx)) !== base)
								throw invalid(
									"args",
									"Base board canonical target changed through a symbolic link; refusing to resolve relative link.",
								);
							if (candidate && checked) {
								const fresh = await reachableOrMissingPath(machineHost, reach, workspace, candidate, ctx);
								if (fresh.exists !== checked.exists || fresh.path !== checked.path)
									throw invalid("args", "Board target changed during lookup. Try again.");
							}
							return result;
						},
					);
				},

				openBoard: async ({ workspace, machine, folder, path, expectedCanonicalPath }, callCtx) => {
					const { reach, machineHost } = await resolveAuthorizedMachine(workspace, machine, callCtx);
					const rootFolder =
						isFullPath(path.trim()) && !path.trim().startsWith("~")
							? machineHost.home
							: await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
					const candidatePath = expandPathAgainstRoot(path, rootFolder, machineHost.home);
					requireKanbanPath(candidatePath);

					if (expectedCanonicalPath !== undefined) {
						if (!isFullPath(expectedCanonicalPath)) {
							throw invalid("args", "Expected canonical board path must be a full path.");
						}
						requireKanbanPath(expectedCanonicalPath);
					}

					const resolvedPath = await reachablePath(machineHost, reach, workspace, candidatePath, callCtx);
					if (!isKanbanBoardPath(resolvedPath)) {
						throw invalid("args", "Board path changes file format through a symbolic link.");
					}
					if (expectedCanonicalPath !== undefined && resolvedPath !== expectedCanonicalPath) {
						throw invalid(
							"args",
							"Board canonical target changed through a symbolic link; refusing to retarget.",
						);
					}

					const snapshot = await readRevisionText(machineHost.env, resolvedPath, KANBAN_MAX_BYTES, callCtx);
					if (!snapshot) {
						throw invalid("args", `Board file not found: "${resolvedPath}".`);
					}
					if ((await reachablePath(machineHost, reach, workspace, candidatePath, callCtx)) !== resolvedPath)
						throw invalid(
							"args",
							"Board canonical target changed through a symbolic link; refusing to retarget.",
						);
					const finalReach = await placeReachNow(
						things,
						{ workspace, machine },
						callerOfPrincipal(callCtx.principal!),
						callCtx,
					);
					if (
						finalReach.kind === "none" ||
						(finalReach.kind === "read" &&
							!inFolders(finalReach.folders, resolvedPath) &&
							!(reach.kind === "read" && sameFolders(reach.folders, finalReach.folders)))
					)
						throw forbidden("Board access changed.");
					const parsed = parseKanbanMarkdown(snapshot.content);
					return {
						machine,
						path: resolvedPath,
						content: snapshot.content,
						size: snapshot.size,
						mtimeMs: snapshot.mtimeMs,
						revision: snapshot.revision,
						writable: finalReach.kind === "use",
						formatEditable: parsed.editable,
						...(parsed.unsupportedReason !== undefined ? { unsupportedReason: parsed.unsupportedReason } : {}),
					};
				},

				saveBoard: async ({ workspace, machine, path, content, expectedRevision }, callCtx) => {
					if (!isFullPath(path)) {
						throw invalid("args", "Saving a board requires a full file path.");
					}
					requireKanbanPath(path);

					const { reach, machineHost } = await resolveAuthorizedMachine(workspace, machine, callCtx);
					if (reach.kind !== "use") {
						return {
							ok: false as const,
							reason: "readonly" as const,
							error: "Saving a board requires Use access on the machine.",
						};
					}
					const checked = await reachableOrMissingPath(machineHost, reach, workspace, path, callCtx);
					if (!checked.exists) {
						return {
							ok: false as const,
							reason: "missing" as const,
							error: "The board file was removed on disk. Your draft was not saved.",
						};
					}
					const resolvedPath = checked.path;
					if (!isKanbanBoardPath(resolvedPath)) {
						throw invalid("args", "Board path changes file format through a symbolic link.");
					}
					// `saveBoard` always receives the frozen canonical path from `openBoard`.
					// If `path` or an ancestor directory was replaced with an in-workspace symlink to another board `B`,
					// refuse BEFORE reading `B` so we never overwrite `B` or leak `B`'s content/revision in a conflict reply!
					if (resolvedPath !== path) {
						throw invalid("args", "Board canonical target changed through a symbolic link; refusing to save.");
					}
					const directInfo = await machineHost.env.fileInfo(path, callCtx);
					if (!directInfo.ok) {
						if (directInfo.error.code === "not_found") {
							return {
								ok: false as const,
								reason: "missing" as const,
								error: "The board file was removed on disk. Your draft was not saved.",
							};
						}
						throw invalid("args", `Cannot inspect "${path}": ${directInfo.error.message}`);
					}
					if (directInfo.value.kind !== "file") {
						throw invalid("args", "Board path is no longer a regular file; refusing to save.");
					}

					// Validate outgoing UTF-8, NUL bytes, byte budget and lossless Kanban structure before touching disk.
					const encoded = new TextEncoder().encode(content);
					if (decodeStrictUtf8(encoded, KANBAN_MAX_BYTES) !== content)
						throw invalid("args", "Invalid Unicode board content.");
					const parsedOutgoing = parseKanbanMarkdown(content);
					if (!parsedOutgoing.editable) {
						throw invalid(
							"args",
							parsedOutgoing.unsupportedReason ?? "Board contains unsupported Markdown and cannot be saved.",
						);
					}

					const outcome = await revisionGuard.checkAndWrite({
						env: machineHost.env,
						path: resolvedPath,
						expectedRevision,
						maxBytes: KANBAN_MAX_BYTES,
						ctx: callCtx,
						write: async (current) => {
							const currentText = decodeStrictUtf8(current.bytes, KANBAN_MAX_BYTES);
							const parsedCurrent = parseKanbanMarkdown(currentText);
							if (!parsedCurrent.editable) {
								throw invalid(
									"args",
									parsedCurrent.unsupportedReason ??
										"Existing file contains unsupported Markdown; refusing a lossy board save.",
								);
							}

							// ExecutionEnv.writeFile has no external compare-and-swap across separate processes.
							const live = await resolveAuthorizedMachine(workspace, machine, callCtx);
							if (
								live.reach.kind !== "use" ||
								live.machineHost.env.id !== machineHost.env.id ||
								(await reachablePath(live.machineHost, live.reach, workspace, path, callCtx)) !== resolvedPath
							)
								throw forbidden("Board access or target changed.");
							if (
								(
									await placeReachNow(
										things,
										{ workspace, machine },
										callerOfPrincipal(callCtx.principal!),
										callCtx,
									)
								).kind !== "use"
							)
								throw forbidden("Board write access was revoked.");
							callCtx.abortSignal?.throwIfAborted();
							const written = await machineHost.env.writeFile(resolvedPath, encoded, callCtx);
							if (!written.ok) {
								throw invalid("args", `Could not save "${resolvedPath}": ${written.error.message}`);
							}
							const room = rooms.at({ workspace, machine, path });
							room.observe({ content: currentText, revision: current.revision });
							room.observe({ content, revision: fileRevision(path, encoded) }, actor(callCtx.principal!));
							const afterInfo = await machineHost.env.fileInfo(resolvedPath, callCtx);
							return {
								mtimeMs: afterInfo.ok ? afterInfo.value.mtimeMs : Date.now(),
								revision: fileRevision(resolvedPath, encoded),
							};
						},
					});

					if (!outcome.ok) {
						if (outcome.reason === "busy") {
							return {
								ok: false as const,
								reason: "busy" as const,
								error: "A save is already in progress for this board. Try again.",
							};
						}
						if (outcome.reason === "missing") {
							return {
								ok: false as const,
								reason: "missing" as const,
								error: "The board file was removed on disk. Your draft was not saved.",
							};
						}
						const live = await resolveAuthorizedMachine(workspace, machine, callCtx);
						if (
							live.machineHost.env.id !== machineHost.env.id ||
							(await reachablePath(live.machineHost, live.reach, workspace, path, callCtx)) !== resolvedPath
						)
							throw forbidden("Board access or target changed.");
						if (
							(
								await placeReachNow(
									things,
									{ workspace, machine },
									callerOfPrincipal(callCtx.principal!),
									callCtx,
								)
							).kind !== "use"
						)
							throw forbidden("Board write access was revoked.");
						let remoteContent: string | undefined;
						try {
							remoteContent = decodeStrictUtf8(outcome.current.bytes, KANBAN_MAX_BYTES);
						} catch {
							remoteContent = undefined;
						}
						return {
							ok: false as const,
							reason: "conflict" as const,
							error: "The board file changed on disk since it was opened.",
							remoteRevision: outcome.current.revision,
							remoteMtimeMs: outcome.current.mtimeMs,
							...(remoteContent !== undefined ? { remoteContent } : {}),
						};
					}

					return {
						ok: true as const,
						path: resolvedPath,
						size: encoded.byteLength,
						mtimeMs: outcome.value.mtimeMs,
						revision: outcome.value.revision,
					};
				},
			};
		},
		{
			admit: (_params, principal) => constant(principal?.kind === "person" ? allow({}) : deny(PERSON_ONLY_REASON)),
		},
	);
});
