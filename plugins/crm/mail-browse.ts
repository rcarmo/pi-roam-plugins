import { createHash } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import type { JsonValue, Static } from "@earendil-works/pi-roam/v1";
import PostalMime from "postal-mime";
import { attachmentInfo, readAttachments } from "./attachments.ts";
import type { CrmStore } from "./crm-store.ts";
import { MAX_ATTACHMENT_BYTES, MAX_MIME_PART_COUNT, MAX_RAW_MESSAGE_BYTES } from "./limits.ts";
import {
	BODY_CHARS,
	type ContactMail,
	type ContactMailInput,
	MAIL_PAGE,
	MAIL_SCAN,
	type MailBody,
	type MailBodyInput,
	type MailFile,
	type MailFileInput,
	type MailFilesInput,
	type MailFilesPage,
	type MailHeader,
	type MailRef,
	type MailSearchInput,
	type MailSearchPage,
	type MailThreadInput,
	type MailThreadPage,
	RICH_INPUT_CHARS,
	SEARCH_TEXT_CHARS,
	SNIPPET_CHARS,
} from "./mail-browse-contract.ts";
import { previewFile, sanitizeRich } from "./mail-sanitize.ts";

type Header = Static<typeof MailHeader>;
type Ref = Static<typeof MailRef>;
type Search = Static<typeof MailSearchInput>;
type Thread = Static<typeof MailThreadInput>;
type Position = { readonly id: number; readonly date: string | null };
type Cursor = Position & { readonly scope: string };

type Row = Position & {
	readonly raw_sha256: string;
	readonly thread_id: string | null;
	readonly direction: string | null;
	readonly subject: string | null;
	readonly addr_from: string | null;
	readonly from_name: string | null;
	readonly addr_to: string | null;
	readonly has_attachments: number;
	readonly is_bulk: number;
	readonly search_text: string | null;
};

const HEADER = `id, sent_at AS date, raw_sha256, thread_id, direction, has_attachments, is_bulk,
	substr(subject, 1, 512) AS subject, substr(addr_from, 1, 512) AS addr_from,
	substr(from_name, 1, 512) AS from_name, substr(addr_to, 1, 1024) AS addr_to`;

function digest(...parts: readonly (string | number | boolean)[]) {
	return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function asciiFold(value: string) {
	return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function toCursor(row: Position, scope: string): Cursor {
	return { id: row.id, date: row.date, scope };
}

function snippet(value: string, match: number) {
	// Match offsets use UTF-16; adjust the start if it falls in a surrogate pair.
	let start = Math.max(0, match - 60);
	const c = value.charCodeAt(start);
	if (c >= 0xdc00 && c <= 0xdfff) start--;
	const text = Array.from(value.slice(start, start + SNIPPET_CHARS * 2));
	const prefix = start > 0 ? "…" : "";
	const available = SNIPPET_CHARS - prefix.length;
	return text.length > available ? `${prefix}${text.slice(0, available - 1).join("")}…` : `${prefix}${text.join("")}`;
}

/** A short-lived service for the exact archive hold. References are namespaced, not authority. */
export class MailBrowse {
	private readonly crm: CrmStore;
	private readonly scope: string;
	constructor(crm: CrmStore, scope: string) {
		this.crm = crm;
		this.scope = scope;
	}

	private header(row: Row): Header {
		return {
			ref: { id: row.id, revision: digest(this.scope, row.id, row.raw_sha256) },
			date: row.date,
			direction: row.direction === "in" || row.direction === "out" ? row.direction : "unknown",
			subject: row.subject ?? "",
			from: row.addr_from ?? "",
			fromName: row.from_name ?? "",
			to: row.addr_to ?? "",
			hasAttachments: row.has_attachments !== 0,
		};
	}

	private require(ref: Ref) {
		const found = this.crm.db.query<Row, [number]>(`SELECT ${HEADER} FROM messages WHERE id = ?`).get(ref.id);
		if (!found || this.header(found).ref.revision !== ref.revision)
			throw new Error("CRM message changed or was not found");
		return found;
	}

	/** One indexed date range at a time; NULLs are a separate indexed phase, not a sentinel.
	 * Search counts scans before filtering and a thread reads only its own ordered window.
	 */
	private window(
		order: "ASC" | "DESC",
		count: number,
		cursor: Position | undefined,
		thread: string | undefined,
		body: number,
	) {
		const index = thread === undefined ? "messages_sent" : "messages_thread_date";
		const cmp = order === "ASC" ? ">" : "<";
		const read = (range: string, values: SQLInputValue[], sameDate: boolean, limit: number) => {
			const projection = body ? `substr(body_text, 1, ${body})` : "NULL";
			const clause = thread === undefined ? range : `thread_id = ? AND ${range}`;
			return this.crm.db
				.query<Row, SQLInputValue[]>(
					`SELECT ${HEADER}, ${projection} AS search_text FROM messages INDEXED BY ${index}
				 WHERE ${clause} ORDER BY ${sameDate ? "" : `sent_at ${order}, `}id ${order} LIMIT ?`,
				)
				.all(...(thread === undefined ? [] : [thread]), ...values, limit);
		};
		const rows: Row[] = [];
		const undated = () => {
			if (rows.length === count) return;
			const after = cursor?.date === null ? cursor.id : undefined;
			rows.push(
				...read(
					after === undefined ? "sent_at IS NULL" : `sent_at IS NULL AND id ${cmp} ?`,
					after === undefined ? [] : [after],
					true,
					count - rows.length,
				),
			);
		};
		const dated = () => {
			if (rows.length === count) return;
			if (cursor?.date != null) {
				// Seek within a timestamp tie before seeking past that timestamp, without rescanning the tie.
				rows.push(...read(`sent_at = ? AND id ${cmp} ?`, [cursor.date, cursor.id], true, count - rows.length));
				if (rows.length < count)
					rows.push(
						...read(`sent_at IS NOT NULL AND sent_at ${cmp} ?`, [cursor.date], false, count - rows.length),
					);
			} else rows.push(...read("sent_at IS NOT NULL", [], false, count - rows.length));
		};
		if (order === "ASC") {
			if (cursor?.date == null) undated();
			dated();
		} else {
			if (cursor?.date !== null) dated();
			undated();
		}
		return rows;
	}

	search({ query, field, includeBulk, cursor, limit = MAIL_PAGE }: Search): Static<typeof MailSearchPage> {
		const needle = asciiFold(query.trim());
		const scope = digest(this.scope, "search", needle, field, includeBulk);
		if (cursor && cursor.scope !== scope) throw new Error("CRM search changed; start a new search");
		const needsBody = !!needle && (field === "all" || field === "body");
		const rows = this.crm.db.snapshot(() =>
			this.window("DESC", MAIL_SCAN + 1, cursor, undefined, needsBody ? SEARCH_TEXT_CHARS : 0),
		);
		const items: Static<typeof MailSearchPage>["items"] = [];
		let scanned = 0;
		for (const row of rows.slice(0, MAIL_SCAN)) {
			scanned++;
			if (!includeBulk && row.is_bulk) continue;
			const values = [
				...(field === "all" || field === "subject" ? [row.subject ?? ""] : []),
				...(field === "all" || field === "participants"
					? [row.addr_from ?? "", row.from_name ?? "", row.addr_to ?? ""]
					: []),
				...(needsBody ? [row.search_text ?? ""] : []),
			];
			const hit = needle ? values.find((value) => asciiFold(value).includes(needle)) : undefined;
			if (needle && hit === undefined) continue;
			items.push({
				header: this.header(row),
				snippet: hit === undefined ? "" : snippet(hit, asciiFold(hit).indexOf(needle)),
			});
			if (items.length >= limit) break;
		}
		return { items, ...(rows.length > scanned ? { next: toCursor(rows[scanned - 1]!, scope) } : {}) };
	}

	contact({ contactId }: Static<typeof ContactMailInput>): Static<typeof ContactMail> {
		// Use one snapshot for the existing brief and the revision-bound recent-message headers.
		return this.crm.db.snapshot(() => {
			const brief = this.crm.brief(contactId);
			if (!brief) throw new Error("No contact matches the record number");
			const { messages, ...data } = brief;
			const ids = messages.slice(0, 20).map(({ id }) => id);
			const headers = ids.length
				? this.crm.db
						.query<Row, number[]>(
							`SELECT ${HEADER} FROM messages WHERE id IN (${ids.map(() => "?").join(", ")}) ORDER BY sent_at DESC, id DESC`,
						)
						.all(...ids)
				: [];
			return {
				data: JSON.parse(JSON.stringify(data)) as JsonValue,
				messages: headers.map((row) => this.header(row)),
			};
		});
	}

	thread({ seed, cursor, limit = MAIL_PAGE }: Thread): Static<typeof MailThreadPage> {
		return this.crm.db.snapshot(() => {
			const source = this.require(seed);
			const header = this.header(source);
			const scope = digest(this.scope, "thread", seed.revision, source.thread_id ?? "");
			if (cursor && cursor.scope !== scope) throw new Error("CRM thread changed; reopen the message");
			if (!source.thread_id) return { seed: header, items: cursor ? [] : [header] };
			const rows = this.window("ASC", limit + 1, cursor, source.thread_id, 0);
			return {
				seed: header,
				items: rows.slice(0, limit).map((row) => this.header(row)),
				...(rows.length > limit ? { next: toCursor(rows[limit - 1]!, scope) } : {}),
			};
		});
	}

	async body({ ref, format }: Static<typeof MailBodyInput>): Promise<Static<typeof MailBody>> {
		if (format === "plain")
			return this.crm.db.snapshot(() => {
				this.require(ref);
				const body =
					this.crm.db
						.query<{ text: string | null }, [number]>(
							`SELECT substr(body_text, 1, ${BODY_CHARS + 1}) AS text FROM messages WHERE id = ?`,
						)
						.get(ref.id)?.text ?? "";
				const chars = Array.from(body);
				return { kind: "plain", text: chars.slice(0, BODY_CHARS).join(""), truncated: chars.length > BODY_CHARS };
			});
		const raw = this.readRaw(ref);
		if (!raw) return { kind: "unavailable" };
		const parsed = await new PostalMime({ maxPartCount: MAX_MIME_PART_COUNT }).parse(raw);
		this.require(ref);
		if (!parsed.html || parsed.html.length > RICH_INPUT_CHARS) return { kind: "unavailable" };
		return sanitizeRich(parsed.html);
	}

	private readRaw(ref: Ref) {
		return this.crm.db.snapshot(() => {
			this.require(ref);
			const row = this.crm.db
				.query<{ raw_gz: Uint8Array; raw_bytes: number }, [number, number, number]>(
					"SELECT raw_gz, raw_bytes FROM messages WHERE id = ? AND raw_bytes BETWEEN 0 AND ? AND length(raw_gz) <= ?",
				)
				.get(ref.id, MAX_RAW_MESSAGE_BYTES, MAX_RAW_MESSAGE_BYTES + 65_536);
			if (!row) return null;
			const raw = gunzipSync(row.raw_gz, { maxOutputLength: MAX_RAW_MESSAGE_BYTES });
			if (raw.byteLength !== row.raw_bytes) throw new Error("CRM message size did not match the archive");
			return raw;
		});
	}

	private async filesOf(ref: Ref) {
		const raw = this.readRaw(ref);
		if (!raw) throw new Error("CRM message exceeds the attachment parsing limit");
		const attachments = await readAttachments(raw);
		this.require(ref);
		return attachments;
	}

	async files({
		ref,
		after,
		limit = MAIL_PAGE,
	}: Static<typeof MailFilesInput>): Promise<Static<typeof MailFilesPage>> {
		const all = await this.filesOf(ref);
		const start = (after ?? -1) + 1;
		const items = all.slice(start, start + limit).map(attachmentInfo);
		return { items, total: all.length, ...(all.length > start + limit ? { next: start + limit - 1 } : {}) };
	}

	async file({ ref, index, sha256, purpose }: Static<typeof MailFileInput>): Promise<Static<typeof MailFile>> {
		const item = (await this.filesOf(ref))[index];
		if (!item || item.sha256 !== sha256) throw new Error("CRM attachment changed or was not found");
		if (purpose === "preview") return previewFile(item.mimeType, item.data);
		return item.bytes > MAX_ATTACHMENT_BYTES
			? { kind: "unavailable", reason: "size" }
			: { kind: "download", name: item.name, data: item.data };
	}
}
