import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, TEST_PLACES, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { DreamIndexStore, SourceStaleError } from "../index-store.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

it("indexes Markdown with exact 1-based line ranges, fails closed on source_stale, and runs 4-phase Dream consolidation", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dream-store-"));
	const notesDir = join(dir, "notes");
	const dbPath = join(dir, "index.sqlite");
	const store = new DreamIndexStore(dbPath, notesDir);

	try {
		await writeFile(
			join(notesDir, "architecture.md"),
			[
				"# Architecture Notes",
				"Line two overview of the storage layer.",
				"",
				"## Raft Consensus",
				"Quorum leases prevent split-brain writes during failover.",
				"Heartbeat timeout is 300ms.",
			].join("\n"),
			"utf8",
		);

		const st = store.rebuildIndex();
		assert.equal(st.filesIndexed, 1);
		assert.equal(st.chunksIndexed, 2);

		const hits = store.queryNotes("quorum split-brain");
		assert.equal(hits.length, 1);
		assert.equal(hits[0]!.path, "architecture.md");
		assert.equal(hits[0]!.startLine, 4);
		assert.equal(hits[0]!.endLine, 6);

		const chunk = store.getNoteChunk(hits[0]!.chunkId, hits[0]!.sourceRevision);
		assert.match(chunk.text, /Heartbeat timeout is 300ms/);

		// Mutate underlying Markdown file without rebuilding -> must fail closed with `SourceStaleError` (`source_stale`)!
		await writeFile(join(notesDir, "architecture.md"), "# Mutated\nChanged underneath!\n", "utf8");
		assert.throws(
			() => store.getNoteChunk(hits[0]!.chunkId),
			(err: unknown) => {
				assert.ok(err instanceof SourceStaleError);
				assert.match(err.message, /source_stale/);
				return true;
			},
		);

		// Scheduled Dream run with zero signals skips cleanly (`skipped_no_activity`).
		const skipped = store.runDream({ days: 1, force: false, trigger: "scheduled" });
		assert.equal(skipped.run.status, "skipped_no_activity");

		// Record a session signal -> Dream consolidates into `daily/YYYY-MM-DD.md` and rebuilds index!
		const nowMs = Date.parse("2026-12-24T04:00:00Z");
		store.recordSignal("01a29f30-8cb2-73c8-8265-a086e56a06b3", "Verified FTS5 revision-cited recall.", nowMs - 1000);
		const consolidated = store.runDream({ days: 1, force: false, trigger: "scheduled", nowMs });
		assert.equal(consolidated.run.status, "consolidated");
		assert.equal(consolidated.run.signalsProcessed, 1);
		assert.equal(consolidated.run.journalPath, "daily/2026-12-24.md");

		// Newly consolidated daily journal is immediately searchable via FTS5!
		const journalHits = store.queryNotes("revision-cited");
		assert.ok(journalHits.some((h) => h.path === "daily/2026-12-24.md"));
	} finally {
		store.close();
		await rm(dir, { recursive: true, force: true });
	}
});

it("exposes rcarmo__dream Code Mode tools end-to-end in an isolated worker", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "dream-isolated-"));
	await cp(ROOT, join(isolated, "dream"), { recursive: true });
	const pluginDir = join(isolated, "dream");

	const server = await testServer({ plugins: [pluginDir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const harness = await testHarness(server, { plugins: [pluginDir, TEST_PLACES] }, context);
		try {
			let toolOutput = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								const ran = await tools.rcarmo__dream__run({ days: 1, force: true });
								const queried = await tools.rcarmo__dream__notes__query({ query: "Consolidation" });
								const chunk = await tools.rcarmo__dream__notes__get({
									chunkId: queried.results[0].chunkId,
									expectedRevision: queried.results[0].sourceRevision
								});
								await tools.rcarmo__dream__pane__open({});
								return { status: ran.run.status, hits: queried.results.length, startLine: chunk.startLine };
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					toolOutput = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Dream recall verified.");
				},
			]);

			const turn = await harness.ask("Run Dream and query notes", context);
			assert.equal(turn.status, "done");
			assert.match(toolOutput, /\\"status\\":\\"consolidated\\"/);
			assert.match(toolOutput, /\\"hits\\":1/);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});
