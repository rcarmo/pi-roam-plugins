import {
	arr,
	BACKGROUND_CONTEXT,
	type Context,
	checkValue,
	int,
	obj,
	opt,
	pathBelow,
	type SessionId,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { conversationKey, inputAuthor, inputMentions } from "@earendil-works/pi-roam/v1/harness";
import {
	type Cursor,
	chord,
	type EntryId,
	type EntryRecord,
	type ExecutionEnv,
	type ToolExecutionApi,
} from "@earendil-works/pi-roam/v1/worker";
import type { MachineUploader } from "@earendil-works/pi-roam/v1/worker/environments";
import { answered, defineTool, getThingWith, type OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ArchiveId, ArchiveKind, Result } from "./contract.ts";
import { MAX_UPLOAD_BATCH_BYTES, MAX_UPLOAD_FILE_BYTES } from "./limits.ts";
import {
	selectedUploadMetadata,
	type UploadBatch,
	UploadCount,
	UploadName,
	UploadSelectionMetadata,
	validateUploadNames,
} from "./upload-batch.ts";

const PAGE_SIZE = 64;
const MAX_HISTORY_PAGES = 8;

const UploadArguments = obj({
	archive: ArchiveId,
	request: obj({
		files: arr(UploadName, UploadCount),
		mentionEntries: opt(arr(int<EntryId>({ min: 1, max: Number.MAX_SAFE_INTEGER }), UploadCount)),
		metadata: opt(UploadSelectionMetadata),
	}),
});

// Durable's default argument-validation error includes the entire input. Reject bad shapes first, with only schema
// field names and indexes in the error. This also keeps Code Mode's loose argument coercion away from metadata.
function prepareUploadArguments(args: unknown): Static<typeof UploadArguments> {
	const issue = checkValue(UploadArguments, args);
	if (issue !== undefined) {
		const path = issue.split(": ", 1)[0]!.split("/").slice(1);
		const safeFields = new Set([
			"archive",
			"request",
			"files",
			"mentionEntries",
			"metadata",
			"file",
			"from",
			"fromName",
			"to",
			"subject",
			"sentAt",
		]);
		const fields = path
			.filter(Boolean)
			.map((part) =>
				/^\d{1,2}$/.test(part) ? `[${Number(part) + 1}]` : safeFields.has(part) ? part : "unknown field",
			);
		throw new Error(`Invalid CRM upload request${fields.length ? `: ${fields.join(" ")}` : ""}.`);
	}
	return args as Static<typeof UploadArguments>;
}

export function uploadImportTool(
	session: SessionId,
	harness: () => OpenHarness | undefined,
	uploads: () => MachineUploader,
	archiveHint: string,
) {
	return defineTool({
		name: "import-uploads",
		description: `Import session uploads explicitly requested and selected by a person, regardless of type or extension. Pass exact prefixed basenames from their committed file mentions. EML headers are parsed automatically. Optional metadata keyed by file fills only missing fields; supply only supported facts and omit unknowns. For older mentions, pass their original history entry IDs as mentionEntries. Requires registered identities, archive Ingest and machine Work. ${archiveHint}`,
		parameters: UploadArguments,
		prepareArguments: prepareUploadArguments,
		structuredOutputSchema: Result,
		replay: "unsafe",
		execute: async ({ archive, request }, api, context) =>
			answered(
				await chord(async (ctx) => {
					const ref = await getThingWith(ArchiveKind, archive, "ingest", ctx);
					if (!(await ref.identities({}, ctx)).identities.length) {
						throw new Error("Register your own email addresses before importing mail");
					}
					validateUploadNames(request.files);
					const metadata = selectedUploadMetadata(request.files, request.metadata);
					const current = harness();
					const env = api.env;
					const unavailable = "CRM upload import needs Work on the conversation's machine.";
					if (!current || !env) throw new Error(unavailable);
					const location = await safeIO(
						() => current.location(conversationKey(api.conversationId), ctx),
						unavailable,
						ctx,
					);
					if (!location) throw new Error(unavailable);
					// The settings can move while a tool runs. Bind the mention's machine to the environment already given to this call.
					const located = await safeIO(() => current.env(location, ctx), unavailable, ctx);
					if (!located || located.id !== env.id || located.cwd !== env.cwd) throw new Error(unavailable);
					const root = await safeIO(() => uploads().folder(env, ctx), unavailable, ctx);
					const batch = await readUploadBatch(env, root, session, request.files, ctx, (paths) =>
						requireMentions(api, location.machine, paths, request.mentionEntries, ctx),
					);
					ctx.abortSignal?.throwIfAborted();
					return ref.importUploads(
						{
							...batch,
							files: batch.files.map((file) => {
								const supplemental = metadata.get(file.name);
								return supplemental ? { ...file, metadata: supplemental } : file;
							}),
						},
						ctx,
					);
				}, context),
			),
	});
}

// Read original committed input even when its model context was compacted. Exact IDs still use the conversation scan
// (fork-aware); reading the entry table by ID would admit an input from an unrelated conversation in the same session.
async function requireMentions(
	api: ToolExecutionApi,
	machine: string,
	paths: readonly string[],
	ids: readonly EntryId[] | undefined,
	ctx: Context,
) {
	const missing = new Set(paths);
	const match = (entries: readonly EntryRecord[]) => {
		for (const entry of entries) {
			ctx.abortSignal?.throwIfAborted();
			if (inputAuthor(entry)?.kind !== "person") continue;
			for (const { type, subject } of inputMentions(entry)) {
				if (
					type === "pi.files.file" &&
					typeof subject === "object" &&
					subject !== null &&
					"machine" in subject &&
					subject.machine === machine &&
					"path" in subject &&
					typeof subject.path === "string"
				) {
					missing.delete(subject.path);
				}
			}
		}
	};
	const query = { conversationId: api.conversationId };
	if (ids !== undefined) {
		for (const id of new Set(ids)) {
			ctx.abortSignal?.throwIfAborted();
			match(
				await api.commit(
					async (tx) => (await tx.scanEntries({ ...query, minEntryId: id, maxEntryId: id }, 1)).items,
					ctx,
				),
			);
		}
	} else {
		let cursor: Cursor | undefined;
		for (let page = 0; page < MAX_HISTORY_PAGES && missing.size; page++) {
			ctx.abortSignal?.throwIfAborted();
			const scanned = await api.commit((tx) => tx.scanEntries(query, PAGE_SIZE, cursor), ctx);
			match(scanned.items);
			cursor = scanned.next;
			if (!cursor) break;
		}
	}
	if (missing.size)
		throw new Error(
			"Each selected upload needs a person’s committed file mention in this conversation on this machine. For older mentions, pass their history entry IDs or ask the person to attach the files again.",
		);
}

const UNAVAILABLE_FILE =
	"Could not read the selected CRM uploads. They must be regular files directly in this session's uploads folder, without symbolic links.";

async function safeIO<T>(call: () => Promise<T>, message: string, ctx: Context): Promise<T> {
	ctx.abortSignal?.throwIfAborted();
	try {
		return await call();
	} catch {
		ctx.abortSignal?.throwIfAborted();
		throw new Error(message);
	}
}

async function fileValue<T>(call: () => Promise<{ ok: true; value: T } | { ok: false }>, ctx: Context): Promise<T> {
	const answer = await safeIO(call, UNAVAILABLE_FILE, ctx);
	if (answer.ok) return answer.value;
	ctx.abortSignal?.throwIfAborted();
	throw new Error(UNAVAILABLE_FILE);
}

/** Resolve only the requested names and finish the entire batch before handing bytes to CRM. */
export async function readUploadBatch(
	env: ExecutionEnv,
	root: string,
	session: string,
	names: readonly string[],
	ctx: Context,
	admit: (paths: readonly string[]) => Promise<void>,
): Promise<UploadBatch> {
	const real = (path: string) => fileValue(() => env.canonicalPath(path, ctx), ctx);
	const child = async (parent: string, name: string) => {
		const path = await fileValue(() => env.joinPath([parent, name], ctx), ctx);
		const below = pathBelow(parent, path);
		if (below?.length !== 1 || below[0] !== name) throw new Error(UNAVAILABLE_FILE);
		return path;
	};
	const base = await real(root);
	const folder = await child(base, session);
	const paths = await Promise.all(names.map((name) => child(folder, name)));
	await admit(paths);

	const checkPath = async (path: string) => {
		// `noFollow` covers the final component only. Check both ancestors and the file on each side of the read.
		if ((await real(root)) !== base || (await real(folder)) !== folder || (await real(path)) !== path) {
			throw new Error(UNAVAILABLE_FILE);
		}
	};
	let total = 0;
	const chunks: Uint8Array[] = [];
	for (const path of paths) {
		await checkPath(path);
		const reader = await fileValue(() => env.openBinaryReader(path, { noFollow: true }, ctx), ctx);
		try {
			const { size, kind, mtimeMs } = await fileValue(() => reader.info(ctx), ctx);
			if (kind !== "file" || !Number.isSafeInteger(size) || size <= 0) {
				throw new Error("CRM uploads must be nonempty regular files.");
			}
			if (size > MAX_UPLOAD_FILE_BYTES || size > MAX_UPLOAD_BATCH_BYTES - total) {
				throw new Error("CRM uploads are limited to 16 MiB per file and 24 MiB per batch.");
			}
			const raw = await fileValue(() => reader.read(0, size + 1, ctx), ctx);
			const after = await fileValue(() => reader.info(ctx), ctx);
			if (raw.byteLength !== size || after.kind !== kind || after.size !== size || after.mtimeMs !== mtimeMs) {
				throw new Error("A selected CRM upload changed while it was read. Try again with the original file.");
			}
			await checkPath(path);
			total += size;
			chunks.push(raw);
		} finally {
			await safeIO(() => reader.close(BACKGROUND_CONTEXT), UNAVAILABLE_FILE, BACKGROUND_CONTEXT);
		}
	}
	ctx.abortSignal?.throwIfAborted();
	const data = new Uint8Array(total);
	let offset = 0;
	const files = chunks.map((chunk, index) => {
		data.set(chunk, offset);
		offset += chunk.byteLength;
		return { name: names[index]!, size: chunk.byteLength };
	});
	return { files, data };
}
