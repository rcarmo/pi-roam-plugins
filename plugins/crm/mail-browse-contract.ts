import {
	arr,
	bool,
	bytes,
	int,
	type JsonValue,
	lit,
	nul,
	obj,
	oneOf,
	opt,
	type Schema,
	str,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_INDEX } from "./limits.ts";

export const MAIL_PAGE = 25;
export const MAIL_SCAN = 96;
export const SEARCH_TEXT_CHARS = 65_536;
export const SNIPPET_CHARS = 240;
export const BODY_CHARS = 24_000;
export const RICH_INPUT_CHARS = 96_000;
export const RICH_HTML_CHARS = 128_000;
export const PREVIEW_BYTES = 2 * 1024 * 1024;
export const PREVIEW_TEXT_BYTES = 64 * 1024;
export const RASTER_SIDE = 4096;
export const RASTER_PIXELS = 4_000_000;
export function isPdfMime(mimeType: string): boolean {
	return mimeType === "application/pdf" || mimeType === "application/x-pdf";
}

const MailRow = int({ min: 1, max: Number.MAX_SAFE_INTEGER });
const Digest = str({ pattern: "^[a-f0-9]{64}$" });
const DateKey = union([str({ max: 128 }), nul()]);
const PageLimit = opt(int({ min: 1, max: MAIL_PAGE }));
export const MailRef = obj({ id: MailRow, revision: Digest });
const MailCursor = obj({ id: MailRow, date: DateKey, scope: Digest });
export const MailHeader = obj({
	ref: MailRef,
	date: DateKey,
	direction: oneOf("in", "out", "unknown"),
	subject: str({ max: 512 }),
	from: str({ max: 512 }),
	fromName: str({ max: 512 }),
	to: str({ max: 1024 }),
	hasAttachments: bool(),
});
const SearchItem = obj({ header: MailHeader, snippet: str({ max: SNIPPET_CHARS }) });
export const MailSearchInput = obj({
	query: str({ max: 512 }),
	field: oneOf("all", "subject", "body", "participants"),
	includeBulk: bool(),
	cursor: opt(MailCursor),
	limit: PageLimit,
});
export const MailSearchPage = obj({ items: arr(SearchItem, { max: MAIL_PAGE }), next: opt(MailCursor) });
export const ContactMailInput = obj({ contactId: MailRow });
export const ContactMail = obj({
	data: unknown() as Schema<JsonValue>,
	messages: arr(MailHeader, { max: 20 }),
});
export const MailThreadInput = obj({ seed: MailRef, cursor: opt(MailCursor), limit: PageLimit });
export const MailThreadPage = obj({
	seed: MailHeader,
	items: arr(MailHeader, { max: MAIL_PAGE }),
	next: opt(MailCursor),
});
export const MailBodyInput = obj({ ref: MailRef, format: oneOf("plain", "rich") });
export const MailBody = union([
	obj({ kind: lit("plain"), text: str({ max: BODY_CHARS }), truncated: bool() }),
	obj({ kind: lit("rich"), html: str({ max: RICH_HTML_CHARS }), truncated: bool() }),
	obj({ kind: lit("unavailable") }),
]);
const Index = int({ min: 0, max: MAX_ATTACHMENT_INDEX });
const FileName = str({ min: 1, max: 255 });
const AttachmentEntry = obj({
	index: Index,
	name: FileName,
	mimeType: str({ min: 1, max: 255 }),
	bytes: int({ min: 0 }),
	sha256: Digest,
	disposition: opt(str({ min: 1, max: 255 })),
	related: opt(bool()),
});
export const MailFilesInput = obj({ ref: MailRef, after: opt(Index), limit: PageLimit });
export const MailFilesPage = obj({
	items: arr(AttachmentEntry, { max: MAIL_PAGE }),
	total: int({ min: 0 }),
	next: opt(Index),
});
export const MailFileInput = obj({ ref: MailRef, index: Index, sha256: Digest, purpose: oneOf("preview", "download") });
export const MailFile = union([
	obj({ kind: lit("download"), name: FileName, data: bytes({ max: MAX_ATTACHMENT_BYTES }) }),
	obj({ kind: lit("text"), text: str({ max: PREVIEW_TEXT_BYTES }) }),
	obj({ kind: lit("image"), mimeType: oneOf("image/png", "image/jpeg"), data: bytes({ max: PREVIEW_BYTES }) }),
	obj({ kind: lit("unavailable"), reason: oneOf("size", "format", "pdf") }),
]);
