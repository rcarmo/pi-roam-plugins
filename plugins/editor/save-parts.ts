// Saves too long for one call: the page sends the text in parts, and the server keeps them until the save.

import { type Context, invalid } from "@earendil-works/pi-roam/v1";
import { EDITOR_MAX_BYTES, EDITOR_SAVE_PART_CHARS, type EditorSaveTarget, type EditorSaveUpload } from "./contract.ts";

const encoder = new TextEncoder();

/** Cuts text into parts one call can carry, never between the halves of a surrogate pair. */
export function savePartsOf(text: string): string[] {
	const parts: string[] = [];
	let at = 0;
	do {
		let end = Math.min(at + EDITOR_SAVE_PART_CHARS, text.length);
		if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end -= 1;
		parts.push(text.slice(at, end));
		at = end;
	} while (at < text.length);
	return parts;
}

type SaveClient<Input, Result> = {
	readonly savePart: (
		part: EditorSaveTarget & { readonly upload: EditorSaveUpload; readonly index: number; readonly text: string },
		context: Context,
	) => Promise<unknown>;
	readonly saveFile: (
		input: Input & { readonly content: string; readonly upload?: EditorSaveUpload },
		context: Context,
	) => Promise<Result>;
};

/** Saves in one call when the text fits, otherwise part by part. */
export async function saveInParts<Input extends EditorSaveTarget & { readonly content: string }, Result>(
	client: SaveClient<Input, Result>,
	input: Input,
	context: Context,
): Promise<Result> {
	if (encoder.encode(input.content).byteLength > EDITOR_MAX_BYTES) throw tooLarge();
	const parts = savePartsOf(input.content);
	const content = parts.pop() ?? "";
	if (parts.length === 0) return client.saveFile(input, context);
	// `crypto.randomUUID` is missing on plain HTTP, where Pi Roam also runs.
	const upload = {
		id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join(""),
		parts: parts.length,
	};
	const { workspace, machine, path, expectedSha256 } = input;
	const target = { workspace, machine, path, expectedSha256 };
	for (const [index, text] of parts.entries()) await client.savePart({ ...target, upload, index, text }, context);
	return client.saveFile({ ...input, content, upload }, context);
}

const PART_WAIT_MS = 60_000;
const MAX_UPLOADS_PER_CALLER = 4;
const MAX_UPLOADS = 32;

type StagedSave = {
	readonly caller: string;
	readonly target: string;
	readonly expectedParts: number;
	readonly chunks: string[];
	readonly timer: ReturnType<typeof setTimeout>;
	bytes: number;
};

function targetKey({ workspace, machine, path, expectedSha256 }: EditorSaveTarget): string {
	return JSON.stringify([workspace, machine, path, expectedSha256]);
}

/** Staged text is private to the caller and expires a minute after the first part. */
export class SaveParts {
	readonly #uploads = new Map<string, StagedSave>();

	add(caller: string, target: EditorSaveTarget, upload: EditorSaveUpload, index: number, text: string): void {
		const key = JSON.stringify([caller, upload.id]);
		let kept = this.#uploads.get(key);
		const bytes = encoder.encode(text).byteLength;
		const binding = targetKey(target);
		if (
			index >= upload.parts ||
			(kept === undefined
				? index !== 0
				: kept.target !== binding || kept.expectedParts !== upload.parts || kept.chunks.length !== index)
		) {
			this.#drop(key);
			throw incomplete();
		}
		if ((kept?.bytes ?? 0) + bytes > EDITOR_MAX_BYTES) {
			this.#drop(key);
			throw tooLarge();
		}
		if (!kept) {
			const own = [...this.#uploads].filter(([, entry]) => entry.caller === caller);
			if (own.length >= MAX_UPLOADS_PER_CALLER) this.#drop(own[0]![0]);
			if (this.#uploads.size >= MAX_UPLOADS) this.#drop(this.#uploads.keys().next().value!);
			const timer = setTimeout(() => this.#drop(key), PART_WAIT_MS);
			timer.unref?.();
			kept = { caller, target: binding, expectedParts: upload.parts, chunks: [], timer, bytes: 0 };
			this.#uploads.set(key, kept);
		}
		kept.chunks.push(text);
		kept.bytes += bytes;
	}

	/** Finalization consumes the staged text, even when it is incomplete or bound to the wrong target. */
	take(caller: string, target: EditorSaveTarget, upload: EditorSaveUpload, tail: string): string {
		const key = JSON.stringify([caller, upload.id]);
		const kept = this.#uploads.get(key);
		this.#drop(key);
		if (
			!kept ||
			kept.target !== targetKey(target) ||
			kept.expectedParts !== upload.parts ||
			kept.chunks.length !== upload.parts ||
			!tail ||
			tail.length > EDITOR_SAVE_PART_CHARS
		)
			throw incomplete();
		if (kept.bytes + encoder.encode(tail).byteLength > EDITOR_MAX_BYTES) throw tooLarge();
		return kept.chunks.join("") + tail;
	}

	#drop(key: string): void {
		clearTimeout(this.#uploads.get(key)?.timer);
		this.#uploads.delete(key);
	}
}

function tooLarge() {
	return invalid("args", "File exceeds the 2 MiB editor size limit.");
}

function incomplete() {
	return invalid("args", "Part of the text did not arrive. The file was not saved. Try again.");
}
