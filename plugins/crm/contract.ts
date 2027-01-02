// A workspace's archive is the authority for its CRM data. Record things link to rows without copying them.
import {
	arr,
	bool,
	bytes,
	editor,
	type IdOf,
	int,
	type JsonValue,
	lit,
	map,
	method,
	num,
	obj,
	oneOf,
	opt,
	participant,
	type Schema,
	str,
	union,
	unknown,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_INDEX, MAX_ATTACHMENT_LIST_LIMIT } from "./limits.ts";
import {
	ContactMail,
	ContactMailInput,
	MailBody,
	MailBodyInput,
	MailFile,
	MailFileInput,
	MailFilesInput,
	MailFilesPage,
	MailSearchInput,
	MailSearchPage,
	MailThreadInput,
	MailThreadPage,
} from "./mail-browse-contract.ts";
import { messages } from "./messages.ts";
import { crmPlugin } from "./plugin.ts";
import { UploadBatch } from "./upload-batch.ts";

const Empty = obj({});
const Approval = { apply: lit(true) };
export const PreviewHash = str({ pattern: "^[a-f0-9]{64}$" });
const Reviewed = { ...Approval, previewHash: PreviewHash };
const Text = str({ max: 4096 });
const Query = str({ min: 1, max: 512 });
const RowId = int({ min: 1, max: Number.MAX_SAFE_INTEGER });
const Limit = opt(int({ min: 1, max: 500 }));
const Kind = oneOf("job", "review", "engagement");
const OrgKind = oneOf("company", "search_firm", "vendor", "client", "publication");
const Status = oneOf("unreviewed", "active", "cold", "blocked");
const Json = unknown() as Schema<JsonValue>;
const Scope = { org: opt(Text), orgKind: opt(OrgKind) };
const FollowUp = { ...Scope, staleDays: opt(num({ min: 0, max: 36_500 })), limit: Limit };
const ContactEdit = {
	...Scope,
	email: opt(Text),
	role: opt(Text),
	tier: opt(Text),
	status: opt(Status),
	contactKind: opt(oneOf("person", "service")),
	notes: opt(Text),
};
const PipelineEdit = {
	stage: opt(Text),
	ref: opt(Text),
	notes: opt(Text),
	meta: opt(map(Json)),
	contactId: opt(RowId),
	role: opt(Text),
};

export const Stats = obj({ orgs: int(), contacts: int(), messages: int(), pipelines: int(), archiveBytes: int() });
export const Result = obj({ data: Json });
export const Raw = obj({ id: RowId, bytes: int(), text: str(), truncated: bool() });
export const RowTarget = obj({ row: RowId, key: opt(str({ max: 64 })) });

const attachmentFields = {
	index: int({ min: 0, max: MAX_ATTACHMENT_INDEX }),
	name: str({ min: 1, max: 255 }),
	mimeType: str({ min: 1, max: 255 }),
	bytes: int({ min: 0 }),
	sha256: str({ pattern: "^[a-f0-9]{64}$" }),
	disposition: opt(str({ min: 1, max: 255 })),
	related: opt(bool()),
};
export const AttachmentInfo = obj(attachmentFields);
export const Attachment = obj({
	messageId: RowId,
	...attachmentFields,
	data: opt(bytes({ max: MAX_ATTACHMENT_BYTES })),
});
export const AttachmentList = obj({
	messageId: RowId,
	attachments: arr(AttachmentInfo, { max: MAX_ATTACHMENT_LIST_LIMIT }),
	total: int({ min: 0 }),
	truncated: bool(),
});

// Schema per operation, used on both sides of the tool and kind boundary.
export const input = {
	stats: Empty,
	stages: Empty,
	identities: Empty,
	registerIdentity: obj({ address: Query, label: opt(Text) }),
	brief: union([obj({ query: Query }), obj({ contactId: RowId })]),
	due: obj({ ...FollowUp, replied: opt(bool()) }),
	next: obj({ ...FollowUp, tier: opt(Text) }),
	roster: obj({
		...Scope,
		status: opt(Status),
		tier: opt(Text),
		query: opt(Query),
		groupBy: opt(oneOf("contact", "org")),
		includeServices: opt(bool()),
		limit: Limit,
	}),
	thread: obj({
		contactId: opt(RowId),
		query: opt(Query),
		messageId: opt(RowId),
		limit: Limit,
		chars: opt(int({ min: 1, max: 20_000 })),
	}),
	search: obj({
		query: Query,
		field: opt(oneOf("all", "subject", "body", "address")),
		includeBulk: opt(bool()),
		limit: Limit,
	}),
	findContact: obj({ query: Query, limit: Limit }),
	findOrg: obj({ query: opt(Query), limit: Limit }),
	putContact: union([
		obj({ contactId: RowId, name: opt(Text), ...ContactEdit }),
		obj({ name: Query, ...ContactEdit }),
	]),
	putOrg: obj({ name: Query, kind: opt(OrgKind), tier: opt(Text), notes: opt(Text), domain: opt(Text) }),
	pipelines: obj({ kind: opt(Kind), limit: Limit }),
	putPipeline: union([
		obj({ pipelineId: RowId, ...PipelineEdit }),
		obj({ kind: Kind, title: Query, ...Scope, ...PipelineEdit }),
	]),
	snooze: union([
		obj({ org: Query, until: Query, notes: opt(Text) }),
		obj({ contactId: RowId, until: Query, notes: opt(Text) }),
		obj({ query: Query, until: Query, notes: opt(Text) }),
	]),
	triage: obj({ status: opt(Status), limit: Limit }),
	applyTriage: obj({ ...Reviewed, status: opt(Status), limit: Limit }),
	duplicates: obj({ limit: Limit }),
	applyDuplicates: obj({ ...Reviewed, limit: Limit }),
	orgs: obj({ limit: Limit }),
	applyOrgs: obj({ ...Reviewed, limit: Limit }),
	messages: obj({ limit: Limit }),
	applyMessages: obj({ ...Reviewed, limit: Limit }),
	dropPreview: obj({ messageId: RowId }),
	drop: obj({ ...Reviewed, messageId: RowId }),
	forgetPreview: union([obj({ query: Query }), obj({ contactId: RowId })]),
	forget: obj({ ...Reviewed, contactId: RowId }),
	raw: obj({ messageId: RowId }),
	attachments: obj({
		messageId: RowId,
		limit: opt(int({ min: 1, max: MAX_ATTACHMENT_LIST_LIMIT })),
	}),
	attachment: obj({
		messageId: RowId,
		attachmentIndex: int({ min: 0, max: MAX_ATTACHMENT_INDEX }),
		includeData: opt(bool()),
	}),
	importMail: obj({ path: opt(str({ max: 1024 })) }),
	graphSync: union([obj({ apply: opt(lit(false)) }), obj(Reviewed)]),
	reindex: Empty,
};

const INGEST = ["write", "registerIdentity", "importMail", "graphSync", "reindex"] as const;
const ARCHIVE_READ = [
	"stats",
	"stages",
	"identities",
	"brief",
	"due",
	"next",
	"roster",
	"thread",
	"search",
	"findContact",
	"findOrg",
	"pipelines",
	"contactRecord",
	"orgRecord",
	"triage",
	"duplicates",
	"orgs",
	"messages",
	"dropPreview",
	"forgetPreview",
	"raw",
	"attachments",
	"attachment",
] as const;
const ArchiveKindV1 = crmPlugin.thing("archive", {
	version: 1,
	make: { atLeast: editor, for: "people" },
	methods: {
		stats: method(input.stats, Stats),
		stages: method(input.stages, Result),
		identities: method(input.identities, obj({ identities: arr(str()) })),
		registerIdentity: method(input.registerIdentity, obj({ identities: arr(str()) })),
		brief: method(input.brief, Result),
		due: method(input.due, Result),
		next: method(input.next, Result),
		roster: method(input.roster, Result),
		thread: method(input.thread, Result),
		search: method(input.search, Result),
		findContact: method(input.findContact, Result),
		findOrg: method(input.findOrg, Result),
		putContact: method(input.putContact, Result),
		putOrg: method(input.putOrg, Result),
		pipelines: method(input.pipelines, Result),
		putPipeline: method(input.putPipeline, Result),
		snooze: method(input.snooze, Result),
		contactRecord: method(RowTarget, Result),
		orgRecord: method(RowTarget, Result),
		triage: method(input.triage, Result),
		applyTriage: method(input.applyTriage, Result),
		duplicates: method(input.duplicates, Result),
		applyDuplicates: method(input.applyDuplicates, Result),
		orgs: method(input.orgs, Result),
		applyOrgs: method(input.applyOrgs, Result),
		messages: method(input.messages, Result),
		applyMessages: method(input.applyMessages, Result),
		dropPreview: method(input.dropPreview, Result),
		drop: method(input.drop, Result),
		forgetPreview: method(input.forgetPreview, Result),
		forget: method(input.forget, Result),
		raw: method(input.raw, Raw),
		attachments: method(input.attachments, AttachmentList),
		attachment: method(input.attachment, Attachment),
		importMail: method(input.importMail, Result),
		graphSync: method(input.graphSync, Result),
		reindex: method(input.reindex, Result),
	},
	ticks: {
		read: {
			label: messages.message("read"),
			atLeast: viewer,
			gives: ARCHIVE_READ,
		},
		write: {
			label: messages.message("write"),
			atLeast: participant,
			gives: [
				"read",
				"putContact",
				"putOrg",
				"putPipeline",
				"snooze",
				"applyTriage",
				"applyDuplicates",
				"applyOrgs",
			],
		},
		ingest: {
			label: messages.message("ingest"),
			atLeast: participant,
			gives: INGEST,
		},
		remove: {
			label: messages.message("remove"),
			atLeast: editor,
			gives: ["read", "drop", "forget", "applyMessages"],
		},
		manage: {
			label: messages.message("manage"),
			atLeast: editor,
			for: "people",
			gives: ["ingest", "remove"],
		},
	},
});

const ArchiveKindV2 = ArchiveKindV1.evolve((e) =>
	e.addMethod("importUploads", UploadBatch, Result).changeTick("ingest", { gives: [...INGEST, "importUploads"] }),
);

const MAIL_READ = [
	"browseMessages",
	"browseContactMail",
	"browseThread",
	"browseBody",
	"browseAttachments",
	"browseAttachment",
] as const;
export const ArchiveKind = ArchiveKindV2.evolve((e) =>
	e
		.addMethod("browseMessages", MailSearchInput, MailSearchPage)
		.addMethod("browseContactMail", ContactMailInput, ContactMail)
		.addMethod("browseThread", MailThreadInput, MailThreadPage)
		.addMethod("browseBody", MailBodyInput, MailBody)
		.addMethod("browseAttachments", MailFilesInput, MailFilesPage)
		.addMethod("browseAttachment", MailFileInput, MailFile)
		.changeTick("read", { gives: [...ARCHIVE_READ, ...MAIL_READ] }),
);

export type ArchiveId = IdOf<typeof ArchiveKind>;
export const ArchiveId = str<ArchiveId>();
export const PinInput = obj({ archive: ArchiveId, row: RowId });
export const PinState = obj({ archive: ArchiveId, row: RowId, key: str() });

export const ContactKind = crmPlugin.thing("contact", {
	version: 1,
	make: { atLeast: editor },
	input: PinInput,
	state: { archiveReadable: bool() },
	methods: { record: method(Empty, Result) },
	ticks: { read: { label: messages.message("readRecord"), atLeast: viewer, gives: ["record", "archiveReadable"] } },
});
export type ContactId = IdOf<typeof ContactKind>;
export const ContactId = str<ContactId>();

export const OrgKindThing = crmPlugin.thing("org", {
	version: 1,
	make: { atLeast: editor },
	input: PinInput,
	state: { archiveReadable: bool() },
	methods: { record: method(Empty, Result) },
	ticks: { read: { label: messages.message("readRecord"), atLeast: viewer, gives: ["record", "archiveReadable"] } },
});
export type OrgId = IdOf<typeof OrgKindThing>;
export const OrgId = str<OrgId>();

export const ArchiveView = crmPlugin.view("browse");
