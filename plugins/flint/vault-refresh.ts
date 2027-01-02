import { pathBelow } from "@earendil-works/pi-roam/v1";
import { graphAttachment, graphNote, graphVisibleName } from "./graph-index.ts";
import type { VaultIndex } from "./vault-index.ts";

export interface ChangedFile {
	readonly path: string;
	readonly size: number;
	readonly mtimeMs: number;
}
interface EntryInfo {
	readonly kind: string;
	readonly size: number;
	readonly mtimeMs: number;
}

/** Stage only exact changed entries. Directory or uncertain coverage requests a full scan. */
export async function patchVaultFiles({
	index,
	root,
	paths,
	attachments,
	noteLimit,
	noteBytes,
	totalBytes,
	inspect,
	read,
}: {
	readonly index: VaultIndex;
	readonly root: string;
	readonly paths: ReadonlySet<string>;
	readonly attachments: readonly string[];
	readonly noteLimit: number;
	readonly noteBytes: number;
	readonly totalBytes: number;
	readonly inspect: (path: string) => Promise<EntryInfo | undefined | null>;
	readonly read: (file: ChangedFile) => Promise<boolean>;
}): Promise<string[] | null> {
	const assets = new Set(attachments);
	let bytes = index.entries().reduce((total, entry) => total + entry.size, 0);
	for (const path of [...paths].sort()) {
		const names = pathBelow(root, path);
		if (!names?.length || !names.every(graphVisibleName)) return null;
		const info = await inspect(path);
		const before = index.get(path);
		if (info === null || info?.kind === "directory" || (info === undefined && !before && !assets.has(path)))
			return null;
		if (before) bytes -= before.size;
		if (info?.kind === "file" && graphNote(path)) {
			if (
				(!before && index.size >= noteLimit) ||
				info.size > noteBytes ||
				bytes + info.size > totalBytes ||
				!(await read({ path, size: info.size, mtimeMs: info.mtimeMs }))
			)
				return null;
			bytes += info.size;
		} else index.remove(path);
		if (info?.kind === "file" && graphAttachment(path)) assets.add(path);
		else assets.delete(path);
		if (assets.size > noteLimit * 2) return null;
	}
	return [...assets].sort();
}
