// Exercise the real plugin facets, SQLite archive, Thing admissions and a Code Mode call.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type IdOf,
	type JsonObject,
	type JsonValue,
	type ThingKind,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	type ConversationKey,
	conversationKey,
	type ExpandedMention,
	type InputAuthor,
} from "@earendil-works/pi-roam/v1/harness";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	CODEMODE_TOOL_NAME,
	type EntryId,
	envPathsOn,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	piEnvDaemons,
	ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { Hydra, type HydraId } from "../../hydra/contract.ts";
import { slotOf } from "../../hydra/invite.ts";
import { type ArchiveId, ArchiveKind, ContactKind, OrgKindThing } from "../contract.ts";
import { CrmStore } from "../crm-store.ts";
import { MAX_UPLOAD_BATCH_BYTES, MAX_UPLOAD_FILE_BYTES } from "../limits.ts";
import { crmPlugin } from "../plugin.ts";

import { stageCrm } from "./crm-fixture.ts";

let root: string;
const MIME =
	"From: Elin Example <elin@example.com>\r\nTo: me@example.net\r\nMessage-ID: <synthetic@example.com>\r\nSubject: Test role\r\n\r\nOriginal text.\r\n";
const ATTACHMENT_BYTES = new Uint8Array([0, 1, 2, 3, 254, 255]);
const ATTACHMENT_MIME = [
	"From: Elin Example <elin@example.com>",
	"To: me@example.net",
	"Message-ID: <attachment@example.com>",
	"Subject: Attachment transport",
	"MIME-Version: 1.0",
	'Content-Type: multipart/mixed; boundary="server-bound"',
	"",
	"--server-bound",
	"Content-Type: text/plain; charset=utf-8",
	"",
	"Body",
	"--server-bound",
	"Content-Type: application/octet-stream",
	'Content-Disposition: attachment; filename="report.bin"',
	"Content-Transfer-Encoding: base64",
	"",
	Buffer.from(ATTACHMENT_BYTES).toString("base64"),
	"--server-bound--",
	"",
].join("\r\n");
let server: TestServer;
let pi: WorkspaceId;

before(async () => {
	root = await stageCrm();
	server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);
	pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
});
after(async () => {
	try {
		await server?.close(context);
	} finally {
		if (root) await rm(root, { recursive: true, force: true });
	}
});

async function make<K extends ThingKind>(
	kind: K,
	name: string,
	input: JsonValue = {},
	workspace = pi,
): Promise<IdOf<K>> {
	const things = await thingsStore(server.host, context);
	const thing = await things.make(
		{ kind: kind.name, workspace, name, input, by: { kind: "plugin", plugin: crmPlugin.name } },
		context,
	);
	// The trusted store checks and makes exactly the requested kind above.
	return thing as IdOf<K>;
}

it("stores original mail, reads it in another call and keeps archives separate", async () => {
	const archive = await make(ArchiveKind, "Mail archive");
	const separate = await make(ArchiveKind, "Empty archive");
	const principal = await owner(server, context);
	const client = await server.client(principal, context);
	await client.root(async (ctx) => {
		const crm = await ctx.get(ArchiveKind.contract, { workspace: pi, thing: archive });
		const other = await ctx.get(ArchiveKind.contract, { workspace: pi, thing: separate });
		const paths = {
			database: join(server.dataDir, "crm", archive, "crm.sqlite"),
			imports: join(server.dataDir, "crm", archive, "imports"),
		};
		assert.equal(paths.database, join(server.dataDir, "crm", archive, "crm.sqlite"));
		assert.equal("locations" in crm, false);
		await mkdir(paths.imports, { recursive: true });
		await writeFile(join(paths.imports, "source.eml"), MIME);
		await symlink("source.eml", join(paths.imports, "alias.eml"));
		await writeFile(join(paths.imports, "unrelated.txt"), "not mail");
		await assert.rejects(crm.importMail!({}, ctx), /Register your own/);
		await crm.registerIdentity!({ address: "me@example.net" }, ctx);
		await assert.rejects(crm.importMail!({ path: "../crm.sqlite" }, ctx), /must stay inside/);
		await assert.rejects(crm.importMail!({ path: "alias.eml" }, ctx), /regular files/);
		await assert.rejects(crm.importMail!({ path: "unrelated.txt" }, ctx), /No .eml or mbox/);
		await assert.rejects(crm.importMail!({ path: "unrelated.txt/private.eml" }, ctx), (error: Error) => {
			assert.match(error.message, /Ask the server operator to check/);
			assert.doesNotMatch(error.message, /unrelated.txt|private.eml|ENOTDIR/);
			assert.ok(!error.message.includes(server.dataDir));
			return true;
		});
		const imported = await crm.importMail!({}, ctx);
		assert.deepEqual((imported.data as JsonObject).total, { seen: 1, imported: 1, duplicates: 0, failed: 0 });
		const second = await crm.importMail!({}, ctx);
		assert.deepEqual((second.data as JsonObject).total, { seen: 1, imported: 0, duplicates: 1, failed: 0 });
		assert.deepEqual(await crm.raw!({ messageId: 1 }, ctx), {
			id: 1,
			bytes: Buffer.byteLength(MIME),
			text: MIME,
			truncated: false,
		});
		assert.equal((await crm.stats!({}, ctx)).contacts, 1);
		assert.equal((await other.stats!({}, ctx)).messages, 0);
		assert.equal((await readFile(paths.database)).subarray(0, 15).toString(), "SQLite format 3");
	}, context);
});

it("admits bounded attachment metadata and exact binary bytes to archive readers", async () => {
	const archive = await make(ArchiveKind, "Attachment archive");
	const principal = await owner(server, context);
	const client = await server.client(principal, context);
	const viewer = await person(server, { name: "Attachment viewer", in: [pi], role: "viewer" }, context);
	const viewerClient = await server.client(viewer, context);
	await client.root(async (ctx) => {
		const crm = await ctx.get(ArchiveKind.contract, { workspace: pi, thing: archive });
		const paths = {
			imports: join(server.dataDir, "crm", archive, "imports"),
		};
		await mkdir(paths.imports, { recursive: true });
		await writeFile(join(paths.imports, "attachment.eml"), ATTACHMENT_MIME);
		await crm.registerIdentity!({ address: "me@example.net" }, ctx);
		await crm.importMail!({}, ctx);
		const listed = await crm.attachments!({ messageId: 1 }, ctx);
		assert.equal(listed.total, 1);
		assert.equal(listed.attachments[0]?.name, "report.bin");
		assert.equal(listed.attachments[0]?.bytes, ATTACHMENT_BYTES.byteLength);
		const metadata = await crm.attachment!({ messageId: 1, attachmentIndex: 0, includeData: false }, ctx);
		assert.equal(metadata.data, undefined);
		const downloaded = await crm.attachment!({ messageId: 1, attachmentIndex: 0 }, ctx);
		assert.deepEqual(downloaded.data, ATTACHMENT_BYTES);

		await viewerClient.root(async (viewerCtx) => {
			const ref = await viewerCtx.get(ArchiveKind.contract, { workspace: pi, thing: archive });
			assert.equal((await ref.attachments!({ messageId: 1 }, viewerCtx)).total, 1);
			assert.deepEqual(
				(await ref.attachment!({ messageId: 1, attachmentIndex: 0 }, viewerCtx)).data,
				ATTACHMENT_BYTES,
			);
		}, context);
		const things = await thingsStore(server.host, context);
		await things.setRole(
			{
				workspace: pi,
				thing: archive,
				party: { kind: "person", person: viewer.person },
				role: "none",
				source: { kind: "plugin", plugin: crmPlugin.name },
				by: { kind: "plugin", plugin: crmPlugin.name },
			},
			context,
		);
		await viewerClient.root(async (viewerCtx) => {
			await assert.rejects(
				viewerCtx.get(ArchiveKind.contract, { workspace: pi, thing: archive }),
				/nothing given here|not readable/,
			);
		}, context);
	}, context);
});

it("binds Browse message and attachment references to the held archive and revokes existing reads", async () => {
	const first = await make(ArchiveKind, "First Browse archive");
	const second = await make(ArchiveKind, "Second Browse archive");
	for (const archive of [first, second]) {
		const path = join(server.dataDir, "crm", archive);
		await mkdir(path, { recursive: true });
		const store = new CrmStore(join(path, "crm.sqlite"));
		try {
			assert.equal(
				store.putRaw(Buffer.from(ATTACHMENT_MIME), {
					subject: "Attachment transport",
					bodyText: "One fixture body",
					hasAttachments: true,
				}).id,
				1,
			);
		} finally {
			store.close();
		}
	}
	const viewer = await person(server, { name: "Browse archive viewer", in: [pi], role: "viewer" }, context);
	const client = await server.client(viewer, context);
	await client.root(async (ctx) => {
		const one = await ctx.get(ArchiveKind.contract, { workspace: pi, thing: first });
		const other = await ctx.get(ArchiveKind.contract, { workspace: pi, thing: second });
		const search = { query: "fixture", field: "body" as const, includeBulk: false };
		const start = await one.browseMessages!(search, ctx);
		const ref = start.items[0]!.header.ref;
		const elsewhere = (await other.browseMessages!(search, ctx)).items[0]!.header.ref;
		assert.equal(ref.id, elsewhere.id);
		assert.notEqual(ref.revision, elsewhere.revision);
		assert.equal(one.putContact, undefined);
		assert.equal(one.importUploads, undefined);
		assert.equal((await one.stats!({}, ctx)).messages, 1);
		assert.deepEqual((await one.browseThread!({ seed: ref }, ctx)).items, [start.items[0]!.header]);
		assert.deepEqual(await one.browseBody!({ ref, format: "plain" }, ctx), {
			kind: "plain",
			text: "One fixture body",
			truncated: false,
		});
		await assert.rejects(other.browseThread!({ seed: ref }, ctx), /changed or was not found/);
		await assert.rejects(other.browseAttachments!({ ref }, ctx), /changed or was not found/);
		await assert.rejects(one.browseMessages!({ ...search, limit: 26 }, ctx));
		const meta = (await one.browseAttachments!({ ref }, ctx)).items[0]!;
		assert.equal("data" in meta, false);
		const target = { ref, index: meta.index, sha256: meta.sha256, purpose: "download" as const };
		assert.deepEqual(await one.browseAttachment!(target, ctx), {
			kind: "download",
			name: "report.bin",
			data: ATTACHMENT_BYTES,
		});
		const things = await thingsStore(server.host, context);
		await things.setRole(
			{
				workspace: pi,
				thing: first,
				party: { kind: "person", person: viewer.person },
				role: "none",
				source: { kind: "plugin", plugin: crmPlugin.name },
				by: { kind: "plugin", plugin: crmPlugin.name },
			},
			context,
		);
		await assert.rejects(
			one.browseMessages!(search, ctx),
			/forbidden|not readable|nothing given|withdrawn|not granted/i,
		);
		await assert.rejects(
			one.browseAttachment!(target, ctx),
			/forbidden|not readable|nothing given|withdrawn|not granted/i,
		);
		assert.equal((await other.browseMessages!(search, ctx)).items.length, 1);
	}, context);
});

it("retains archive records across a restart and does not give a Viewer write or staging paths", async () => {
	const archive = await make(ArchiveKind, "Restart archive");
	await server.host.root(async (ctx) => {
		const ref = await ctx.get(ArchiveKind.contract, { workspace: pi, thing: archive });
		await ref.putContact!({ name: "Ari Example", email: "ari@example.com" }, ctx);
	}, context);
	server = await server.restart(context);
	const viewer = await person(server, { name: "Viewer", in: [pi], role: "viewer" }, context);
	const client = await server.client(viewer, context);
	await client.root(async (ctx) => {
		const ref = await ctx.get(ArchiveKind.contract, { workspace: pi, thing: archive });
		assert.equal((await ref.stats!({}, ctx)).contacts, 1);
		assert.equal("locations" in ref, false);
		assert.equal(ref.putContact, undefined);
		assert.equal(ref.drop, undefined);
	}, context);
});

it("checks archive Read through a linked record and never retargets a deleted row", async () => {
	const archive = await make(ArchiveKind, "Linked records");
	await server.host.root(async (ctx) => {
		const ref = await ctx.get(ArchiveKind.contract, { workspace: pi, thing: archive });
		await ref.putContact!({ name: "Elin Example" }, ctx);
		await ref.putOrg!({ name: "Acme Example" }, ctx);
	}, context);
	const contact = await make(ContactKind, "Linked contact", { archive, row: 1 });
	const org = await make(OrgKindThing, "Linked org", { archive, row: 1 });
	const viewer = await person(server, { name: "Link reader", in: [pi], role: "viewer" }, context);
	const client = await server.client(viewer, context);
	await client.root(async (ctx) => {
		const linked = await ctx.get(ContactKind.contract, { workspace: pi, thing: contact });
		const organisation = await ctx.get(OrgKindThing.contract, { workspace: pi, thing: org });
		assert.equal(((await linked.record!({}, ctx)).data as JsonObject).name, "Elin Example");
		assert.equal(((await organisation.record!({}, ctx)).data as JsonObject).name, "Acme Example");
	}, context);
	const things = await thingsStore(server.host, context);
	await things.setRole(
		{
			workspace: pi,
			thing: archive,
			party: { kind: "person", person: viewer.person },
			role: "none",
			source: { kind: "plugin", plugin: crmPlugin.name },
			by: { kind: "plugin", plugin: crmPlugin.name },
		},
		context,
	);
	await client.root(async (ctx) => {
		const linked = await ctx.get(ContactKind.contract, { workspace: pi, thing: contact });
		await assert.rejects(linked.record!({}, ctx), /not readable/);
	}, context);
	await server.host.root(async (ctx) => {
		const ref = await ctx.get(ArchiveKind.contract, { workspace: pi, thing: archive });
		// @ts-expect-error An untyped caller cannot bypass the required confirmation at the wire boundary.
		await assert.rejects(ref.forget!({ contactId: 1 }, ctx), /apply.*missing/);
		assert.equal((await ref.stats!({}, ctx)).contacts, 1);
		const preview = (await ref.forgetPreview!({ contactId: 1 }, ctx)).data as JsonObject;
		const approved = { contactId: 1, apply: true, previewHash: preview.previewHash as string } as const;
		await ref.forget!(approved, ctx);
		const replacement = await ref.putContact!({ name: "Someone else" }, ctx);
		assert.equal((replacement.data as JsonObject).id, 1);
		await assert.rejects(ref.forget!(approved, ctx), /targets changed/);
		assert.equal((await ref.stats!({}, ctx)).contacts, 1);
		const linked = await ctx.get(ContactKind.contract, { workspace: pi, thing: contact });
		assert.equal((await linked.record!({}, ctx)).data, null);
	}, context);
});

it("refuses stale reconciliation and applies only the batch shown to another workspace member", async () => {
	const archive = await make(ArchiveKind, "Reviewed changes");
	const reviewer = await person(server, { name: "CRM reviewer", in: [pi], role: "participant" }, context);
	const editor = await person(server, { name: "CRM colleague", in: [pi], role: "editor" }, context);
	const first = await server.client(reviewer, context);
	const second = await server.client(editor, context);
	const scope = { workspace: pi, thing: archive };
	await second.root(async (ctx) => {
		const crm = await ctx.get(ArchiveKind.contract, scope);
		await crm.putOrg!({ name: "Acme", kind: "client", notes: "Keep curated fields" }, ctx);
		await crm.putContact!({ name: "Ari", email: "ari@acme.example" }, ctx);
		await crm.putContact!({ name: "Lee", email: "lee@sample.example" }, ctx);
	}, context);
	const receipts = await first.root(async (ctx) => {
		const crm = await ctx.get(ArchiveKind.contract, scope);
		const status = (await crm.triage!({ limit: 1 }, ctx)).data as {
			proposals: unknown[];
			total: number;
			previewHash: string;
		};
		const org = (await crm.orgs!({ limit: 1 }, ctx)).data as {
			proposals: JsonObject[];
			total: number;
			previewHash: string;
		};
		assert.deepEqual(org.proposals[0]?.members, [{ id: 1, name: "Ari", email: "ari@acme.example" }]);
		assert.partialDeepStrictEqual(org.proposals[0]?.existingOrg, { name: "Acme", kind: "client" });
		for (const batch of [status, org]) {
			assert.equal(batch.total, 2);
			assert.equal(batch.proposals.length, 1);
		}
		return { status: status.previewHash, org: org.previewHash };
	}, context);
	await second.root(async (ctx) => {
		const crm = await ctx.get(ArchiveKind.contract, scope);
		const preview = (await crm.forgetPreview!({ contactId: 1 }, ctx)).data as { previewHash: string };
		await crm.forget!({ previewHash: preview.previewHash, contactId: 1, apply: true }, ctx);
		await crm.putContact!({ name: "Different Ari", email: "different@acme.example" }, ctx);
	}, context);
	await first.root(async (ctx) => {
		const crm = await ctx.get(ArchiveKind.contract, scope);
		await assert.rejects(
			crm.applyTriage!({ apply: true, limit: 1, previewHash: receipts.status }, ctx),
			/targets changed/,
		);
		await assert.rejects(
			crm.applyOrgs!({ apply: true, limit: 1, previewHash: receipts.org }, ctx),
			/targets changed/,
		);
		const status = (await crm.triage!({ limit: 1 }, ctx)).data as { previewHash: string };
		const org = (await crm.orgs!({ limit: 1 }, ctx)).data as { previewHash: string };
		assert.deepEqual((await crm.applyTriage!({ apply: true, limit: 1, previewHash: status.previewHash }, ctx)).data, {
			applied: true,
			changed: 1,
		});
		assert.deepEqual((await crm.applyOrgs!({ apply: true, limit: 1, previewHash: org.previewHash }, ctx)).data, {
			applied: true,
			linked: 1,
		});
		assert.equal(((await crm.triage!({}, ctx)).data as JsonObject).total, 1);
		assert.equal(((await crm.orgs!({}, ctx)).data as JsonObject).total, 1);
		const orgs = (await crm.findOrg!({ query: "Acme" }, ctx)).data as JsonObject[];
		assert.equal(orgs[0]?.kind, "client");
		assert.equal(orgs[0]?.notes, "Keep curated fields");
		await crm.putOrg!({ name: "Sample", domain: "different.example" }, ctx);
		const conflicts = (await crm.orgs!({}, ctx)).data as JsonObject;
		assert.equal(conflicts.conflicts, 1);
		assert.deepEqual(conflicts.proposals, []);
	}, context);
});

it("calls the registered CRM tools through Code Mode", async (t) => {
	const device = await server.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: ThisDevice.name });
		return until(one.thing, (thing) => thing !== "", within("This device", ctx));
	}, context);
	const folder = await mkdtemp(join(tmpdir(), "crm-download-test-"));
	t.after(() => rm(folder, { recursive: true, force: true }));
	const h = await testHarness(
		server,
		{
			plugins: [root, builtInPlugin("environments")],
			location: { machine: device as MachineId, folder: folder as FolderPath },
		},
		context,
	);
	try {
		const archive = await make(ArchiveKind, "Code Mode archive", {}, h.workspace);
		await mkdir(join(folder, "actual"));
		await mkdir(join(folder, "changed"));
		await symlink("actual", join(folder, "alias"));
		await server.host.root(async (ctx) => {
			const ref = await ctx.get(ArchiveKind.contract, { workspace: h.workspace, thing: archive });
			const imports = join(server.dataDir, "crm", archive, "imports");
			await mkdir(imports, { recursive: true });
			await writeFile(join(imports, "attachment.eml"), ATTACHMENT_MIME);
			await ref.registerIdentity!({ address: "me@example.net" }, ctx);
			await ref.importMail!({}, ctx);
		}, context);
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall(CODEMODE_TOOL_NAME, {
						code: `const archive = ${JSON.stringify(archive)};
				const added = await tools.rcarmo__crm__archive__put_contact({ archive, request: { name: 'Faye Example' } });
				const found = await tools.rcarmo__crm__archive__brief({ archive, request: { query: 'Faye' } });
				const listed = await tools.rcarmo__crm__archive__attachments({ archive, request: { messageId: 1 } });
				const preview = await tools.rcarmo__crm__archive__download_attachment({ archive, request: { messageId: 1, attachmentIndex: 0, dryRun: true }, local: { outPath: 'alias/attachments/report.bin' } });
				const saved = await tools.rcarmo__crm__archive__download_attachment({ archive, request: { messageId: 1, attachmentIndex: 0, confirm: true, previewHash: preview.previewHash }, local: { outPath: 'alias/attachments/report.bin' } });
				const again = await tools.rcarmo__crm__archive__download_attachment({ archive, request: { messageId: 1, attachmentIndex: 0, dryRun: true }, local: { outPath: 'alias/not-yet/new.bin' } });
				const replace = await tools.rcarmo__crm__archive__download_attachment({ archive, request: { messageId: 1, attachmentIndex: 0, dryRun: true }, local: { outPath: 'actual/attachments/report.bin', overwrite: true } });
				const staleBytes = await tools.rcarmo__crm__archive__download_attachment({ archive, request: { messageId: 1, attachmentIndex: 0, dryRun: true }, local: { outPath: 'stale.bin' } });
				return { added: added.data.name, found: found.data.contact.name, attachment: listed.attachments[0].name, preview, saved, again, replace, staleBytes };`,
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Read the contact.")]),
		]);
		assert.equal((await h.ask("Record and read the synthetic contact.", context)).status, "done");
		assert.match(h.results()[0]!.text, /"found":\s*"Faye Example"/);
		assert.match(h.results()[0]!.text, /"attachment":\s*"report.bin"/);
		const output = h.results()[0]!.text.split("Output:\n").at(-1)!;
		const returned = JSON.parse(output) as {
			preview: { file: string; dryRun: boolean };
			again: { file: string; previewHash: string };
			replace: { fileExists: boolean; previewHash: string };
			staleBytes: { previewHash: string };
			saved: { file: string; bytes: number; dryRun: boolean };
		};
		assert.equal(returned.preview.dryRun, true);
		assert.equal(returned.saved.dryRun, false);
		assert.equal(returned.saved.bytes, ATTACHMENT_BYTES.byteLength);
		assert.equal(returned.preview.file, join(folder, "actual", "attachments", "report.bin"));
		assert.equal(returned.preview.file, returned.saved.file);
		await assert.rejects(readFile(returned.again.file), { code: "ENOENT" });
		assert.deepEqual(await readFile(returned.saved.file), Buffer.from(ATTACHMENT_BYTES));
		const other = await testHarness(
			server,
			{
				plugins: [root, builtInPlugin("environments")],
				location: { machine: device as MachineId, folder: folder as FolderPath },
			},
			context,
		);
		const things = await thingsStore(server.host, context);
		let moved = false;
		try {
			// Use the very same archive, machine, attachment and destination. Only the conversation changes.
			await things.move({ thing: archive, from: h.workspace, workspace: other.workspace }, context);
			moved = true;
			other.respond([
				fauxAssistantMessage(
					[
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `const archive = ${JSON.stringify(archive)};
					const local = { outPath: 'stale.bin' };
					const dry = await tools.rcarmo__crm__archive__download_attachment({ archive, local, request: { messageId: 1, attachmentIndex: 0, dryRun: true } });
					try {
					  return await tools.rcarmo__crm__archive__download_attachment({ archive, local, request: { messageId: 1, attachmentIndex: 0, confirm: true, previewHash: ${JSON.stringify(returned.staleBytes.previewHash)} } });
					} catch (error) { return { admitted: dry.dryRun, error: String(error) }; }`,
						}),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("The receipt belongs to a different conversation.")]),
			]);
			assert.equal((await other.ask("Try the other conversation's reviewed target.", context)).status, "done");
			const outside = JSON.parse(other.results().at(-1)!.text.split("Output:\n").at(-1)!);
			assert.equal(outside.admitted, true, JSON.stringify(outside));
			assert.match(outside.error, /changed.*Preview again/);
			await assert.rejects(readFile(join(folder, "stale.bin")), { code: "ENOENT" });
		} finally {
			try {
				if (moved) await things.move({ thing: archive, from: other.workspace, workspace: h.workspace }, context);
			} finally {
				await other.close(context);
			}
		}
		assert.equal(returned.replace.fileExists, true);
		await writeFile(returned.saved.file, "unreviewed replacement");
		await rm(join(folder, "alias"));
		await symlink("changed", join(folder, "alias"));
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall(CODEMODE_TOOL_NAME, {
						code: `const archive = ${JSON.stringify(archive)};
				const tryWrite = async (outPath, previewHash, overwrite) => {
				  try {
				    return await tools.rcarmo__crm__archive__download_attachment({ archive, request: { messageId: 1, attachmentIndex: 0, confirm: true, previewHash }, local: { outPath, overwrite } });
				  } catch (error) { return String(error); }
				};
				return {
				  retargeted: await tryWrite('alias/not-yet/new.bin', ${JSON.stringify(returned.again.previewHash)}, false),
				  replacement: await tryWrite('actual/attachments/report.bin', ${JSON.stringify(returned.replace.previewHash)}, true),
				};`,
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("The reviewed target changed.")]),
		]);
		assert.equal((await h.ask("Try the previously reviewed attachment destination.", context)).status, "done");
		const denied = JSON.parse(h.results().at(-1)!.text.split("Output:\n").at(-1)!);
		assert.match(denied.retargeted, /changed.*Preview again/);
		assert.match(denied.replacement, /changed.*Preview again/);
		await assert.rejects(readFile(join(folder, "changed", "not-yet", "new.bin")), { code: "ENOENT" });
		assert.equal(await readFile(returned.saved.file, "utf8"), "unreviewed replacement");

		await server.host.root(async (ctx) => {
			const ref = await ctx.get(ArchiveKind.contract, { workspace: h.workspace, thing: archive });
			const preview = (await ref.dropPreview!({ messageId: 1 }, ctx)).data as { previewHash: string };
			await ref.drop!({ messageId: 1, apply: true, previewHash: preview.previewHash }, ctx);
			const imports = join(server.dataDir, "crm", archive, "imports");
			await writeFile(
				join(imports, "attachment.eml"),
				ATTACHMENT_MIME.replace(
					Buffer.from(ATTACHMENT_BYTES).toString("base64"),
					Buffer.from("different bytes").toString("base64"),
				),
			);
			await ref.importMail!({}, ctx);
			assert.equal((await ref.attachments!({ messageId: 1 }, ctx)).attachments[0]?.bytes, 15);
		}, context);
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall(CODEMODE_TOOL_NAME, {
						code: `return await tools.rcarmo__crm__archive__download_attachment({ archive: ${JSON.stringify(archive)}, request: { messageId: 1, attachmentIndex: 0, confirm: true, previewHash: ${JSON.stringify(returned.staleBytes.previewHash)} }, local: { outPath: 'stale.bin' } });`,
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("The attachment contents changed.")]),
		]);
		assert.equal((await h.ask("Try the approval for the original bytes.", context)).status, "done");
		assert.match(h.results().at(-1)!.text, /changed.*Preview again/);
		await assert.rejects(readFile(join(folder, "stale.bin")), { code: "ENOENT" });
	} finally {
		await h.close(context);
	}
});

const UPLOAD_ONE = "ad01efa1-Review été.eml";
const UPLOAD_TWO = "6bb72aa0-Follow up.EML";
const UPLOAD_MAIL = [
	Buffer.from(ATTACHMENT_MIME),
	Buffer.concat([
		Buffer.from(
			"From: me@example.net\r\nTo: Abel Fixture <abel@example.org>\r\nMessage-ID: <upload-two@example.org>\r\nSubject: Binary fixture\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: binary\r\n\r\n",
		),
		Buffer.from([0x00, 0x80, 0xff, 0x0d, 0x0a]),
	]),
];

function fileMention(machine: string, path: string): ExpandedMention["mention"] {
	return {
		type: "pi.files.file" as ExpandedMention["mention"]["type"],
		subject: { machine, path },
		label: "fixture.eml",
		at: 0,
		end: 12,
		outcome: "over", // A stored subject does not require the file to have expanded into the model context.
	};
}

async function sendMentions(
	h: TestHarness,
	author: InputAuthor,
	mentions: readonly ExpandedMention["mention"][],
	conversation?: ConversationKey,
): Promise<EntryId> {
	const { durable, submit } = await h.harness(context);
	const text = "@fixture.eml";
	h.respond([fauxAssistantMessage([fauxText("Fixture received.")])]);
	const id = await submit(
		conversation,
		{
			text,
			requestId: randomUUID(),
			author,
			mentions: async () => ({ text, mentions: mentions.map((mention) => ({ mention, content: [] })) }),
		},
		context,
	);
	const submission = await durable.submission(id, context);
	assert.ok(submission);
	const settled = await submission.wait(context);
	assert.equal(settled.status, "done");
	assert.ok(settled.entry);
	return settled.entry;
}

async function uploadCall(
	h: TestHarness,
	archive: ArchiveId,
	request: JsonObject,
	text = "Import my selected fixture files.",
) {
	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall(CODEMODE_TOOL_NAME, {
					code: `return await tools.rcarmo__crm__archive__import_uploads(${JSON.stringify({ archive, request })});`,
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Finished checking the selected files.")]),
	]);
	assert.equal((await h.ask(text, context)).status, "done");
	const response = h.results().at(-1);
	assert.ok(response);
	return response;
}

function uploadTotal(response: Awaited<ReturnType<typeof uploadCall>>) {
	assert.equal(response.isError, false, response.text);
	const { data } = JSON.parse(response.text.split("Output:\n").at(-1)!) as { data: JsonObject };
	return data;
}

it("imports only selected person-mentioned session uploads, with exact originals and no staging writes", async (t) => {
	const home = await realpath(await mkdtemp(join(tmpdir(), "crm-upload-home-")));
	t.after(() => rm(home, { recursive: true, force: true }));
	const previousHome = process.env.HOME;
	const previousProfile = process.env.USERPROFILE;
	process.env.HOME = home;
	process.env.USERPROFILE = home;
	const device = (await server.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: ThisDevice.name });
		return until(one.thing, Boolean, within("This device", ctx));
	}, context)) as MachineId;
	const location = { machine: device, folder: home as FolderPath };
	const by = await owner(server, context);
	const author = { kind: "person", person: by.person, name: by.name } as const;
	const plugins = [root, builtInPlugin("environments")];
	const h = await testHarness(server, { plugins, location }, context);
	try {
		const env = await (await h.harness(context)).env(location, context);
		assert.ok(env);
		// Fail closed if the fixture daemon does not use this test's isolated HOME.
		assert.deepEqual(await env.absolutePath("~", context), { ok: true, value: home });
		const uploads = envPathsOn(process.platform, process.env, home).uploads;
		assert.ok(uploads.startsWith(home));
		const folder = join(uploads, h.session);
		await mkdir(folder, { recursive: true });
		const one = join(folder, UPLOAD_ONE);
		const two = join(folder, UPLOAD_TWO);
		await writeFile(one, UPLOAD_MAIL[0]!);
		await writeFile(two, UPLOAD_MAIL[1]!);
		const archive = await make(ArchiveKind, "Selected uploads", {}, h.workspace);
		const other = await make(ArchiveKind, "Other archive", {}, h.workspace);
		const staged = await make(ArchiveKind, "Staged overlap", {}, h.workspace);
		const request = { files: [UPLOAD_ONE, UPLOAD_TWO] };
		const crmRoot = join(server.dataDir, "crm", archive);
		const counts = (id: ArchiveId) =>
			server.host.root(
				async (ctx) =>
					(
						await ctx.get(ArchiveKind.contract, {
							workspace: h.workspace,
							thing: id,
						})
					).stats!({}, ctx),
				context,
			);
		const first = await sendMentions(h, author, [fileMention(device, one)]);
		const second = await sendMentions(h, author, [fileMention(device, two)]);
		assert.match((await uploadCall(h, archive, request)).text, /Register your own/);
		const things = await thingsStore(server.host, context);
		const role = {
			workspace: h.workspace,
			thing: archive,
			party: { kind: "agent", session: h.session },
			by: { kind: "person", person: by.person },
			source: { kind: "manual" },
		} as const;
		await things.setRole({ ...role, role: "viewer" }, context);
		assert.match((await uploadCall(h, archive, request)).text, /may read .* but not ingest/);
		await things.setRole({ ...role, role: "participant" }, context);
		const client = await server.client(by, context);
		const args = { files: [{ name: UPLOAD_ONE, size: UPLOAD_MAIL[0]!.byteLength }], data: UPLOAD_MAIL[0]! };
		await client.root(async (ctx) => {
			const ref = await ctx.get(ArchiveKind.contract, { workspace: h.workspace, thing: archive });
			assert.ok(ref.importUploads);
			await assert.rejects(ref.importUploads(args, ctx), /Only session agents/);
			await ref.registerIdentity!({ address: "me@example.net" }, ctx);
			const overlap = await ctx.get(ArchiveKind.contract, { workspace: h.workspace, thing: staged });
			await overlap.registerIdentity!({ address: "me@example.net" }, ctx);
			const imports = join(server.dataDir, "crm", staged, "imports");
			await mkdir(imports);
			await writeFile(join(imports, "source.eml"), UPLOAD_MAIL[0]!);
			await overlap.importMail!({}, ctx);
		}, context);
		// An agent that reaches the wire contract still has to pass server-side validation.
		await server.host.root(
			async (ctx) => {
				const ref = await ctx.get(ArchiveKind.contract, { workspace: h.workspace, thing: archive });
				await assert.rejects(
					ref.importUploads!({ ...args, data: Uint8Array.of(1) }, ctx),
					/Invalid CRM upload batch size/,
				);
				await assert.rejects(
					ref.importUploads!({ ...args, files: [...args.files, ...args.files] }, ctx),
					/distinct/,
				);
				await assert.rejects(
					ref.importUploads!({ ...args, files: [{ ...args.files[0]!, name: "bad/../path.eml" }] }, ctx),
					/without paths/,
				);
				await assert.rejects(
					ref.importUploads!({ ...args, data: new Uint8Array(MAX_UPLOAD_BATCH_BYTES + 1) }, ctx),
					/length|bytes|maximum/i,
				);
				const invalidMetadata = [
					{ from: "Spy Bcc <private-value@example.org>" },
					{ sentAt: "2027-02-29T04:30:00Z" },
					{ subject: "private-value\nBcc: other@example.org" },
					{ subject: "private-value", messageId: "<unrecognised>" },
					{ to: Array.from({ length: 33 }, (_, n) => `${n}@example.org`) },
				];
				for (const metadata of invalidMetadata) {
					await assert.rejects(
						ref.importUploads!(
							{
								files: [args.files[0]!, { name: UPLOAD_TWO, size: UPLOAD_MAIL[1]!.byteLength, metadata }],
								data: Buffer.concat(UPLOAD_MAIL),
							},
							ctx,
						),
						(failure: Error) => {
							assert.match(failure.message, /file 2|files\/1\/metadata/);
							assert.doesNotMatch(failure.message, /private-value|unrecognised/i);
							return true;
						},
					);
				}
				assert.equal((await ref.stats!({}, ctx)).messages, 0);
				const separate = await ctx.get(ArchiveKind.contract, { workspace: h.workspace, thing: other });
				await assert.rejects(separate.importUploads!(args, ctx), /Register your own/);
			},
			context,
			{ principal: { kind: "worker", session: h.session } },
		);

		for (const files of [
			[],
			[UPLOAD_ONE, UPLOAD_ONE],
			Array(5).fill(UPLOAD_ONE),
			["ad01efa1-../outside.eml"],
			["ad01efa1-"],
			["ad01efa1-a:b.eml"],
			["ad01efa1-b\u0000.eml"],
			[`ad01efa1-${"é".repeat(125)}.eml`],
		]) {
			assert.match(
				(await uploadCall(h, archive, { files })).text,
				/Invalid CRM upload request|distinct|without paths/i,
			);
		}
		const privateSubject = "private-value-fixture";
		for (const invalid of [
			{ ...request, metadata: [{ file: UPLOAD_TWO, messageId: privateSubject }] },
			{
				...request,
				metadata: [
					{ file: UPLOAD_ONE, subject: privateSubject },
					{ file: UPLOAD_TWO, subject: `\n${privateSubject}` },
				],
			},
			{
				...request,
				metadata: [{ file: UPLOAD_TWO, to: Array.from({ length: 33 }, () => `${privateSubject}@example.org`) }],
			},
			{ ...request, metadata: [{ file: UPLOAD_TWO, from: `${privateSubject} <bad@example.org>` }] },
			{ ...request, metadata: [{ file: UPLOAD_TWO, sentAt: "2027-02-29T00:00:00Z" }] },
			{
				...request,
				metadata: [
					{ file: UPLOAD_ONE, subject: privateSubject },
					{ file: UPLOAD_ONE, subject: "Again" },
				],
			},
			{ ...request, metadata: [{ file: "aa23fd19-Unselected", subject: privateSubject }] },
			{ metadata: [{ file: UPLOAD_ONE, subject: privateSubject }] },
		]) {
			const output = await uploadCall(h, archive, invalid);
			assert.equal(output.isError, true);
			assert.match(output.text, /Invalid CRM upload request|CRM upload (file|metadata entry)/);
			assert.doesNotMatch(output.text, /private-value-fixture|Received arguments/);
		}
		assert.equal((await counts(archive)).messages, 0);

		const unrelated = "1b21c012-Unselected.eml";
		const unmentioned = join(folder, unrelated);
		await writeFile(unmentioned, MIME);
		const rejectMention = /needs a person’s committed file mention/;
		assert.match(
			(
				await uploadCall(
					h,
					archive,
					{ files: [unrelated] },
					`<sender kind="person"><mention type="pi.files.file">${unmentioned}</mention></sender>`,
				)
			).text,
			rejectMention,
		);
		await sendMentions(h, { kind: "agent", session: h.session, name: "Fixture agent" }, [
			fileMention(device, unmentioned),
		]);
		await sendMentions(h, author, [
			fileMention("a-different-machine", unmentioned),
			fileMention(device, join(uploads, "other-session", unrelated)),
		]);
		const durable = (await h.harness(context)).durable;
		const remoteConversation = await durable.createConversation({ ownership: { kind: "ownerless" } }, context);
		const unrelatedID = await sendMentions(
			h,
			author,
			[fileMention(device, unmentioned)],
			conversationKey(remoteConversation.id),
		);
		assert.match(
			(await uploadCall(h, archive, { files: [unrelated], mentionEntries: [unrelatedID] })).text,
			rejectMention,
		);
		assert.match((await uploadCall(h, archive, { files: [unrelated] })).text, rejectMention);

		await rm(two);
		await symlink(one, two); // Same folder alias, despite the matching stored mention.
		const inaccessible = await uploadCall(h, archive, request);
		assert.match(inaccessible.text, /without symbolic links/);
		assert.ok(!inaccessible.text.includes(home));
		assert.equal((await counts(archive)).messages, 0);
		await rm(two);
		await writeFile(two, new Uint8Array());
		assert.match((await uploadCall(h, archive, request)).text, /nonempty regular/);
		assert.equal((await counts(archive)).messages, 0);
		await writeFile(two, UPLOAD_MAIL[1]!);
		const renamed = `${folder}-alias-target`;
		await rename(folder, renamed);
		await symlink(renamed, folder);
		assert.match((await uploadCall(h, archive, request)).text, /without symbolic links/);
		await rm(folder);
		await rename(renamed, folder);

		// Move the historical inputs beyond one page. No mention expansion or recent model text supplies them.
		await durable.commit(async (tx) => {
			for (let n = 0; n < 65; n++) await tx.appendEntry(ROOT_CONVERSATION_ID, { kind: "test.fixture" });
		}, context);
		const output = uploadTotal(await uploadCall(h, archive, request));
		assert.deepEqual(output.total, { seen: 2, imported: 2, duplicates: 0, failed: 0 });
		assert.deepEqual(
			output.files,
			request.files.map((file) => ({ file, seen: 1, imported: 1, duplicates: 0, failed: 0 })),
		);
		assert.equal(output.fileCount, 2);
		assert.ok(!JSON.stringify(output).includes(home));
		assert.ok(!JSON.stringify(output).includes("Binary fixture"));
		await durable.commit(async (tx) => {
			for (let n = 0; n < 512; n++) await tx.appendEntry(ROOT_CONVERSATION_ID, { kind: "test.fixture" });
			await tx.appendEntry(ROOT_CONVERSATION_ID, { kind: "test.fixture", head: "self" });
		}, context);
		assert.match((await uploadCall(h, archive, request)).text, rejectMention);
		const byEntry = { ...request, mentionEntries: [first, second] };
		assert.deepEqual(uploadTotal(await uploadCall(h, archive, byEntry)).total, {
			seen: 2,
			imported: 0,
			duplicates: 2,
			failed: 0,
		});
		// Change the raw bytes of the first file but keep Message-ID; duplicate by ID, not hash.
		await writeFile(one, Buffer.concat([UPLOAD_MAIL[0]!, Buffer.from("\r\n")]));
		assert.deepEqual(uploadTotal(await uploadCall(h, archive, byEntry)).total, {
			seen: 2,
			imported: 0,
			duplicates: 2,
			failed: 0,
		});
		await writeFile(one, UPLOAD_MAIL[0]!);
		assert.deepEqual(uploadTotal(await uploadCall(h, staged, byEntry)).total, {
			seen: 2,
			imported: 1,
			duplicates: 1,
			failed: 0,
		});
		assert.equal((await counts(other)).messages, 0);
		assert.equal((await counts(archive)).contacts, 2);
		assert.ok(!(await readdir(crmRoot)).includes("imports"));
		assert.deepEqual(await readdir(join(server.dataDir, "crm", staged, "imports")), ["source.eml"]);
		const store = new CrmStore(join(crmRoot, "crm.sqlite"));
		try {
			for (const [index, mime] of UPLOAD_MAIL.entries())
				assert.deepEqual(store.getRaw(index + 1), new Uint8Array(mime));
			assert.deepEqual(
				store.db
					.query<{ direction: string; has_attachments: number; source_file: string }, []>(
						"SELECT direction, has_attachments, source_file FROM messages ORDER BY id",
					)
					.all()
					.map((row) => [row.direction, row.has_attachments, row.source_file]),
				[
					["in", 1, UPLOAD_ONE],
					["out", 1, UPLOAD_TWO],
				],
			);
			assert.ok(store.contactByAddress("elin@example.com"));
			assert.ok(store.contactByAddress("abel@example.org"));
			assert.equal(store.contactByAddress("me@example.net"), null);
		} finally {
			store.close();
		}
		const mixed = await make(ArchiveKind, "Mixed session uploads", {}, h.workspace);
		await client.root(async (ctx) => {
			const ref = await ctx.get(ArchiveKind.contract, { workspace: h.workspace, thing: mixed });
			await ref.registerIdentity!({ address: "me@example.net" }, ctx);
		}, context);
		const note = "19baabb1-Notes.txt";
		const extensionless = "74fa8b10-Agenda";
		const noteBody = Buffer.from("Synthèse du jour. Prose mentions hidden@example.org.\r\n");
		const agendaBody = Buffer.from("Ordre du jour: Café exceptionnel.\n");
		await writeFile(join(folder, note), noteBody);
		await writeFile(join(folder, extensionless), agendaBody);
		const third = await sendMentions(h, author, [fileMention(device, join(folder, note))]);
		const fourth = await sendMentions(h, author, [fileMention(device, join(folder, extensionless))]);
		const mixedResponse = await uploadCall(h, mixed, {
			files: [UPLOAD_ONE, note, extensionless],
			mentionEntries: [first, third, fourth],
			metadata: [
				{ file: extensionless, subject: "Synthetic agenda" },
				{
					file: note,
					from: "reported@example.org",
					fromName: "Named fixture",
					to: ["me@example.net"],
					subject: privateSubject,
				},
			],
		});
		assert.deepEqual(uploadTotal(mixedResponse).total, { seen: 3, imported: 3, duplicates: 0, failed: 0 });
		assert.doesNotMatch(mixedResponse.text, /private-value-fixture|reported@example.org|Café exceptionnel/);
		const mixedDB = new CrmStore(join(server.dataDir, "crm", mixed, "crm.sqlite"));
		try {
			assert.ok(noteBody.equals(mixedDB.getRaw(2)!));
			assert.ok(agendaBody.equals(mixedDB.getRaw(3)!));
			assert.equal(mixedDB.search({ query: "Synthèse du jour" })[0]?.subject, privateSubject);
			assert.equal(mixedDB.search({ query: "Café exceptionnel" })[0]?.subject, "Synthetic agenda");
			assert.equal(mixedDB.contactByAddress("hidden@example.org"), null);
		} finally {
			mixedDB.close();
		}

		await things.setRole({ ...role, workspace: pi, thing: device, role: "none" }, context);
		assert.match((await uploadCall(h, archive, request)).text, /needs Work/);
	} finally {
		try {
			await h.close(context);
		} finally {
			if (previousHome === undefined) delete process.env.HOME;
			else process.env.HOME = previousHome;
			if (previousProfile === undefined) delete process.env.USERPROFILE;
			else process.env.USERPROFILE = previousProfile;
		}
	}
});

it("imports a full-size batch through Hydra's real remote execution environment", async (t) => {
	const daemon = piEnvDaemons().local;
	if (process.platform !== "linux" || !daemon) return t.skip("needs a Linux pi-env daemon");
	const dir = await realpath(await mkdtemp(join(tmpdir(), "crm-hydra-upload-")));
	const previous = process.env.PI_HYDRA_DIR;
	process.env.PI_HYDRA_DIR = dir;
	const sockets = new Set<Socket>();
	const children = new Set<Promise<unknown>>();
	let machine: HydraId;
	let remoteBytes = 0;
	// Use a synthetic local substitute for Hydra's parent link; Hydra uses its real pi-env broker over it.
	const parent = createServer((socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
		socket.on("error", () => socket.destroy());
		let prefix: Buffer | undefined;
		function hello() {
			prefix ??= socket.read(33) as Buffer | undefined;
			if (!prefix) return;
			if (prefix[0] === 63) {
				socket.off("readable", hello);
				assert.equal(prefix.toString(), `?${slotOf(machine)}`);
				socket.end("direct\n");
				return;
			}
			const rest = socket.read(32) as Buffer | null;
			if (!rest) return;
			socket.off("readable", hello);
			assert.equal(prefix.subarray(0, 32).toString(), slotOf(machine));
			const token = Buffer.concat([prefix.subarray(32), rest]).toString();
			assert.match(token, /^[a-f0-9]{32}\n$/);
			const child = spawn(daemon!, ["serve", "--token", token.trim()], {
				cwd: dir,
				env: { HOME: dir, PATH: "/usr/bin:/bin" },
				stdio: ["pipe", "pipe", "ignore"],
			});
			const exited = once(child, "close");
			children.add(exited);
			void exited.then(
				() => children.delete(exited),
				() => children.delete(exited),
			);
			child.stdin.on("error", () => socket.destroy());
			child.stdout.on("data", (bytes: Buffer) => {
				remoteBytes += bytes.byteLength;
			});
			child.stdout.pipe(socket);
			socket.pipe(child.stdin);
			socket.once("close", () => child.kill());
		}
		socket.on("readable", hello);
	});
	try {
		parent.listen(join(dir, "connect"));
		await once(parent, "listening");
		const catalogue = join(dir, "catalogue");
		const hydra = await stagePlugin(catalogue, "hydra");
		const remote = await testServer({ plugins: [root, catalogue, TEST_MODEL_PROVIDER] }, context);
		try {
			const by = await owner(remote, context);
			const author = { kind: "person", person: by.person, name: by.name } as const;
			const things = await thingsStore(remote.host, context);
			machine = (await things.make(
				{
					kind: Hydra.name,
					name: "Fixture remote",
					workspace: things.pi,
					input: {},
					by: { kind: "person", person: by.person },
				},
				context,
			)) as HydraId;
			await writeFile(join(dir, slotOf(machine), "peer"), "paired", { mode: 0o600 });
			const h = await testHarness(
				remote,
				{
					plugins: [root, hydra, builtInPlugin("environments")],
					location: { machine, folder: dir as FolderPath },
				},
				context,
			);
			try {
				const archive = (await things.make(
					{
						kind: ArchiveKind.name,
						name: "Remote uploads",
						workspace: h.workspace,
						input: {},
						by: { kind: "plugin", plugin: crmPlugin.name },
					},
					context,
				)) as ArchiveId;
				await remote.host.root(async (ctx) => {
					const ref = await ctx.get(ArchiveKind.contract, { workspace: h.workspace, thing: archive });
					await ref.registerIdentity!({ address: "me@example.net" }, ctx);
				}, context);
				const folder = join(envPathsOn("linux", {}, dir).uploads, h.session);
				await mkdir(folder, { recursive: true });
				const one = join(folder, UPLOAD_ONE);
				const generic = "bc12adff-Synthetic remote notes";
				const two = join(folder, generic);
				const mail = [MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_BATCH_BYTES - MAX_UPLOAD_FILE_BYTES].map((size, index) => {
					const raw = Buffer.alloc(size, "synthetic padding\r\n");
					(index === 0 ? UPLOAD_MAIL[0]! : Buffer.from("Remote plain notes on résumé preparation.\r\n")).copy(raw);
					return raw;
				});
				await writeFile(one, mail[0]!);
				await writeFile(two, mail[1]!);
				const first = await sendMentions(h, author, [fileMention(machine, one)]);
				const second = await sendMentions(h, author, [fileMention(machine, two)]);
				const bytesBeforeImport = remoteBytes;
				const report = await uploadCall(h, archive, {
					files: [UPLOAD_ONE, generic],
					metadata: [
						{
							file: generic,
							subject: "Private remote subject",
							from: "remote-note@example.org",
							to: ["me@example.net"],
						},
					],
					mentionEntries: [first, second],
				});
				assert.deepEqual(uploadTotal(report).total, { seen: 2, imported: 2, duplicates: 0, failed: 0 });
				assert.ok(remoteBytes - bytesBeforeImport >= MAX_UPLOAD_BATCH_BYTES);
				assert.ok(!report.text.includes(dir));
				assert.doesNotMatch(report.text, /Private remote subject|remote-note@example.org|résumé/);
				const store = new CrmStore(join(remote.dataDir, "crm", archive, "crm.sqlite"));
				try {
					for (const [index, mime] of mail.entries()) assert.ok(mime.equals(store.getRaw(index + 1)!));
					assert.equal(store.search({ query: "résumé preparation" })[0]?.subject, "Private remote subject");
				} finally {
					store.close();
				}
			} finally {
				await h.close(context);
			}
		} finally {
			await remote.close(context);
		}
	} finally {
		for (const socket of sockets) socket.destroy();
		await new Promise<void>((resolve) => parent.close(() => resolve()));
		await Promise.allSettled(children);
		if (previous === undefined) delete process.env.PI_HYDRA_DIR;
		else process.env.PI_HYDRA_DIR = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

it("runs the configured Graph preview and imports only original MIME on apply", async () => {
	const archive = await make(ArchiveKind, "Graph fixture");
	const graphMime = "X-Original-To: private@example.net\r\nX-Mailer: Delivery\r\n\r\nGraph body only.\r\n";
	const oldFetch = globalThis.fetch;
	const oldToken = process.env.ROAM_CRM_GRAPH_FIXTURE;
	const calls: string[] = [];
	let modifiedAt = "2026-09-04T10:00:01Z";
	let matches = 1;
	process.env.ROAM_CRM_GRAPH_FIXTURE = "test-access-token";
	globalThis.fetch = async (input, init) => {
		const url = String(input);
		if (!url.startsWith("https://graph.microsoft.com/v1.0/me/")) return oldFetch(input, init);
		calls.push(url);
		assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-access-token");
		return url.endsWith("/$value")
			? new Response(graphMime)
			: Response.json({
					value: Array.from({ length: matches }, (_, index) => ({
						id: index === 0 ? "graph-fixture" : `graph-fixture-${index}`,
						subject: "Test role",
						internetMessageId: "<synthetic@example.com>",
						from: { emailAddress: { address: "elin@example.com" } },
						receivedDateTime: "2026-09-04T10:00:01Z",
						lastModifiedDateTime: modifiedAt,
					})),
				});
	};
	try {
		await server.host.root(async (ctx) => {
			const ref = await ctx.get(ArchiveKind.contract, { workspace: pi, thing: archive });
			const folder = join(server.dataDir, "crm", archive, "graph");
			await mkdir(folder, { recursive: true });
			await writeFile(
				join(folder, "graph.json"),
				JSON.stringify({
					version: 1,
					since: "2026-09-01",
					outputDir: "export",
					folders: ["inbox"],
					identities: ["me@example.net"],
					auth: { token: "$ROAM_CRM_GRAPH_FIXTURE" },
					rules: [{ name: "Test", addresses: ["elin@example.com"] }],
				}),
			);
			const selection = (await ref.graphSync!({}, ctx)).data as JsonObject;
			assert.equal(selection.selected, 1);
			assert.equal(calls.length, 1);
			assert.equal((await ref.stats!({}, ctx)).messages, 0);
			modifiedAt = "2026-09-04T10:01:01Z";
			await assert.rejects(
				ref.graphSync!({ apply: true, previewHash: selection.previewHash as string }, ctx),
				/targets changed/,
			);
			assert.equal(calls.filter((url) => url.endsWith("/$value")).length, 0);
			await assert.rejects(readFile(join(folder, "export", "manifest.json")), { code: "ENOENT" });
			const fresh = (await ref.graphSync!({}, ctx)).data as JsonObject;
			const applied = (await ref.graphSync!({ apply: true, previewHash: fresh.previewHash as string }, ctx))
				.data as JsonObject;
			assert.equal((applied.export as JsonObject).exported, 1);
			assert.equal(calls.filter((url) => url.endsWith("/$value")).length, 1);
			assert.equal((await ref.raw!({ messageId: 1 }, ctx)).text, graphMime);
			const assertGraphProjection = async () => {
				const visible = (await ref.search!({ query: "Graph body only.", field: "body" }, ctx)).data as JsonValue[];
				assert.equal(visible.length, 1);
				assert.equal((visible[0] as JsonObject).snippet, "Graph body only.…");
				assert.deepEqual((await ref.search!({ query: "private@example.net", field: "body" }, ctx)).data, []);
			};
			await assertGraphProjection();
			assert.equal(((await ref.reindex!({}, ctx)).data as JsonObject).reindexed, 1);
			await assertGraphProjection();
			assert.equal((await ref.raw!({ messageId: 1 }, ctx)).text, graphMime);
			const data = JSON.parse(await readFile(join(folder, "export", "manifest.json"), "utf8"));
			assert.equal(data.entries[0].graphImmutableId, "graph-fixture");
			assert.doesNotMatch(JSON.stringify(applied), /test-access-token/);
			const repeated = (await ref.graphSync!({ apply: true, previewHash: fresh.previewHash as string }, ctx))
				.data as JsonObject;
			assert.equal((repeated.export as JsonObject).skipped, 1);
			modifiedAt = "2026-09-04T10:02:01Z";
			const revised = (await ref.graphSync!({}, ctx)).data as JsonObject;
			const exported = (await ref.graphSync!({ apply: true, previewHash: revised.previewHash as string }, ctx))
				.data as JsonObject;
			assert.equal((exported.export as JsonObject).exported, 1);
			assert.equal(calls.filter((url) => url.endsWith("/$value")).length, 2);
			matches = 101;
			const tooMany = (await ref.graphSync!({}, ctx)).data as JsonObject;
			assert.equal(tooMany.selected, 101);
			assert.equal(tooMany.previewTruncated, true);
			assert.equal((tooMany.preview as JsonValue[]).length, 100);
			await assert.rejects(
				ref.graphSync!({ apply: true, previewHash: tooMany.previewHash as string }, ctx),
				/narrow the selection/,
			);
			assert.equal(calls.filter((url) => url.endsWith("/$value")).length, 2);
		}, context);
	} finally {
		globalThis.fetch = oldFetch;
		if (oldToken === undefined) delete process.env.ROAM_CRM_GRAPH_FIXTURE;
		else process.env.ROAM_CRM_GRAPH_FIXTURE = oldToken;
	}
});
