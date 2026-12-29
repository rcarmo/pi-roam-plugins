import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, lstat, open, opendir } from "node:fs/promises";
import type { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import type { Context } from "@earendil-works/pi-roam/v1";
import { statePath } from "./grants.ts";

export type HandoffDescription = Readonly<{
	id: string;
	label: string;
	destination: string;
	workspace: string;
	delivery: "private-stdin" | "retained-payload";
}>;

export interface Handoff extends HandoffDescription {
	readonly revision: string;
	readonly script: string;
}

const profilesLimit = 32;
const entriesLimit = 64;
const descriptorLimit = 32 * 1024;
const scriptLimit = 16 * 1024;
const blockLimit = 64 * 1024;
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const validId = (id: string) => /^[a-z][a-z0-9-]{0,47}$/.test(id);
const supported = process.platform === "linux" || process.platform === "darwin";
const unavailable = () => new Error("Hydra handoff is not available.");

async function privateDirectory<T>(path: string, use: (dir: FileHandle) => Promise<T>): Promise<T> {
	const dir = await open(path, directoryFlags);
	try {
		const info = await dir.stat();
		if ((info.mode & 0o7777) !== 0o700 || info.uid !== process.geteuid?.()) throw unavailable();
		return await use(dir);
	} finally {
		await dir.close();
	}
}

async function withHandoffs<T>(dir: string, use: (folder: FileHandle) => Promise<T>): Promise<T> {
	if (!supported || !dir.startsWith("/")) throw unavailable();
	const parts = dir.split("/").filter((part) => part && part !== ".");
	const leaf = parts.pop();
	if (!leaf || leaf === ".." || parts.includes("..")) throw unavailable();
	// Walk the configured root without following links even in the prefix.
	// Only the Hydra root and handoffs folder must be private to our euid.
	let parent = await open("/", directoryFlags);
	try {
		for (const part of parts) {
			const previous = parent;
			parent = await open(statePath(previous, part), directoryFlags);
			await previous.close();
		}
		return await privateDirectory(statePath(parent, leaf), (root) =>
			privateDirectory(statePath(root, "handoffs"), use),
		);
	} finally {
		await parent.close();
	}
}

async function profileIds(folder: FileHandle) {
	const entries = await opendir(statePath(folder, "."));
	const ids: string[] = [];
	let seen = 0;
	for await (const entry of entries) {
		if (++seen > entriesLimit) throw unavailable();
		if (!entry.name.endsWith(".json")) continue;
		const id = entry.name.slice(0, -5);
		if (!validId(id)) continue;
		ids.push(id);
		if (ids.length > profilesLimit) throw unavailable();
	}
	return ids.sort();
}

function generation(info: BigIntStats) {
	return `${info.dev}:${info.ino}:${info.size}:${info.ctimeNs}:${info.mtimeNs}`;
}

function privateFile(info: BigIntStats) {
	return (
		info.isFile() &&
		info.uid === BigInt(process.geteuid?.() ?? -1) &&
		(info.mode & 0o7777n) === 0o600n &&
		info.nlink === 1n &&
		info.size <= descriptorLimit
	);
}

function safeText(value: unknown, limit: number): value is string {
	// No controls, invisible formatting, unpaired surrogates or line/paragraph
	// separators in agent-visible names or the owner's review summary.
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value === value.trim() &&
		Buffer.byteLength(value) <= limit &&
		!/[\p{C}\p{Zl}\p{Zp}]/u.test(value)
	);
}

async function readProfile(folder: FileHandle, id: string): Promise<Handoff> {
	const path = statePath(folder, `${id}.json`);
	// Refuse special files before opening; also check the actual opened inode
	// in case the operator replaced the entry between lookup and open.
	const entry = await lstat(path, { bigint: true });
	if (!privateFile(entry)) throw unavailable();
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY);
	try {
		const before = await file.stat({ bigint: true });
		if (!privateFile(before) || generation(entry) !== generation(before)) throw unavailable();
		const bytes = Buffer.alloc(descriptorLimit + 1);
		let size = 0;
		while (size < bytes.length) {
			const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
			if (!bytesRead) break;
			size += bytesRead;
		}
		const after = await file.stat({ bigint: true });
		const version = generation(after);
		if (
			!privateFile(after) ||
			size > descriptorLimit ||
			BigInt(size) !== after.size ||
			generation(before) !== version
		)
			throw unavailable();
		const body = bytes.subarray(0, size);
		const descriptor: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
		if (!descriptor || typeof descriptor !== "object" || Object.keys(descriptor).length !== 5) throw unavailable();
		const { label, destination, delivery, script, workspace } = descriptor as Record<string, unknown>;
		if (
			!safeText(label, 128) ||
			!safeText(destination, 256) ||
			!safeText(workspace, 128) ||
			(delivery !== "private-stdin" && delivery !== "retained-payload") ||
			typeof script !== "string" ||
			!script.trim() ||
			Buffer.byteLength(script) > scriptLimit ||
			script.includes("\0") ||
			/\p{Cs}/u.test(script)
		)
			throw unavailable();
		const revision = createHash("sha256").update(version).update("\n").update(body).digest("hex");
		const profile: Handoff = { id, label, destination, workspace, delivery, revision, script };
		return Object.freeze(
			Object.defineProperties(profile, { revision: { enumerable: false }, script: { enumerable: false } }),
		);
	} finally {
		await file.close();
	}
}

export async function readHandoff(dir: string, id: string): Promise<Handoff> {
	try {
		if (!validId(id)) throw unavailable();
		return await withHandoffs(dir, async (folder) => {
			if (!(await profileIds(folder)).includes(id)) throw unavailable();
			return readProfile(folder, id);
		});
	} catch {
		throw unavailable();
	}
}

export async function listHandoffs(dir: string): Promise<readonly HandoffDescription[]> {
	return withHandoffs(dir, async (folder) => {
		const descriptions: HandoffDescription[] = [];
		for (const id of await profileIds(folder)) {
			const profile = await readProfile(folder, id).catch(() => undefined);
			if (!profile) continue;
			const { label, destination, workspace, delivery } = profile;
			descriptions.push({ id, label, destination, workspace, delivery });
		}
		return descriptions;
	}).catch(() => []);
}

// Node's anonymous child stdio can be a socketpair, so read fd 3 by
// duplication, not by opening /proc/self/fd/3. The sentinel preserves any
// final newlines through command substitution. Close fd 3 before user code.
const runner = `umask 077; _hydra_script=$(command -p cat <&3 && printf .) || exit 1; exec 3<&-; eval "\${_hydra_script%.}"`;

function send(stream: Writable, data: string): Promise<void> {
	const sent = finished(stream, { readable: false, cleanup: true });
	stream.end(data, "utf8");
	return sent;
}

export async function runHandoff(profile: Handoff, block: string, ctx: Context): Promise<boolean> {
	const signal = ctx.abortSignal;
	if (
		!supported ||
		signal?.aborted ||
		block.length > blockLimit ||
		Buffer.byteLength(block) > blockLimit ||
		/\p{Cs}/u.test(block)
	)
		return false;
	try {
		const child = spawn("/bin/sh", ["-c", runner, "hydra-handoff"], {
			cwd: "/",
			env: { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" },
			stdio: ["pipe", "ignore", "ignore", "pipe"],
			detached: true,
		});
		const stdin = child.stdin!;
		const scriptFd = child.stdio[3] as Writable;
		const exited = new Promise<boolean>((resolve) => {
			child.once("error", () => resolve(false));
			child.once("exit", (code) => resolve(code === 0));
		});
		let stopping = false;
		const stop = () => {
			if (stopping) return;
			stopping = true;
			// Negative pid targets this run's dedicated process group, including
			// helpers the shell is waiting for. The runner must not daemonise.
			try {
				if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
			} catch {
				try {
					child.kill("SIGKILL");
				} catch {
					// The child may already have exited.
				}
			}
		};
		signal?.addEventListener("abort", stop, { once: true });
		try {
			if (signal?.aborted) {
				stop();
				await exited;
				return false;
			}
			const sent = Promise.all([send(scriptFd, profile.script), send(stdin, block)]).then(
				() => true,
				() => {
					stop();
					return false;
				},
			);
			const [ok, handedOff] = await Promise.all([exited, sent]);
			return ok && handedOff && !signal?.aborted;
		} catch {
			stop();
			await exited;
			return false;
		} finally {
			signal?.removeEventListener("abort", stop);
			stdin.destroy();
			scriptFd.destroy();
		}
	} catch {
		return false;
	}
}
