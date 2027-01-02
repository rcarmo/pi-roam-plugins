// Running restic on a target machine for `rcarmo.restic`.
//
// Every command is an argv array (no shell). The repository password reaches restic only through
// `RESTIC_PASSWORD_FILE`: a file inside a restricted POSIX temp directory, removed in `finally`. Cloud credentials travel in the exec environment the server
// controls. Only structured results are returned; raw process output is not exposed.

import { posix } from "node:path";
import { awaitWithContext, BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { RunKind, RunProgress, SnapshotDiff, SnapshotListing } from "./contract.ts";
import { SnapshotOutput } from "./snapshot-output.ts";
import {
	type Credential,
	effectiveBackupPaths,
	type Retention,
	redactSecrets,
	retentionArgs,
	retentionKeepsSomething,
	validateAbsolutePath,
	validateBackupOptions,
	validateBackupPaths,
	validateCredential,
	validateRepositoryUri,
	validateRestoreSelection,
	validateRetention,
	validateSnapshotId,
	validateSnapshotPath,
} from "./validate.ts";

export type { RunKind } from "./contract.ts";

export interface SnapshotRow {
	readonly id: string;
	readonly shortId: string;
	readonly time: string;
	readonly hostname: string;
	readonly paths: readonly string[];
	readonly tags: readonly string[];
}

export interface RotationEvidence {
	readonly freshId: string;
	readonly inScopeIds: readonly string[];
}

export interface RunOutcome {
	readonly kind: RunKind;
	readonly ok: boolean;
	readonly exitCode: number;
	/** One-line structured summary (snapshot ID, counts), already redacted. */
	readonly summary: string;
	readonly snapshots?: readonly SnapshotRow[];
	readonly snapshotId?: string;
	readonly rotationEvidence?: RotationEvidence;
	readonly pruneIds?: readonly string[];
	readonly listing?: SnapshotListing;
	readonly diff?: SnapshotDiff;
}

type Result<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly error: { readonly code?: string; readonly message: string } };

/** The slice of a machine's `ExecutionEnv` a run needs; structural so tests can stand it in. */
export interface ResticEnv {
	exec(
		command: readonly string[],
		options: {
			readonly env?: Record<string, string>;
			readonly timeout?: number;
			readonly onOutput?: (text: string, context: Context, info: { readonly stream: string }) => void;
		},
		context: Context,
	): Promise<Result<{ readonly exitCode: number }>>;
	createTempDir(prefix: string, context: Context): Promise<Result<string>>;
	writeFile(path: string, content: string, context: Context): Promise<Result<unknown>>;
	remove(
		path: string,
		options: { readonly force: boolean; readonly recursive: boolean },
		context: Context,
	): Promise<Result<unknown>>;
	canonicalPath(path: string, context: Context): Promise<Result<string>>;
	fileInfo(path: string, context: Context): Promise<Result<{ readonly kind: string }>>;
}

/** Fixed diagnostics safe to show in the UI and history. */
export class ResticRunError extends Error {}

/** How much of a run's progress and summary output is kept: only its end matters. */
const OUTPUT_CAP = 256 * 1024;
/**
 * The most a snapshot list or retention preview may hold. It is read whole or refused, and Restic writes 700 bytes or
 * more for each snapshot in the repository, so this leaves room for many thousands.
 */
export const SNAPSHOT_JSON_CAP = 16 * 1024 * 1024;
const RUN_TIMEOUT_SECONDS = 6 * 60 * 60;

const MAX_PRUNE_IDS = 1000;
const FULL_ID = /^[0-9a-f]{64}$/;
const TEMP_PREFIX = "rcarmo-restic-";

/** The snapshot group automated rotation may touch: one host, the configured paths and tags. */
export interface SnapshotScope {
	readonly host: string;
	readonly paths: readonly string[];
	readonly tags: readonly string[];
}

type ForgetMode =
	| { readonly kind: "preview"; readonly scope?: SnapshotScope }
	| { readonly kind: "apply"; readonly snapshotIds: readonly string[] };
type ArgInput = {
	readonly repository: string;
	readonly paths?: readonly string[];
	readonly excludes?: readonly string[];
	readonly tags?: readonly string[];
	readonly otherSnapshotId?: string;
	readonly directory?: string;
	readonly selectionPaths?: readonly string[];
	readonly retention?: Retention;
	readonly snapshotId?: string;
	readonly target?: string;
	readonly forgetMode?: ForgetMode;
	readonly snapshotScope?: SnapshotScope;
	/** Internal listings (rotation scope checks) may read past the 200-row display cap. */
	readonly snapshotLimit?: number;
	/** Lossless internal evidence used to decide scheduled rotation scope. */
	readonly snapshotVerification?: { readonly backupId: string; readonly scope: SnapshotScope };
};

function scopeArgs(scope: SnapshotScope): string[] {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
	if (!scope.host || scope.host.length > 256 || /[\u0000-\u001f\u007f]/.test(scope.host))
		throw new ResticRunError("restic: could not verify the snapshot host for rotation");
	const { tags } = validateBackupOptions([], scope.tags);
	return [
		`--host=${scope.host}`,
		...validateBackupPaths(scope.paths).map((path) => `--path=${path}`),
		...(tags.length ? [`--tag=${tags.join(",")}`] : []),
	];
}

/** The restic argv for one operation. Pure, so tests pin exactly what would run. */
export function resticArgs(kind: RunKind, input: ArgInput): string[] {
	const repository = validateRepositoryUri(input.repository);
	const base = ["restic", "--repo", repository, "--no-cache"];
	switch (kind) {
		case "init":
			return [...base, "init", "--json"];
		case "snapshots":
			return [...base, "snapshots", "--json", ...(input.snapshotScope ? scopeArgs(input.snapshotScope) : [])];
		case "backup": {
			const { excludes, tags } = validateBackupOptions(input.excludes, input.tags);
			return [
				...base,
				"backup",
				"--json",
				...excludes.map((pattern) => `--exclude=${pattern}`),
				...tags.map((tag) => `--tag=${tag}`),
				"--",
				...validateBackupPaths(input.paths ?? []),
			];
		}
		case "browse": {
			const snapshot = validateSnapshotId(input.snapshotId ?? "");
			const paths =
				input.selectionPaths !== undefined
					? validateRestoreSelection(input.selectionPaths)
					: [validateSnapshotPath(input.directory ?? "/", true)];
			return [...base, "ls", "--json", "--", snapshot, ...paths];
		}
		case "diff": {
			const before = validateSnapshotId(input.snapshotId ?? "");
			const after = validateSnapshotId(input.otherSnapshotId ?? "");
			if (before === after) throw new ResticRunError("restic: choose two different snapshots");
			return [...base, "diff", "--json", "--metadata", "--", before, after];
		}
		case "check":
			return [...base, "check"];
		case "forget": {
			if (input.forgetMode?.kind === "preview") {
				const retention = input.retention;
				if (!retention || !retentionKeepsSomething(validateRetention(retention))) {
					throw new ResticRunError("restic: set a retention policy before reviewing snapshots to remove");
				}
				const scope = input.forgetMode.scope;
				return [
					...base,
					"forget",
					"--dry-run",
					"--json",
					// Scoped rotation groups by tags too, so another tag set is never in the same policy group.
					...(scope ? ["--group-by", "host,paths,tags", ...scopeArgs(scope)] : []),
					...retentionArgs(retention),
				];
			}
			const ids = input.forgetMode?.kind === "apply" ? input.forgetMode.snapshotIds : undefined;
			if (
				!Array.isArray(ids) ||
				!ids.length ||
				ids.length > MAX_PRUNE_IDS ||
				![...ids].every((id) => typeof id === "string" && FULL_ID.test(id))
			) {
				throw new ResticRunError("restic: pruning requires explicit reviewed full snapshot IDs");
			}
			return [...base, "forget", "--prune", "--json", "--", ...new Set(ids)];
		}
		case "restore": {
			const snapshotId = validateSnapshotId(input.snapshotId ?? "");
			const target = validateAbsolutePath(input.target ?? "", "restore target");
			const includes =
				input.selectionPaths === undefined
					? []
					: validateRestoreSelection(input.selectionPaths).map((path) => `--include=${path}`);
			return [
				...base,
				"restore",
				"--json",
				"--target",
				target,
				"--overwrite",
				"never",
				...includes,
				"--",
				snapshotId,
			];
		}
	}
}

/** Successful dry-run output is a list of groups, each with a nullable removal list. */
function parsePrunePreview(stdout: string, secrets: readonly string[]): readonly string[] {
	// Both supported CLIs emit no stdout for an empty repository.
	if (!stdout.trim()) return [];
	const parsed: unknown = JSON.parse(stdout);
	const invalid = () => new ResticRunError("restic: could not read the full prune preview");
	if (!Array.isArray(parsed)) throw invalid();
	const ids = new Set<string>();
	for (const group of parsed) {
		if (!group || typeof group !== "object" || !Object.hasOwn(group, "remove")) throw invalid();
		if (group.remove === null) continue;
		if (!Array.isArray(group.remove)) throw invalid();
		for (const item of group.remove) {
			if (
				!item ||
				typeof item.id !== "string" ||
				!FULL_ID.test(item.id) ||
				redactSecrets(item.id, secrets) !== item.id
			)
				throw invalid();
			ids.add(item.id);
			if (ids.size > MAX_PRUNE_IDS) throw invalid();
		}
	}
	return [...ids].sort();
}

/** Parses `restic snapshots --json` output into rows; unknown fields are dropped. */
function sameStrings(left: readonly string[], right: readonly string[]): boolean {
	if (left.length !== right.length) return false;
	const a = [...left].sort();
	const b = [...right].sort();
	return a.every((value, index) => value === b[index]);
}

/** Verify the complete, lossless Restic listing before deciding a destructive rotation scope. */
export function verifySnapshotEvidence(
	stdout: string,
	backupId: string,
	scope: SnapshotScope,
	limit = 5000,
): RotationEvidence {
	const parsed: unknown = JSON.parse(stdout);
	const invalid = () => new ResticRunError("restic: could not verify complete snapshot evidence for rotation");
	if (!Array.isArray(parsed) || parsed.length > limit) throw invalid();
	if (!/^[0-9a-f]{8,64}$/.test(backupId)) throw invalid();
	const rows = new Map<string, { hostname: string; paths: string[]; tags: string[] }>();
	for (const value of parsed) {
		const item = value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
		if (!item || typeof item.id !== "string" || !FULL_ID.test(item.id) || rows.has(item.id)) throw invalid();
		const strings = (raw: unknown, required: boolean) => {
			if (raw === undefined && !required) return [];
			if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== "string" || entry.length > 4096))
				throw invalid();
			return [...(raw as string[])];
		};
		if (
			typeof item.hostname !== "string" ||
			!item.hostname ||
			item.hostname.length > 256 ||
			Array.from(item.hostname).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
		)
			throw invalid();
		rows.set(item.id, {
			hostname: item.hostname,
			paths: strings(item.paths, true),
			tags: strings(item.tags, false),
		});
	}
	const matches = [...rows.entries()].filter(([id]) => id.startsWith(backupId));
	if (matches.length !== 1) throw invalid();
	const [freshId, fresh] = matches[0]!;
	if (fresh.hostname !== scope.host || !sameStrings(fresh.paths, scope.paths) || !sameStrings(fresh.tags, scope.tags))
		throw invalid();
	const inScopeIds = [...rows.entries()]
		.filter(
			([, row]) =>
				row.hostname === scope.host && sameStrings(row.paths, scope.paths) && sameStrings(row.tags, scope.tags),
		)
		.map(([id]) => id)
		.sort();
	return { freshId, inScopeIds };
}

export function parseSnapshots(stdout: string, secrets: readonly string[] = [], limit = 200): SnapshotRow[] {
	const parsed: unknown = JSON.parse(stdout);
	if (!Array.isArray(parsed)) throw new ResticRunError("restic: snapshots output was not a list");
	const text = (value: unknown, limit: number) =>
		typeof value === "string" ? redactSecrets(value, secrets).slice(0, limit).toWellFormed() : "";
	const strings = (value: unknown, size: number, limit: number) =>
		Array.isArray(value)
			? value
					.filter((v): v is string => typeof v === "string")
					.slice(0, size)
					.map((v) => text(v, limit))
			: [];
	const records = new Map<
		string,
		{ readonly record: Record<string, unknown>; readonly time: string; readonly timestamp: number }
	>();
	for (const value of parsed) {
		if (value === null || typeof value !== "object") continue;
		const record = value as Record<string, unknown>;
		if (typeof record.id !== "string" || !FULL_ID.test(record.id)) continue;
		if (redactSecrets(record.id, secrets) !== record.id) continue;
		const rawTime = typeof record.time === "string" && record.time.length <= 64 ? record.time : "";
		const parsedTime = Date.parse(rawTime);
		const validTime = Number.isFinite(parsedTime);
		const timestamp = validTime ? parsedTime : 0;
		// Retain the last eligible duplicate, matching the previous Map semantics.
		records.set(record.id, {
			record,
			timestamp,
			time: validTime && redactSecrets(rawTime, secrets) === rawTime ? rawTime : "",
		});
	}
	return [...records.entries()]
		.sort(([, a], [, b]) => b.timestamp - a.timestamp)
		.slice(0, limit)
		.map(([id, { record, time }]) => ({
			id,
			shortId: id.slice(0, 8),
			time,
			hostname: text(record.hostname, 256),
			paths: strings(record.paths, 64, 4096),
			tags: strings(record.tags, 32, 256),
		}));
}

export function parseProgress(line: string): Omit<RunProgress, "startedAt"> | undefined {
	let data: unknown;
	try {
		data = JSON.parse(line);
	} catch {
		return;
	}
	if (data === null || typeof data !== "object") return;
	const obj = data as Record<string, unknown>;
	if (obj.message_type !== "status") return;
	const count = (value: unknown) =>
		typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
	const fraction = obj.percent_done;
	return {
		percent: typeof fraction === "number" && fraction >= 0 && fraction <= 1 ? Math.floor(fraction * 100) : null,
		filesDone: count(obj.files_done),
		totalFiles: count(obj.total_files),
	};
}

/** The last JSON object line of a `--json` run (restic's summary message), if it parses. */
export function lastJsonLine(stdout: string): Record<string, unknown> | undefined {
	const lines = stdout.trim().split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i]?.trim();
		if (!line?.startsWith("{")) continue;
		try {
			const parsed: unknown = JSON.parse(line);
			if (parsed !== null && typeof parsed === "object") return parsed as Record<string, unknown>;
		} catch {
			// Not a JSON line; keep looking.
		}
	}
	return undefined;
}

function summarise(kind: RunKind, ok: boolean, stdout: string, snapshots?: readonly SnapshotRow[]): string {
	if (kind === "snapshots") return `${snapshots?.length ?? 0} snapshot(s)`;
	const summary = lastJsonLine(stdout);
	if (kind === "backup" && summary) {
		const id =
			typeof summary.snapshot_id === "string" && /^[0-9a-f]{8,64}$/.test(summary.snapshot_id)
				? summary.snapshot_id.slice(0, 8)
				: undefined;
		const files = typeof summary.total_files_processed === "number" ? summary.total_files_processed : undefined;
		return (
			[id ? `snapshot ${id}` : undefined, files !== undefined ? `${files} file(s)` : undefined]
				.filter(Boolean)
				.join(", ") || (ok ? "backup complete" : "backup failed")
		);
	}
	if (kind === "restore" && summary) {
		const files = typeof summary.total_files === "number" ? summary.total_files : undefined;
		return files !== undefined ? `restored ${files} file(s)` : ok ? "restore complete" : "restore failed";
	}
	return ok ? `${kind} complete` : `${kind} failed`;
}

type RunInput = ArgInput & {
	readonly credential: Credential;
	readonly platform: "posix" | "windows";
	readonly protectedPaths?: readonly string[];
	readonly machineRootPaths?: readonly string[];
	readonly onProgress?: (progress: Omit<RunProgress, "startedAt">) => void;
	/** Final async gate immediately before the Restic argv is launched. */
	readonly beforeExec?: () => Promise<void>;
};

/** Paths are parsed for the reached target, not for the Pi server's own platform. */
function posixPath(raw: string, name: string, allowRoot = false): string {
	if (allowRoot && raw === "/") return raw;
	const path = validateAbsolutePath(raw, name);
	if (!path.startsWith("/") || raw !== path || path.includes("\\")) {
		throw new ResticRunError(`restic: ${name} must be an unambiguous absolute POSIX path`);
	}
	return posix.normalize(path).replace(/\/+$/, "");
}

async function canonicalDirectory(env: ResticEnv, path: string, context: Context): Promise<void> {
	const placed = await env.canonicalPath(path, context);
	if (!placed.ok || placed.value !== path) {
		throw new ResticRunError("restic: choose a canonical path without symlinks or aliases");
	}
	const info = await env.fileInfo(path, context);
	if (!info.ok || info.value.kind !== "directory") throw new ResticRunError("restic: could not verify the folder");
}

/** Resolve configured protected paths, even when only their nearest ancestor exists. */
async function placeProtected(env: ResticEnv, path: string, context: Context): Promise<string> {
	const suffix: string[] = [];
	for (;;) {
		context.abortSignal?.throwIfAborted();
		const result = await env.canonicalPath(path, context);
		if (result.ok) return posix.join(posixPath(result.value, "protected path", true), ...suffix);
		if (result.error.code !== "not_found" || path === "/" || suffix.length >= 128) {
			throw new ResticRunError("restic: could not verify the machine's protected paths");
		}
		// A dangling symlink isn't equivalent to a missing regular path component.
		const info = await env.fileInfo(path, context);
		if (info.ok || info.error.code !== "not_found") {
			throw new ResticRunError("restic: could not verify the machine's protected paths");
		}
		suffix.unshift(posix.basename(path));
		path = posix.dirname(path);
	}
}

// Conservative on POSIX machines with case-insensitive or normalization-insensitive filesystems.
const comparablePath = (path: string) => path.normalize("NFC").toLowerCase();

function overlaps(left: string, right: string): boolean {
	left = comparablePath(left);
	right = comparablePath(right);
	return (
		left === right ||
		left.startsWith(`${right === "/" ? "" : right}/`) ||
		right.startsWith(`${left === "/" ? "" : left}/`)
	);
}

/** Check both spellings without changing what Restic records for a source. */
async function backupSourcePaths(env: ResticEnv, paths: readonly string[], context: Context): Promise<Set<string>> {
	const sources = new Set(paths);
	for (const path of paths) {
		context.abortSignal?.throwIfAborted();
		const placed = await env.canonicalPath(path, context);
		if (!placed.ok) throw new ResticRunError("restic: could not verify a backup path on the machine");
		sources.add(posixPath(placed.value, "resolved backup path", true));
	}
	return sources;
}

async function verifyRestoreTarget(
	env: ResticEnv,
	input: RunInput,
	repository: string,
	context: Context,
): Promise<string> {
	const target = posixPath(input.target ?? "", "restore target");
	const parent = posix.dirname(target);
	await canonicalDirectory(env, parent, context);
	for (const raw of [...(input.protectedPaths ?? []), ...(repository.startsWith("/") ? [repository] : [])]) {
		const path = posixPath(raw, "protected path", true);
		if (overlaps(target, path) || overlaps(target, await placeProtected(env, path, context))) {
			throw new ResticRunError("restic: restore target overlaps a protected machine path or the repository");
		}
	}
	for (const raw of input.machineRootPaths ?? []) {
		const path = posixPath(raw, "machine root", true);
		if (
			comparablePath(target) === comparablePath(path) ||
			comparablePath(target) === comparablePath(await placeProtected(env, path, context))
		) {
			throw new ResticRunError("restic: restore target must not be a machine root");
		}
	}
	const existing = await env.fileInfo(target, context);
	if (existing.ok) throw new ResticRunError("restic: choose a new restore directory; that path already exists");
	if (existing.error.code !== "not_found") throw new ResticRunError("restic: could not verify the restore target");
	return target;
}

/** Runs on supported POSIX targets only. Restores never write into an existing directory. */
export async function runRestic(env: ResticEnv, kind: RunKind, input: RunInput, context: Context): Promise<RunOutcome> {
	context.abortSignal?.throwIfAborted();
	if (input.platform !== "posix") {
		throw new ResticRunError("restic: private password files are supported on POSIX machines only");
	}
	if (kind === "restore" && Object.hasOwn(input, "overwrite")) {
		throw new ResticRunError("restic: overwrite is not supported; choose a new restore directory");
	}
	const credential = validateCredential(input.credential);
	let repository = validateRepositoryUri(input.repository);
	if (/^[a-zA-Z]:[\\/]/.test(repository))
		throw new ResticRunError("restic: use a POSIX repository path on this machine");
	if (repository.startsWith("/")) repository = posixPath(repository, "repository path");
	const paths =
		kind === "backup"
			? effectiveBackupPaths((input.paths ?? []).map((path) => posixPath(path, "backup path")))
			: undefined;
	const preview = kind === "forget" && input.forgetMode?.kind === "preview";
	const target = kind === "restore" ? await verifyRestoreTarget(env, input, repository, context) : undefined;
	const snapshotOutput = kind === "browse" || kind === "diff" ? new SnapshotOutput() : undefined;
	const args = resticArgs(kind, { ...input, repository, ...(paths && { paths }), ...(target && { target }) });
	if (repository.startsWith("/")) {
		const info = await env.fileInfo(repository, context);
		if (kind === "init" && !info.ok && info.error.code === "not_found") {
			await canonicalDirectory(env, posix.dirname(repository), context);
		} else await canonicalDirectory(env, repository, context);
	}

	const sources = paths ? await backupSourcePaths(env, paths, context) : undefined;
	if (sources && repository.startsWith("/") && [...sources].some((source) => overlaps(source, repository))) {
		throw new ResticRunError("restic: a backup path overlaps the local repository; choose separate paths");
	}

	const secrets = [credential.password, ...Object.values(credential.env)];
	const temp = await env.createTempDir(TEMP_PREFIX, context);
	if (!temp.ok) throw new ResticRunError("restic: could not create a private password directory");
	let tempDir = posixPath(temp.value, "password directory");
	if (!posix.basename(tempDir).startsWith(TEMP_PREFIX))
		throw new ResticRunError("restic: invalid password directory on the machine");
	try {
		const placed = await env.canonicalPath(tempDir, context);
		if (!placed.ok) throw new ResticRunError("restic: could not verify the private password directory");
		const placedDir = posixPath(placed.value, "password directory");
		if (posix.basename(placedDir) !== posix.basename(tempDir))
			throw new ResticRunError("restic: invalid password directory on the machine");
		const tempInfo = await env.fileInfo(placedDir, context);
		if (!tempInfo.ok || tempInfo.value.kind !== "directory")
			throw new ResticRunError("restic: could not verify the private password directory");
		const requestedTempDir = tempDir;
		tempDir = placedDir;
		if (sources && [...sources].some((source) => overlaps(source, requestedTempDir) || overlaps(source, placedDir))) {
			throw new ResticRunError(
				"restic: a backup path overlaps the private password directory; choose narrower paths",
			);
		}
		const restrictedDir = await env.exec(["chmod", "700", tempDir], { timeout: 10 }, context);
		if (!restrictedDir.ok || restrictedDir.value.exitCode !== 0)
			throw new ResticRunError("restic: could not secure the password directory");
		const passwordFile = posix.join(tempDir, "password");
		const empty = await env.writeFile(passwordFile, "", context);
		if (!empty.ok) throw new ResticRunError("restic: could not create the password file");
		const chmod = await env.exec(["chmod", "600", passwordFile], { timeout: 10 }, context);
		if (!chmod.ok || chmod.value.exitCode !== 0)
			throw new ResticRunError("restic: could not restrict the password file on the machine");
		const written = await env.writeFile(passwordFile, credential.password, context);
		if (!written.ok) throw new ResticRunError("restic: could not write the password file");

		if (target) {
			// Exclusive mkdir with private mode at creation: SDK createDir has no mode option.
			// The SDK cannot pin the parent or hold the new directory open for Restic.
			await canonicalDirectory(env, posix.dirname(target), context);
			context.abortSignal?.throwIfAborted();
			const created = await env.exec(["mkdir", "-m", "700", "--", target], { timeout: 10 }, context);
			if (!created.ok || created.value.exitCode !== 0)
				throw new ResticRunError("restic: could not create the new restore directory; choose an unused path");
			await canonicalDirectory(env, target, context);
		}
		await input.beforeExec?.();
		context.abortSignal?.throwIfAborted();
		let stdout = "";
		let stdoutOverflow = false;
		let stdoutBytes = 0;
		let partial = "";
		let discardPartial = false;
		const wholeDocument = kind === "snapshots" || preview;
		const execAbort = wholeDocument ? new AbortController() : undefined;
		const execContext = execAbort
			? withAbortSignal(
					AbortSignal.any([execAbort.signal, ...(context.abortSignal ? [context.abortSignal] : [])]),
					context,
				)
			: context;
		let result: Result<{ readonly exitCode: number }>;
		try {
			result = await env.exec(
				args,
				{
					env: {
						...credential.env,
						RESTIC_REPOSITORY: "",
						RESTIC_PASSWORD: "",
						RESTIC_PASSWORD_COMMAND: "",
						RESTIC_REPOSITORY_FILE: "",
						RESTIC_PASSWORD_FILE: passwordFile,
						RESTIC_PROGRESS_FPS: "1",
					},
					timeout: snapshotOutput ? 120 : RUN_TIMEOUT_SECONDS,
					onOutput: (text, _ctx, info) => {
						if (info.stream !== "stdout") return;
						if (snapshotOutput) {
							snapshotOutput.add(text);
							return;
						}
						if (wholeDocument) {
							if (stdoutOverflow) return;
							stdoutBytes += Buffer.byteLength(text);
							if (stdoutBytes > SNAPSHOT_JSON_CAP) {
								stdoutOverflow = true;
								stdout = "";
								execAbort?.abort();
								return;
							}
							stdout += text;
							return;
						}
						stdout = (stdout + text).slice(-OUTPUT_CAP);
						if (!input.onProgress) return;
						const lines = text.split("\n");
						for (const line of lines.slice(0, -1)) {
							if (!discardPartial && partial.length + line.length < 65536) {
								const progress = parseProgress(partial + line);
								if (progress) input.onProgress(progress);
							}
							partial = "";
							discardPartial = false;
						}
						if (partial.length + lines.at(-1)!.length >= 65536) {
							partial = "";
							discardPartial = true;
						}
						if (!discardPartial) partial += lines.at(-1)!;
					},
				},
				execContext,
			);
		} catch (error) {
			if (!stdoutOverflow) throw error;
			throw new ResticRunError(
				kind === "snapshots"
					? "restic: snapshot response is too large"
					: "restic: prune preview is too large to review safely",
			);
		}
		if (stdoutOverflow) {
			throw new ResticRunError(
				kind === "snapshots"
					? "restic: snapshot response is too large"
					: "restic: prune preview is too large to review safely",
			);
		}
		if (!result.ok) throw new ResticRunError("restic: could not run on the machine");
		if (wholeDocument) context.abortSignal?.throwIfAborted();
		const exitCode = result.value.exitCode;
		const ok = exitCode === 0;
		let snapshots: SnapshotRow[] | undefined;
		let rotationEvidence: RotationEvidence | undefined;
		if (kind === "snapshots" && ok) {
			try {
				if (input.snapshotVerification) {
					rotationEvidence = verifySnapshotEvidence(
						stdout,
						input.snapshotVerification.backupId,
						input.snapshotVerification.scope,
						input.snapshotLimit ?? 5000,
					);
				} else {
					snapshots = parseSnapshots(stdout, secrets, input.snapshotLimit ?? 200);
				}
			} catch {
				throw new ResticRunError("restic: could not read the snapshot response");
			}
		}
		let pruneIds: readonly string[] | undefined;
		if (preview && ok) {
			try {
				pruneIds = parsePrunePreview(stdout, secrets);
			} catch {
				throw new ResticRunError("restic: could not read the full prune preview");
			}
		}
		let listing: SnapshotListing | undefined;
		let diff: SnapshotDiff | undefined;
		if (ok && snapshotOutput) {
			try {
				const snapshot = validateSnapshotId(input.snapshotId ?? "");
				if (kind === "browse")
					listing = snapshotOutput.listing(
						snapshot,
						secrets,
						input.selectionPaths ? undefined : (input.directory ?? "/"),
					);
				else diff = snapshotOutput.diff(snapshot, validateSnapshotId(input.otherSnapshotId ?? ""), secrets);
			} catch {
				throw new ResticRunError("restic: could not verify the snapshot output");
			}
		}
		const summaryLine = kind === "backup" ? lastJsonLine(stdout) : undefined;
		const snapshotId =
			kind === "backup" &&
			typeof summaryLine?.snapshot_id === "string" &&
			/^[0-9a-f]{8,64}$/.test(summaryLine.snapshot_id) &&
			redactSecrets(summaryLine.snapshot_id, secrets) === summaryLine.snapshot_id
				? summaryLine.snapshot_id
				: undefined;
		return {
			kind,
			ok,
			exitCode,
			summary: redactSecrets(
				pruneIds ? `${pruneIds.length} snapshot(s) proposed for removal` : summarise(kind, ok, stdout, snapshots),
				secrets,
			),
			...(pruneIds ? { pruneIds } : {}),
			...(snapshots ? { snapshots } : {}),
			...(rotationEvidence ? { rotationEvidence } : {}),
			...(snapshotId ? { snapshotId } : {}),
			...(listing ? { listing } : {}),
			...(diff ? { diff } : {}),
		};
	} finally {
		await cleanPasswordDirectory(env, tempDir);
	}
}

/** Cleanup has its own deadline; surface failure even if running Restic also failed. */
async function cleanPasswordDirectory(env: ResticEnv, path: string): Promise<void> {
	const cleanup = withAbortSignal(AbortSignal.timeout(10_000), BACKGROUND_CONTEXT);
	const removed = await awaitWithContext(env.remove(path, { recursive: true, force: true }, cleanup), cleanup).catch(
		() => undefined,
	);
	if (!removed?.ok)
		throw new ResticRunError("restic: password directory cleanup could not be verified on the machine");
}

/** Retention dry run; whole-repository unless a snapshot scope narrows it (automated rotation). */
export async function pruneResticPreview(
	env: ResticEnv,
	input: Pick<RunInput, "repository" | "retention" | "credential" | "platform"> & {
		readonly scope?: SnapshotScope;
	},
	context: Context,
): Promise<readonly string[]> {
	const { scope, ...rest } = input;
	const outcome = await runRestic(
		env,
		"forget",
		{ ...rest, forgetMode: { kind: "preview", ...(scope ? { scope } : {}) } },
		context,
	);
	if (!outcome.ok || !outcome.pruneIds) throw new ResticRunError("restic: could not produce a prune preview");
	return outcome.pruneIds;
}
