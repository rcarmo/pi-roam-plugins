import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { UsageAdmin } from "../../usage/contract.ts";
import { DEFAULT_DREAM_PROMPT, DreamService } from "../contract.ts";
import { DreamIndexStore, SourceStaleError } from "../index-store.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const USAGE_ROOT = fileURLToPath(new URL("../../usage/", import.meta.url));

it("indexes Markdown with exact 1-based line ranges, fails closed on source_stale, skips synthesis on idle runs, and tracks model tokens", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dream-store-"));
	const notesDir = join(dir, "notes");
	const dbPath = join(dir, "index.sqlite");
	let synthCalls = 0;

	const store = new DreamIndexStore(dbPath, notesDir, {
		synthesize: async ({ choice }) => {
			synthCalls += 1;
			return {
				synthesizedMarkdown: `### Synthesized by \`${choice.model}\`\n- Consolidated revision-cited recall check.`,
				spend: {
					providerRef: choice.provider,
					providerKind: "pi.providers.openai",
					providerName: "OpenAI",
					model: choice.model,
					input: 64,
					output: 24,
					cacheRead: 0,
					cacheWrite: 0,
					reasoning: 0,
					total: 88,
					costUSD: 0.0008,
				},
			};
		},
	});

	try {
		assert.equal(store.status().synthesizer.enabled, false);
		assert.equal(store.status().synthesizer.model, null);
		assert.equal(store.status().synthesizer.prompt, DEFAULT_DREAM_PROMPT);
		assert.equal(store.status().synthesizerUsage.totalTokens, 0);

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

		// Enable Dream synthesizer; scheduled run with zero signals must skip without calling the model!
		store.setSynthesizer({
			enabled: true,
			model: {
				provider: ids.thing("openai") as never,
				model: "gpt-6.2-sol" as ModelId,
				thinking: "off",
			},
			prompt: "Summarize key architecture decisions.",
		});

		const skipped = await store.runDream({ days: 1, force: false, trigger: "scheduled" });
		assert.equal(skipped.run.status, "skipped_no_activity");
		assert.equal(synthCalls, 0);

		// Record a session signal -> Dream synthesizes with the model, tracks tokens, and rebuilds FTS5!
		const nowMs = Date.parse("2026-12-24T04:00:00Z");
		store.recordSignal("01a29f30-8cb2-73c8-8265-a086e56a06b3", "Verified FTS5 revision-cited recall.", nowMs - 1000);
		const consolidated = await store.runDream({ days: 1, force: false, trigger: "scheduled", nowMs });
		assert.equal(consolidated.run.status, "consolidated");
		assert.equal(consolidated.run.synthesized, true);
		assert.equal(consolidated.run.dreamTokens, 88);
		assert.equal(synthCalls, 1);
		assert.equal(store.status().synthesizerUsage.calls, 1);
		assert.equal(store.status().synthesizerUsage.totalTokens, 88);

		const journalHits = store.queryNotes("revision-cited");
		assert.ok(journalHits.some((h) => h.path === "daily/2026-12-24.md"));
	} finally {
		store.close();
		await rm(dir, { recursive: true, force: true });
	}
});

it("synthesizes Dream consolidations via a selected ModelProvider and tracks spent tokens in rcarmo.usage", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "dream-isolated-"));
	await cp(ROOT, join(isolated, "dream"), { recursive: true });
	await cp(USAGE_ROOT, join(isolated, "usage"), { recursive: true });
	const dreamDir = join(isolated, "dream");
	const usageDir = join(isolated, "usage");

	const server = await testServer({ plugins: [dreamDir, usageDir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const user = await owner(server, context);
		const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		const fauxProviderId = await testModelProvider(
			server,
			{
				workspace: pi,
				by: user,
				script: ["### Consolidated Memory\n- Synthesized quorum lease notes."],
			},
			context,
		);

		await server.host.root(
			async (ctx) => {
				const svc = await ctx.get(DreamService, {});
				try {
					assert.equal((await svc.status({}, ctx)).synthesizer.enabled, false);
					await svc.configure(
						{
							synthesizer: {
								enabled: true,
								model: {
									provider: fauxProviderId,
									model: "faux-1" as ModelId,
									thinking: "off",
								},
								prompt: "Consolidate into Markdown bullets.",
							},
						},
						ctx,
					);
				} finally {
					svc.release();
				}
			},
			context,
			{ principal: user },
		);

		const harness = await testHarness(server, { plugins: [dreamDir, usageDir, TEST_PLACES] }, context);
		try {
			// Record a real activity signal before running consolidation.
			await server.host.root(async (ctx) => {
				const svc = await ctx.get(DreamService, {});
				try {
					await svc.recordSignal(
						{
							session: ids.session("signal-src"),
							excerpt: "Implemented quorum lease handoff.",
							timestampMs: Date.now(),
						},
						ctx,
					);
				} finally {
					svc.release();
				}
			}, context);

			let toolOutput = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								const ran = await tools.rcarmo__dream__run({ days: 1, force: true });
								const queried = await tools.rcarmo__dream__notes__query({ query: "Synthesized quorum" });
								const chunk = await tools.rcarmo__dream__notes__get({
									chunkId: queried.results[0].chunkId,
									expectedRevision: queried.results[0].sourceRevision
								});
								await tools.rcarmo__dream__pane__open({});
								await tools.rcarmo__dream__pane__close({});
								return {
									status: ran.run.status,
									synthesized: ran.run.synthesized ?? false,
									calls: ran.status.synthesizerUsage.calls,
									hits: queried.results.length,
									startLine: chunk.startLine
								};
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
			assert.match(toolOutput, /\\"synthesized\\":true/);
			assert.match(toolOutput, /\\"calls\\":1/);
			assert.match(toolOutput, /\\"hits\\":1/);

			// Confirm Dream synthesis token spend was recorded in `rcarmo.usage`!
			const usageReport = await server.host.root(
				async (ctx) => {
					const usageAdmin = await ctx.get(UsageAdmin, {});
					try {
						return await usageAdmin.queryUsage({ scope: "instance", windowDays: 7 }, ctx);
					} finally {
						usageAdmin.release();
					}
				},
				context,
				{ principal: user },
			);
			const fauxSeries = usageReport.series.find((s) => s.model === "faux-1");
			assert.ok(fauxSeries !== undefined, "expected faux-1 Dream synthesis series in Usage ledger");
			assert.ok(fauxSeries.total > 0, "expected positive token count tracked in Usage ledger");
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});
