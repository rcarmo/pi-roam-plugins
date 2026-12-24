// Server facet for `rcarmo.webterm`:
// - Drives persistent `pi-env` daemon PTYs via `MachineHost.terminals` (`KeptTerminals`, `scope: "rcarmo.webterm"`)
//   across `This device` and SSH machines (falling back cleanly to local child-process shells on daemonless Node hosts).
// - Enforces Pi Roam's live machine rule (`Use`/`Work` required to open, type, resize, upload, or close;
//   `Read` permitted for `"Watching only"` live attach and export).
// - Serves `ghostty-web` browser UMD + `ghostty-vt.wasm` under `/x/rcarmo.webterm/runtime/*` and
//   single-use ticketed PTY WebSockets at `/x/rcarmo.webterm/pty/:ticket` with single-driver `4001` handoff.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pluginFile } from "@earendil-works/chord/plugins";
import {
	allow,
	appendedPath,
	type Caller,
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
	type RemoteTerminal,
	ServerRuntime,
	SessionAccess,
	Things,
	type WebSocketHandle,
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
	sanitizeWebtermUploadName,
	stripVtToPlainText,
	VtMetadataScanner,
	WEBTERM_RUNTIME_JS_PATH,
	WEBTERM_RUNTIME_PREFIX,
	WEBTERM_RUNTIME_WASM_PATH,
	WEBTERM_SCOPE,
	WEBTERM_SOCKET_PATH,
	WEBTERM_UPLOAD_MAX_BYTES,
	WEBTERM_UPLOAD_MAX_FILES,
	WebtermBidiPreference,
	WebtermFontSizePreference,
	WebtermPanePreference,
	WebtermRendererPreference,
	WebtermService,
	type WebtermSummary,
} from "./contract.ts";
import { webtermPlugin } from "./plugin.ts";

const TICKET_TTL_MS = 60_000;
const MAX_TERMINALS_PER_SESSION = 12;

interface AttachTicket {
	readonly ticket: string;
	readonly session: SessionId;
	readonly terminalId: string;
	readonly caller: Caller;
	readonly access: "use" | "read";
	readonly takeover: boolean;
	readonly expiresAt: number;
}

interface AttachedSocketPeer {
	readonly socket: WebSocketHandle;
	readonly access: "use" | "read";
}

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
	driverSocket: WebSocketHandle | null;
	keptId: string | null;
	cols: number;
	rows: number;
	running: boolean;
	exitCode: number | null;
	write(bytes: Uint8Array): void;
	resize(cols: number, rows: number): void;
	dispose(): void;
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

	const terminalsById = new Map<string, ManagedTerminal>();
	const tickets = new Map<string, AttachTicket>();
	const summaryListeners = new Map<SessionId, Set<(rows: WebtermSummary[]) => void>>();
	const summariesOf = (session: SessionId) =>
		Array.from(terminalsById.values())
			.filter((terminal) => terminal.session === session)
			.sort((a, b) => a.createdAtMs - b.createdAtMs)
			.map(summaryOf);
	const publishSummaries = (session: SessionId) => {
		const listeners = summaryListeners.get(session);
		if (!listeners?.size) return;
		const rows = summariesOf(session);
		for (const listener of listeners) listener(rows);
	};

	const pruneTickets = () => {
		const now = Date.now();
		for (const [k, v] of tickets) {
			if (now > v.expiresAt) tickets.delete(k);
		}
	};

	const lowestFreeWindowNumber = (session: SessionId): number => {
		const used = new Set<number>();
		for (const t of terminalsById.values()) {
			if (t.session === session) used.add(t.windowNumber);
		}
		let n = 1;
		while (used.has(n)) n += 1;
		return n;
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
					const sessionCount = Array.from(terminalsById.values()).filter(
						(t) => t.session === session && t.running,
					).length;
					if (sessionCount >= MAX_TERMINALS_PER_SESSION) {
						throw invalid("args", `At most ${MAX_TERMINALS_PER_SESSION} active Webterm windows per session.`);
					}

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

					const resolvedCwd = await resolveSessionFolder(session, machine, explicitCwd, machineHost, callCtx);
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
					const windowNumber = lowestFreeWindowNumber(session);
					const ring = new RetainedByteRing();
					const scanner = new VtMetadataScanner();
					const peers = new Set<AttachedSocketPeer>();

					let notifyTimer: ReturnType<typeof setTimeout> | undefined;
					const schedulePublish = () => {
						if (notifyTimer !== undefined) return;
						notifyTimer = setTimeout(() => {
							notifyTimer = undefined;
							publishSummaries(session);
						}, 80);
						notifyTimer.unref?.();
					};

					let remoteHandle: RemoteTerminal | undefined;
					let fallbackProc: ReturnType<typeof spawn> | undefined;

					const onOutputChunk = (chunk: Uint8Array) => {
						if (chunk.byteLength === 0) return;
						ring.append(chunk);
						const metaChanged = scanner.feed(chunk);
						for (const peer of peers) {
							if (peer.socket.readyState === 1) {
								try {
									peer.socket.send(chunk);
								} catch {}
							}
						}
						if (metaChanged) schedulePublish();
					};

					const managed: ManagedTerminal = {
						id,
						session,
						windowNumber,
						name: name?.trim() ?? "",
						machine,
						cwd: resolvedCwd,
						opener: caller.kind === "agent" ? "agent" : "person",
						createdAtMs: Date.now(),
						ring,
						scanner,
						peers,
						driverSocket: null,
						keptId: null,
						cols: initCols,
						rows: initRows,
						running: true,
						exitCode: null,
						write(bytes: Uint8Array) {
							if (!managed.running) return;
							if (remoteHandle) {
								remoteHandle.write(bytes);
							} else if (fallbackProc?.stdin && !fallbackProc.stdin.destroyed) {
								fallbackProc.stdin.write(bytes);
							}
						},
						resize(nextCols: number, nextRows: number) {
							managed.cols = nextCols;
							managed.rows = nextRows;
							remoteHandle?.resize(nextCols, nextRows);
							schedulePublish();
						},
						dispose() {
							managed.running = false;
							if (notifyTimer !== undefined) clearTimeout(notifyTimer);
							remoteHandle?.detach();
							if (fallbackProc && !fallbackProc.killed) {
								fallbackProc.kill("SIGTERM");
							}
							for (const peer of peers) {
								try {
									peer.socket.close(1000, "closed");
								} catch {}
							}
							peers.clear();
						},
					};

					const markExited = (code: number | null) => {
						if (!managed.running) return;
						managed.running = false;
						managed.exitCode = code;
						const exitFrame = JSON.stringify(["exit", { code }]);
						for (const peer of peers) {
							if (peer.socket.readyState === 1) {
								try {
									peer.socket.send(exitFrame);
								} catch {}
							}
						}
						publishSummaries(session);
					};

					if (machineHost.terminals) {
						remoteHandle = await machineHost.terminals.open({
							cwd: resolvedCwd,
							env: spawnEnv,
							cols: initCols,
							rows: initRows,
							keep: { scope: WEBTERM_SCOPE, tag: `${session}:${id}` },
							onData: (bytes) => onOutputChunk(bytes),
						});
						managed.keptId = (remoteHandle.kept as string | undefined) ?? null;
						void remoteHandle.exited.then(
							(code) => markExited(code ?? null),
							() => markExited(null),
						);
					} else {
						// Local fallback for daemonless Node environments (such as `testServer`).
						const sh = process.env.SHELL || "/bin/sh";
						fallbackProc = spawn(sh, [], {
							cwd: resolvedCwd,
							env: { ...process.env, ...spawnEnv },
							stdio: ["pipe", "pipe", "pipe"],
						});
						fallbackProc.stdout?.on("data", (buf: Buffer) =>
							onOutputChunk(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)),
						);
						fallbackProc.stderr?.on("data", (buf: Buffer) =>
							onOutputChunk(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)),
						);
						fallbackProc.once("exit", (code) => markExited(code));
						fallbackProc.once("error", () => markExited(1));
					}

					terminalsById.set(id, managed);
					if (command?.trim()) {
						managed.write(new TextEncoder().encode(`${command}\n`));
					}
					publishSummaries(session);
					return summaryOf(managed);
				},

				mintAttachTicket: async ({ session, terminal, takeover }, callCtx) => {
					checkSession(session);
					const managed = terminalsById.get(terminal);
					if (!managed || managed.session !== session) {
						throw invalid("args", `Terminal "${terminal}" not found in this session.`);
					}
					const answer = await machineAnswer(things, session, managed.machine, caller, callCtx);
					const access = machineAccess(caller, answer);
					if (access === "none") {
						throw forbidden("rcarmo.webterm: no access to this terminal's machine.");
					}

					pruneTickets();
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

					return {
						socketPath: `/x/rcarmo.webterm/pty/${ticket}`,
						access,
						cols: managed.cols,
						rows: managed.rows,
					};
				},

				sendInput: async ({ session, terminal, text, keys }, callCtx) => {
					checkSession(session);
					const managed = terminalsById.get(terminal);
					if (!managed || managed.session !== session) {
						throw invalid("args", `Terminal "${terminal}" not found in this session.`);
					}
					const answer = await machineAnswer(things, session, managed.machine, caller, callCtx);
					checkMachine(managed.machine, caller, answer);

					if (text) {
						managed.write(new TextEncoder().encode(text));
					}
					if (keys && keys.length > 0) {
						managed.write(encodeWebtermKeys(keys));
					}
					return { sent: true as const, running: managed.running };
				},

				readOutput: async ({ session, terminal, cursor }, callCtx) => {
					checkSession(session);
					const managed = terminalsById.get(terminal);
					if (!managed || managed.session !== session) {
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
					const managed = terminalsById.get(terminal);
					if (!managed || managed.session !== session) {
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
					const managed = terminalsById.get(terminal);
					if (!managed || managed.session !== session) {
						throw invalid("args", `Terminal "${terminal}" not found in this session.`);
					}
					if (files.length === 0 || files.length > WEBTERM_UPLOAD_MAX_FILES) {
						throw invalid("args", `At most ${WEBTERM_UPLOAD_MAX_FILES} files may be uploaded at once.`);
					}
					const answer = await machineAnswer(things, session, managed.machine, caller, callCtx);
					checkMachine(managed.machine, caller, answer);

					const machineHost = await reachMachine(things, keep.value, session, managed.machine, callCtx);
					if (!machineHost) {
						throw invalid("args", "rcarmo.webterm: machine cannot be reached.");
					}

					const uploadDir = joinMachinePath(machineHost.uploads, session, machineHost.platform);
					const mkRes = await machineHost.env.createDir(uploadDir, { recursive: true }, callCtx);
					if (!mkRes.ok) {
						throw invalid("args", `Failed creating uploads directory: ${mkRes.error.message}`);
					}

					const paths: string[] = [];
					for (const f of files) {
						const rawBytes = new Uint8Array(Buffer.from(f.base64, "base64"));
						if (rawBytes.byteLength > WEBTERM_UPLOAD_MAX_BYTES) {
							throw invalid("args", `File "${f.name}" exceeds 16 MiB upload limit.`);
						}
						const safeBase = sanitizeWebtermUploadName(f.name, f.mime.split("/")[1] ?? "bin");
						let target = "";
						for (let attempt = 0; attempt < 16; attempt += 1) {
							const prefix = randomBytes(4).toString("hex");
							const cand = joinMachinePath(uploadDir, `${prefix}-${safeBase}`, machineHost.platform);
							const st = await machineHost.env.fileInfo(cand, callCtx);
							if (!st.ok && st.error.code === "not_found") {
								target = cand;
								break;
							}
						}
						if (!target) throw invalid("args", "Could not allocate unique upload filename.");
						const wr = await machineHost.env.writeFile(target, rawBytes, callCtx);
						if (!wr.ok) throw invalid("args", `Failed saving "${safeBase}": ${wr.error.message}`);
						paths.push(target);
					}

					const quotedText = quoteWebtermUploadPaths(paths, machineHost.platform);
					if (managed.running) {
						managed.write(new TextEncoder().encode(quotedText));
					}
					return { paths, quotedText };
				},

				closeTerminal: async ({ session, terminal }, callCtx) => {
					checkSession(session);
					const managed = terminalsById.get(terminal);
					if (!managed || managed.session !== session) {
						return { closed: true as const };
					}
					const answer = await machineAnswer(things, session, managed.machine, caller, callCtx);
					checkMachine(managed.machine, caller, answer);

					callCtx.abortSignal?.throwIfAborted();
					terminalsById.delete(terminal);
					managed.dispose();
					publishSummaries(session);
					if (managed.keptId) {
						const machineHost = await reachMachine(things, keep.value, session, managed.machine, callCtx).catch(
							() => undefined,
						);
						await machineHost?.terminals?.close(WEBTERM_SCOPE, managed.keptId).catch(() => {});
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
		const things = httpSelf.get(Things, {});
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
						if (!ticket || Date.now() > ticket.expiresAt) {
							socket.close(4003, "invalid or expired ticket");
							return;
						}
						const managed = terminalsById.get(ticket.terminalId);
						if (!managed || managed.session !== ticket.session) {
							socket.close(4004, "terminal gone");
							return;
						}

						// The socket carries only the ticket, not the browser's Pi Roam sign-in. Ask as the server about
						// the issuer established when the ticket was minted, not as the anonymous HTTP caller.
						if (ticket.caller.kind === "person") {
							const canReadSession = await runtime.value.host.root(async (root) => {
								const access = await root.get(SessionAccess, {
									session: ticket.session,
									callerKey: callerKeyOf(ticket.caller),
								});
								const given = await valueOnce(access.answer, root);
								return given?.ticks.includes("read") === true;
							}, ctx);
							if (!canReadSession) {
								socket.close(4003, "forbidden");
								return;
							}
						}
						const answer = await machineAnswer(things, ticket.session, managed.machine, ticket.caller, ctx);
						const liveAccess = machineAccess(ticket.caller, answer);
						if (liveAccess === "none") {
							socket.close(4003, "forbidden");
							return;
						}
						if (terminalsById.get(managed.id) !== managed || socket.readyState !== socket.OPEN) {
							socket.close(4004, "terminal gone");
							return;
						}
						const effectiveAccess: "use" | "read" =
							ticket.access === "use" && liveAccess === "use" ? "use" : "read";

						if (effectiveAccess === "use") {
							if (managed.driverSocket && managed.driverSocket !== socket) {
								if (ticket.takeover) {
									try {
										managed.driverSocket.close(4001, "taken over by another tab");
									} catch {}
									managed.driverSocket = socket;
								} else if (managed.driverSocket.readyState === 1) {
									socket.close(4001, "active in another tab");
									return;
								} else {
									managed.driverSocket = socket;
								}
							} else {
								managed.driverSocket = socket;
							}
						}

						const peer: AttachedSocketPeer = { socket, access: effectiveAccess };
						managed.peers.add(peer);

						const replay = managed.ring.snapshotFrom(0);
						socket.send(
							JSON.stringify([
								"stream",
								{
									offset: replay.offset,
									cols: managed.cols,
									rows: managed.rows,
									access: effectiveAccess,
								},
							]),
						);
						if (replay.bytes.byteLength > 0) {
							socket.send(replay.bytes);
						}
						socket.send(JSON.stringify(["ready", { offset: managed.ring.endOffset }]));
						if (!managed.running) {
							socket.send(JSON.stringify(["exit", { code: managed.exitCode }]));
						}

						socket.on("message", (rawData: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
							if (socket.readyState !== socket.OPEN) return;
							if (isBinary) {
								if (effectiveAccess === "use" && managed.driverSocket === socket) {
									const buf = Buffer.isBuffer(rawData)
										? new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength)
										: Array.isArray(rawData)
											? new Uint8Array(Buffer.concat(rawData))
											: new Uint8Array(rawData);
									managed.write(buf);
								}
								return;
							}
							try {
								const parsed = JSON.parse(String(rawData)) as [string, unknown];
								if (!Array.isArray(parsed)) return;
								const [kind, payload] = parsed;
								if (kind === "ping") {
									socket.send(JSON.stringify(["pong", payload]));
									return;
								}
								if (effectiveAccess !== "use" || managed.driverSocket !== socket) return;
								if (kind === "stdin" && typeof payload === "string") {
									managed.write(new TextEncoder().encode(payload));
								} else if (kind === "resize" && typeof payload === "object" && payload !== null) {
									const dims = payload as { width?: unknown; height?: unknown };
									const c = Number(dims.width);
									const r = Number(dims.height);
									if (Number.isInteger(c) && Number.isInteger(r) && c >= 2 && c <= 500 && r >= 1 && r <= 300) {
										managed.resize(c, r);
									}
								}
							} catch {
								// Ignore malformed client frames.
							}
						});

						await untilAborted(ctx);
						managed.peers.delete(peer);
						if (managed.driverSocket === socket) {
							managed.driverSocket = null;
						}
					},
				},
			},
		});
	});
});
