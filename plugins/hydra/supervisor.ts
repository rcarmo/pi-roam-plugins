import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants as fs } from "node:fs";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { handlePath, statePath } from "./grants.ts";
import { validRoute } from "./invite.ts";

// Only the absence of opt-in state means someone else owns the lifecycle.
function optional(error: NodeJS.ErrnoException) {
	if (error.code !== "ENOENT") throw error;
	return undefined;
}
class StartupError extends Error {}
function exitReason(tail: string) {
	if (tail.includes("state busy")) return "state busy";
	if (tail.includes("daemon already running") || tail.includes("parent socket in use"))
		return "another parent is running";
	if (tail.includes("identity")) return "check identity file and permissions";
	return "parent exited";
}

// A verified parent can be run by the Pi server on hosts without systemd.
// This is an explicit local operator choice. Never download or run code on
// the strength of an invitation, a workspace setting or the distribution URL.
async function managed(dir: string, signal: AbortSignal) {
	const root = await open(dir, fs.O_RDONLY | fs.O_DIRECTORY | fs.O_NOFOLLOW).catch(optional);
	if (!root) return;
	try {
		const info = await root.stat();
		if (info.uid !== process.getuid?.() || info.mode & 0o077) throw new StartupError("Unsafe parent directory");
		const local = async (name: string, limit: number) => {
			const file = await open(statePath(root, name), fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
			try {
				const st = await file.stat();
				if (
					!st.isFile() ||
					st.uid !== info.uid ||
					st.nlink !== 1 ||
					st.size > limit ||
					st.mode & 0o022 ||
					st.mode & 0o6000
				)
					throw new StartupError("Unsafe parent file");
				return file;
			} catch (error) {
				await file.close();
				throw error;
			}
		};
		const marker = await local("supervise.sha256", 65).catch(optional);
		if (!marker) return;
		const digest = await marker.readFile("utf8").finally(() => marker.close());
		if (!/^[a-f0-9]{64}\n?$/.test(digest)) throw new StartupError("Invalid parent checksum");
		const config = await local("distribution", 4096);
		const route = (await config.readFile("utf8").finally(() => config.close())).trim().split(/\s+/)[0] ?? "";
		if (!validRoute(route) || (!route.includes("://") && route !== "public" && route !== "auto"))
			throw new StartupError("managed supervision requires a relay route");
		const file = await local("pi-roam-hydra", 128 * 1024 * 1024);
		try {
			const hash = createHash("sha256");
			for await (const chunk of file.createReadStream({ autoClose: false, signal })) hash.update(chunk);
			if (hash.digest("hex") !== digest.trim()) throw new StartupError("Unverified parent");
			signal.throwIfAborted();
			// Run the file that was just verified. Its name could point to another file
			// by now. On Linux, the child opens its own fds 3 and 4. macOS cannot run a
			// file from an fd, so there the paths name the inodes. The child inherits the
			// fds, and these open fds keep the inodes from being given to other files.
			const [executable, state] =
				process.platform === "darwin"
					? [handlePath(file), handlePath(root)]
					: ["/proc/self/fd/3", "/proc/self/fd/4"];
			const child = spawn(executable, ["parent", state, "0.0.0.0:0"], {
				env: { PI_HYDRA_SUPERVISOR_PID: String(process.pid) },
				stdio: ["ignore", "ignore", "pipe", file.fd, root.fd],
			});
			let tail = "";
			child.stderr?.setEncoding("utf8").on("data", (text: string) => {
				tail = (tail + text).slice(-1024);
			});
			const done = new Promise<string>((resolve, reject) => {
				child.once("error", reject);
				child.once("close", () => resolve(exitReason(tail)));
			});
			// Attach before asynchronously closing the descriptors in this process.
			void done.catch(() => {});
			return { child, done };
		} finally {
			await file.close();
		}
	} finally {
		await root.close();
	}
}

export async function supervise(dir: string, signal: AbortSignal, failed: (reason: string) => void) {
	let timeout = 1000;
	let nextWarning = 0;
	while (!signal.aborted) {
		const started = Date.now();
		let reason = "parent unavailable";
		try {
			const attempt = await managed(dir, signal);
			if (!attempt) return;
			const { child, done } = attempt;
			let force: ReturnType<typeof setTimeout> | undefined;
			const stop = () => {
				if (child.kill("SIGTERM")) force = setTimeout(() => child.kill("SIGKILL"), 5000).unref();
			};
			if (signal.aborted) stop();
			else signal.addEventListener("abort", stop, { once: true });
			try {
				reason = await done;
			} finally {
				clearTimeout(force);
				signal.removeEventListener("abort", stop);
			}
		} catch (error) {
			reason =
				error instanceof StartupError
					? error.message
					: (error as NodeJS.ErrnoException).code === "ENOENT"
						? "missing local file or executable loader"
						: "check local files and permissions";
		}
		if (signal.aborted) return;
		if (Date.now() - started > 60000) timeout = 1000;
		if (timeout === 1000 || Date.now() >= nextWarning) {
			failed(reason);
			nextWarning = Date.now() + 300000;
		}
		await delay(timeout, undefined, { signal, ref: false }).catch(() => {});
		timeout = Math.min(60000, timeout * 2);
	}
}
