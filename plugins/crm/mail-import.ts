/**
 * Mail import — .eml and .mbox in, blobs and derived rows out.
 *
 * Import does not filter messages. The raw archive is the source of record;
 * contact status is a separate derived judgement. A message from a contact
 * marked `cold` therefore remains available for later search and reindexing.
 *
 * Contacts are created for every address seen and start as `unreviewed`.
 * `triageEvidence()` in crm-store then proposes a status from the mail itself.
 *
 * mbox is read incrementally. A Takeout export runs to gigabytes and there is
 * no reason to hold one in memory.
 */

import { createReadStream } from "node:fs";
import { open, readFile } from "node:fs/promises";
import PostalMime, { type Address, type Email, type Header } from "postal-mime";
import type { CrmStore, DerivedMessage, Direction, SessionUploadSource } from "./crm-store.ts";
import { type StoredMetadata, storedSupplement, type UploadMetadata } from "./upload-metadata.ts";

/** Machine-sent markers. Enthusiasm in the copy does not make it personal. */
const BULK_HEADERS = [
	"list-unsubscribe",
	"list-id",
	"precedence",
	"auto-submitted",
	"x-campaign-id",
	"x-mailer-lid",
	"feedback-id",
];

const NO_REPLY = /(^|[._-])(no[._-]?reply|donotreply|do[._-]not[._-]reply|notifications?|mailer|bounce)([._-]|@|$)/i;

/** An address that announces it is not a person. Take it at its word. */
export function isNoReplyAddress(address: string): boolean {
	return NO_REPLY.test(address);
}

export interface ParseOptions {
	/** Your own addresses, lowercased. Required for direction. */
	identities?: Set<string>;
	/** Session uploads may contain notes, and use the full recipient projection. */
	sessionUpload?: boolean;
}

type ParsedMessage = DerivedMessage & { names?: Record<string, string>; recipients?: string[] };

function directionFor(from: string | null, recipients: readonly string[], identities: Set<string>): Direction | null {
	if (from && identities.has(from)) return "out";
	return recipients.some((address) => identities.has(address)) ? "in" : null;
}

const UTF8_TEXT = new TextDecoder("utf-8", { fatal: true });
const TRANSPORT_HEADER =
	/^(?:dkim-signature|authentication-results|arc-(?:seal|message-signature|authentication-results)|x-mailer|x-original-to|x-ms-exchange-[a-z-]+)$/;
const MIME_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;|$)/i;
const MAIL_ID = /^(?:<[^\s<>@]+@[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+)$/;

function hasMailControl({ key, value }: Header): boolean {
	const field = value.trim();
	if (!field) return false;
	switch (key) {
		case "received":
			return /(?:^|\s)(?:from|by)\s+\S+.*;/i.test(field);
		case "precedence":
			return /^(?:bulk|list|junk)$/i.test(field);
		case "auto-submitted":
			return /^(?:no|auto-generated|auto-replied)(?:\s*;|$)/i.test(field);
		case "mime-version":
			return field === "1.0";
		case "content-type":
			return MIME_TYPE.test(field);
		case "content-transfer-encoding":
			return /^(?:7bit|8bit|binary|base64|quoted-printable)$/i.test(field);
		case "content-disposition":
			return /^(?:attachment|inline)(?:\s*;|$)/i.test(field);
		case "list-post":
			return /^no$/i.test(field) || /<[^<>]+>/.test(field);
		default:
			return (
				TRANSPORT_HEADER.test(key) ||
				(key.startsWith("list-") && /<[^<>]+>/.test(field)) ||
				(key.startsWith("resent-") && MAIL_ID.test(field))
			);
	}
}

// A Date or Subject label can appear in notes. Prefer the MIME projection when PostalMime found mailboxes,
// an identifier, a MIME structure or a transport/list header. Otherwise recover labels a successful parse
// consumed, including when it left no body. This policy runs only for session uploads, independent of file names.
function plainNoteBody(
	raw: Uint8Array,
	mail: Email,
	from: string | null,
	recipients: readonly string[],
): string | undefined {
	if (
		!mail.headers.length ||
		from ||
		recipients.length ||
		mail.sender?.address ||
		mail.deliveredTo ||
		mail.returnPath ||
		[...(mail.bcc ?? []), ...(mail.replyTo ?? [])].some(
			(entry) => entry.address || entry.group?.some((member) => member.address),
		) ||
		mail.html ||
		mail.attachments.length ||
		[mail.messageId, threadKey(mail)].some((value) => value && MAIL_ID.test(value.trim())) ||
		mail.headers.some(hasMailControl)
	)
		return;
	try {
		const text = UTF8_TEXT.decode(raw);
		if (text.trim() && !/(?![\t\r\n])\p{Cc}/u.test(text)) return text;
	} catch {
		// Bytes that are not UTF-8 remain with the MIME parser's projection.
	}
}

export async function parseMessage(raw: Uint8Array, options: ParseOptions = {}): Promise<ParsedMessage> {
	const mail = await new PostalMime().parse(raw);
	const date = mail.date && Date.parse(mail.date);
	const sentAt = typeof date === "number" && Number.isFinite(date) ? new Date(date).toISOString() : null;

	const sender = mail.from?.address?.toLowerCase();
	const from = options.sessionUpload ? sender || null : (sender ?? null);
	const toCc: Address[] = [...(mail.to ?? []), ...(mail.cc ?? [])];
	// PostalMime returns RFC 5322 groups as one top-level item with a list of mailboxes. Keep the
	// established staged/Graph projections; flatten only the session upload path that accepts supplements.
	const recipientEntries = options.sessionUpload ? toCc.flatMap((entry) => entry.group ?? [entry]) : toCc;
	const recipients = recipientEntries.flatMap((entry) => (entry.address ? [entry.address.toLowerCase()] : []));
	const note = options.sessionUpload ? plainNoteBody(raw, mail, from, recipients) : undefined;
	if (note !== undefined) {
		// These bytes look like a note, not a mail envelope. Keep successfully parsed subject and date labels
		// as literal metadata, but never turn an incidental label into a message or thread identifier.
		return {
			bodyText: note,
			subject: mail.subject ?? null,
			sentAt,
			recipients: [],
		};
	}

	// For uploads a display name belongs to its mailbox, never to the group label. The actual From display
	// name wins if that address also appears in To or Cc. Legacy imports keep their previous name semantics.
	const names: Record<string, string> = Object.create(null);
	for (const a of [mail.from, ...recipientEntries]) {
		const address = a?.address?.toLowerCase();
		const name = a?.name?.trim();
		if (
			address &&
			name &&
			name.toLowerCase() !== address &&
			(!options.sessionUpload || names[address] === undefined)
		) {
			names[address] = name;
		}
	}
	const senderName = mail.from?.name?.trim();
	const fromName = options.sessionUpload
		? from && senderName && senderName.toLowerCase() !== from
			? senderName
			: null
		: from
			? (names[from] ?? null)
			: null;

	const headerKeys = new Set(mail.headers.map((h) => h.key.toLowerCase()));
	const precedence = mail.headers.find((h) => h.key.toLowerCase() === "precedence")?.value?.toLowerCase();

	const isBulk =
		BULK_HEADERS.some((h) => h !== "precedence" && headerKeys.has(h)) ||
		(precedence !== undefined && /bulk|list|junk/.test(precedence)) ||
		(from !== null && NO_REPLY.test(from));

	return {
		messageId: stripAngles(mail.messageId),
		threadId: threadKey(mail),
		direction: directionFor(from, recipients, options.identities ?? new Set()),
		from,
		fromName,
		to: recipients.join(", ") || null,
		subject: mail.subject ?? null,
		sentAt,
		bodyText: mail.text ?? stripHtml(mail.html),
		hasAttachments: (mail.attachments?.length ?? 0) > 0,
		isBulk,
		names,
		...(options.sessionUpload ? { recipients } : {}),
	};
}

/** Keep only the supplemental values that actually filled a field. Used by both import and reindex. */
export function mergeUploadMetadata(parsed: ParsedMessage, metadata: StoredMetadata, identities: Set<string>) {
	const used: StoredMetadata = {};
	const derived = { ...parsed };
	if (!derived.from?.trim() && metadata.from) derived.from = used.from = metadata.from;
	if (metadata.fromName && !derived.fromName?.trim() && metadata.fromName.address === derived.from) {
		used.fromName = metadata.fromName;
		derived.fromName = metadata.fromName.name;
		derived.names = { ...parsed.names, [metadata.fromName.address]: derived.fromName };
	}
	if (!derived.to?.trim() && metadata.to) {
		used.to = metadata.to;
		derived.recipients = metadata.to;
		derived.to = metadata.to.join(", ");
	}
	if (!derived.subject?.trim() && metadata.subject) derived.subject = used.subject = metadata.subject;
	if (!derived.sentAt && metadata.sentAt) derived.sentAt = used.sentAt = metadata.sentAt;
	derived.direction = directionFor(
		derived.from ?? null,
		derived.recipients ?? derived.to?.split(", ") ?? [],
		identities,
	);
	if (used.from && isNoReplyAddress(used.from)) derived.isBulk = true;
	return { derived, used: Object.keys(used).length ? used : undefined };
}

function stripAngles(value?: string | null): string | null {
	if (!value) return null;
	return value.replace(/^<|>$/g, "") || null;
}

/**
 * Thread key: the root of the References chain when there is one, otherwise
 * the message's own id. Cheap, and right for anything that threads properly.
 */
function threadKey(mail: Email): string | null {
	const references: string | undefined = mail.headers.find((h) => h.key.toLowerCase() === "references")?.value;
	const first = references?.match(/<([^>]+)>/)?.[1];
	if (first) return first;
	const inReplyTo = mail.headers.find((h) => h.key.toLowerCase() === "in-reply-to")?.value;
	return stripAngles(inReplyTo?.match(/<([^>]+)>/)?.[1]) ?? stripAngles(mail.messageId);
}

function stripHtml(html?: string | null): string | null {
	if (!html) return null;
	return (
		html
			.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
			.replace(/<[^>]+>/g, " ")
			.replace(/&nbsp;/g, " ")
			.replace(/\s+/g, " ")
			.trim() || null
	);
}

/**
 * Split an mbox into messages without reading it whole.
 *
 * The separator is a line beginning "From " at the start of a message. mboxrd
 * escapes any such line in the body as ">From ", which is undone here.
 */
export async function* iterateMbox(path: string, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
	let buffer = "";
	let current: string | null = null;

	const flush = (): Uint8Array | null => {
		if (current === null) return null;
		const body = current.replace(/^>(>*From )/gm, "$1");
		current = null;
		return body.trim() ? Buffer.from(body, "latin1") : null;
	};

	for await (const chunk of createReadStream(path, { encoding: "latin1", signal })) {
		buffer += chunk;
		const lines = buffer.split("\n");
		buffer = lines.pop() ?? "";

		for (const line of lines) {
			if (/^From \S+ /.test(line) || (current === null && /^From /.test(line))) {
				const done = flush();
				if (done) yield done;
				current = "";
				continue;
			}
			if (current !== null) current += `${line}\n`;
		}
	}

	if (buffer && current !== null) current += buffer;
	const last = flush();
	if (last) yield last;
}

export interface ImportResult {
	file: string;
	seen: number;
	imported: number;
	duplicates: number;
	failed: number;
}

/**
 * Is this an mbox? Decided by content, not by name.
 *
 * Apple Mail exports a directory called `Career.mbox` containing a file called
 * `mbox` with no extension at all, so the extension is not something that can
 * be relied on. An mbox always opens with a `From ` separator line.
 */
export async function looksLikeMbox(path: string): Promise<boolean> {
	if (/\.eml$/i.test(path)) return false;
	if (/\.mbox$/i.test(path)) return true;
	const file = await open(path, "r");
	try {
		const buf = Buffer.alloc(512);
		const { bytesRead } = await file.read(buf, 0, buf.length, 0);
		return /^From \S+ /.test(buf.toString("ascii", 0, bytesRead));
	} finally {
		await file.close();
	}
}

/**
 * Import one .eml or .mbox. Safe to re-run: dedup is on content hash and
 * Message-ID, so overlapping exports cost time and nothing else.
 */
export async function importFile(
	store: CrmStore,
	path: string,
	signal?: AbortSignal,
	sourceName = path,
): Promise<ImportResult> {
	const identities = new Set(store.identities());

	const isMbox = await looksLikeMbox(path);
	const source = isMbox
		? iterateMbox(path, signal)
		: (async function* () {
				yield await readFile(path, { signal });
			})();

	return importMessages(store, source, sourceName, identities, signal);
}

/** Import one original upload, without sniffing it as mbox or writing a staged file. */
export function importUploadBytes(
	store: CrmStore,
	raw: Uint8Array,
	sourceName: string,
	identities: Set<string>,
	metadata?: UploadMetadata,
	signal?: AbortSignal,
): Promise<ImportResult> {
	const supplement = metadata && storedSupplement(metadata);
	return importMessages(store, [raw], sourceName, identities, signal, supplement ? { metadata: supplement } : {});
}

async function importMessages(
	store: CrmStore,
	source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
	sourceName: string,
	identities: Set<string>,
	signal?: AbortSignal,
	upload?: SessionUploadSource,
): Promise<ImportResult> {
	const result: ImportResult = { file: sourceName, seen: 0, imported: 0, duplicates: 0, failed: 0 };
	for await (const raw of source) {
		signal?.throwIfAborted();
		result.seen++;
		let parsed: ParsedMessage;
		try {
			parsed = await parseMessage(raw, { identities, sessionUpload: upload !== undefined });
		} catch {
			// A malformed message is still worth keeping. Reindex can try again.
			parsed = {};
		}
		const { derived, used } = upload?.metadata
			? mergeUploadMetadata(parsed, upload.metadata, identities)
			: { derived: parsed, used: undefined };
		signal?.throwIfAborted();
		try {
			const inserted = store.db.transaction(() => {
				const source = upload && (used ? { metadata: used } : {});
				const { inserted } = store.putRaw(raw, derived, sourceName, source);
				if (inserted) recordAddresses(store, derived);
				return inserted;
			})();
			if (inserted) result.imported++;
			else result.duplicates++;
		} catch {
			result.failed++;
		}
	}

	return result;
}

/** Every address seen becomes a contact, unreviewed, pending triage. */
function recordAddresses(store: CrmStore, derived: ParsedMessage): void {
	const mine = new Set(store.identities());
	const seen = [derived.from, ...(derived.recipients ?? derived.to?.split(", ") ?? [])].filter(Boolean) as string[];
	for (const address of seen) {
		const email = address.toLowerCase();
		if (mine.has(email)) continue;
		const known = store.contactByAddress(email);
		const better = derived.names?.[email];
		if (known !== null) {
			// A real display name beats one invented from the address, and later
			// mail routinely carries one the first message did not. Only the name
			// this address produced is replaced: a merged person keeps theirs.
			const row = store.db.query<{ name: string }, [number]>("SELECT name FROM contacts WHERE id = ?").get(known);
			if (better && row && row.name === nameFromAddress(email)) {
				store.db.prepare("UPDATE contacts SET name = ? WHERE id = ?").run(better, known);
			}
			continue;
		}
		store.upsertContact(better ?? nameFromAddress(email), { email, source: "mail import" });
	}
}

/** "alex.example@example.com" → "Alex Example", pending anything better. */
export function nameFromAddress(email: string): string {
	const local = email.split("@")[0] ?? email;
	const words = local.split(/[._-]+/).filter(Boolean);
	if (!words.length) return email;
	return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}
