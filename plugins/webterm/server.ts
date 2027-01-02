// Server facet for `rcarmo.webterm`:
// - Drives persistent `pi-env` daemon PTYs via `MachineHost.terminals` (`KeptTerminals`, `scope: "rcarmo.webterm"`)
//   on any admitted machine whose native connector provides kept terminals.
// - Enforces Pi Roam's live machine rule (`Use`/`Work` required to open, type, resize, upload, or close;
//   `Read` permitted for `"Watching only"` live attach and export).
// - Serves `ghostty-web` browser UMD + `ghostty-vt.wasm` under `/x/rcarmo.webterm/runtime/*` and
//   single-use ticketed PTY WebSockets at `/x/rcarmo.webterm/pty/:ticket` with single-driver `4001` handoff.

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pluginFile } from "@earendil-works/chord/plugins";
import {
	allow,
	appendedPath,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	idOf,
	invalid,
	isFullPath,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type SessionId,
	ThingsList,
	untilAborted,
	uuidv7,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	callerOfPrincipal,
	Gives,
	Http,
	ServerRuntime,
	SessionAccess,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import {
	checkMachine,
	MachineConnections,
	type MachineHost,
	machineAccess,
	machineAnswer,
	reachMachine,
	scratchRootOf,
} from "@earendil-works/pi-roam/v1/server/environments";
import { PlaceFoldersOf } from "@earendil-works/pi-roam/v1/server/files";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	buildWebtermSpawnEnv,
	encodeWebtermKeys,
	formatTerminalExport,
	quoteWebtermUploadPaths,
	RetainedByteRing,
	stripVtToPlainText,
	VtMetadataScanner,
	WEBTERM_RUNTIME_JS_PATH,
	WEBTERM_RUNTIME_PREFIX,
	WEBTERM_RUNTIME_WASM_PATH,
	WEBTERM_SCOPE,
	WEBTERM_SOCKET_PATH,
	WebtermBidiPreference,
	WebtermFontSizePreference,
	WebtermPanePreference,
	WebtermRendererPreference,
	WebtermService,
	type WebtermSummary,
} from "./contract.ts";
import { MAX_INPUT_BYTES, TerminalInputBudget } from "./flow.ts";
import { closeKeptTerminal } from "./kept.server.ts";
import { webtermPlugin } from "./plugin.ts";
import { type AttachedSocketPeer, type AttachTicket, attachTerminalSocket } from "./socket.server.ts";
import { saveWebtermUploads } from "./upload.server.ts";

const TICKET_TTL_MS = 60_000;
const MAX_TERMINALS_PER_SESSION = 12;
const MAX_EXITED_PER_SESSION = 12;

interface ManagedTerminal {
	readonly id: string;
	readonly session: SessionId;
	readonly windowNumber: number;
	readonly name: string;
	readonly machine: MachineId;
	readonly cwd: string;
	readonly opener: "person" | "agent";
	readonly createdAtMs: number;
	readonly ring: RetainedByteRing;
	readonly scanner: VtMetadataScanner;
	readonly peers: Set<AttachedSocketPeer>;
	driver: AttachedSocketPeer | null;
	readonly keptId: string | null;
	closing: Promise<void> | null;
	cols: number;
	rows: number;
	running: boolean;
	exitCode: number | null;
	write(bytes: Uint8Array): void;
	resize(cols: number, rows: number): void;
	dispose(): void;
	forgetExited(): Promise<void>;
}

let cachedGhosttyBundle: Promise<string> | undefined;
let cachedGhosttyWasm: Promise<Uint8Array> | undefined;

function loadGhosttyBrowserScript(): Promise<string> {
	if (!cachedGhosttyBundle) {
		cachedGhosttyBundle = (async () => {
			const req = createRequire(pluginFile("package.json"));
			const cjsPath = req.resolve("ghostty-web");
			const umdSource = await readFile(cjsPath, "utf8");
			return `(function(){const exports={};const module={exports};${umdSource}\nglobalThis.__rcarmoGhosttyWeb=module.exports;})();\n`;
		})().catch((err) => {
			cachedGhosttyBundle = undefined;
			throw err;
		});
	}
	return cachedGhosttyBundle;
}

function loadGhosttyWasmBytes(): Promise<Uint8Array> {
	if (!cachedGhosttyWasm) {
		cachedGhosttyWasm = (async () => {
			const req = createRequire(pluginFile("package.json"));
			const wasmPath = req.resolve("ghostty-web/ghostty-vt.wasm");
			const buf = await readFile(wasmPath);
			return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
		})().catch((err) => {
			cachedGhosttyWasm = undefined;
			throw err;
		});
	}
	return cachedGhosttyWasm;
}

async function valueOnce<T>(member: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await member.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

async function resolveDefaultMachineInWorkspace(
	workspace: WorkspaceId,
	callCtx: Ctx<PiRoamPrincipal>,
): Promise<MachineId | undefined> {
	for (const ws of [workspace, PI_WORKSPACE]) {
		try {
			const listRef = await callCtx.get(ThingsList, { workspace: ws, kind: Machine.name, from: "" });
			const listed = await valueOnce(listRef.list, callCtx);
			for (const row of listed.rows) {
				const machineId = idOf(Machine, row);
				if (machineId) return machineId;
			}
		} catch {
			// Try fallback workspace.
		}
	}
	return undefined;
}

async function resolveSessionFolder(
	session: SessionId,
	machine: MachineId,
	explicitCwd: string | undefined,
	machineHost: MachineHost,
	callCtx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	// A picker supplies an absolute path, whose final spaces may be part of the name.
	if (explicitCwd && isFullPath(explicitCwd)) return explicitCwd;
	let baseFolder = machineHost.home;
	try {
		const placeRef = await callCtx.get(PlaceFoldersOf, { workspace: session, machine });
		const folders = await valueOnce(placeRef.folders, callCtx);
		if (folders.length > 0 && folders[0]) baseFolder = folders[0];
	} catch {
		// Fall back to machine home.
	}
	const trimmed = explicitCwd?.trim();
	if (!trimmed || trimmed === ".") return baseFolder;
	if (isFullPath(trimmed)) return trimmed;
	return appendedPath(baseFolder, trimmed) ?? `${baseFolder.replace(/\/+$/, "")}/${trimmed}`;
}

function joinMachinePath(base: string, child: string, platform: "posix" | "windows"): string {
	const sep = platform === "windows" ? "\\" : "/";
	return `${base.replace(/[/\\]+$/, "")}${sep}${child}`;
}

function summaryOf(t: ManagedTerminal): WebtermSummary {
	return {
		id: t.id,
		session: t.session,
		windowNumber: t.windowNumber,
		name: t.name,
		machine: t.machine,
		cwd: t.cwd,
		reportedCwd: t.scanner.state.reportedCwd || t.cwd,
		title: t.scanner.state.title || t.name || `Shell ${t.windowNumber}`,
		running: t.running,
		exitCode: t.exitCode,
		cols: t.cols,
		rows: t.rows,
		bellCount: t.scanner.state.bellCount,
		programStatus: t.scanner.state.programStatus,
		progressPercent: t.scanner.state.progressPercent,
		promptCount: t.scanner.state.promptCount,
		promptLines: [...t.scanner.state.promptLineOffsets.slice(-64)],
		opener: t.opener,
		createdAtMs: t.createdAtMs,
	};
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		WebtermPanePreference,
		WebtermFontSizePreference,
		WebtermRendererPreference,
		WebtermBidiPreference,
	]);

	const sessions = new Map<SessionId, Map<string, ManagedTerminal>>();
	const ended = new Map<SessionId, Set<ManagedTerminal>>();
	const opening = new Map<SessionId, Set<number>>();
	const terminalsOf = (session: SessionId) => Array.from(sessions.get(session)?.values() ?? []);
	const tickets = new Map<string, AttachTicket>();
	const summaryListeners = new Map<SessionId, Set<(rows: WebtermSummary[]) => void>>();
	const summariesOf = (session: SessionId) =>
		terminalsOf(session)
			.sort((a, b) => a.createdAtMs - b.createdAtMs)
			.map(summaryOf);
	const removeTerminal = (terminal: ManagedTerminal) => {
		const { session, id } = terminal;
		const windows = sessions.get(session);
		if (windows?.get(id) !== terminal) return;
		windows.delete(id);
		if (!windows.size) sessions.delete(session);
		const exited = ended.get(session);
		exited?.delete(terminal);
		if (!exited?.size) ended.delete(session);
		for (const [key, ticket] of tickets) {
			if (ticket.session === session && ticket.terminalId === id) tickets.delete(key);
		}
		terminal.dispose();
	};
	const closeAndRemove = (terminal: ManagedTerminal, close: () => Promise<void>): Promise<void> => {
		if (terminal.closing) return terminal.closing;
		terminal.closing = Promise.resolve()
			.then(async () => {
				await close();
				removeTerminal(terminal);
				publishSummaries(terminal.session);
			})
			.finally(() => {
				terminal.closing = null;
			});
		return terminal.closing;
	};
	const retainEnded = (terminal: ManagedTerminal) => {
		if (terminal.exitCode === null) return; // Attachment loss does not prove the PTY stopped.
		const { session } = terminal;
		const exited = ended.get(session) ?? new Set<ManagedTerminal>();
		exited.add(terminal);
		ended.set(session, exited);
		// Keep the newest confirmed exits. Older entries remain addressable until the connector confirms cleanup.
		const older = [...exited].slice(0, Math.max(0, exited.size - MAX_EXITED_PER_SESSION));
		for (const oldest of older) {
			if (!oldest.closing) void closeAndRemove(oldest, () => oldest.forgetExited()).catch(() => {});
		}
	};
	const publishSummaries = (session: SessionId) => {
		const listeners = summaryListeners.get(session);
		if (!listeners?.size) return;
		const rows = summariesOf(session);
		for (const listener of listeners) listener(rows);
	};

	let ticketSweep: ReturnType<typeof setTimeout> | undefined;
	const pruneTickets = () => {
		const now = Date.now();
		for (const [k, v] of tickets) {
			if (now >= v.expiresAt) tickets.delete(k);
		}
		// Expired tickets are swept even if nobody mints another one.
		if (tickets.size && ticketSweep === undefined) {
			ticketSweep = setTimeout(() => {
				ticketSweep = undefined;
				pruneTickets();
			}, TICKET_TTL_MS);
			ticketSweep.unref?.();
		}
	};

	const reserveWindow = (session: SessionId) => {
		const pending = opening.get(session) ?? new Set<number>();
		const existing = terminalsOf(session);
		if (
			existing.filter((terminal) => terminal.running || terminal.exitCode === null).length + pending.size >=
			MAX_TERMINALS_PER_SESSION
		) {
			throw invalid(
				"args",
				`At most ${MAX_TERMINALS_PER_SESSION} active Webterm windows per session, including opens and unconfirmed exits.`,
			);
		}
		if (existing.length + pending.size >= MAX_TERMINALS_PER_SESSION + MAX_EXITED_PER_SESSION) {
			throw invalid("args", "Webterm has too many retained windows. End an existing window before opening another.");
		}
		const used = new Set([...pending, ...existing.map((terminal) => terminal.windowNumber)]);
		let windowNumber = 1;
		while (used.has(windowNumber)) windowNumber += 1;
		pending.add(windowNumber);
		opening.set(session, pending);
		return {
			windowNumber,
			release: () => {
				if (opening.get(session) !== pending) return;
				pending.delete(windowNumber);
				if (!pending.size) opening.delete(session);
			},
		};
	};

	host.serve(
		WebtermService,
		({ session: scope }, principal, _admitted, svcSelf) => {
			const things = svcSelf.get(Things, {});
			const keep = svcSelf.registry(MachineConnections);
			const caller = callerOfPrincipal(principal);
			const terminalsCell = svcSelf.writable(summariesOf(scope));
			const answers = svcSelf.get(Gives, { workspace: scope, callerKey: callerKeyOf(caller) }).answers;
			const visible = (rows: WebtermSummary[], given: typeof answers.value) =>
				rows.filter((row) => {
					const answer = given[row.machine];
					return machineAccess(caller, answer?.implements === Machine.name ? answer : undefined) !== "none";
				});
			const checkSession = (session: SessionId) => {
				if (session !== scope) throw forbidden("rcarmo.webterm: terminal service is scoped to its session");
			};

			svcSelf.onLive(async (ctx) => {
				const listeners = summaryListeners.get(scope) ?? new Set<(rows: WebtermSummary[]) => void>();
				summaryListeners.set(scope, listeners);
				const onSummaries = (rows: WebtermSummary[]) => {
					if (!ctx.abortSignal?.aborted) terminalsCell.set(rows);
				};
				listeners.add(onSummaries);
				try {
					onSummaries(summariesOf(scope));
					await untilAborted(ctx);
				} finally {
					listeners.delete(onSummaries);
					if (!listeners.size) summaryListeners.delete(scope);
				}
			});

			return {
				terminals: svcSelf.derive([terminalsCell, answers], ([rows, given]) => visible(rows, given)),

				listTerminals: async ({ session }, callCtx) => {
					checkSession(session);
					const given = await valueOnce(answers, callCtx);
					return { terminals: visible(summariesOf(session), given) };
				},

				openTerminal: async (
					{ session, machine: explicitMachine, cwd: explicitCwd, name, command, cols, rows, scheme },
					callCtx,
				) => {
					checkSession(session);
					const reservation = reserveWindow(session);
					let reserved = true;
					const release = () => {
						if (!reserved) return;
						reserved = false;
						reservation.release();
					};
					try {
						const machine = explicitMachine ?? (await resolveDefaultMachineInWorkspace(session, callCtx));
						if (!machine) {
							throw invalid("args", "rcarmo.webterm: no reachable machine found for this session.");
						}
						const answer = await machineAnswer(things, session, machine, caller, callCtx);
						checkMachine(machine, caller, answer);

						const machineHost = await reachMachine(things, keep.value, session, machine, callCtx);
						if (!machineHost) {
							throw invalid("args", `rcarmo.webterm: machine ${machine} cannot be reached.`);
						}

						const terminals = machineHost.terminals;
						if (!terminals) {
							throw invalid("args", `rcarmo.webterm: machine ${machine} does not provide kept terminals.`);
						}
						const resolvedCwd =
							explicitMachine && explicitCwd === undefined
								? machineHost.home
								: await resolveSessionFolder(session, machine, explicitCwd, machineHost, callCtx);
						const ghosttyResourcesDir = joinMachinePath(
							scratchRootOf(machineHost),
							"webterm-ghostty",
							machineHost.platform,
						);
						await machineHost.env.createDir(ghosttyResourcesDir, { recursive: true }, callCtx).catch(() => {});

						const initCols = cols ?? 100;
						const initRows = rows ?? 30;
						const spawnEnv = buildWebtermSpawnEnv(scheme ?? "dark", ghosttyResourcesDir);
						const id = `wt_${uuidv7()}`;
						const ring = new RetainedByteRing();
						const scanner = new VtMetadataScanner();
						const peers = new Set<AttachedSocketPeer>();
						const inputBudget = new TerminalInputBudget();

						let disposed = false;
						let notifyTimer: ReturnType<typeof setTimeout> | undefined;
						const schedulePublish = () => {
							if (notifyTimer !== undefined) return;
							notifyTimer = setTimeout(() => {
								notifyTimer = undefined;
								publishSummaries(session);
							}, 80);
							notifyTimer.unref?.();
						};

						const onOutputChunk = (chunk: Uint8Array) => {
							if (disposed || chunk.byteLength === 0) return;
							ring.append(chunk);
							const metaChanged = scanner.feed(chunk);
							for (const peer of peers) peer.send(chunk);
							if (metaChanged) schedulePublish();
						};

						checkMachine(machine, caller, await machineAnswer(things, session, machine, caller, callCtx));
						callCtx.abortSignal?.throwIfAborted();
						const remoteHandle = await terminals
							.open({
								cwd: resolvedCwd,
								env: spawnEnv,
								cols: initCols,
								rows: initRows,
								keep: { scope: WEBTERM_SCOPE, tag: `${session}:${id}` },
								onData: onOutputChunk,
							})
							.catch((error) => {
								disposed = true;
								if (notifyTimer !== undefined) clearTimeout(notifyTimer);
								throw error;
							});

						const managed: ManagedTerminal = {
							id,
							session,
							windowNumber: reservation.windowNumber,
							name: name?.trim() ?? "",
							machine,
							cwd: resolvedCwd,
							opener: caller.kind === "agent" ? "agent" : "person",
							createdAtMs: Date.now(),
							ring,
							scanner,
							peers,
							driver: null,
							keptId: remoteHandle.kept ?? null,
							closing: null,
							cols: initCols,
							rows: initRows,
							running: true,
							exitCode: null,
							write(bytes: Uint8Array) {
								if (!managed.running || !bytes.byteLength) return;
								if (
									managed.closing ||
									bytes.byteLength > MAX_INPUT_BYTES ||
									!inputBudget.take(bytes.byteLength)
								)
									throw invalid(
										"args",
										"Webterm input limit reached or the window is closing. Try again after it settles.",
									);
								remoteHandle.write(bytes);
							},
							resize(nextCols: number, nextRows: number) {
								if (!managed.running || (managed.cols === nextCols && managed.rows === nextRows)) return;
								if (managed.closing || !inputBudget.take(0))
									throw invalid("args", "Webterm input limit reached or the window is closing.");
								managed.cols = nextCols;
								managed.rows = nextRows;
								remoteHandle.resize(nextCols, nextRows);
								schedulePublish();
							},
							dispose() {
								disposed = true;
								managed.running = false;
								if (notifyTimer !== undefined) clearTimeout(notifyTimer);
								try {
									remoteHandle.detach();
								} catch {
									// The remote connector may already have detached during pane teardown.
								}
								for (const peer of peers) {
									try {
										peer.close(1000, "closed");
									} catch {
										// A browser peer may already have closed its socket.
									}
								}
								peers.clear();
								managed.driver = null;
							},
							async forgetExited() {
								// A failed attachment can leave its PTY running. Forget only a confirmed exit,
								// by the exact kept ID on the connector that opened it (never by a workspace sweep).
								if (managed.exitCode !== null && managed.keptId) {
									await closeKeptTerminal(managed.keptId, () => terminals);
								}
							},
						};

						const markExited = (code: number | null) => {
							if (!managed.running) return;
							managed.running = false;
							managed.exitCode = code;
							const exitFrame = JSON.stringify(["exit", { code }]);
							for (const peer of peers) peer.send(exitFrame);
							retainEnded(managed);
							publishSummaries(session);
						};

						let tracked = false;
						const track = () => {
							if (tracked) return;
							tracked = true;
							const windows = sessions.get(session) ?? new Map<string, ManagedTerminal>();
							windows.set(id, managed);
							sessions.set(session, windows);
							release();
							void remoteHandle.exited.then(
								(code) => markExited(code ?? null),
								() => markExited(null),
							);
						};
						try {
							callCtx.abortSignal?.throwIfAborted();
							checkMachine(machine, caller, await machineAnswer(things, session, machine, caller, callCtx));
							callCtx.abortSignal?.throwIfAborted();
							track();
							if (command?.trim()) managed.write(new TextEncoder().encode(`${command}\n`));
						} catch (error) {
							track(); // A failed cleanup still leaves the exact terminal available for retry.
							await closeAndRemove(managed, async () => {
								if (managed.keptId) await closeKeptTerminal(managed.keptId, () => terminals);
							}).catch(() => publishSummaries(session));
							throw error;
						}
						publishSummaries(session);
						return summaryOf(managed);
					} finally {
						release();
					}
				},

				mintAttachTicket: async ({ session, terminal, takeover }, callCtx) => {
					checkSession(session);
					const managed = sessions.get(session)?.get(terminal);
					if (!managed) {
						throw invalid("args", `Terminal "${terminal}" not found in this session.`);
					}
					const answer = await machineAnswer(things, session, managed.machine, caller, callCtx);
					const access = machineAccess(caller, answer);
					if (access === "none") {
						throw forbidden("rcarmo.webterm: no access to this terminal's machine.");
					}

					if (sessions.get(session)?.get(terminal) !== managed) {
						throw invalid("args", `Terminal "${terminal}" not found in this session.`);
					}
					const ticket = randomBytes(18).toString("base64url");
					tickets.set(ticket, {
						ticket,
						session,
						terminalId: managed.id,
						caller,
						access,
						takeover: takeover === true,
						expiresAt: Date.now() + TICKET_TTL_MS,
					});
					pruneTickets();

					return {
						socketPath: `/x/rcarmo.webterm/pty/${ticket}`,
						access,
						cols: managed.cols,
						rows: managed.rows,
					};
				},

				sendInput: async ({ session, terminal, text, keys }, callCtx) => {
					checkSession(session);
					const managed = sessions.get(session)?.get(terminal);
					if (!managed) {
						throw invalid("args", `Terminal "${terminal}" not found in this session.`);
					}
					const answer = await machineAnswer(things, session, managed.machine, caller, callCtx);
					checkMachine(managed.machine, caller, answer);

					callCtx.abortSignal?.throwIfAborted();
					if (sessions.get(session)?.get(terminal) !== managed)
						throw invalid("args", "The Webterm window has closed.");
					const data = text ? new TextEncoder().encode(text) : new Uint8Array();
					const keyData = keys?.length ? encodeWebtermKeys(keys) : new Uint8Array();
					managed.write(Buffer.concat([data, keyData]));
					return { sent: true as const, running: managed.running };
				},

				readOutput: async ({ session, terminal, cursor }, callCtx) => {
					checkSession(session);
					const managed = sessions.get(session)?.get(terminal);
					if (!managed) {
						throw invalid("args", `Terminal "${terminal}" not found in this session.`);
					}
					const answer = await machineAnswer(things, session, managed.machine, caller, callCtx);
					if (machineAccess(caller, answer) === "none") {
						throw forbidden("rcarmo.webterm: no access to this terminal's machine.");
					}

					const snap = managed.ring.snapshotFrom(cursor ?? 0);
					return {
						terminal: managed.id,
						windowNumber: managed.windowNumber,
						output: stripVtToPlainText(snap.bytes).slice(-16384),
						cursor: managed.ring.endOffset,
						running: managed.running,
						exitCode: managed.exitCode,
					};
				},

				exportCapture: async ({ session, terminal, format }, callCtx) => {
					checkSession(session);
					const managed = sessions.get(session)?.get(terminal);
					if (!managed) {
						throw invalid("args", `Terminal "${terminal}" not found in this session.`);
					}
					const answer = await machineAnswer(things, session, managed.machine, caller, callCtx);
					if (machineAccess(caller, answer) === "none") {
						throw forbidden("rcarmo.webterm: no access to this terminal's machine.");
					}

					const snap = managed.ring.snapshotFrom(0);
					const exported = formatTerminalExport(
						snap.bytes,
						format,
						managed.scanner.state.title || managed.name || `webterm-${managed.windowNumber}`,
					);
					return {
						filename: `webterm-${managed.windowNumber}.${exported.ext}`,
						mime: exported.mime,
						content: exported.content,
					};
				},

				uploadFiles: async ({ session, terminal, files }, callCtx) => {
					checkSession(session);
					const managed = sessions.get(session)?.get(terminal);
					if (!managed) {
						throw invalid("args", `Terminal "${terminal}" not found in this session.`);
					}
					const answer = await machineAnswer(things, session, managed.machine, caller, callCtx);
					checkMachine(managed.machine, caller, answer);

					const machineHost = await reachMachine(things, keep.value, session, managed.machine, callCtx);
					if (!machineHost) {
						throw invalid("args", "rcarmo.webterm: machine cannot be reached.");
					}
					if (!managed.running) throw invalid("args", "Webterm uploads require a running terminal.");

					const paths = await saveWebtermUploads(machineHost, session, files, callCtx);
					const current = await machineAnswer(things, session, managed.machine, caller, callCtx);
					checkMachine(managed.machine, caller, current);
					callCtx.abortSignal?.throwIfAborted();
					if (sessions.get(session)?.get(terminal) !== managed || !managed.running) {
						throw invalid("args", "The terminal changed during the upload.");
					}
					const quotedText = quoteWebtermUploadPaths(paths, machineHost.platform);
					// Only the current driver's authorized socket may insert text into its shell.
					return { paths, quotedText, inserted: false, pasteAllowed: machineHost.platform === "posix" };
				},

				closeTerminal: async ({ session, terminal }, callCtx) => {
					checkSession(session);
					const managed = sessions.get(session)?.get(terminal);
					if (!managed) {
						return { closed: true as const };
					}
					const answer = await machineAnswer(things, session, managed.machine, caller, callCtx);
					checkMachine(managed.machine, caller, answer);

					callCtx.abortSignal?.throwIfAborted();
					if (sessions.get(session)?.get(terminal) !== managed) return { closed: true as const };
					try {
						await closeAndRemove(managed, async () => {
							if (!managed.keptId) return;
							await closeKeptTerminal(managed.keptId, async () => {
								const machineHost = await reachMachine(things, keep.value, session, managed.machine, callCtx);
								if (!machineHost?.terminals) throw new Error("terminal connector unavailable");
								const live = await machineAnswer(things, session, managed.machine, caller, callCtx);
								checkMachine(managed.machine, caller, live);
								callCtx.abortSignal?.throwIfAborted();
								return machineHost.terminals;
							});
						});
					} catch {
						throw invalid(
							"args",
							"Webterm could not confirm the window closed. It remains listed; try End Ghostty terminal again.",
						);
					}
					return { closed: true as const };
				},
			};
		},
		{
			admit: ({ session }, principal, admitSelf) => {
				const admitted = allow({});
				const denied = deny("rcarmo.webterm: no access to this session");
				if (principal.kind === "server") return constant(admitted);
				if (principal.kind === "worker") return constant(principal.session === session ? admitted : denied);
				const { answer } = admitSelf.get(SessionAccess, {
					session,
					callerKey: callerKeyOf(callerOfPrincipal(principal)),
				});
				return admitSelf.derive([answer], ([given]) => (given?.ticks.includes("read") ? admitted : denied));
			},
		},
	);

	contribute(host, webtermPlugin.id("http-runtime"), (httpSelf) => {
		const runtime = httpSelf.registry(ServerRuntime);

		httpSelf.contribute(Http, {
			csp: { "script-src": ["'wasm-unsafe-eval'"] },
			scripts: [WEBTERM_RUNTIME_PREFIX],
			routes: {
				[`GET ${WEBTERM_RUNTIME_JS_PATH}`]: {
					public: true,
					handler: async () => {
						const body = await loadGhosttyBrowserScript();
						return {
							kind: "bytes",
							mime: "text/javascript; charset=utf-8",
							size: Buffer.byteLength(body, "utf8"),
							read: async (offset, length) => Buffer.from(body, "utf8").subarray(offset, offset + length),
							headers: { "Cache-Control": "public, max-age=3600" },
						};
					},
				},
				[`GET ${WEBTERM_RUNTIME_WASM_PATH}`]: {
					public: true,
					handler: async () => {
						const wasmBytes = await loadGhosttyWasmBytes();
						return {
							kind: "bytes",
							mime: "application/wasm",
							size: wasmBytes.byteLength,
							read: async (offset, length) => wasmBytes.subarray(offset, offset + length),
							headers: { "Cache-Control": "public, max-age=86400" },
						};
					},
				},
			},
			sockets: {
				[WEBTERM_SOCKET_PATH]: {
					public: true,
					handler: async (socket, request, ctx) => {
						const rawTicket = request.params.ticket ?? "";
						const ticket = tickets.get(rawTicket);
						tickets.delete(rawTicket);
						if (!ticket || Date.now() >= ticket.expiresAt) {
							socket.close(4003, "invalid or expired ticket");
							return;
						}
						const managed = sessions.get(ticket.session)?.get(ticket.terminalId);
						if (!managed) {
							socket.close(4004, "terminal gone");
							return;
						}

						// Follow the ticket issuer, never the anonymous HTTP caller. Hold the references
						// for the entire socket, including replay, live traffic and idle periods.
						try {
							await runtime.value.host.root(
								(root) =>
									attachTerminalSocket(
										socket,
										ticket,
										managed,
										() => sessions.get(ticket.session)?.get(managed.id) === managed,
										root,
									),
								ctx,
							);
						} catch {
							if (socket.readyState === socket.OPEN) socket.close(4003, "forbidden");
						}
					},
				},
			},
		});
	});
});
