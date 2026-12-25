import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { invalid } from "@earendil-works/pi-roam/v1";

const LIMIT = 64 * 1024;
export function endpoint(raw: string) {
	const url = URL.parse(raw);
	if (!url || url.protocol !== "https:" || url.username || url.password || url.hash || /[\s\\]/.test(raw))
		throw invalid("args", "Use an HTTPS URL without embedded credentials or fragments.");
	return url.href;
}

/** A fixed owner-selected GET, never a request constructed by a script. No redirects, retries or cookies. */
export async function readEndpoint(url: string, token: string, signal: AbortSignal, request: typeof fetch = fetch) {
	const response = await request(endpoint(url), {
		method: "GET",
		headers: { Accept: "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
		credentials: "omit",
		redirect: "error",
		signal,
	});
	const reader = response.body?.getReader();
	if (!reader) throw new Error("Empty response");
	try {
		if (!response.ok || Number(response.headers.get("content-length")) > LIMIT) throw new Error("Request refused");
		const bytes = new Uint8Array(LIMIT);
		let length = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (length + value.length > LIMIT) throw new Error("Response too large");
			bytes.set(value, length);
			length += value.length;
		}
		const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
		if (token && text.includes(token)) throw new Error("Reflected credential");
		const data: unknown = JSON.parse(text);
		if (token && JSON.stringify(data).includes(token)) throw new Error("Reflected credential");
		return data;
	} finally {
		await reader.cancel().catch(() => {});
	}
}

export function fileParts(path: string) {
	const parts = path.split("/");
	if (parts.length > 16 || parts.some((p) => !p || p.startsWith(".") || /[\\:\p{Cc}]/u.test(p)))
		throw invalid("args", "Use a relative workspace file without hidden entries or traversal.");
	return parts;
}

// Linux openat-style traversal: hold the directory descriptor while opening each next component.
// A realpath check followed by readFile would let a concurrent rename substitute a symlink.
const directory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
export async function pinFolder(folder: string) {
	if (process.platform !== "linux" || !isAbsolute(folder) || folder === "/")
		throw new Error("A local Linux workspace folder is required");
	const root = await open(folder, directory);
	try {
		const stat = await root.stat({ bigint: true });
		return `${stat.dev}:${stat.ino}`;
	} finally {
		await root.close();
	}
}
export async function readWorkspaceFile(folder: string, pin: string, path: string) {
	const parts = fileParts(path);
	let dir = await open(folder, directory);
	try {
		const stat = await dir.stat({ bigint: true });
		if (`${stat.dev}:${stat.ino}` !== pin) throw new Error("Workspace changed");
		for (const part of parts.slice(0, -1)) {
			const next = await open(`/proc/self/fd/${dir.fd}/${part}`, directory);
			const old = dir;
			dir = next;
			await old.close();
		}
		const file = await open(
			`/proc/self/fd/${dir.fd}/${parts.at(-1)}`,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			const info = await file.stat();
			if (!info.isFile() || info.nlink !== 1 || info.size > LIMIT) throw new Error("Not a small regular file");
			const bytes = Buffer.alloc(LIMIT + 1);
			let total = 0;
			while (total < bytes.length) {
				const { bytesRead } = await file.read(bytes, total, bytes.length - total, total);
				if (!bytesRead) break;
				total += bytesRead;
			}
			if (total > LIMIT || total !== info.size) throw new Error("File changed");
			return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, total));
		} finally {
			await file.close();
		}
	} finally {
		await dir.close();
	}
}
