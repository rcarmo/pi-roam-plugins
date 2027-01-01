// Shared schema and validation for the worker-to-server batch; no filenames are interpreted as paths here.
import { arr, bytes, int, obj, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { MAX_UPLOAD_BATCH_BYTES, MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_FILES, MAX_UPLOAD_NAME_BYTES } from "./limits.ts";
import { normalizeUploadMetadata, UploadMetadata, uploadMetadataFields } from "./upload-metadata.ts";

export const UploadName = str({ min: 1, max: MAX_UPLOAD_NAME_BYTES });
export const UploadCount = { min: 1, max: MAX_UPLOAD_FILES };
export const UploadSelectionMetadata = arr(obj({ file: UploadName, ...uploadMetadataFields }), UploadCount);
export const UploadBatch = obj({
	files: arr(
		obj({ name: UploadName, size: int({ min: 1, max: MAX_UPLOAD_FILE_BYTES }), metadata: opt(UploadMetadata) }),
		UploadCount,
	),
	data: bytes({ min: 1, max: MAX_UPLOAD_BATCH_BYTES }),
});
export type UploadBatch = Static<typeof UploadBatch>;

const UTF8 = new TextEncoder();
const UNSAFE_NAME = /[\\/:]|\p{Cc}|\p{Cs}/u;

export function validateUploadNames(names: readonly string[]): void {
	if (names.length < 1 || names.length > MAX_UPLOAD_FILES || new Set(names).size !== names.length) {
		throw new Error(`Select between 1 and ${MAX_UPLOAD_FILES} distinct uploaded files.`);
	}
	for (const name of names) {
		if (
			!/^[0-9a-f]{8}-/.test(name) ||
			name.length <= 9 ||
			UNSAFE_NAME.test(name) ||
			UTF8.encode(name).byteLength > MAX_UPLOAD_NAME_BYTES
		) {
			throw new Error(
				"Use exact uploaded basenames, including their eight-hex-digit prefixes, without paths or colons.",
			);
		}
	}
}

export function selectedUploadMetadata(files: readonly string[], entries?: Static<typeof UploadSelectionMetadata>) {
	const byName = new Map<string, Static<typeof UploadMetadata>>();
	for (const [index, { file, ...metadata }] of (entries ?? []).entries()) {
		const fileIndex = files.indexOf(file);
		if (fileIndex < 0)
			throw new Error(`CRM upload metadata entry ${index + 1}, file: select this file in request.files.`);
		if (byName.has(file)) throw new Error(`CRM upload file ${fileIndex + 1}, metadata: supply only one mapping.`);
		byName.set(file, normalizeUploadMetadata(metadata, fileIndex));
	}
	return byName;
}

export function validateUploadBatch({ files, data }: UploadBatch): UploadBatch["files"] {
	validateUploadNames(files.map(({ name }) => name));
	let total = 0;
	for (const { size } of files) {
		if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_UPLOAD_FILE_BYTES) {
			throw new Error("Invalid CRM upload file size.");
		}
		total += size;
	}
	if (total > MAX_UPLOAD_BATCH_BYTES || total !== data.byteLength) {
		throw new Error("Invalid CRM upload batch size.");
	}
	return files.map((file, index) =>
		file.metadata === undefined
			? file
			: {
					...file,
					metadata: normalizeUploadMetadata(file.metadata, index),
				},
	);
}
