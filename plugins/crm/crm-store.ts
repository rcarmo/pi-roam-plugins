/**
 * CRM store — schema, queries and the raw message archive.
 *
 * One SQLite file holds the dataset, including each raw message. The original
 * bytes let `reindex()` rebuild derived message columns without reopening the
 * import files. A parser failure preserves the previous derived values for that
 * message.
 *
 * Attachments remain inside the raw message. The derived row records only
 * whether attachments are present.
 *
 * Three domains share this store: job hunting, hardware review correspondence,
 * and consulting. They share people, organisations and mail; they differ only
 * in the pipeline object, which is why there is one `pipelines` table with a
 * `kind` rather than three tables that would need joining anyway. The same
 * person turns up in more than one — a vendor contact becomes a hiring manager
 * — and that history is the point.
 *
 * No network, no credentials, nothing to mock. Import adapters live elsewhere
 * and hand this module bytes.
 */

import { createHash } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";
import { CrmDatabase } from "./sqlite.ts";
import { MAX_STORED_UPLOAD_METADATA_BYTES, readStoredSupplement, type StoredMetadata } from "./upload-metadata.ts";

export type OrgKind = "company" | "search_firm" | "vendor" | "client" | "publication";
export type PipelineKind = "job" | "review" | "engagement";
export type Direction = "in" | "out";
export type ContactStatus = "unreviewed" | "active" | "cold" | "blocked";

export interface ContactRow {
	id: number;
	name: string;
	email: string | null;
	org_id: number | null;
	role: string | null;
	tier: string | null;
	source: string | null;
	notes: string | null;
	kind: "person" | "service";
	status: ContactStatus;
	snooze_until: string | null;
	created_at: string;
}
export interface OrgRow {
	id: number;
	name: string;
	kind: OrgKind;
	tier: string | null;
	domain: string | null;
	notes: string | null;
	snooze_until: string | null;
	created_at: string;
}
export interface PipelineRow {
	id: number;
	kind: PipelineKind;
	org_id: number | null;
	title: string;
	stage: string;
	opened_at: string;
	closed_at: string | null;
	ref: string | null;
	meta: string;
	notes: string | null;
}
export interface MessageHeader {
	id: number;
	subject: string | null;
	sent_at: string | null;
	direction: Direction | null;
	addr_from: string | null;
	from_name: string | null;
	addr_to: string | null;
}
interface SearchRow extends MessageHeader {
	message_id: string | null;
	thread_id: string | null;
	is_bulk: number;
	has_attachments: number;
	body_text: string | null;
}
interface ThreadRow extends SearchRow {
	raw_sha256: string;
	raw_bytes: number;
	source_file: string | null;
	imported_at: string;
}
const THREAD_COLUMNS =
	"id, message_id, thread_id, sent_at, direction, addr_from, from_name, addr_to, subject, is_bulk, has_attachments, body_text, raw_sha256, raw_bytes, source_file, imported_at";
interface Counts {
	inbound: number;
	outbound: number;
}
interface LastMail {
	last_in: string | null;
	last_out: string | null;
}
interface RosterContact
	extends Pick<ContactRow, "id" | "name" | "email" | "status" | "role" | "tier" | "snooze_until" | "notes">,
		Counts,
		LastMail {
	org_name: string | null;
	org_kind: OrgKind | null;
	org_snooze_until: string | null;
	open_pipelines: number;
}
interface RosterOrg extends Pick<OrgRow, "id" | "name" | "kind" | "tier" | "snooze_until">, Counts, LastMail {
	contacts: number;
}
interface RosterOptions {
	orgKind?: OrgKind;
	org?: string;
	status?: ContactStatus;
	tier?: string;
	query?: string;
	groupBy?: "contact" | "org";
	includeServices?: boolean;
	limit?: number;
}
interface QuietDays {
	last_touch: string | null;
	days_quiet: number | null;
	waiting_on: "them" | "us" | null;
}
interface TriageEvidence extends Pick<ContactRow, "id" | "name" | "email" | "status" | "kind"> {
	received: number;
	sent: number;
	bulk: number;
	first_seen: string | null;
	last_seen: string | null;
}

/**
 * Stage vocabularies. Shared column, per-kind meaning: a review that has
 * reached "received" is hardware sitting in the house that has to go back,
 * which has no equivalent in a job application.
 *
 * Review work has two terminal outcomes: the unit was returned, or the request
 * was explicitly declined before that ever happened.
 */
export const STAGES: Record<PipelineKind, readonly string[]> = {
	job: ["identified", "applied", "screening", "interview", "offer", "closed"],
	review: ["identified", "pitched", "accepted", "received", "published", "returned", "declined"],
	engagement: ["lead", "scoped", "proposed", "active", "invoiced", "closed"],
} as const;

export const TERMINAL_STAGES: Record<PipelineKind, readonly string[]> = {
	job: ["closed"],
	review: ["returned", "declined"],
	engagement: ["closed"],
} as const;

export function isTerminalStage(kind: PipelineKind, stage: string): boolean {
	return TERMINAL_STAGES[kind].includes(stage);
}

const SCHEMA = `
-- Your own addresses. Without these, "in" and "out" cannot be derived, and
-- direction is the strongest signal there is for telling a real correspondent
-- from someone who mailed you once.
CREATE TABLE IF NOT EXISTS identities (
  address TEXT PRIMARY KEY,
  label   TEXT
);

CREATE TABLE IF NOT EXISTS orgs (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL,
  tier       TEXT,
  domain     TEXT,
  notes      TEXT,
  -- A date before which nobody here should be chased. A company in a hiring
  -- freeze is not a cold company: the reason is external and it expires.
  snooze_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS orgs_name ON orgs(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS contacts (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  -- The address to write to. Every address they have ever used is in
  -- contact_addresses; this one is the display and reply address.
  email      TEXT,
  org_id     INTEGER REFERENCES orgs(id) ON DELETE SET NULL,
  role       TEXT,
  tier       TEXT,
  source     TEXT,
  notes      TEXT,
  -- person | service. A service is an address that has carried more than one
  -- display name — hit-reply@careers.example signs itself with whoever wrote —
  -- so it identifies a system, not a human, and must never be merged into one.
  kind       TEXT NOT NULL DEFAULT 'person',
  -- unreviewed | active | cold | blocked. Nothing is ever deleted: a recruiter
  -- who cold-mailed you in 2026 may be worth knowing in 2029, and the evidence
  -- for that judgement is the mail we already hold.
  status     TEXT NOT NULL DEFAULT 'unreviewed',
  -- As on orgs, and for the same reason: a good contact at a frozen company
  -- stays a good contact. Overrides the organisation's date when set.
  snooze_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS contacts_email ON contacts(email COLLATE NOCASE)
  WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS contacts_org ON contacts(org_id);
CREATE INDEX IF NOT EXISTS contacts_status ON contacts(status);

-- One person, many addresses. A recruiter reaches you from their corporate
-- address, from a relay token and from an applicant-tracking system,
-- and all three are the same conversation. Without this the archive silently
-- splits people in three and nothing that matters can be counted.
CREATE TABLE IF NOT EXISTS contact_addresses (
  address    TEXT PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  added_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS contact_addresses_contact ON contact_addresses(contact_id);

-- Raw archive. raw_gz is the source of record; the message metadata after it
-- is derived and can be rebuilt by reindex().
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY,
  message_id  TEXT,
  raw_sha256  TEXT NOT NULL,
  raw_gz      BLOB NOT NULL,
  raw_bytes   INTEGER NOT NULL,
  source_file TEXT,
  upload_metadata TEXT,
  session_upload INTEGER NOT NULL DEFAULT 0 CHECK (session_upload IN (0, 1)),
  imported_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- derived
  thread_id   TEXT,
  direction   TEXT,
  addr_from   TEXT,
  -- The display name off the From header. Worth a column of its own because
  -- for relay InMail and every ATS relay the address is an opaque token and
  -- the name is the only thing identifying the human who sent it.
  from_name   TEXT,
  addr_to     TEXT,
  subject     TEXT,
  sent_at     TEXT,
  body_text   TEXT,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  -- List-Unsubscribe, Precedence: bulk, Auto-Submitted, or a no-reply sender.
  -- Machine-sent, in other words, which no amount of enthusiasm makes personal.
  is_bulk     INTEGER NOT NULL DEFAULT 0
);
-- Two dedup keys. Forwarded and re-exported mail loses or rewrites Message-ID
-- more often than one would like, so the content hash has to stand alone.
CREATE UNIQUE INDEX IF NOT EXISTS messages_sha ON messages(raw_sha256);
CREATE UNIQUE INDEX IF NOT EXISTS messages_mid ON messages(message_id)
  WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id);
CREATE INDEX IF NOT EXISTS messages_sent ON messages(sent_at);
CREATE INDEX IF NOT EXISTS messages_from ON messages(addr_from COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS pipelines (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL,
  org_id     INTEGER REFERENCES orgs(id) ON DELETE SET NULL,
  title      TEXT NOT NULL,
  stage      TEXT NOT NULL,
  opened_at  TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at  TEXT,
  ref        TEXT,
  meta       TEXT NOT NULL DEFAULT '{}',
  notes      TEXT
);
CREATE INDEX IF NOT EXISTS pipelines_kind ON pipelines(kind, stage);
CREATE INDEX IF NOT EXISTS pipelines_org ON pipelines(org_id);

CREATE TABLE IF NOT EXISTS pipeline_contacts (
  pipeline_id INTEGER NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  contact_id  INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  role        TEXT,
  PRIMARY KEY (pipeline_id, contact_id)
);

-- Workspace record references must not retarget when SQLite reuses a rowid.
CREATE TABLE IF NOT EXISTS crm_record_keys (
  kind TEXT NOT NULL,
  row_id INTEGER NOT NULL,
  token TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  PRIMARY KEY (kind, row_id)
);
CREATE TRIGGER IF NOT EXISTS crm_contact_key_new AFTER INSERT ON contacts BEGIN
  INSERT INTO crm_record_keys (kind, row_id) VALUES ('contact', new.id);
END;
CREATE TRIGGER IF NOT EXISTS crm_contact_key_gone AFTER DELETE ON contacts BEGIN
  DELETE FROM crm_record_keys WHERE kind = 'contact' AND row_id = old.id;
END;
CREATE TRIGGER IF NOT EXISTS crm_org_key_new AFTER INSERT ON orgs BEGIN
  INSERT INTO crm_record_keys (kind, row_id) VALUES ('org', new.id);
END;
CREATE TRIGGER IF NOT EXISTS crm_org_key_gone AFTER DELETE ON orgs BEGIN
  DELETE FROM crm_record_keys WHERE kind = 'org' AND row_id = old.id;
END;
INSERT OR IGNORE INTO crm_record_keys (kind, row_id) SELECT 'contact', id FROM contacts;
INSERT OR IGNORE INTO crm_record_keys (kind, row_id) SELECT 'org', id FROM orgs;

`;

export interface DerivedMessage {
	messageId?: string | null;
	threadId?: string | null;
	direction?: Direction | null;
	from?: string | null;
	fromName?: string | null;
	to?: string | null;
	subject?: string | null;
	sentAt?: string | null;
	bodyText?: string | null;
	hasAttachments?: boolean;
	isBulk?: boolean;
}

export interface StoredMessage extends DerivedMessage {
	id: number;
	rawSha256: string;
	rawBytes: number;
	sourceFile?: string | null;
}

export function sha256(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Reciprocity first, then bulk markers, then silence.
 *
 * Nothing here deletes anything. "cold" means it stays in the archive and out
 * of the way, which is the only defensible thing to do with a judgement made
 * from three numbers.
 */
export function proposeStatus(sent: number, received: number, bulk: number): ContactStatus {
	if (sent > 0) return "active";
	if (received > 0 && bulk >= received) return "cold";
	if (received >= 3) return "unreviewed";
	return "cold";
}

export interface SessionUploadSource {
	metadata?: StoredMetadata;
}

const SCHEMA_VERSION = 4;

export class CrmStore {
	readonly db: CrmDatabase;

	readonly previewScope: string;

	constructor(path: string) {
		this.previewScope = path;
		this.db = new CrmDatabase(path);
		try {
			this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
			if (this.schemaVersion() < SCHEMA_VERSION)
				this.db.transaction(() => {
					// A second connection may have completed the upgrade while this connection waited for the write lock.
					const version = this.schemaVersion();
					if (version === SCHEMA_VERSION) return;
					if (version === 0) {
						this.db.exec(SCHEMA);
						this.migrateLegacy();
					}
					if (!this.columns("messages").has("upload_metadata")) {
						this.db.exec("ALTER TABLE messages ADD COLUMN upload_metadata TEXT");
					}
					if (!this.columns("messages").has("session_upload")) {
						this.db.exec(
							"ALTER TABLE messages ADD COLUMN session_upload INTEGER NOT NULL DEFAULT 0 CHECK (session_upload IN (0, 1))",
						);
					}
					// Preview schema V2 only identifies uploads that used supplements. Do not infer the origin of other rows.
					if (version === 2)
						this.db.exec("UPDATE messages SET session_upload = 1 WHERE upload_metadata IS NOT NULL");
					this.db.exec("CREATE INDEX IF NOT EXISTS messages_thread_date ON messages(thread_id, sent_at)");
					this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
				})();
		} catch (error) {
			this.db.close();
			throw error;
		}
	}

	private schemaVersion(): number {
		const version = this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
		if (version > SCHEMA_VERSION) throw new Error("This CRM archive was written by a newer version of the plugin");
		return version;
	}

	private columns(table: string): Set<string> {
		return new Set(
			this.db
				.query<{ name: string }, []>(`PRAGMA table_info(${table})`)
				.all()
				.map((column) => column.name),
		);
	}

	/** Repair databases that predate the first versioned schema. */
	private migrateLegacy(): void {
		if (!this.columns("messages").has("from_name")) this.db.exec("ALTER TABLE messages ADD COLUMN from_name TEXT");
		if (!this.columns("contacts").has("kind"))
			this.db.exec("ALTER TABLE contacts ADD COLUMN kind TEXT NOT NULL DEFAULT 'person'");
		// A company in a hiring freeze is not a cold company, and the people in it
		// are not cold people. Both need a date before which nobody should be
		// chased, kept apart from the judgement of whether they are worth chasing.
		if (!this.columns("orgs").has("snooze_until")) this.db.exec("ALTER TABLE orgs ADD COLUMN snooze_until TEXT");
		if (!this.columns("contacts").has("snooze_until"))
			this.db.exec("ALTER TABLE contacts ADD COLUMN snooze_until TEXT");
		// Every contact that predates contact_addresses owns its own address.
		this.db.exec(
			`INSERT OR IGNORE INTO contact_addresses (address, contact_id)
       SELECT lower(email), id FROM contacts WHERE email IS NOT NULL`,
		);
		// Older review imports closed explicit refusals by setting closed_at while
		// leaving the stage at "pitched". Convert those historical records to the
		// real terminal stage so reporting and Kanban views can distinguish a live
		// request from a dead one.
		this.db.exec(
			`UPDATE pipelines
          SET stage = 'declined'
        WHERE kind = 'review'
          AND stage = 'pitched'
          AND closed_at IS NOT NULL
          AND (
            json_extract(meta, '$.declinedAt') IS NOT NULL
            OR lower(COALESCE(json_extract(meta, '$.outcome'), '')) IN ('declined', 'not currently available')
          )`,
		);
		// A database can predate explicit terminal-stage handling, or be edited by
		// hand. Keep any known terminal stage closed when the row says it is in one.
		this.db.exec(
			`UPDATE pipelines
          SET closed_at = COALESCE(closed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        WHERE (kind = 'job' AND stage = 'closed')
           OR (kind = 'engagement' AND stage = 'closed')
           OR (kind = 'review' AND stage IN ('returned', 'declined'))`,
		);
	}

	close(): void {
		this.db.close();
	}

	// --- messages ----------------------------------------------------------

	/**
	 * Store one raw message. Returns the row id, and whether it was new.
	 *
	 * Idempotent on both content hash and Message-ID, so re-importing the same
	 * mbox — or an mbox that overlaps one already imported — is a no-op rather
	 * than a duplicate.
	 */
	putRaw(
		raw: Uint8Array,
		derived: DerivedMessage = {},
		sourceFile?: string,
		upload?: SessionUploadSource,
	): { id: number; inserted: boolean } {
		const hash = sha256(raw);

		const bySha = this.db.query<{ id: number }, [string]>("SELECT id FROM messages WHERE raw_sha256 = ?").get(hash);
		if (bySha) return { id: bySha.id, inserted: false };

		if (derived.messageId) {
			const byMid = this.db
				.query<{ id: number }, [string]>("SELECT id FROM messages WHERE message_id = ?")
				.get(derived.messageId);
			if (byMid) return { id: byMid.id, inserted: false };
		}

		const supplement = upload?.metadata === undefined ? null : JSON.stringify(upload.metadata);
		if (supplement !== null && Buffer.byteLength(supplement) > MAX_STORED_UPLOAD_METADATA_BYTES) {
			throw new Error("CRM upload metadata exceeds its storage limit");
		}

		const row = this.db
			.query<{ id: number }, SQLInputValue[]>(
				`INSERT INTO messages
           (message_id, raw_sha256, raw_gz, raw_bytes, source_file, upload_metadata, session_upload,
            thread_id, direction, addr_from, from_name, addr_to, subject, sent_at,
            body_text, has_attachments, is_bulk)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING id`,
			)
			.get(
				derived.messageId ?? null,
				hash,
				gzipSync(raw),
				raw.byteLength,
				sourceFile ?? null,
				supplement,
				upload === undefined ? 0 : 1,
				derived.threadId ?? null,
				derived.direction ?? null,
				derived.from ?? null,
				derived.fromName ?? null,
				derived.to ?? null,
				derived.subject ?? null,
				derived.sentAt ?? null,
				derived.bodyText ?? null,
				derived.hasAttachments ? 1 : 0,
				derived.isBulk ? 1 : 0,
			);

		return { id: row!.id, inserted: true };
	}

	/** The decoded size recorded at import, without decompressing the BLOB. */
	rawSize(id: number): number | null {
		const row = this.db.query<{ raw_bytes: number }, [number]>("SELECT raw_bytes FROM messages WHERE id = ?").get(id);
		return row?.raw_bytes ?? null;
	}

	/** The original bytes, exactly as imported. */
	getRaw(id: number): Uint8Array | null {
		const row = this.db.query<{ raw_gz: Uint8Array }, [number]>("SELECT raw_gz FROM messages WHERE id = ?").get(id);
		return row ? new Uint8Array(gunzipSync(row.raw_gz)) : null;
	}

	/**
	 * Rebuild the derived index from the stored bytes and any supplemental evidence.
	 *
	 * The parser is passed in so this module keeps no dependency on how mail is
	 * parsed, and so a schema mistake costs a rebuild rather than an import. It
	 * may be async, because real MIME parsers are.
	 */
	async reindex(
		parse: (raw: Uint8Array, upload?: SessionUploadSource) => DerivedMessage | Promise<DerivedMessage>,
		signal?: AbortSignal,
	): Promise<number> {
		const ids = this.db.query<{ id: number }, []>("SELECT id FROM messages ORDER BY id").all();

		const original = this.db.query<
			{ raw_gz: Uint8Array; metadata: string | null; session_upload: number },
			[number, number]
		>(
			`SELECT raw_gz, session_upload, CASE WHEN length(CAST(upload_metadata AS BLOB)) > ? THEN '' ELSE upload_metadata END AS metadata
			 FROM messages WHERE id = ?`,
		);
		const update = this.db.prepare(
			`UPDATE messages SET
         message_id = ?, thread_id = ?, direction = ?, addr_from = ?,
         from_name = ?, addr_to = ?, subject = ?, sent_at = ?, body_text = ?,
         has_attachments = ?, is_bulk = ?
       WHERE id = ? AND raw_sha256 = ? AND upload_metadata IS ? AND session_upload = ?
         AND NOT EXISTS (SELECT 1 FROM messages AS other WHERE other.message_id = ? AND other.id <> ?)`,
		);

		// Parsing happens outside the transaction: it is the slow part, and
		// holding a write lock across an await on every message in a Takeout
		// export is how you end up with a locked database.
		type ReindexedRow = [
			id: number,
			derived: DerivedMessage,
			hash: string,
			metadata: string | null,
			sessionUpload: number,
		];
		const derived: ReindexedRow[] = [];
		for (const { id } of ids) {
			signal?.throwIfAborted();
			const row = original.get(MAX_STORED_UPLOAD_METADATA_BYTES, id);
			if (!row) continue;
			try {
				const metadata = row.metadata === null ? undefined : readStoredSupplement(row.metadata);
				const raw = new Uint8Array(gunzipSync(row.raw_gz));
				const upload = row.session_upload === 1 ? (metadata ? { metadata } : {}) : undefined;
				derived.push([id, await parse(raw, upload), sha256(raw), row.metadata, row.session_upload]);
			} catch {
				// Preserve the last known-good index for this message. Replacing every
				// derived field with NULL turns a parser regression into silent data
				// loss and reports it as a successful rebuild.
			}
		}

		const run = this.db.transaction((rows: ReindexedRow[]) => {
			let count = 0;
			for (const [id, d, hash, metadata, sessionUpload] of rows) {
				count += update.run(
					d.messageId ?? null,
					d.threadId ?? null,
					d.direction ?? null,
					d.from ?? null,
					d.fromName ?? null,
					d.to ?? null,
					d.subject ?? null,
					d.sentAt ?? null,
					d.bodyText ?? null,
					d.hasAttachments ? 1 : 0,
					d.isBulk ? 1 : 0,
					id,
					hash,
					metadata,
					sessionUpload,
					d.messageId ?? null,
					id,
				).changes;
			}
			return count;
		});

		signal?.throwIfAborted();
		return run(derived);
	}

	// --- identities --------------------------------------------------------

	addIdentity(address: string, label?: string): void {
		this.db
			.prepare(
				`INSERT INTO identities (address, label) VALUES (?, ?)
         ON CONFLICT(address) DO UPDATE SET label = COALESCE(excluded.label, label)`,
			)
			.run(address.toLowerCase(), label ?? null);
	}

	identities(): string[] {
		return this.db
			.query<{ address: string }, []>("SELECT address FROM identities")
			.all()
			.map((r) => r.address);
	}

	// --- orgs and contacts -------------------------------------------------

	upsertOrg(name: string, kind?: OrgKind, fields: { tier?: string; domain?: string; notes?: string } = {}): number {
		const normalizedName = name.trim();
		if (!normalizedName) throw new Error("organisation name must not be empty");
		const existing = this.db
			.query<{ id: number }, [string]>("SELECT id FROM orgs WHERE name = ? COLLATE NOCASE")
			.get(normalizedName);
		if (existing) {
			// Associating a contact with a known organisation must not silently
			// reclassify it. Only an explicitly supplied kind changes the record.
			this.db
				.prepare(
					"UPDATE orgs SET kind = COALESCE(?, kind), tier = COALESCE(?, tier), domain = COALESCE(?, domain), notes = COALESCE(?, notes) WHERE id = ?",
				)
				.run(kind ?? null, fields.tier ?? null, fields.domain ?? null, fields.notes ?? null, existing.id);
			return existing.id;
		}
		return this.db
			.query<{ id: number }, SQLInputValue[]>(
				"INSERT INTO orgs (name, kind, tier, domain, notes) VALUES (?, ?, ?, ?, ?) RETURNING id",
			)
			.get(normalizedName, kind ?? "company", fields.tier ?? null, fields.domain ?? null, fields.notes ?? null)!.id;
	}

	upsertContact(
		name: string,
		fields: {
			email?: string;
			orgId?: number;
			role?: string;
			tier?: string;
			source?: string;
			notes?: string;
			kind?: "person" | "service";
			/**
			 * Only set deliberately. Import leaves this alone so that everything
			 * arrives `unreviewed` and triage is the thing that decides.
			 */
			status?: ContactStatus;
		} = {},
	): number {
		if (fields.email) {
			// contact_addresses first: the address may already belong to someone
			// it was merged into, and that answer outranks contacts.email.
			const owner = this.db
				.query<{ contact_id: number }, [string]>(
					"SELECT contact_id FROM contact_addresses WHERE address = ? COLLATE NOCASE",
				)
				.get(fields.email.toLowerCase());
			const existing =
				owner?.contact_id !== undefined
					? { id: owner.contact_id }
					: this.db
							.query<{ id: number }, [string]>("SELECT id FROM contacts WHERE email = ? COLLATE NOCASE")
							.get(fields.email);
			if (existing) {
				this.db
					.prepare(
						`UPDATE contacts SET name = ?, org_id = COALESCE(?, org_id),
               role = COALESCE(?, role), tier = COALESCE(?, tier),
               status = COALESCE(?, status), kind = COALESCE(?, kind),
               notes = COALESCE(?, notes) WHERE id = ?`,
					)
					.run(
						name,
						fields.orgId ?? null,
						fields.role ?? null,
						fields.tier ?? null,
						fields.status ?? null,
						fields.kind ?? null,
						fields.notes ?? null,
						existing.id,
					);
				this.addAddress(existing.id, fields.email);
				return existing.id;
			}
		}
		const id = this.db
			.query<{ id: number }, SQLInputValue[]>(
				`INSERT INTO contacts (name, email, org_id, role, tier, source, notes, kind, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, 'person'), COALESCE(?, 'unreviewed')) RETURNING id`,
			)
			.get(
				name,
				fields.email ?? null,
				fields.orgId ?? null,
				fields.role ?? null,
				fields.tier ?? null,
				fields.source ?? null,
				fields.notes ?? null,
				fields.kind ?? null,
				fields.status ?? null,
			)!.id;
		if (fields.email) this.addAddress(id, fields.email);
		return id;
	}

	/**
	 * Amend a contact already identified by id.
	 *
	 * `upsertContact` finds people by email, which is right for import and wrong
	 * for editing: someone with no address on file would be inserted a second
	 * time rather than updated. After `brief` the id is already in hand, so use
	 * it. Only supplied fields are written.
	 */
	updateContact(
		id: number,
		fields: {
			name?: string;
			email?: string;
			orgId?: number;
			role?: string;
			tier?: string;
			notes?: string;
			status?: ContactStatus;
			kind?: "person" | "service";
		},
	): boolean {
		const exists = this.db.query<{ id: number }, [number]>("SELECT id FROM contacts WHERE id = ?").get(id);
		if (!exists) return false;
		const email = fields.email?.trim().toLowerCase();
		if (fields.email !== undefined && !email) throw new Error("email must not be empty");
		if (email) {
			const owner = this.contactByAddress(email);
			if (owner !== null && owner !== id) {
				throw new Error(`address ${email} already belongs to contact ${owner}; merge the contacts instead`);
			}
		}
		const run = this.db.transaction(() => {
			this.db
				.prepare(
					`UPDATE contacts
              SET name = COALESCE(?, name), email = COALESCE(?, email),
                  org_id = COALESCE(?, org_id), role = COALESCE(?, role),
                  tier = COALESCE(?, tier), status = COALESCE(?, status),
                  kind = COALESCE(?, kind), notes = COALESCE(?, notes)
            WHERE id = ?`,
				)
				.run(
					fields.name ?? null,
					email ?? null,
					fields.orgId ?? null,
					fields.role ?? null,
					fields.tier ?? null,
					fields.status ?? null,
					fields.kind ?? null,
					fields.notes ?? null,
					id,
				);
			if (email) this.addAddress(id, email);
		});
		run();
		return true;
	}

	recordKey(kind: "contact" | "org", row: number): string | null {
		return (
			this.db
				.query<{ token: string }, [string, number]>(
					"SELECT token FROM crm_record_keys WHERE kind = ? AND row_id = ?",
				)
				.get(kind, row)?.token ?? null
		);
	}

	// --- addresses ---------------------------------------------------------

	/**
	 * Low-level address reassignment used by merge/import reconciliation.
	 * User-facing contact edits must check ownership before calling this.
	 */
	addAddress(contactId: number, address: string): void {
		this.db
			.prepare(
				`INSERT INTO contact_addresses (address, contact_id) VALUES (?, ?)
         ON CONFLICT(address) DO UPDATE SET contact_id = excluded.contact_id`,
			)
			.run(address.toLowerCase(), contactId);
	}

	addressesOf(contactId: number): string[] {
		return this.db
			.query<{ address: string }, [number]>(
				"SELECT address FROM contact_addresses WHERE contact_id = ? ORDER BY added_at",
			)
			.all(contactId)
			.map((r) => r.address);
	}

	contactByAddress(address: string): number | null {
		return (
			this.db
				.query<{ contact_id: number }, [string]>(
					"SELECT contact_id FROM contact_addresses WHERE address = ? COLLATE NOCASE",
				)
				.get(address.toLowerCase())?.contact_id ?? null
		);
	}

	/**
	 * Fold one contact into another: addresses, pipeline links and fields that
	 * the survivor lacks. The duplicate contact row is deleted; archived
	 * messages retain their original addresses.
	 */
	mergeContacts(keepId: number, dropId: number): void {
		if (keepId === dropId) return;
		const keep = this.db.query<ContactRow, [number]>("SELECT * FROM contacts WHERE id = ?").get(keepId);
		const drop = this.db.query<ContactRow, [number]>("SELECT * FROM contacts WHERE id = ?").get(dropId);
		if (!keep || !drop) throw new Error(`cannot merge ${dropId} into ${keepId}: unknown contact`);

		const run = this.db.transaction(() => {
			this.db.prepare("UPDATE contact_addresses SET contact_id = ? WHERE contact_id = ?").run(keepId, dropId);
			this.db
				.prepare(
					"INSERT OR IGNORE INTO pipeline_contacts (pipeline_id, contact_id, role) SELECT pipeline_id, ?, role FROM pipeline_contacts WHERE contact_id = ?",
				)
				.run(keepId, dropId);
			this.db
				.prepare(
					`UPDATE contacts SET
             org_id = COALESCE(org_id, ?), role = COALESCE(role, ?),
             tier = COALESCE(tier, ?),
             notes = CASE WHEN ? IS NULL THEN notes
                          WHEN notes IS NULL THEN ?
                          ELSE notes || char(10) || ? END,
             -- The stronger judgement survives: someone you have corresponded
             -- with is active even if one of their addresses only ever sent
             -- cold mail.
             status = CASE WHEN status = 'active' OR ? = 'active' THEN 'active'
                           WHEN status = 'blocked' OR ? = 'blocked' THEN 'blocked'
                           ELSE status END
           WHERE id = ?`,
				)
				.run(
					drop.org_id ?? null,
					drop.role ?? null,
					drop.tier ?? null,
					drop.notes ?? null,
					drop.notes ?? null,
					drop.notes ?? null,
					drop.status,
					drop.status,
					keepId,
				);
			this.db.prepare("DELETE FROM contacts WHERE id = ?").run(dropId);
		});
		run();
	}

	/**
	 * Remove a person entirely: their contact record and every message they
	 * appear in, raw bytes included. The tool dispatcher previews this operation
	 * and requires apply=true.
	 */
	forgetTargets(contactId: number) {
		return this.db
			.query<{ id: number; raw_sha256: string }, [number]>(
				`SELECT id, raw_sha256 FROM messages m WHERE EXISTS (
         SELECT 1 FROM contact_addresses a WHERE a.contact_id = ?
           AND (m.addr_from = a.address COLLATE NOCASE OR ${recipientContains("a.address")})
       ) ORDER BY id`,
			)
			.all(contactId);
	}

	forget(contactId: number): { messages: number; addresses: number } {
		const addresses = this.addressesOf(contactId);
		let messages = 0;
		const run = this.db.transaction(() => {
			for (const address of addresses) {
				messages += this.db
					.prepare(
						`DELETE FROM messages WHERE addr_from = ? COLLATE NOCASE
                OR ${recipientContains("?", "addr_to")}`,
					)
					.run(address, address).changes;
			}
			this.db.prepare("DELETE FROM contacts WHERE id = ?").run(contactId);
		});
		run();
		return { messages, addresses: addresses.length };
	}

	// --- pipelines ---------------------------------------------------------

	openPipeline(
		kind: PipelineKind,
		title: string,
		fields: { orgId?: number; stage?: string; ref?: string; meta?: Record<string, unknown>; notes?: string } = {},
	): number {
		const stage = fields.stage ?? STAGES[kind][0];
		if (!STAGES[kind].includes(stage)) {
			throw new Error(`unknown stage "${stage}" for ${kind}: expected one of ${STAGES[kind].join(", ")}`);
		}
		return this.db
			.query<{ id: number }, SQLInputValue[]>(
				`INSERT INTO pipelines (kind, org_id, title, stage, ref, meta, notes, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
			)
			.get(
				kind,
				fields.orgId ?? null,
				title,
				stage,
				fields.ref ?? null,
				JSON.stringify(fields.meta ?? {}),
				fields.notes ?? null,
				// Something recorded after the fact can arrive already finished, and
				// an unclosed pipeline is chased forever.
				isTerminalStage(kind, stage) ? new Date().toISOString() : null,
			)!.id;
	}

	/**
	 * Move a pipeline along, and let the record of why it moved travel with it.
	 *
	 * Notes and ref were originally write-once at creation, which meant anything
	 * learned afterwards — the real Message-Id of what was sent, who replied,
	 * why a stage was skipped — had nowhere to go. Both are replaced only when
	 * supplied, so an ordinary stage change still leaves them alone.
	 */
	advancePipeline(
		id: number,
		stage: string,
		meta?: Record<string, unknown>,
		fields?: { notes?: string; ref?: string },
	): void {
		const row = this.db
			.query<{ kind: PipelineKind; meta: string }, [number]>("SELECT kind, meta FROM pipelines WHERE id = ?")
			.get(id);
		if (!row) throw new Error(`no pipeline ${id}`);
		if (!STAGES[row.kind].includes(stage)) {
			throw new Error(`unknown stage "${stage}" for ${row.kind}: expected one of ${STAGES[row.kind].join(", ")}`);
		}
		const merged = { ...JSON.parse(row.meta), ...(meta ?? {}) };
		const terminal = isTerminalStage(row.kind, stage);
		this.db
			.prepare(
				`UPDATE pipelines
            SET stage = ?, meta = ?, closed_at = ?,
                notes = COALESCE(?, notes), ref = COALESCE(?, ref)
          WHERE id = ?`,
			)
			.run(
				stage,
				JSON.stringify(merged),
				terminal ? new Date().toISOString() : null,
				fields?.notes ?? null,
				fields?.ref ?? null,
				id,
			);
	}

	// --- links -------------------------------------------------------------

	linkContact(pipelineId: number, contactId: number, role?: string): void {
		const pipeline = this.db.query<{ id: number }, [number]>("SELECT id FROM pipelines WHERE id = ?").get(pipelineId);
		if (!pipeline) throw new Error(`no pipeline ${pipelineId}`);
		const contact = this.db.query<{ id: number }, [number]>("SELECT id FROM contacts WHERE id = ?").get(contactId);
		if (!contact) throw new Error(`no contact ${contactId}`);
		this.db
			.prepare(
				`INSERT INTO pipeline_contacts (pipeline_id, contact_id, role)
         VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET role = COALESCE(excluded.role, role)`,
			)
			.run(pipelineId, contactId, role ?? null);
	}

	/**
	 * Evidence for whether a contact is worth keeping, computed from the mail.
	 *
	 * The decisive signal is reciprocity. If you have written to someone, you
	 * chose to; no amount of volume in the other direction means anything. That
	 * one fact separates a correspondent from a cold approach more reliably than
	 * any heuristic over subject lines, and it is free from data already held.
	 */
	triageEvidence(): (TriageEvidence & { proposed: ContactStatus })[] {
		const rows = this.db
			.query<TriageEvidence, []>(
				`SELECT c.id, c.name, c.email, c.status, c.kind,
                COUNT(DISTINCT CASE WHEN m.direction = 'in'  THEN m.id END) AS received,
                COUNT(DISTINCT CASE WHEN m.direction = 'out' THEN m.id END) AS sent,
                COUNT(DISTINCT CASE WHEN m.is_bulk = 1       THEN m.id END) AS bulk,
                MIN(m.sent_at) AS first_seen,
                MAX(m.sent_at) AS last_seen
         FROM contacts c
         JOIN contact_addresses ca ON ca.contact_id = c.id
         LEFT JOIN messages m
           ON (m.addr_from = ca.address COLLATE NOCASE
            OR ${recipientContains("ca.address")})
         GROUP BY c.id
         ORDER BY sent DESC, received DESC, c.id`,
			)
			.all();

		return rows.map((r) => ({
			...r,
			received: r.received ?? 0,
			sent: r.sent ?? 0,
			bulk: r.bulk ?? 0,
			// A service address is never a correspondent, however often you have
			// replied through it: the reply went to a person behind the relay, not
			// to the relay.
			proposed: r.kind === "service" ? "cold" : proposeStatus(r.sent ?? 0, r.received ?? 0, r.bulk ?? 0),
		}));
	}

	/** Apply proposed statuses, leaving anything already reviewed alone. */
	applyTriage(only: string[] = ["unreviewed"], proposed?: ContactStatus): number {
		const evidence = this.triageEvidence().filter(
			(e) => only.includes(e.status) && (!proposed || e.proposed === proposed),
		);
		return this.applyTriageProposals(evidence);
	}

	applyTriageProposals(
		rows: readonly Pick<TriageEvidence & { proposed: ContactStatus }, "id" | "status" | "proposed">[],
	): number {
		const update = this.db.prepare("UPDATE contacts SET status = ? WHERE id = ? AND status = ? AND status <> ?");
		return this.db.transaction(() =>
			rows.reduce((changed, row) => changed + update.run(row.proposed, row.id, row.status, row.proposed).changes, 0),
		)();
	}

	// --- the query this exists for -----------------------------------------

	/**
	 * Remove one message. Nothing else in the store points at a message row,
	 * so this is a plain delete.
	 *
	 * It exists because of drafts. A message built here and a copy retrieved
	 * from the sender's Sent folder are the same mail with different envelopes,
	 * and dedupe on `raw_sha256` cannot see that. When the real one arrives, the
	 * draft-built row should go, or the archive holds two of everything and
	 * neither carries the Message-Id a reply will thread against.
	 */
	dropMessage(id: number): { id: number; subject: string | null; sent_at: string | null } | null {
		const row = this.db
			.query<{ id: number; subject: string | null; sent_at: string | null }, [number]>(
				"SELECT id, subject, sent_at FROM messages WHERE id = ?",
			)
			.get(id);
		if (!row) return null;
		this.db.prepare("DELETE FROM messages WHERE id = ?").run(id);
		return row;
	}

	/**
	 * Return one contact, organisation, addresses, pipelines and up to 50
	 * message headers. Use thread() when message bodies are needed.
	 */
	brief(needle: string | number): {
		contact: ContactRow;
		org: OrgRow | null;
		addresses: string[];
		pipelines: PipelineRow[];
		messages: MessageHeader[];
	} | null {
		const byAddress = typeof needle === "number" ? needle : this.contactByAddress(needle.trim());
		// "Steve Example" used to find nobody while "Example" worked, because a
		// single LIKE cannot span a name stored as "Example, Steve" or carrying a
		// middle name. Require every word instead of the whole string in order.
		const words = typeof needle === "string" ? needle.trim().split(/\s+/).filter(Boolean) : [];
		const clause = words.map(() => "name LIKE ? COLLATE NOCASE").join(" AND ") || "1 = 0";
		const contact = byAddress
			? this.db.query<ContactRow, [number]>("SELECT * FROM contacts WHERE id = ?").get(byAddress)
			: this.db
					.query<ContactRow, string[]>(
						`SELECT * FROM contacts WHERE ${clause}
             ORDER BY (status = 'active') DESC, (kind = 'person') DESC, length(name) LIMIT 1`,
					)
					.get(...words.map((w) => `%${w}%`));
		if (!contact) return null;

		const org = contact.org_id
			? this.db.query<OrgRow, [number]>("SELECT * FROM orgs WHERE id = ?").get(contact.org_id)
			: null;

		const addresses = this.addressesOf(contact.id);
		// A person reached from three addresses is one conversation; SQL has to be
		// told that, and an IN list over their addresses is the cheapest way.
		const placeholders = addresses.map(() => "?").join(", ") || "NULL";
		const likes = addresses.map(() => recipientContains("?", "addr_to")).join(" OR ");

		return {
			contact,
			org,
			addresses,
			pipelines: this.db
				.query<PipelineRow, [number, number | null]>(
					`SELECT DISTINCT p.* FROM pipelines p
           LEFT JOIN pipeline_contacts pc ON pc.pipeline_id = p.id
           WHERE pc.contact_id = ? OR (p.org_id IS NOT NULL AND p.org_id = ?)
           ORDER BY p.opened_at DESC`,
				)
				.all(contact.id, contact.org_id ?? null),
			messages: addresses.length
				? this.db
						.query<MessageHeader, SQLInputValue[]>(
							`SELECT id, subject, sent_at, direction, addr_from, from_name, addr_to
               FROM messages
               WHERE addr_from IN (${placeholders}) COLLATE NOCASE OR ${likes}
               ORDER BY sent_at DESC LIMIT 50`,
						)
						.all(...addresses, ...addresses)
				: [],
		};
	}

	/**
	 * Do not chase this organisation, or this person, before a date.
	 *
	 * Distinct from `status`, which is a judgement about whether someone is
	 * worth chasing at all. This is a fact about the world that expires: a
	 * layoff and its legal cooling-off period, a parental leave, a fiscal year
	 * that has run out of budget. The reason is recorded because in six months
	 * nobody will remember it, and a date with no reason attached is noise.
	 */
	snooze(
		target: { org: string } | { contact: string } | { contactId: number },
		until: string,
		reason?: string,
	): { kind: "org" | "contact"; id: number; name: string; until: string } {
		if (Number.isNaN(Date.parse(until))) throw new Error(`unparseable date: ${until}`);
		const iso = new Date(until).toISOString().slice(0, 10);

		if ("org" in target) {
			const row = this.db
				.query<Pick<OrgRow, "id" | "name">, [string]>("SELECT id, name FROM orgs WHERE name = ? COLLATE NOCASE")
				.get(target.org);
			if (!row) throw new Error(`no such organisation: ${target.org}`);
			this.db
				.prepare(
					`UPDATE orgs SET snooze_until = ?,
             notes = TRIM(COALESCE(notes || char(10), '') || ?) WHERE id = ?`,
				)
				.run(iso, reason ? `${iso}: ${reason}` : "", row.id);
			return { kind: "org", id: row.id, name: row.name, until: iso };
		}

		const contact =
			"contactId" in target
				? this.db
						.query<Pick<ContactRow, "id" | "name">, [number]>("SELECT id, name FROM contacts WHERE id = ?")
						.get(target.contactId)
				: this.brief(target.contact)?.contact;
		if (!contact) {
			const description = "contactId" in target ? String(target.contactId) : target.contact;
			throw new Error(`no such contact: ${description}`);
		}
		this.db
			.prepare(
				`UPDATE contacts SET snooze_until = ?,
           notes = TRIM(COALESCE(notes || char(10), '') || ?) WHERE id = ?`,
			)
			.run(iso, reason ? `${iso}: ${reason}` : "", contact.id);
		return { kind: "contact", id: contact.id, name: contact.name, until: iso };
	}

	/**
	 * What has gone quiet or is overdue, across all three domains at once.
	 *
	 * Staleness is read straight off the mail. There is no activity log to keep,
	 * because there is no version of this where the log stays accurate: the
	 * messages are already here and they are the record. A review unit that
	 * arrived and was never returned and a search-firm thread nobody answered
	 * are the same failure, and they surface in the same place.
	 *
	 * `replied` defaults true, which drops one specific class: people who wrote
	 * to you and never got an answer. That is not a thread going quiet, it is a
	 * cold approach you declined, and it was most of the list. Contacts with no
	 * mail at all are kept — those are hand-made records, and a name someone
	 * entered on purpose is a thing to act on, not noise.
	 */
	due(staleDays = 30, opts: { orgKind?: OrgKind; org?: string; limit?: number; replied?: boolean } = {}) {
		const cutoff = new Date(Date.now() - staleDays * 86_400_000).toISOString();
		const today = new Date().toISOString().slice(0, 10);
		const limit = Math.max(1, Math.min(opts.limit ?? 40, 500));
		const repliedOnly = opts.replied !== false;
		const orgFilter = opts.orgKind ? " AND o.kind = ?" : opts.org ? " AND o.name = ? COLLATE NOCASE" : "";
		const org = opts.orgKind ?? opts.org;
		const args = [today, cutoff, ...(org ? [org] : []), limit];

		// Last mail to or from anyone attached to the pipeline, whether linked
		// directly or through the organisation.
		const pipelineTouch = `
      (SELECT MAX(m.sent_at) FROM messages m
        WHERE m.addr_from IN (
                SELECT ca.address FROM contact_addresses ca
                JOIN contacts c ON c.id = ca.contact_id
                LEFT JOIN pipeline_contacts pc ON pc.contact_id = c.id
                WHERE pc.pipeline_id = p.id OR c.org_id = p.org_id)
           OR EXISTS (SELECT 1 FROM contact_addresses ca2
                      JOIN contacts c2 ON c2.id = ca2.contact_id
                      LEFT JOIN pipeline_contacts pc2 ON pc2.contact_id = c2.id
                      WHERE (pc2.pipeline_id = p.id OR c2.org_id = p.org_id)
                        AND ${recipientContains("ca2.address")}))`;

		const contactTouch = `
      (SELECT MAX(m.sent_at) FROM messages m
        JOIN contact_addresses ca ON ca.contact_id = c.id
        WHERE m.addr_from = ca.address COLLATE NOCASE
           OR ${recipientContains("ca.address")})`;

		return {
			pipelines: this.db
				.query<PipelineRow & { org_name: string | null; last_touch: string | null }, SQLInputValue[]>(
					`SELECT p.*, o.name AS org_name, ${pipelineTouch} AS last_touch
           FROM pipelines p LEFT JOIN orgs o ON o.id = p.org_id
           WHERE p.closed_at IS NULL
             AND COALESCE(o.snooze_until, '') <= ?
             AND COALESCE(${pipelineTouch}, p.opened_at) < ?${orgFilter}
           ORDER BY last_touch ASC NULLS FIRST LIMIT ?`,
				)
				.all(...args),
			// Only people worth chasing. A cold contact going quiet is the system
			// working, not a thing to be reminded about, a service address is not a
			// person at all, and a snoozed one is quiet for a reason we already know.
			contacts: this.db
				.query<
					ContactRow & Counts & { org_name: string | null; org_kind: OrgKind | null; last_touch: string | null },
					SQLInputValue[]
				>(
					`SELECT c.*, o.name AS org_name, o.kind AS org_kind, ${contactTouch} AS last_touch,
                  ${OUTBOUND_COUNT} AS outbound, ${INBOUND_COUNT} AS inbound
           FROM contacts c LEFT JOIN orgs o ON o.id = c.org_id
           WHERE c.status = 'active' AND c.kind = 'person'
             AND COALESCE(c.snooze_until, o.snooze_until, '') <= ?
             AND COALESCE(${contactTouch}, c.created_at) < ?${orgFilter}
             ${repliedOnly ? `AND (${OUTBOUND_COUNT} > 0 OR ${INBOUND_COUNT} = 0)` : ""}
           ORDER BY last_touch ASC NULLS FIRST
           LIMIT ?`,
				)
				.all(...args),
		};
	}

	// --- reading the archive without writing SQL ---------------------------

	/**
	 * Who is on the books, with the state of each conversation.
	 *
	 * This exists because the alternative was a hand-written join every time
	 * anyone asked "who at the search firms have we not spoken to lately", and a
	 * query typed fresh each time is a query that is subtly different each time.
	 * `waiting_on` is the column that actually decides what to do next: 'them'
	 * means we wrote last, 'us' means they did and we have not answered.
	 */
	roster(opts?: RosterOptions & { groupBy?: "contact" }): (RosterContact & QuietDays)[];
	roster(opts: RosterOptions & { groupBy: "org" }): (RosterOrg & QuietDays)[];
	roster(opts: RosterOptions): ((RosterContact | RosterOrg) & QuietDays)[];
	roster(opts: RosterOptions = {}): ((RosterContact | RosterOrg) & QuietDays)[] {
		const limit = Math.max(1, Math.min(opts.limit ?? 60, 500));
		const where: string[] = [];
		const args: SQLInputValue[] = [];
		if (opts.orgKind) {
			where.push("o.kind = ?");
			args.push(opts.orgKind);
		}
		if (opts.org) {
			where.push("o.name LIKE ? COLLATE NOCASE");
			args.push(`%${opts.org}%`);
		}
		if (opts.status) {
			where.push("c.status = ?");
			args.push(opts.status);
		}
		if (opts.tier) {
			where.push("COALESCE(c.tier, o.tier) = ? COLLATE NOCASE");
			args.push(opts.tier);
		}
		if (opts.query) {
			where.push("(c.name LIKE ? COLLATE NOCASE OR c.email LIKE ? COLLATE NOCASE)");
			args.push(`%${opts.query}%`, `%${opts.query}%`);
		}
		if (!opts.includeServices) where.push("c.kind = 'person'");

		if (opts.groupBy === "org") {
			return this.db
				.query<RosterOrg, SQLInputValue[]>(
					`SELECT o.id, o.name, o.kind, o.tier, o.snooze_until,
                  COUNT(DISTINCT c.id) AS contacts,
                  MAX(${LAST_IN}) AS last_in,
                  MAX(${LAST_OUT}) AS last_out,
                  SUM(${OUTBOUND_COUNT}) AS outbound,
                  SUM(${INBOUND_COUNT}) AS inbound
           FROM orgs o LEFT JOIN contacts c ON c.org_id = o.id
           ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
           GROUP BY o.id
           ORDER BY COALESCE(MAX(${LAST_OUT}), MAX(${LAST_IN})) DESC NULLS LAST
           LIMIT ?`,
				)
				.all(...args, limit)
				.map(withQuietDays);
		}

		return this.db
			.query<RosterContact, SQLInputValue[]>(
				`SELECT c.id, c.name, c.email, c.status, c.role, c.tier, c.snooze_until, c.notes,
                o.name AS org_name, o.kind AS org_kind, o.snooze_until AS org_snooze_until,
                ${INBOUND_COUNT} AS inbound, ${OUTBOUND_COUNT} AS outbound,
                ${LAST_IN} AS last_in, ${LAST_OUT} AS last_out,
                (SELECT COUNT(*) FROM pipeline_contacts pc
                  JOIN pipelines p ON p.id = pc.pipeline_id
                  WHERE pc.contact_id = c.id AND p.closed_at IS NULL) AS open_pipelines
         FROM contacts c LEFT JOIN orgs o ON o.id = c.org_id
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY COALESCE(${LAST_OUT}, ${LAST_IN}) DESC NULLS LAST
         LIMIT ?`,
			)
			.all(...args, limit)
			.map(withQuietDays);
	}

	/**
	 * One conversation, bodies included, oldest first.
	 *
	 * `brief` deliberately returns headers only — it is called before writing to
	 * someone and forty full bodies would drown the answer. This is the other
	 * half: when the headers say something happened, read what was said. Bodies
	 * are trimmed per message rather than in total, so a long thread stays
	 * readable at both ends.
	 */
	thread(opts: { contactId?: number; query?: string; messageId?: number; limit?: number; chars?: number }): {
		contact: ContactRow | null;
		messages: ReturnType<typeof trimBody>[];
	} {
		const limit = Math.max(1, Math.min(opts.limit ?? 20, 200));
		const chars = Math.max(200, Math.min(opts.chars ?? 1200, 20_000));

		if (opts.messageId) {
			const seed = this.db
				.query<Pick<ThreadRow, "id" | "thread_id" | "subject">, [number]>(
					"SELECT id, thread_id, subject FROM messages WHERE id = ?",
				)
				.get(opts.messageId);
			if (!seed) throw new Error(`no message ${opts.messageId}`);
			const rows = seed.thread_id
				? this.db
						.query<ThreadRow, [string, number]>(
							`SELECT ${THREAD_COLUMNS} FROM messages WHERE thread_id = ? ORDER BY sent_at ASC LIMIT ?`,
						)
						.all(seed.thread_id, limit)
				: this.db
						.query<ThreadRow, [number]>(`SELECT ${THREAD_COLUMNS} FROM messages WHERE id = ?`)
						.all(opts.messageId);
			return { contact: null, messages: rows.map((r) => trimBody(r, chars)) };
		}

		const contact = opts.contactId
			? this.db.query<ContactRow, [number]>("SELECT * FROM contacts WHERE id = ?").get(opts.contactId)
			: opts.query
				? (this.brief(opts.query)?.contact ?? null)
				: null;
		if (!contact) throw new Error("contactId or query required, and it must match someone");

		const addresses = this.addressesOf(contact.id);
		if (!addresses.length) return { contact, messages: [] };
		const placeholders = addresses.map(() => "?").join(", ");
		const likes = addresses.map(() => recipientContains("?", "addr_to")).join(" OR ");
		const rows = this.db
			.query<ThreadRow, SQLInputValue[]>(
				`SELECT * FROM (
           SELECT ${THREAD_COLUMNS} FROM messages
           WHERE addr_from IN (${placeholders}) COLLATE NOCASE OR ${likes}
           ORDER BY sent_at DESC LIMIT ?
         ) ORDER BY sent_at ASC`,
			)
			.all(...addresses, ...addresses, limit);
		return { contact, messages: rows.map((r) => trimBody(r, chars)) };
	}

	/**
	 * Grep the archive. Subject, body and addresses, with a snippet.
	 *
	 * Bulk mail is excluded by default. It is most of the archive by volume and
	 * none of it by meaning, and a search that returns forty newsletters is a
	 * search nobody runs twice.
	 */
	search(opts: {
		query: string;
		field?: "all" | "subject" | "body" | "address";
		includeBulk?: boolean;
		limit?: number;
	}) {
		const limit = Math.max(1, Math.min(opts.limit ?? 25, 200));
		const like = `%${opts.query}%`;
		const field = opts.field ?? "all";
		const clause =
			field === "subject"
				? "subject LIKE ? COLLATE NOCASE"
				: field === "body"
					? "body_text LIKE ? COLLATE NOCASE"
					: field === "address"
						? "(addr_from LIKE ? COLLATE NOCASE OR addr_to LIKE ? COLLATE NOCASE OR from_name LIKE ? COLLATE NOCASE)"
						: "(subject LIKE ? COLLATE NOCASE OR body_text LIKE ? COLLATE NOCASE OR addr_from LIKE ? COLLATE NOCASE OR addr_to LIKE ? COLLATE NOCASE OR from_name LIKE ? COLLATE NOCASE)";
		const argc = (clause.match(/\?/g) ?? []).length;
		const rows = this.db
			.query<SearchRow, SQLInputValue[]>(
				`SELECT id, message_id, thread_id, sent_at, direction, addr_from, from_name, addr_to,
                subject, is_bulk, has_attachments, body_text
         FROM messages
         WHERE ${clause}${opts.includeBulk ? "" : " AND is_bulk = 0"}
         ORDER BY sent_at DESC LIMIT ?`,
			)
			.all(...Array(argc).fill(like), limit);
		return rows.map((r) => {
			const { body_text, ...rest } = r;
			return { ...rest, snippet: snippetAround(body_text ?? "", opts.query) };
		});
	}

	/**
	 * Who to write to next, and why.
	 *
	 * A ranking, not a filter. Everything here is already visible in `roster`
	 * and `due`; what this adds is an order and a stated reason, so the answer
	 * to "who is next" is a record rather than a fresh opinion each time.
	 *
	 * Age is not urgency. The first version of this ranked by how long a thread
	 * had been silent, which floated a 2024 contingency recruiter above a real
	 * conversation from last autumn — exactly backwards, because a relationship
	 * decays. Staleness earns a place on the list; recency decides the order
	 * within it.
	 */
	nextUp(opts: { orgKind?: OrgKind; org?: string; tier?: string; staleDays?: number; limit?: number } = {}) {
		const staleDays = opts.staleDays ?? 30;
		const today = new Date().toISOString().slice(0, 10);
		const rows = this.roster({
			orgKind: opts.orgKind,
			org: opts.org,
			tier: opts.tier,
			status: "active",
			limit: 500,
		}).filter((r) => {
			// A contact-level snooze is the specific fact and therefore overrides
			// the organisation default, matching due().
			const effectiveSnooze = r.snooze_until ?? r.org_snooze_until ?? "";
			if (effectiveSnooze > today) return false;
			// If we wrote last, a fresh outbound is not a candidate at all. A score
			// penalty was too weak: open-pipeline and reciprocity bonuses still put
			// today's four search-firm emails at the top while saying "give it time".
			return !(r.waiting_on === "them" && (r.days_quiet ?? 0) < staleDays);
		});

		const scored = rows.map((r) => {
			const mutual = r.inbound > 0 && r.outbound > 0;
			const quiet = r.days_quiet ?? 9_999;
			const stale = quiet >= staleDays;
			let score = 0;
			const why: string[] = [];
			if (r.open_pipelines > 0) {
				score += 40;
				why.push(`${r.open_pipelines} open pipeline`);
			}
			if (mutual) {
				score += 30;
				why.push("two-way thread on file");
			}
			if (r.waiting_on === "them" && stale) {
				score += 25;
				why.push(`no reply in ${quiet} days`);
			} else if (r.waiting_on === "us") {
				score += 35;
				why.push(`unanswered since ${(r.last_in ?? "").slice(0, 10)}`);
			}
			if (!mutual && r.outbound === 0) {
				score -= 30;
				why.push("never written to them");
			}
			if (!mutual && r.inbound === 0) {
				score -= 10;
				why.push("never replied");
			}
			// Two years of silence is a different thing from ten months of it, and
			// the difference is worth more than any of the flags above.
			const warmth = Math.max(0, 24 - quiet / 30);
			if (warmth > 0) {
				score += warmth;
				why.push(`last exchange ${quiet} days ago`);
			} else if (r.last_touch) {
				why.push(`cold: nothing since ${String(r.last_touch).slice(0, 10)}`);
			}
			return { ...r, score: Math.round(score), why: why.join("; ") };
		});

		return scored
			.sort((a, b) => b.score - a.score || (a.days_quiet ?? 1e9) - (b.days_quiet ?? 1e9))
			.slice(0, Math.max(1, Math.min(opts.limit ?? 10, 100)));
	}
}

// --- shared SQL fragments and row helpers ---------------------------------

/** Exact membership in parseMessage's normalized comma-separated recipient list. */
function recipientContains(addressExpression: string, column = "m.addr_to"): string {
	return `instr(',' || replace(lower(COALESCE(${column}, '')), ' ', '') || ',',
                ',' || replace(lower(${addressExpression}), ' ', '') || ',') > 0`;
}

/**
 * Correlated subqueries rather than a join, so a contact with no mail still
 * appears with zeros instead of disappearing, and so these can be dropped into
 * a SELECT list, a WHERE clause and an ORDER BY without restating the join.
 */
const ADDRESSES_OF = `SELECT ca.address FROM contact_addresses ca WHERE ca.contact_id = c.id`;
const INBOUND_COUNT = `(SELECT COUNT(*) FROM messages m WHERE m.direction = 'in' AND m.is_bulk = 0
   AND m.addr_from IN (${ADDRESSES_OF}) COLLATE NOCASE)`;
const OUTBOUND_COUNT = `(SELECT COUNT(*) FROM messages m WHERE m.direction = 'out'
   AND EXISTS (SELECT 1 FROM contact_addresses ca2 WHERE ca2.contact_id = c.id
               AND ${recipientContains("ca2.address")}))`;
const LAST_IN = `(SELECT MAX(m.sent_at) FROM messages m WHERE m.direction = 'in' AND m.is_bulk = 0
   AND m.addr_from IN (${ADDRESSES_OF}) COLLATE NOCASE)`;
const LAST_OUT = `(SELECT MAX(m.sent_at) FROM messages m WHERE m.direction = 'out'
   AND EXISTS (SELECT 1 FROM contact_addresses ca2 WHERE ca2.contact_id = c.id
               AND ${recipientContains("ca2.address")}))`;

/**
 * Whose move it is, and how long it has been.
 *
 * Computed in JS rather than SQL because the arithmetic on ISO strings is
 * unreadable in SQLite and this is the column a human actually reads.
 */
export function withQuietDays<T extends LastMail>(row: T): T & QuietDays {
	const lastIn = row.last_in ?? null;
	const lastOut = row.last_out ?? null;
	const last =
		[lastIn, lastOut]
			.filter((date): date is string => date !== null)
			.sort()
			.pop() ?? null;
	const days = last ? Math.floor((Date.now() - Date.parse(last)) / 86_400_000) : null;
	const waiting: "them" | "us" | null = lastOut && (!lastIn || lastOut > lastIn) ? "them" : lastIn ? "us" : null;
	return { ...row, last_touch: last, days_quiet: days, waiting_on: waiting };
}

/** Keep the head of a body; quoted history lives at the bottom of a reply. */
export function trimBody(row: ThreadRow, chars: number) {
	const body = String(row.body_text ?? "").trim();
	return {
		...row,
		body_text: body.length > chars ? `${body.slice(0, chars)}\n… truncated` : body,
		body_bytes: body.length,
	};
}

/** A window around the first hit, so a search result shows why it matched. */
export function snippetAround(text: string, needle: string, width = 240): string {
	if (!text) return "";
	const at = text.toLowerCase().indexOf(needle.toLowerCase());
	if (at < 0) return text.slice(0, width).trim();
	const start = Math.max(0, at - Math.floor(width / 3));
	return `${(start > 0 ? "…" : "") + text.slice(start, start + width).trim()}…`;
}
