import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { type BigIntStats, constants, fstatSync, lstatSync } from "node:fs";
import { type FileHandle, mkdir, open, rename, rm, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";

export const slotOf = (machine: string) => createHash("sha256").update(machine).digest("hex").slice(0, 32);
export type CheckAuthority = () => Promise<void>;

// Returns a path that still reaches the open file or directory after someone
// renames it or puts another one at its old name. macOS has no /proc, and its
// /dev/fd/N cannot open a file inside a directory, so macOS uses
// /.vol/<device>/<inode>. Keep the handle open while you use the path. An open
// handle stops the system from giving the inode to another file.
export function handlePath(handle: FileHandle) {
	if (process.platform !== "darwin") return `/proc/self/fd/${handle.fd}`;
	const { dev, ino } = fstatSync(handle.fd, { bigint: true });
	return `/.vol/${dev}/${ino}`;
}

// Opens a name in an open directory without looking up the directory's own path again.
export const statePath = (dir: FileHandle, name: string) => `${handlePath(dir)}/${name}`;

export async function withStateDirectory<T>(path: string, use: (dir: FileHandle) => Promise<T>): Promise<T> {
	const dir = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
	try {
		const info = await dir.stat();
		if ((info.mode & 0o077) !== 0 || info.uid !== process.geteuid?.())
			throw new Error("Hydra needs a private state directory.");
		return await use(dir);
	} finally {
		await dir.close();
	}
}

// flock(2) is attached to the open file description, not the helper PID.
// fd 3 in the helper and fd in Pi reference the SAME description. Pi keeps the
// lock after the helper exits, until the handle closes in finally. Rust locks
// this directory inode too. No shell, ticket or user-supplied argv.
// macOS has no flock(1). Its lockf(1) takes the same flock(2) lock.
const lockHelper: [string, string[]] =
	process.platform === "darwin"
		? ["/usr/bin/lockf", ["-s", "-t", "5", "3"]]
		: ["/usr/bin/flock", ["--exclusive", "--timeout", "5", "3"]];

export function locked<T>(path: string, write: (dir: FileHandle) => Promise<T>): Promise<T> {
	return withStateDirectory(path, async (dir) => {
		await new Promise<void>((resolve, reject) => {
			const lock = spawn(...lockHelper, {
				stdio: ["ignore", "ignore", "ignore", dir.fd],
				env: {},
			});
			lock.once("error", reject);
			lock.once("exit", (code) =>
				code === 0 ? resolve() : reject(new Error("Cannot lock the Hydra parent directory.")),
			);
		});
		return write(dir);
	});
}

export async function readStateFile(path: string, max: number): Promise<string> {
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const info = await file.stat();
		if (!info.isFile() || info.uid !== process.geteuid?.() || info.size > max)
			throw new Error("Invalid Hydra state file.");
		const bytes = Buffer.alloc(max + 1);
		let size = 0;
		while (size < bytes.length) {
			const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
			if (!bytesRead) return bytes.toString("utf8", 0, size);
			size += bytesRead;
		}
		throw new Error("Invalid Hydra state file.");
	} finally {
		await file.close();
	}
}

export function makeSlot(dir: string, machine: string, authorize?: CheckAuthority) {
	return locked(dir, async (root) => {
		const path = statePath(root, slotOf(machine));
		await authorize?.();
		await mkdir(path, { mode: 0o700 });
		try {
			await root.sync();
			await authorize?.();
		} catch (error) {
			// Only roll back a directory this call created, and only if empty.
			// Pi also schedules deleted to clean up a refused pending make.
			await rmdir(path);
			await root.sync();
			throw error;
		}
	});
}

export function forgetSlot(dir: string, machine: string) {
	return locked(dir, async (root) => {
		await rm(statePath(root, slotOf(machine)), { recursive: true, force: true });
		await root.sync();
	});
}

function generation(pin: BigIntStats) {
	return `${pin.dev}:${pin.ino}:${pin.ctimeNs}:${pin.birthtimeNs}`;
}

// Never read or transmit the key. Fingerprint the pin's filesystem generation
// so replacing a pin with the same peer cannot satisfy an old confirmation.
export function pinVersion(dir: string, machine: string): string | undefined {
	const pin = lstatSync(join(dir, slotOf(machine), "peer"), { bigint: true, throwIfNoEntry: false });
	if (!pin) return undefined;
	if (!pin.isFile() || pin.uid !== BigInt(process.geteuid?.() ?? -1)) throw new Error("Invalid Hydra pin");
	return generation(pin);
}

// Settings may offer recovery for an unusable entry. Its revision identifies
// the entry itself, never a symlink target, and exists even for a malformed pin.
export async function pairingPin(dir: string, machine: string) {
	try {
		return await withStateDirectory(dir, (root) =>
			withStateDirectory(statePath(root, slotOf(machine)), async (folder) => {
				const path = statePath(folder, "peer");
				const pin = lstatSync(path, { bigint: true, throwIfNoEntry: false });
				if (!pin) return undefined;
				const usable =
					pin.isFile() &&
					(await readStateFile(path, 64).then(
						(peer) => /^[a-f0-9]{64}$/.test(peer),
						() => false,
					));
				return { generation: generation(pin), usable };
			}),
		);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

async function retireEntry(folder: FileHandle, name: string) {
	const path = statePath(folder, name);
	try {
		await unlink(path);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		// A directory at a reserved filename is invalid too. Move it out of
		// use without following it or walking/deleting any of its contents.
		// unlink(2) on a directory gives EISDIR on Linux and EPERM on macOS.
		if (code === "EISDIR" || code === "EPERM")
			await rename(path, statePath(folder, `.unusable-${name}-${randomBytes(8).toString("hex")}`));
		else if (code !== "ENOENT") throw error;
	}
}

export function revokePairing(
	dir: string,
	machine: string,
	expected: string,
	disconnected: () => Promise<void>,
	authorize: CheckAuthority,
) {
	return locked(dir, (root) =>
		withStateDirectory(statePath(root, slotOf(machine)), async (folder) => {
			const peer = statePath(folder, "peer");
			const unchanged = () => {
				const pin = lstatSync(peer, { bigint: true, throwIfNoEntry: false });
				return pin && generation(pin) === expected;
			};
			await authorize();
			if (!unchanged()) return false;
			// Burn any leftover invitation durably before removing the pin. A
			// crash must not leave the retired peer able to use an old invitation.
			await retireEntry(folder, "invite");
			await retireEntry(folder, ".invite.claiming");
			await folder.sync();
			await authorize();
			if (!unchanged()) return false;
			await retireEntry(folder, "peer");
			try {
				await retireEntry(folder, "history.v1");
			} finally {
				try {
					await folder.sync();
				} finally {
					await disconnected();
				}
			}
			return true;
		}),
	);
}
