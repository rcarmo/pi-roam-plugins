// Worker facet for `rcarmo.dream`: records session turn activity signals for AutoDream
// and exposes `rcarmo__dream` Code Mode tools (`notes__query`, `notes__get`, `status`, `run`, `index__rebuild`, `pane__open`, `pane__close`).

import {
	arr,
	BACKGROUND_CONTEXT,
	bool,
	contribute,
	defineFacet,
	int,
	lit,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import {
	type AssistantMessage,
	chord,
	defineExtension,
	GenerationTask,
	hook,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { DreamChunkCitationSchema, DreamRunRecordSchema, DreamService, DreamStatusSchema } from "./contract.ts";
import { dreamPlugin } from "./plugin.ts";

function extractAssistantText(msg: AssistantMessage): string {
	const parts: string[] = [];
	for (const block of msg.content) {
		if (block.type === "text" && block.text.trim()) {
			parts.push(block.text.trim());
		}
	}
	return parts.join(" ").slice(0, 600);
}

import { DreamPaneCloseRequests, serveDreamPaneClose } from "./pane-close.worker.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	serveDreamPaneClose(host);
	contribute(host, dreamPlugin.id("harness"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const session = runtime.value.session;

		const queryTool = defineTool({
			name: "rcarmo__dream__notes__query",
			description:
				"Search the derived SQLite FTS5 Markdown memory index and return revision-cited line spans (`{ chunkId, sourceRevision, path, startLine, endLine, text }`). Fails closed (`source_stale`) if a matched file changed on disk since indexing.",
			parameters: obj({
				query: str({ min: 1, max: 400 }),
				limit: opt(int({ min: 1, max: 50 })),
			}),
			structuredOutputSchema: obj({ results: arr(DreamChunkCitationSchema) }),
			replay: "safe",
			execute: async ({ query, limit }, _api, context) =>
				answered(
					await chord(
						async (ctx) =>
							(await ctx.get(DreamService, {})).queryNotes(
								{ query, ...(limit !== undefined ? { limit } : {}) },
								ctx,
							),
						context,
					),
				),
		});

		const getTool = defineTool({
			name: "rcarmo__dream__notes__get",
			description:
				"Read an indexed Markdown chunk by `chunkId` (with optional `expectedRevision`), verifying its SHA-256 `sourceRevision` against disk and failing closed (`source_stale`) if the file changed.",
			parameters: obj({
				chunkId: str({ min: 1, max: 200 }),
				expectedRevision: opt(str({ min: 1, max: 128 })),
			}),
			structuredOutputSchema: DreamChunkCitationSchema,
			replay: "safe",
			execute: async ({ chunkId, expectedRevision }, _api, context) =>
				answered(
					await chord(
						async (ctx) =>
							(await ctx.get(DreamService, {})).getNoteChunk(
								{
									chunkId,
									...(expectedRevision !== undefined ? { expectedRevision } : {}),
								},
								ctx,
							),
						context,
					),
				),
		});

		const statusTool = defineTool({
			name: "rcarmo__dream__status",
			description: "Read Dream FTS5 index coverage, notes directory, pending turn signals, and recent Dream runs.",
			parameters: obj({}),
			structuredOutputSchema: DreamStatusSchema,
			replay: "safe",
			execute: async (_args, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(DreamService, {})).status({}, ctx), context)),
		});

		const rebuildTool = defineTool({
			name: "rcarmo__dream__index__rebuild",
			description: "Rebuild the derived SQLite FTS5 chunk index from authoritative Markdown files on disk.",
			parameters: obj({}),
			structuredOutputSchema: DreamStatusSchema,
			execute: async (_args, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(DreamService, {})).rebuildIndex({}, ctx), context)),
		});

		const runTool = defineTool({
			name: "rcarmo__dream__run",
			description:
				"Run 4-phase Dream memory consolidation (`Orient -> Signal -> Consolidate -> Prune & Index`) over the last `days` window (`force: true` runs even when no new signals arrived).",
			parameters: obj({
				days: opt(int({ min: 1, max: 30 })),
				force: opt(bool()),
			}),
			structuredOutputSchema: obj({ run: DreamRunRecordSchema, status: DreamStatusSchema }),
			execute: async ({ days, force }, _api, context) =>
				answered(
					await chord(
						async (ctx) =>
							(await ctx.get(DreamService, {})).runDream(
								{
									...(days !== undefined ? { days } : {}),
									...(force !== undefined ? { force } : {}),
									trigger: "manual",
								},
								ctx,
							),
						context,
					),
				),
		});

		const openPaneTool = defineTool({
			name: "rcarmo__dream__pane__open",
			description: "Open the Dream memory side-pane beside the conversation for everyone viewing this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async (_args, _api, context) => {
				await chord(
					async (ctx) => (await ctx.get(Shows, {})).showPart({ part: dreamPlugin.id("pane"), value: "" }, ctx),
					context,
				);
				return answered({ opened: true as const });
			},
		});

		const closePaneTool = defineTool({
			name: "rcarmo__dream__pane__close",
			description: "Close any open Dream memory side-pane tabs in this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ closed: lit(true) }),
			replay: "unsafe",
			execute: async (_args, _api, context) => {
				await chord(async (ctx) => (await ctx.get(DreamPaneCloseRequests, {})).close({}, ctx), context);
				return answered({ closed: true as const });
			},
		});

		const extension = defineExtension({
			name: dreamPlugin.id("extension"),
			namespace: {
				name: "rcarmo__dream",
				description:
					"Dream memory consolidation & FTS5 note recall: search/read revision-cited Markdown chunks, rebuild the index, trigger consolidation, and open or close the Dream pane.",
			},
			tools: [queryTool, getTool, statusTool, rebuildTool, runTool, openPaneTool, closePaneTool],
			hooks: [
				hook(GenerationTask, {
					afterResponse(message) {
						const excerpt = extractAssistantText(message);
						if (!excerpt) return;
						void runtime.value.host
							.root(
								async (ctx) =>
									(await ctx.get(DreamService, {})).recordSignal(
										{ session, excerpt, timestampMs: Date.now() },
										ctx,
									),
								BACKGROUND_CONTEXT,
							)
							.catch(() => {});
					},
				}),
			],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
