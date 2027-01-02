import assert from "node:assert/strict";
import type { SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import { CrmStore, type DerivedMessage } from "../crm-store.ts";
import { MAX_ATTACHMENT_BYTES, MAX_RAW_MESSAGE_BYTES } from "../limits.ts";
import { MailBrowse } from "../mail-browse.ts";
import {
	BODY_CHARS,
	MAIL_SCAN,
	PREVIEW_BYTES,
	PREVIEW_TEXT_BYTES,
	RASTER_SIDE,
	SEARCH_TEXT_CHARS,
} from "../mail-browse-contract.ts";
import { previewFile, sanitizeRich } from "../mail-sanitize.ts";
import { fixturePdf, fixturePng, mailMime } from "./mail-fixture.ts";

const date = "2027-01-02T00:00:00.000Z";
const searchAll = { query: "", field: "all" as const, includeBulk: true };
const seed = (db: CrmStore, seedName: string, derived: DerivedMessage) => db.putRaw(Buffer.from(seedName), derived).id;

test("mail search is literal, projection bounded and pages through a sparse candidate window and undated ties", () => {
	const db = new CrmStore(":memory:");
	try {
		const archive = new MailBrowse(db, "first scope");
		const older = seed(db, "older", { subject: "Needle %_\\ literal", sentAt: "2027-01-01T00:00:00.000Z" });
		const undated = seed(db, "undated", { bodyText: `${"a".repeat(SEARCH_TEXT_CHARS - 7)}%_\\hit` });
		const outOfRange = seed(db, "body past cap", { bodyText: `${"a".repeat(SEARCH_TEXT_CHARS)}%_\\ too late` });
		const bulk = seed(db, "bulk", { subject: "Bulk %_\\", isBulk: true });
		const participant = seed(db, "participant", { fromName: "Name %_\\", to: "someone@example.test", sentAt: date });
		for (let index = 0; index < MAIL_SCAN; index++)
			seed(db, `nonmatch ${index}`, { subject: "Needle not found", sentAt: date });
		const args = { ...searchAll, includeBulk: false, query: "%_\\", limit: 1 };
		const first = archive.search(args);
		assert.deepEqual(first.items, []);
		assert.ok(first.next);
		assert.throws(() => archive.search({ ...args, query: "changed", cursor: first.next }), /start a new search/);
		assert.throws(
			() => new MailBrowse(db, "other scope").search({ ...args, cursor: first.next }),
			/start a new search/,
		);
		const pages = [];
		let cursor = first.next;
		for (let i = 0; cursor && i < 10; i++) {
			const next = archive.search({ ...args, cursor });
			pages.push(...next.items);
			if (!next.next) break;
			cursor = next.next;
		}
		assert.deepEqual(
			pages.map((item) => item.header.ref.id),
			[participant, older, undated],
		);
		assert.match(pages.at(-1)!.snippet, /%_\\hit/);
		assert.ok(pages.every((item) => item.snippet.length <= 240));
		assert.ok(
			pages.every((item) => !JSON.stringify(item).match(/body_text|raw_gz|raw_sha256|thread_id|source_file/)),
		);
		const fieldArgs = { ...searchAll, query: "sOmEoNe@EXAMPLE.test", field: "participants" as const };
		const participantPage = archive.search(fieldArgs);
		assert.ok(participantPage.next);
		assert.deepEqual(
			archive.search({ ...fieldArgs, cursor: participantPage.next }).items.map((i) => i.header.ref.id),
			[participant],
		);
		assert.equal(
			archive
				.search({ ...args, cursor: first.next, limit: 3 })
				.items.some((item) => item.header.ref.id === outOfRange),
			false,
		);
		assert.ok(archive.search({ ...args, includeBulk: true, field: "subject", query: "bulk %_\\" }).next);
		assert.equal(archive.search({ ...searchAll, query: "", limit: 2 }).items.length, 2);
		const bulkArgs = { ...searchAll, query: "bulk" };
		const bulkPage = archive.search(bulkArgs);
		assert.ok(bulkPage.next);
		assert.equal(archive.search({ ...bulkArgs, cursor: bulkPage.next }).items[0]?.header.ref.id, bulk);
	} finally {
		db.close();
	}
});

test("thread pages use dated and undated index seeks, select the exact seed, and refuse reused or foreign IDs", async () => {
	const db = new CrmStore(":memory:");
	const other = new CrmStore(":memory:");
	try {
		const mail = new MailBrowse(db, "place archive");
		const contact = db.upsertContact("Example sender", { email: "person@example.test" });
		const noDate = seed(db, "undated same thread", { threadId: "recorded", subject: "Undated" });
		const noDate2 = seed(db, "other undated same thread", { threadId: "recorded", subject: "Also undated" });
		const earlier = seed(db, "earlier same thread", { threadId: "recorded", sentAt: date });
		const later = seed(db, "later same thread", {
			threadId: "recorded",
			sentAt: date,
			from: "person@example.test",
			bodyText: `${"😀".repeat(BODY_CHARS)}tail`,
		});
		const lone = seed(db, "different thread", { subject: "Singleton", from: "person@example.test" });
		assert.equal(seed(other, "different thread", { subject: "Singleton" }), 1);
		const recentContact = mail.contact({ contactId: contact });
		assert.deepEqual(
			recentContact.messages.map((h) => h.ref.id),
			[later, lone],
		);
		const selected = recentContact.messages[0]!;
		const plans: string[] = [];
		const query = db.db.query.bind(db.db);
		db.db.query = <Row, Params extends SQLInputValue[]>(sql: string) => {
			const statement = query<Row, Params>(sql);
			return {
				get: statement.get,
				all: (...params: Params) => {
					if (sql.includes("INDEXED BY"))
						plans.push(
							...query<{ detail: string }, Params>(`EXPLAIN QUERY PLAN ${sql}`)
								.all(...params)
								.map((row) => row.detail),
						);
					return statement.all(...params);
				},
			};
		};
		let thread = mail.thread({ seed: selected.ref, limit: 1 });
		assert.equal(thread.seed.ref.id, later);
		const seen = [];
		for (let i = 0; i < 10; i++) {
			seen.push(...thread.items.map((row) => row.ref.id));
			if (!thread.next) break;
			thread = mail.thread({ seed: selected.ref, limit: 1, cursor: thread.next });
		}
		assert.deepEqual(seen, [noDate, noDate2, earlier, later]);
		assert.ok(plans.length >= 5);
		assert.ok(
			plans.every((plan) => plan.startsWith("SEARCH") && plan.includes("messages_thread_date")),
			plans.join("\n"),
		);
		plans.length = 0;
		let searches = mail.search({ ...searchAll, limit: 1 });
		while (searches.next) searches = mail.search({ ...searchAll, limit: 1, cursor: searches.next });
		assert.ok(
			plans.every((plan) => plan.startsWith("SEARCH") && plan.includes("messages_sent")),
			plans.join("\n"),
		);
		const single = recentContact.messages[1]!;
		assert.deepEqual(mail.thread({ seed: single.ref }).items, [single]);
		await assert.rejects(
			new MailBrowse(other, "another archive").body({ ref: { ...single.ref, id: 1 }, format: "plain" }),
			/changed or was not found/,
		);
		// Simulate passing an otherwise valid reference for identical message bytes and row number across holds.
		const foreign = new MailBrowse(db, "same bytes but different workspace/thing");
		await assert.rejects(foreign.body({ ref: selected.ref, format: "plain" }), /changed or was not found/);
		const plain = await mail.body({ ref: selected.ref, format: "plain" });
		assert.deepEqual(plain, { kind: "plain", text: "😀".repeat(BODY_CHARS), truncated: true });
		assert.equal(db.dropMessage(lone)?.id, lone);
		assert.equal(seed(db, "replacement", { subject: "Replacement" }), lone);
		await assert.rejects(mail.body({ ref: single.ref, format: "plain" }), /changed or was not found/);
	} finally {
		other.close();
		db.close();
	}
});

test("rich output is inert, attachment listings are metadata only, and the download keeps the exact bytes", async () => {
	const db = new CrmStore(":memory:");
	try {
		const mail = new MailBrowse(db, "preview fixtures");
		const mixed =
			'<p style="color:red" onclick="fail()">Hello &lt;script&gt; <a href="javascript:noop()">link text</a></p><script>drop script</script><img src="https://mail.example.test/pixel"><iframe srcdoc="&lt;p&gt;x"></iframe><base href="https://mail.example.test"><form action="https://mail.example.test"><input></form><svg><foreignObject><p>not allowed</p></foreignObject></svg><template>drop</template>';
		const html = Buffer.from("<!doctype html><p>Attachment HTML</p>");
		const oversized = Buffer.alloc(PREVIEW_BYTES + 1, 0x41);
		const raw = mailMime(
			[
				{ name: "../../original.html", mime: "text/html", data: html },
				{ name: "large.txt", mime: "text/plain", data: oversized },
				{ name: "passive.txt", mime: "text/plain", data: Buffer.from("Exact text bytes.\r\n") },
			],
			mixed,
		);
		const { id } = db.putRaw(raw, { bodyText: "plain", hasAttachments: true });
		const ref = mail.search(searchAll).items[0]!.header.ref;
		assert.equal(ref.id, id);
		assert.deepEqual(await mail.body({ ref, format: "rich" }), {
			kind: "rich",
			html: "<p>Hello &lt;script&gt; link text</p>",
			truncated: false,
		});
		assert.deepEqual(sanitizeRich(`<p>${"&".repeat(32_000)}</p>`), { kind: "unavailable" });
		const first = await mail.files({ ref, limit: 1 });
		assert.equal(first.total, 3);
		assert.equal(first.next, 0);
		assert.equal(first.items[0]?.name, "original.html");
		assert.equal("data" in first.items[0]!, false);
		const last = await mail.files({ ref, after: first.next });
		assert.equal(last.next, undefined);
		assert.deepEqual(
			last.items.map(({ index }) => index),
			[1, 2],
		);
		const htmlFile = { ref, index: 0, sha256: first.items[0]!.sha256 };
		assert.deepEqual(await mail.file({ ...htmlFile, purpose: "preview" }), { kind: "unavailable", reason: "format" });
		assert.deepEqual(await mail.file({ ...htmlFile, purpose: "download" }), {
			kind: "download",
			name: "original.html",
			data: new Uint8Array(html),
		});
		await assert.rejects(
			mail.file({ ...htmlFile, sha256: "0".repeat(64), purpose: "download" }),
			/changed or was not found/,
		);
		assert.deepEqual(await mail.file({ ref, index: 1, sha256: last.items[0]!.sha256, purpose: "preview" }), {
			kind: "unavailable",
			reason: "size",
		});
		const exact = await mail.file({ ref, index: 1, sha256: last.items[0]!.sha256, purpose: "download" });
		assert.equal(exact.kind, "download");
		assert.equal(Buffer.compare(exact.data, oversized), 0);
		assert.deepEqual(await mail.file({ ref, index: 2, sha256: last.items[1]!.sha256, purpose: "preview" }), {
			kind: "text",
			text: "Exact text bytes.\r\n",
		});
		assert.equal(Buffer.compare(raw, db.getRaw(id)!), 0);
	} finally {
		db.close();
	}
});

test("preview refuses spoofed, malformed and oversized data, while raw and exact download caps remain enforced", async () => {
	const valid = fixturePng();
	assert.equal(previewFile("image/png", valid).kind, "image");
	assert.equal(previewFile("image/jpeg", valid).kind, "unavailable");
	assert.equal(previewFile("image/png", valid.subarray(0, -1)).kind, "unavailable");
	assert.equal(previewFile("image/png", fixturePng(RASTER_SIDE + 1)).kind, "unavailable");
	assert.equal(previewFile("image/png", fixturePng(1, 1, Buffer.alloc(20))).kind, "unavailable");
	assert.equal(previewFile("image/png", Buffer.from("<svg/>")).kind, "unavailable");
	assert.equal(previewFile("text/plain", Buffer.from(" <svg/>")).kind, "unavailable");
	assert.equal(previewFile("text/plain", Uint8Array.of(0xff)).kind, "unavailable");
	assert.equal(previewFile("text/plain", Buffer.alloc(PREVIEW_TEXT_BYTES + 1, 65)).kind, "unavailable");
	const pdf = await fixturePdf("https://example.test/ignored");
	for (const mime of ["application/pdf", "application/x-pdf", "text/plain", "application/octet-stream"]) {
		assert.deepEqual(previewFile(mime, pdf), { kind: "unavailable", reason: "pdf" });
	}
	assert.deepEqual(previewFile("application/pdf", valid), { kind: "unavailable", reason: "pdf" });
	const db = new CrmStore(":memory:");
	try {
		const mail = new MailBrowse(db, "caps");
		const large = mailMime(
			[{ name: "large.bin", mime: "application/octet-stream", data: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1) }],
			"",
		);
		db.putRaw(large, { subject: "binary cap" });
		const ref = mail.search(searchAll).items[0]!.header.ref;
		const files = await mail.files({ ref });
		assert.deepEqual(await mail.file({ ref, purpose: "download", index: 0, sha256: files.items[0]!.sha256 }), {
			kind: "unavailable",
			reason: "size",
		});
		const oversized = db.putRaw(Buffer.alloc(MAX_RAW_MESSAGE_BYTES + 1), { subject: "decoded cap" });
		const big = mail.search({ ...searchAll, query: "decoded cap" }).items[0]!.header.ref;
		assert.deepEqual(await mail.body({ ref: big, format: "rich" }), { kind: "unavailable" });
		await assert.rejects(mail.files({ ref: big }), /parsing limit/);
		// An incorrect archived size must not let gzip allocate past the decoded cap.
		db.db.prepare("UPDATE messages SET raw_bytes = ? WHERE id = ?").run(16, oversized.id);
		await assert.rejects(mail.files({ ref: big }), /larger than|output length/i);
		db.putRaw(
			mailMime(
				[{ mime: "text/calendar", name: "invite.ics", data: Buffer.from("BEGIN:VCALENDAR\nEND:VCALENDAR") }],
				"",
			),
			{ subject: "calendar refusal" },
		);
		const calendar = mail.search({ ...searchAll, query: "calendar" }).items[0]!.header.ref;
		await assert.rejects(mail.files({ ref: calendar }), /Calendar attachments are refused/);
	} finally {
		db.close();
	}
});
