// Domain operations over one archive. Admission and file placement are handled by the server facet.
import { createHash } from "node:crypto";
import { join, relative } from "node:path";
import type { Static } from "@earendil-works/pi-roam/v1";
import { stagedFiles } from "./archive-paths.ts";
import {
	DEFAULT_ATTACHMENT_LIST_LIMIT,
	attachmentInfo as infoOfAttachment,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENT_LIST_LIMIT,
	MAX_ATTACHMENT_MESSAGE_BYTES,
	MAX_RAW_MESSAGE_BYTES,
	readAttachments,
} from "./attachments.ts";
import type { Attachment, input } from "./contract.ts";
import { type CrmStore, STAGES } from "./crm-store.ts";
import {
	applyMerges,
	applyMessageDuplicates,
	applyOrgs,
	markServices,
	proposeMerges,
	proposeMessageDuplicates,
	proposeOrgs,
} from "./enrich.ts";
import { GRAPH_PREVIEW_LIMIT, syncGraphMail } from "./graph-sync.ts";
import { type ImportResult, importFile, importUploadBytes, mergeUploadMetadata, parseMessage } from "./mail-import.ts";
import { type UploadBatch, validateUploadBatch } from "./upload-batch.ts";

type Args<K extends keyof typeof input> = Static<(typeof input)[K]>;

function nonblank(value?: string) {
	return value?.trim() ? value : undefined;
}
function required(value: string) {
	const trimmed = value.trim();
	if (!trimmed) throw new Error("Name or query must not be blank");
	return trimmed;
}

export function stats(crm: CrmStore) {
	const count = (table: "orgs" | "contacts" | "messages" | "pipelines") =>
		crm.db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()!.n;
	return {
		orgs: count("orgs"),
		contacts: count("contacts"),
		messages: count("messages"),
		pipelines: count("pipelines"),
		archiveBytes: crm.db.query<{ n: number }, []>("SELECT coalesce(sum(length(raw_gz)), 0) AS n FROM messages").get()!
			.n,
	};
}

export function registerIdentity(crm: CrmStore, { address, label }: Args<"registerIdentity">) {
	if (!/^[^\s@]+@[^\s@]+$/.test(address.trim())) throw new Error("Enter a mailbox address without a display name");
	crm.addIdentity(address.trim(), nonblank(label));
	return { identities: crm.identities() };
}

export function brief(crm: CrmStore, args: Args<"brief">) {
	const target = "contactId" in args ? args.contactId : required(args.query);
	const result = crm.brief(target);
	if (!result) throw new Error("No contact matches the query or record number");
	return result;
}

export function findContact(crm: CrmStore, { query, limit = 60 }: Args<"findContact">) {
	const needle = `%${required(query)}%`;
	return crm.db
		.query<unknown, [string, string, string, number]>(
			`SELECT c.*, o.name AS org_name FROM contacts c LEFT JOIN orgs o ON o.id = c.org_id
		 WHERE c.name LIKE ? OR c.email LIKE ? OR EXISTS (
		   SELECT 1 FROM contact_addresses a WHERE a.contact_id = c.id AND a.address LIKE ?)
		 ORDER BY c.name COLLATE NOCASE, c.id LIMIT ?`,
		)
		.all(needle, needle, needle, limit);
}

export function findOrg(crm: CrmStore, { query, limit = 60 }: Args<"findOrg">) {
	const needle = `%${nonblank(query)?.trim() ?? ""}%`;
	return crm.db
		.query<unknown, [string, string, number]>(
			`SELECT * FROM orgs WHERE name LIKE ? OR domain LIKE ? ORDER BY name COLLATE NOCASE LIMIT ?`,
		)
		.all(needle, needle, limit);
}

export function putContact(crm: CrmStore, args: Args<"putContact">) {
	const row = crm.db.transaction(() => {
		const org = nonblank(args.org);
		const fields = {
			email: nonblank(args.email)?.trim(),
			orgId: org ? crm.upsertOrg(org, args.orgKind) : undefined,
			role: nonblank(args.role),
			tier: nonblank(args.tier),
			status: args.status,
			kind: args.contactKind,
			notes: nonblank(args.notes),
		};
		if ("contactId" in args) {
			if (!crm.updateContact(args.contactId, { ...fields, name: nonblank(args.name)?.trim() }))
				throw new Error("CRM contact not found");
			return args.contactId;
		}
		return crm.upsertContact(required(args.name), { ...fields, source: "CRM tool" });
	})();
	return crm.db.query<unknown, [number]>("SELECT * FROM contacts WHERE id = ?").get(row);
}

export function putOrg(crm: CrmStore, { name, kind, tier, notes, domain }: Args<"putOrg">) {
	const id = crm.upsertOrg(name, kind, { tier: nonblank(tier), domain: nonblank(domain), notes: nonblank(notes) });
	return crm.db.query<unknown, [number]>("SELECT * FROM orgs WHERE id = ?").get(id);
}

export function pipelines(crm: CrmStore, { kind, limit = 60 }: Args<"pipelines">) {
	return crm.db
		.query<unknown, [string | null, string | null, number]>(
			`SELECT p.*, o.name AS org_name FROM pipelines p LEFT JOIN orgs o ON o.id = p.org_id
		 WHERE (? IS NULL OR p.kind = ?) ORDER BY p.opened_at DESC, p.id DESC LIMIT ?`,
		)
		.all(kind ?? null, kind ?? null, limit);
}

export function putPipeline(crm: CrmStore, args: Args<"putPipeline">) {
	const fields = {
		stage: nonblank(args.stage),
		ref: nonblank(args.ref),
		notes: nonblank(args.notes),
		meta: args.meta,
	};
	const id = crm.db.transaction(() => {
		if ("pipelineId" in args) {
			const { pipelineId, contactId } = args;
			const current = crm.db
				.query<{ stage: string }, [number]>("SELECT stage FROM pipelines WHERE id = ?")
				.get(pipelineId);
			if (!current) throw new Error("CRM pipeline not found");
			if (fields.stage || fields.notes || fields.ref || fields.meta)
				crm.advancePipeline(pipelineId, fields.stage ?? current.stage, fields.meta, fields);
			else if (!contactId) throw new Error("Supply a stage, notes, reference, metadata or contact ID to update");
			if (contactId) crm.linkContact(pipelineId, contactId, nonblank(args.role));
			return pipelineId;
		}
		const org = nonblank(args.org);
		const id = crm.openPipeline(args.kind, required(args.title), {
			...fields,
			orgId: org ? crm.upsertOrg(org, args.orgKind) : undefined,
		});
		if (args.contactId) crm.linkContact(id, args.contactId, nonblank(args.role));
		return id;
	})();
	return crm.db.query<unknown, [number]>("SELECT * FROM pipelines WHERE id = ?").get(id);
}

export function snooze(crm: CrmStore, args: Args<"snooze">) {
	const target =
		"org" in args ? { org: args.org } : "contactId" in args ? { contactId: args.contactId } : { contact: args.query };
	return crm.snooze(target, args.until, nonblank(args.notes));
}

function preview<T>(all: T[], limit = 200) {
	return { applied: false, total: all.length, proposals: all.slice(0, limit) };
}

export function triage(crm: CrmStore, { status, limit }: Args<"triage">) {
	const evidence = crm.triageEvidence();
	const proposed = Object.fromEntries(
		["active", "cold", "unreviewed"].map((s) => [s, evidence.filter((e) => e.proposed === s).length]),
	);
	const eligible = evidence.filter(
		(e) => e.status === "unreviewed" && e.proposed !== e.status && (!status || e.proposed === status),
	);
	const batch = preview(eligible, limit);
	const keys = batch.proposals.map(({ id }) => crm.recordKey("contact", id));
	return { proposed, ...batch, previewHash: fingerprint(crm, "triage", status ?? null, batch.proposals, keys) };
}

export const stages = () => STAGES;
// A row number may be reused after deletion. Compare the reviewed targets inside the write transaction.
function fingerprint(crm: CrmStore, ...values: unknown[]) {
	return createHash("sha256")
		.update(JSON.stringify([crm.previewScope, ...values]))
		.digest("hex");
}
function verifyPreview(expected: string, actual: string) {
	if (actual !== expected) throw new Error("CRM targets changed. Preview again before applying.");
}
export function duplicates(crm: CrmStore, { limit }: Args<"duplicates">) {
	const batch = preview(proposeMerges(crm), limit);
	const keys = batch.proposals.map(({ keep, drop }) => [
		crm.recordKey("contact", keep.id),
		crm.recordKey("contact", drop.id),
	]);
	return { ...batch, previewHash: fingerprint(crm, "duplicates", batch.proposals, keys) };
}
export function orgs(crm: CrmStore, { limit = 200 }: Args<"orgs">) {
	const candidates = proposeOrgs(crm);
	const nameCounts = new Map<string, number>();
	for (const { name } of candidates) nameCounts.set(name.toLowerCase(), (nameCounts.get(name.toLowerCase()) ?? 0) + 1);
	const lookup = crm.db.query<{ id: number; name: string; kind: string; domain: string | null }, [string]>(
		"SELECT id, name, kind, domain FROM orgs WHERE name = ? COLLATE NOCASE",
	);
	const proposals = [];
	let remaining = limit;
	let total = 0;
	let totalContacts = 0;
	let conflicts = 0;
	for (const candidate of candidates) {
		const existingOrg = lookup.get(candidate.name);
		if (
			nameCounts.get(candidate.name.toLowerCase()) !== 1 ||
			(existingOrg?.domain && existingOrg.domain.toLowerCase() !== candidate.domain)
		) {
			conflicts++;
			continue;
		}
		total++;
		totalContacts += candidate.members.length;
		if (!remaining) continue;
		const members = candidate.members.slice(0, remaining);
		remaining -= members.length;
		proposals.push({ ...candidate, contacts: members.length, members, existingOrg });
	}
	const keys = proposals.map(({ members, existingOrg }) => [
		members.map(({ id }) => crm.recordKey("contact", id)),
		existingOrg && crm.recordKey("org", existingOrg.id),
	]);
	return {
		applied: false,
		total,
		totalContacts,
		conflicts,
		proposals,
		previewHash: fingerprint(crm, "orgs", proposals, keys),
	};
}
export function messages(crm: CrmStore, { limit }: Args<"messages">) {
	const batch = preview(proposeMessageDuplicates(crm), limit);
	return { ...batch, previewHash: fingerprint(crm, "messages", batch.proposals) };
}
export const applyTriage = (crm: CrmStore, args: Args<"applyTriage">) =>
	crm.db.transaction(() => {
		const batch = triage(crm, args);
		verifyPreview(args.previewHash, batch.previewHash);
		return { applied: true, changed: crm.applyTriageProposals(batch.proposals) };
	})();
export const applyDuplicates = (crm: CrmStore, args: Args<"applyDuplicates">) =>
	crm.db.transaction(() => {
		const batch = duplicates(crm, args);
		verifyPreview(args.previewHash, batch.previewHash);
		return { applied: true, merged: applyMerges(crm, batch.proposals) };
	})();
export const applyOrgsInArchive = (crm: CrmStore, args: Args<"applyOrgs">) =>
	crm.db.transaction(() => {
		const batch = orgs(crm, args);
		verifyPreview(args.previewHash, batch.previewHash);
		return { applied: true, linked: applyOrgs(crm, batch.proposals) };
	})();
export const applyMessages = (crm: CrmStore, args: Args<"applyMessages">) =>
	crm.db.transaction(() => {
		const batch = messages(crm, args);
		verifyPreview(args.previewHash, batch.previewHash);
		return { applied: true, dropped: applyMessageDuplicates(crm, batch.proposals) };
	})();

export function dropPreview(crm: CrmStore, { messageId }: Args<"dropPreview">) {
	const message = crm.db
		.query<unknown, [number]>(
			"SELECT id, raw_sha256, subject, sent_at, direction, addr_from, addr_to, source_file FROM messages WHERE id = ?",
		)
		.get(messageId);
	if (!message) throw new Error("CRM message not found");
	return { applied: false, message, previewHash: fingerprint(crm, "drop", message) };
}

export function drop(crm: CrmStore, { messageId, previewHash }: Args<"drop">) {
	return crm.db.transaction(() => {
		verifyPreview(previewHash, dropPreview(crm, { messageId }).previewHash);
		const dropped = crm.dropMessage(messageId);
		if (!dropped) throw new Error("CRM message not found");
		return { applied: true, dropped };
	})();
}

export function forgetPreview(crm: CrmStore, args: Args<"forgetPreview">) {
	const { contact, addresses } = brief(crm, args);
	const targets = crm.forgetTargets(contact.id);
	return {
		applied: false,
		contact,
		addresses,
		messages: targets.length,
		previewHash: fingerprint(crm, "forget", crm.recordKey("contact", contact.id), contact, addresses, targets),
	};
}

export function forget(crm: CrmStore, { contactId, previewHash }: Args<"forget">) {
	return crm.db.transaction(() => {
		const current = forgetPreview(crm, { contactId });
		verifyPreview(previewHash, current.previewHash);
		const { contact } = current;
		return { applied: true, forgot: contact.name, ...crm.forget(contactId) };
	})();
}

function rawPreview(text: string) {
	let end = 0;
	let count = 0;
	for (const character of text) {
		if (count === 24_000) return { text: text.slice(0, end), truncated: true };
		count++;
		end += character.length;
	}
	return { text, truncated: false };
}

export function raw(crm: CrmStore, { messageId }: Args<"raw">) {
	const size = crm.rawSize(messageId);
	if (size === null) throw new Error("CRM message not found");
	if (size > MAX_RAW_MESSAGE_BYTES)
		throw new Error(`CRM message exceeds the ${MAX_RAW_MESSAGE_BYTES}-byte raw preview limit`);
	const bytes = crm.getRaw(messageId);
	if (!bytes) throw new Error("CRM message not found");
	return { id: messageId, bytes: bytes.byteLength, ...rawPreview(new TextDecoder().decode(bytes)) };
}

async function messageAttachments(crm: CrmStore, messageId: number) {
	const size = crm.rawSize(messageId);
	if (size === null) throw new Error("CRM message not found");
	if (size > MAX_ATTACHMENT_MESSAGE_BYTES)
		throw new Error(`CRM message exceeds the ${MAX_ATTACHMENT_MESSAGE_BYTES}-byte attachment parsing limit`);
	const raw = crm.getRaw(messageId);
	if (!raw) throw new Error("CRM message not found");
	return readAttachments(raw);
}

export async function attachments(crm: CrmStore, { messageId, limit }: Args<"attachments">) {
	const all = await messageAttachments(crm, messageId);
	const infos = all.map(infoOfAttachment);
	const count = Math.max(1, Math.min(limit ?? DEFAULT_ATTACHMENT_LIST_LIMIT, MAX_ATTACHMENT_LIST_LIMIT));
	return {
		messageId,
		attachments: infos.slice(0, count),
		total: infos.length,
		truncated: infos.length > count,
	};
}

export async function attachment(crm: CrmStore, args: Args<"attachment">): Promise<Static<typeof Attachment>> {
	const all = await messageAttachments(crm, args.messageId);
	const found = all[args.attachmentIndex];
	if (!found) throw new Error("CRM attachment not found");
	if (found.data.byteLength > MAX_ATTACHMENT_BYTES)
		throw new Error(`CRM attachment exceeds the ${MAX_ATTACHMENT_BYTES}-byte download limit`);
	const info = { messageId: args.messageId, ...infoOfAttachment(found) };
	return args.includeData === false ? info : { ...info, data: found.data };
}

export function due(crm: CrmStore, { staleDays, ...args }: Args<"due">) {
	return crm.due(staleDays, args);
}
export function next(crm: CrmStore, args: Args<"next">) {
	const candidates = crm.nextUp(args);
	return { scope: args.orgKind ?? args.org ?? "everyone active", staleDays: args.staleDays ?? 30, candidates };
}
export function roster(crm: CrmStore, args: Args<"roster">) {
	return crm.roster(args);
}
export function thread(crm: CrmStore, args: Args<"thread">) {
	return crm.thread(args);
}
export function search(crm: CrmStore, args: Args<"search">) {
	return crm.search({ ...args, query: required(args.query) });
}

async function ingestBatch<T>(
	crm: CrmStore,
	files: readonly T[],
	importOne: (file: T) => Promise<ImportResult>,
	signal?: AbortSignal,
) {
	const kept = [];
	const total = { seen: 0, imported: 0, duplicates: 0, failed: 0 };
	for (const file of files) {
		signal?.throwIfAborted();
		const result = await importOne(file);
		for (const field of ["seen", "imported", "duplicates", "failed"] as const) total[field] += result[field];
		if (kept.length < 20) kept.push(result);
	}
	return { total, services: markServices(crm), fileCount: files.length, files: kept };
}

function ingestFiles(crm: CrmStore, files: string[], base: string, signal?: AbortSignal) {
	return ingestBatch(crm, files, (file) => importFile(crm, file, signal, relative(base, file)), signal);
}

/** The worker checks mention provenance; this boundary rechecks every batch limit before inserting any mail. */
export function importUploads(crm: CrmStore, batch: UploadBatch, signal?: AbortSignal) {
	const identities = new Set(crm.identities());
	if (!identities.size) throw new Error("Register your own email addresses before importing mail");
	const files = validateUploadBatch(batch);
	let offset = 0;
	return ingestBatch(
		crm,
		files,
		({ name, size, metadata }) => {
			const end = offset + size;
			const raw = batch.data.subarray(offset, end);
			offset = end;
			return importUploadBytes(crm, raw, name, identities, metadata, signal);
		},
		signal,
	);
}

export async function importMail(crm: CrmStore, root: string, { path }: Args<"importMail">, signal?: AbortSignal) {
	if (!crm.identities().length) throw new Error("Register your own email addresses before importing mail");
	const folder = join(root, "imports");
	return ingestFiles(crm, stagedFiles(folder, nonblank(path), signal), folder, signal);
}

export async function graphSync(crm: CrmStore, root: string, args: Args<"graphSync">, signal?: AbortSignal) {
	const apply = args.apply === true;
	const graph = join(root, "graph");
	const exported = await syncGraphMail("graph.json", {
		root: graph,
		apply,
		signal,
		requireIdentity: apply && !crm.identities().length,
		beforeExport: apply
			? (selectionHash, selected) => {
					if (selected > GRAPH_PREVIEW_LIMIT)
						throw new Error(
							`More than ${GRAPH_PREVIEW_LIMIT} Graph messages matched. Ask the server operator to narrow the selection before applying.`,
						);
					verifyPreview(args.previewHash, selectionHash);
				}
			: undefined,
	});
	const {
		apply: applied,
		identities,
		selected,
		byScope,
		exported: written,
		skipped,
		failed,
		files,
		failures,
		preview,
		manifestPath,
		previewHash,
	} = exported;
	const safeExport = {
		apply: applied,
		identities,
		selected,
		byScope,
		exported: written,
		skipped,
		failed,
		failures,
		preview,
		previewHash,
		previewTruncated: selected > preview.length,
		manifest: relative(graph, manifestPath),
	};
	if (!apply)
		return {
			...safeExport,
			note: safeExport.previewTruncated
				? `No MIME downloaded or imported. Ask the operator to narrow the selection to ${GRAPH_PREVIEW_LIMIT} messages or fewer before applying.`
				: "No MIME downloaded or imported. Review the selection before applying.",
		};
	if (exported.failed)
		return { export: safeExport, imported: false, note: "Some MIME exports failed. Nothing was imported." };
	signal?.throwIfAborted();
	for (const address of exported.identities) registerIdentity(crm, { address, label: "Graph sync" });
	return { export: safeExport, import: await ingestFiles(crm, files, graph, signal) };
}

export async function reindex(crm: CrmStore, signal?: AbortSignal) {
	const identities = new Set(crm.identities());
	const count = await crm.reindex(async (bytes, upload) => {
		const parsed = await parseMessage(bytes, { identities, sessionUpload: upload !== undefined });
		return upload?.metadata ? mergeUploadMetadata(parsed, upload.metadata, identities).derived : parsed;
	}, signal);
	return { reindexed: count, services: markServices(crm) };
}
