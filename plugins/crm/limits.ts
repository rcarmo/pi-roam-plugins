// Browser-safe limits shared by the archive contract and the server-side MIME parser.
export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;
/** Bound decoded raw mail before either the raw preview or MIME parser allocates copies. */
export const MAX_RAW_MESSAGE_BYTES = 32 * 1024 * 1024;
export const MAX_ATTACHMENT_MESSAGE_BYTES = MAX_RAW_MESSAGE_BYTES;
export const MAX_ATTACHMENT_INDEX = 9_999;
export const MAX_ATTACHMENT_COUNT = MAX_ATTACHMENT_INDEX + 1;
// The parser counts the root, body and container nodes as well as attachments.
export const MAX_MIME_PART_COUNT = MAX_ATTACHMENT_COUNT + 2;
export const DEFAULT_ATTACHMENT_LIST_LIMIT = 100;
export const MAX_ATTACHMENT_LIST_LIMIT = 500;

export const MAX_UPLOAD_FILES = 4;
export const MAX_UPLOAD_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_UPLOAD_BATCH_BYTES = 24 * 1024 * 1024;
export const MAX_UPLOAD_NAME_BYTES = 255;
