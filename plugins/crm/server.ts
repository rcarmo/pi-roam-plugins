// Native thing admission gates every call. SQLite stays on the server and is opened for one call at a time.
import {
	type Caller,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	defineFacet,
	forbidden,
	int,
	invalid,
	type JsonValue,
	method,
	nul,
	obj,
	oneOf,
	type PiRoamPrincipal,
	type Self,
	type Static,
	str,
	union,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerOf, givesTo, ServerRuntime, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { archiveDirectory, archiveErrorText, confinedPath } from "./archive-paths.ts";
import {
	ArchiveId,
	ArchiveKind,
	ContactKind,
	OrgKindThing,
	type PinInput,
	PinState,
	type RowTarget,
} from "./contract.ts";
import { CrmStore } from "./crm-store.ts";
import { MailBrowse } from "./mail-browse.ts";
import * as op from "./operations.ts";
import { crmPlugin } from "./plugin.ts";

const EMPTY_LINK = null;
const LinkKey = crmPlugin.local("link-key", {
	version: 1,
	params: {},
	members: {
		key: method(
			obj({ archive: ArchiveId, kind: oneOf("contact", "org"), row: int({ min: 1 }) }),
			union([str(), nul()]),
		),
	},
});
const ContactLink = crmPlugin.thingValue(ContactKind, "contact-link", {
	version: 1,
	schema: union([PinState, nul()]),
	empty: EMPTY_LINK,
});
const OrgLink = crmPlugin.thingValue(OrgKindThing, "org-link", {
	version: 1,
	schema: union([PinState, nul()]),
	empty: EMPTY_LINK,
});

type BookPath = () => string;
type RecordKind = "contact" | "org";
type RecordLink = Static<typeof PinInput>;

async function withBook<T>(
	book: BookPath,
	ctx: Context,
	call: (store: CrmStore, root: string) => T | Promise<T>,
): Promise<T> {
	ctx.abortSignal?.throwIfAborted();
	try {
		const root = book();
		const path = confinedPath(root, "crm.sqlite", true);
		const crm = new CrmStore(path);
		try {
			const answer = await call(crm, root);
			ctx.abortSignal?.throwIfAborted();
			return answer;
		} finally {
			crm.close();
		}
	} catch (error) {
		ctx.abortSignal?.throwIfAborted();
		throw invalid("args", archiveErrorText(error));
	}
}

function result(value: unknown): { data: JsonValue } {
	// Row projections contain SQLite scalars; raw BLOBs never cross this boundary.
	return { data: JSON.parse(JSON.stringify(value ?? null)) as JsonValue };
}

function bookMethod<A, T>(book: BookPath, call: (crm: CrmStore, args: A) => T) {
	return (args: A, ctx: Context) => withBook(book, ctx, (crm) => call(crm, args));
}

function report<A>(book: BookPath, call: (crm: CrmStore, args: A) => unknown) {
	return bookMethod(book, (crm, args: A) => result(call(crm, args)));
}

function record(crm: CrmStore, kind: RecordKind, { row, key }: Static<typeof RowTarget>) {
	const current = crm.recordKey(kind, row);
	if (current === null || (key !== undefined && key !== current)) return null;
	return kind === "contact"
		? crm.db.query<unknown, [number]>("SELECT * FROM contacts WHERE id = ?").get(row)
		: crm.db.query<unknown, [number]>("SELECT * FROM orgs WHERE id = ?").get(row);
}

function archiveReadable(
	self: Pick<Self, "get" | "derive">,
	link: Watchable<Static<typeof PinState> | null>,
	workspace: WorkspaceId,
	caller: Caller,
) {
	if (caller.kind === "server") return constant(true);
	return self.derive([link, givesTo(self, workspace, caller)], ([target, grants]) => {
		const answer = target ? grants[target.archive] : undefined;
		return answer?.kind === ArchiveKind.name && answer.ticks.includes("read");
	});
}

export default defineFacet((host) => {
	const graphInProgress = new Set<ArchiveId>();
	host.serve(LinkKey, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		return {
			key: ({ archive, kind, row }, ctx) =>
				withBook(
					() => archiveDirectory(runtime.value.dataDir, archive),
					ctx,
					(crm) => crm.recordKey(kind, row),
				),
		};
	});
	thingServer(host, ArchiveKind, {
		accepts: { 1: {}, 2: {} },
		implement: ({ thing, workspace, caller, self }) => {
			const runtime = self.registry(ServerRuntime);
			const book = () => archiveDirectory(runtime.value.dataDir, thing);
			// The Thing gates each method. Check the same grant again after asynchronous MIME
			// parsing too, so no result is released if permission was withdrawn in flight.
			const browse =
				<A, T>(call: (mail: MailBrowse, args: A) => T) =>
				async (args: A, ctx: Ctx<PiRoamPrincipal>): Promise<Awaited<T>> => {
					await admitted(workspace, thing, caller, ctx);
					const answer = await withBook(book, ctx, (crm) =>
						call(new MailBrowse(crm, JSON.stringify([workspace, thing])), args),
					);
					await admitted(workspace, thing, caller, ctx);
					ctx.abortSignal?.throwIfAborted();
					return answer;
				};
			return {
				browseMessages: browse((mail, args: Parameters<MailBrowse["search"]>[0]) => mail.search(args)),
				browseContactMail: browse((mail, args: Parameters<MailBrowse["contact"]>[0]) => mail.contact(args)),
				browseThread: browse((mail, args: Parameters<MailBrowse["thread"]>[0]) => mail.thread(args)),
				browseBody: browse((mail, args: Parameters<MailBrowse["body"]>[0]) => mail.body(args)),
				browseAttachments: browse((mail, args: Parameters<MailBrowse["files"]>[0]) => mail.files(args)),
				browseAttachment: browse((mail, args: Parameters<MailBrowse["file"]>[0]) => mail.file(args)),
				stats: bookMethod(book, op.stats),
				stages: async () => result(op.stages()),
				identities: bookMethod(book, (crm) => ({ identities: crm.identities() })),
				registerIdentity: bookMethod(book, op.registerIdentity),
				brief: report(book, op.brief),
				due: report(book, op.due),
				next: report(book, op.next),
				roster: report(book, op.roster),
				thread: report(book, op.thread),
				search: report(book, op.search),
				findContact: report(book, op.findContact),
				findOrg: report(book, op.findOrg),
				putContact: report(book, op.putContact),
				putOrg: report(book, op.putOrg),
				pipelines: report(book, op.pipelines),
				putPipeline: report(book, op.putPipeline),
				snooze: report(book, op.snooze),
				contactRecord: report(book, (crm, args: Static<typeof RowTarget>) => record(crm, "contact", args)),
				orgRecord: report(book, (crm, args: Static<typeof RowTarget>) => record(crm, "org", args)),
				triage: report(book, op.triage),
				applyTriage: report(book, op.applyTriage),
				duplicates: report(book, op.duplicates),
				applyDuplicates: report(book, op.applyDuplicates),
				orgs: report(book, op.orgs),
				applyOrgs: report(book, op.applyOrgsInArchive),
				messages: report(book, op.messages),
				applyMessages: report(book, op.applyMessages),
				dropPreview: report(book, op.dropPreview),
				drop: report(book, op.drop),
				forgetPreview: report(book, op.forgetPreview),
				forget: report(book, op.forget),
				raw: bookMethod(book, op.raw),
				attachments: (args, ctx) => withBook(book, ctx, (crm) => op.attachments(crm, args)),
				attachment: (args, ctx) => withBook(book, ctx, (crm) => op.attachment(crm, args)),
				importMail: (args, ctx) =>
					withBook(book, ctx, async (crm, root) => result(await op.importMail(crm, root, args, ctx.abortSignal))),
				importUploads: (args, ctx) => {
					if (caller.kind !== "agent") throw forbidden("Only session agents can import CRM uploads");
					return withBook(book, ctx, async (crm) => result(await op.importUploads(crm, args, ctx.abortSignal)));
				},
				graphSync: async (args, ctx) => {
					if (graphInProgress.has(thing))
						throw invalid("args", "A Graph sync is already running for this archive");
					graphInProgress.add(thing);
					try {
						return await withBook(book, ctx, async (crm, root) =>
							result(await op.graphSync(crm, root, args, ctx.abortSignal)),
						);
					} finally {
						graphInProgress.delete(thing);
					}
				},
				reindex: (_args, ctx) => withBook(book, ctx, async (crm) => result(await op.reindex(crm, ctx.abortSignal))),
			};
		},
	});

	async function admitted(workspace: WorkspaceId, archive: ArchiveId, caller: Caller, ctx: Ctx<PiRoamPrincipal>) {
		const answer = await (await ctx.get(Things, {})).answerOf(
			{ workspace, thing: archive, callerKey: callerKeyOf(caller) },
			ctx,
		);
		if (answer?.kind !== ArchiveKind.name || (caller.kind !== "server" && !answer.ticks.includes("read"))) {
			throw forbidden("rcarmo.crm: this archive is not readable from the record's workspace");
		}
	}

	async function bind(
		kind: RecordKind,
		link: RecordLink,
		workspace: WorkspaceId,
		caller: Caller,
		ctx: Ctx<PiRoamPrincipal>,
	) {
		await admitted(workspace, link.archive, caller, ctx);
		const key = await (await ctx.get(LinkKey, {})).key({ ...link, kind }, ctx);
		if (key === null) throw invalid("args", "CRM record not found");
		return { ...link, key };
	}

	async function readRecord(
		kind: RecordKind,
		link: Static<typeof PinState> | null,
		workspace: WorkspaceId,
		caller: Caller,
		ctx: Ctx<PiRoamPrincipal>,
	) {
		if (!link) return result(null);
		await admitted(workspace, link.archive, caller, ctx);
		// Use the original admitted reference, not a server-privileged read, to recheck the grant at the call.
		const ref = await ctx.get(ArchiveKind.contract, { workspace, thing: link.archive });
		const read = kind === "contact" ? ref.contactRecord : ref.orgRecord;
		if (!read) throw forbidden("rcarmo.crm: archive Read was withdrawn");
		return read({ row: link.row, key: link.key }, ctx);
	}

	thingServer(host, ContactKind, {
		values: [ContactLink],
		making: async ({ input, by, workspace, thing }, ctx) => {
			await ContactLink.start(thing, await bind("contact", input, workspace, callerOf(by), ctx), ctx);
		},
		implement: ({ thing, workspace, caller, self }) => {
			const link = ContactLink.at(self, thing);
			return {
				archiveReadable: () => archiveReadable(self, link.value, workspace, caller),
				record: (_args, ctx) => readRecord("contact", link.value.value, workspace, caller, ctx),
			};
		},
	});
	thingServer(host, OrgKindThing, {
		values: [OrgLink],
		making: async ({ input, by, workspace, thing }, ctx) => {
			await OrgLink.start(thing, await bind("org", input, workspace, callerOf(by), ctx), ctx);
		},
		implement: ({ thing, workspace, caller, self }) => {
			const link = OrgLink.at(self, thing);
			return {
				archiveReadable: () => archiveReadable(self, link.value, workspace, caller),
				record: (_args, ctx) => readRecord("org", link.value.value, workspace, caller, ctx),
			};
		},
	});
});
