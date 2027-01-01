import { createHash, randomUUID } from "node:crypto";
import { invalid } from "@earendil-works/pi-roam/v1";

/** A new committed generation, even when a later edit restores earlier bytes. */
export function thingRevision(content: string): string {
	return createHash("sha256").update(randomUUID()).update("\0").update(content).digest("hex");
}

export function checkThingText(content: string, limit: number): void {
	if (!content.isWellFormed() || new TextEncoder().encode(content).byteLength > limit)
		throw invalid("args", `Content must be valid Unicode and at most ${limit} UTF-8 bytes.`);
}

/** Keep transient notifications in commit order, including across workspace-scoped references. */
export function serialThingCommits() {
	const pending = new Map<string, Promise<unknown>>();
	return async <T>(thing: string, commit: () => Promise<T>): Promise<T> => {
		const previous = pending.get(thing) ?? Promise.resolve();
		const next = previous.then(commit, commit);
		pending.set(thing, next);
		try {
			return await next;
		} finally {
			if (pending.get(thing) === next) pending.delete(thing);
		}
	};
}
