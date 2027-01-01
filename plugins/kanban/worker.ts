import {
	arr,
	bool,
	type Ctx,
	checkValue,
	contribute,
	defineFacet,
	invalid,
	lit,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
	union,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey, ShownPart } from "@earendil-works/pi-roam/v1/harness";
import { chord, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	againWhen,
	answered,
	type CodeModeTool,
	defineTool,
	makeAsAgents,
	managedPart,
	SessionHarness,
	type SessionObjects,
	Shows,
	switchesTools,
	thingHarness,
	thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { thingMention } from "@earendil-works/pi-roam/v1/worker/mentions";
import { thingCloseWorker } from "../../shared/pane-close/thing-close.worker.ts";
import { sourceMention } from "../../shared/thing-editor/mention.worker.ts";
import {
	admitPaneThing,
	admitThingTarget,
	assertThingEditorSwitch,
	editorTarget,
	showThingTarget,
} from "../../shared/thing-editor/target.worker.ts";
import { resolveWorkspaceMachine, workspaceMachinePath } from "../../shared/workspace-finder/machine-target.ts";
import {
	AgentChangeBoardResultSchema,
	AgentGuideBoardResultSchema,
	AgentReadBoardResultSchema,
	CreatedBoardSchema,
	encodeKanbanShowSpot,
	isKanbanBoardPath,
	KANBAN_PANE_ID,
	KANBAN_SWITCHES,
	KanbanAgentService,
	KanbanBoardId,
	KanbanBoardKind,
	KanbanGuideInputSchema,
	KanbanOperationSchema,
	type KanbanSwitch,
	KanbanTabClose,
	KanbanThingChange,
	KanbanThingReadTool,
	KanbanToolsKind,
	MAX_KANBAN_BATCH_OPS,
	RevisionSchema,
	StarterLanesSchema,
} from "./contract.ts";
import { KanbanPaneCloseRequests, serveKanbanPaneClose } from "./pane-close.worker.ts";
import { kanbanPlugin } from "./plugin.ts";

const pathField = str({ min: 1, max: 4096 });
const machineField = opt(str({ min: 1, max: 250 }));
const fileFields = { path: pathField, machine: machineField };
const fields = { path: opt(pathField), machine: machineField, board: opt(KanbanBoardId) };
const targetOf = ({ board, ...args }: { board?: KanbanBoardId; path?: string; machine?: string }, empty = false) =>
	editorTarget({ ...args, thing: board }, empty);

export default defineFacet((host, self) => {
	serveKanbanPaneClose(host);
	const closeTab = thingCloseWorker(kanbanPlugin, KanbanTabClose, KanbanBoardKind.name);
	closeTab.serve(host);
	switchesTools(self, KanbanToolsKind, {
		description: "Set Kanban agent tool switches.",
		names: KANBAN_SWITCHES,
		seed: "Kanban",
	});
	thingTools(self, KanbanBoardKind, {
		description: "Kanban boards: create a native board in a workspace.",
		tools: ({ here }) => [
			defineTool({
				name: "make",
				description: "Make a Kanban board. Omit lanes for Backlog, In progress and Done.",
				parameters: obj({
					workspace: opt(WorkspaceId),
					name: opt(str({ min: 1, max: 200 })),
					lanes: opt(StarterLanesSchema),
				}),
				structuredOutputSchema: obj({ board: KanbanBoardId }),
				replay: "unsafe",
				execute: async ({ workspace, name, lanes }, _api, context) =>
					answered({
						board: await chord(async (ctx) => {
							await assertThingEditorSwitch(here, KanbanToolsKind, "change", ctx);
							return makeAsAgents(
								here,
								workspace,
								KanbanBoardKind,
								{ name: name ?? "Kanban board", input: lanes ? { lanes } : {} },
								ctx,
							);
						}, context),
					}),
			}),
		],
	});
	thingMention(self, KanbanBoardKind, {
		expand: async (ref, budget, ctx) => {
			const read = withTicks(ref, "read");
			if (!read) return { kind: "unavailable" };
			const { markdown, revision } = await read.readContent({}, ctx);
			return sourceMention(markdown, revision, "rcarmo__kanban__board__read", budget);
		},
	});
	contribute(host, kanbanPlugin.id("tools"), (self) => {
		const session = self.registry(WorkerRuntime).value.session;
		const harness = self.registry(SessionHarness);
		async function file(
			path: string,
			machine: string | undefined,
			api: Parameters<CodeModeTool["execute"]>[1],
			ctx: Ctx<PiRoamPrincipal>,
			close = false,
		) {
			const location = await harness.value?.location(conversationKey(api.conversationId), ctx);
			const selected =
				machine === undefined && location?.machine
					? location.machine
					: await resolveWorkspaceMachine(session, machine, ctx, close);
			const full = workspaceMachinePath(path, selected, location);
			if (close && full.startsWith("~/"))
				throw invalid("args", "Pass the canonical full path from read or open to close a file tab.");
			if (!isKanbanBoardPath(full)) throw invalid("args", 'Kanban files end in ".kanban.md".');
			return { machine: selected, path: full };
		}
		const entries = (here: SessionObjects["here"]) => {
			const check = (name: KanbanSwitch, ctx: Ctx<PiRoamPrincipal>) =>
				assertThingEditorSwitch(here, KanbanToolsKind, name, ctx);
			const open = defineTool({
				name: "rcarmo__kanban__board__open",
				description: "Open a board Thing or a .kanban.md file in the session side pane without taking focus.",
				parameters: obj(fields),
				structuredOutputSchema: union([
					obj({ opened: lit(true), board: KanbanBoardId }),
					obj({ opened: lit(true), machine: MachineId, path: str(), pickerFallback: opt(bool()) }),
				]),
				replay: "safe",
				execute: async (args, api, context) =>
					chord(async (ctx) => {
						const target = targetOf(args);
						if (target.kind === "thing") {
							await check("open", ctx);
							await admitPaneThing(KanbanBoardKind, target.thing, ctx);
							await showThingTarget<typeof KanbanBoardKind>(
								KANBAN_PANE_ID,
								{ kind: "thing", thing: target.thing },
								ctx,
							);
							return answered({ opened: true as const, board: target.thing });
						}
						if (target.kind !== "file") throw invalid("args", "Specify a board or path.");
						const service = await ctx.get(KanbanAgentService, { session });
						const spot = await service.openTarget(await file(target.path, args.machine, api, ctx), ctx);
						const value = encodeKanbanShowSpot(spot);
						const pickerFallback = checkValue(ShownPart, { part: KANBAN_PANE_ID, value }) !== undefined;
						await (await ctx.get(Shows, {})).showPart(
							{ part: KANBAN_PANE_ID, value: pickerFallback ? "" : value },
							ctx,
						);
						return answered({
							opened: true as const,
							...spot,
							...(pickerFallback ? { pickerFallback: true } : {}),
						});
					}, context),
			});
			const close = defineTool({
				name: "rcarmo__kanban__board__close",
				description:
					"Request closing clean Kanban tabs in this session. Target a board Thing, a canonical file path, or all side panes.",
				parameters: obj(fields),
				structuredOutputSchema: obj({ requested: lit(true) }),
				replay: "unsafe",
				execute: async (args, api, context) =>
					answered(
						await chord(async (ctx) => {
							const target = targetOf(args, true);
							await assertThingEditorSwitch(here, KanbanToolsKind, "close", ctx, target.kind !== "thing");
							if (target.kind === "thing") {
								await admitPaneThing(KanbanBoardKind, target.thing, ctx);
								await closeTab.requestInScope(target.thing, ctx, false);
								return (await ctx.get(KanbanPaneCloseRequests, {})).close({ board: target.thing }, ctx);
							}
							const spot =
								target.kind === "file" ? await file(target.path, args.machine, api, ctx, true) : undefined;
							return (await ctx.get(KanbanPaneCloseRequests, {})).close(
								{ ...(spot ? { target: spot } : {}) },
								ctx,
							);
						}, context),
					),
			});
			const read = defineTool({
				name: "rcarmo__kanban__board__read",
				description:
					"Read a board Thing or session-folder board file. Lane and card IDs apply only to the returned revision.",
				parameters: obj(fields),
				structuredOutputSchema: union([KanbanThingReadTool, AgentReadBoardResultSchema]),
				replay: "safe",
				execute: async (args, api, context) =>
					answered(
						await chord(async (ctx) => {
							const target = targetOf(args);
							if (target.kind === "thing") {
								await check("read", ctx);
								const ref = await admitThingTarget(KanbanBoardKind, target.thing, "read", ctx);
								return { board: target.thing, ...(await ref.readBoard({}, ctx)) };
							}
							if (target.kind !== "file") throw invalid("args", "Specify a board or path.");
							return (await ctx.get(KanbanAgentService, { session })).readBoard(
								await file(target.path, args.machine, api, ctx),
								ctx,
							);
						}, context),
					),
			});
			const create = defineTool({
				name: "rcarmo__kanban__board__create",
				description:
					"Create a .kanban.md file in an existing session folder. Requires local File editor and machine Work. Refuses an existing file.",
				parameters: obj({ ...fileFields, lanes: StarterLanesSchema }),
				structuredOutputSchema: CreatedBoardSchema,
				replay: "unsafe",
				execute: async ({ path, machine, lanes }, api, context) =>
					answered(
						await chord(
							async (ctx) =>
								(await ctx.get(KanbanAgentService, { session })).createBoard(
									{ ...(await file(path, machine, api, ctx)), lanes },
									ctx,
								),
							context,
						),
					),
			});
			const change = defineTool({
				name: "rcarmo__kanban__board__change",
				description:
					"Apply an atomic batch to a board Thing (Write) or canonical file (local File editor and Work). Use the revision from read. Positions are zero based. Re-read on conflict.",
				parameters: obj({
					...fields,
					expectedRevision: RevisionSchema,
					operations: arr(KanbanOperationSchema, { min: 1, max: MAX_KANBAN_BATCH_OPS }),
				}),
				structuredOutputSchema: union([KanbanThingChange, AgentChangeBoardResultSchema]),
				replay: "unsafe",
				execute: async ({ operations, expectedRevision, ...args }, api, context) =>
					answered(
						await chord(async (ctx) => {
							const target = targetOf(args);
							if (target.kind === "thing") {
								await check("change", ctx);
								return (await admitThingTarget(KanbanBoardKind, target.thing, "write", ctx)).changeBoard(
									{ operations, expectedRevision },
									ctx,
								);
							}
							if (target.kind !== "file") throw invalid("args", "Specify a board or path.");
							return (await ctx.get(KanbanAgentService, { session })).changeBoard(
								{ ...(await file(target.path, args.machine, api, ctx)), operations, expectedRevision },
								ctx,
							);
						}, context),
					),
			});
			const guide = defineTool({
				name: "rcarmo__kanban__board__guide",
				description:
					"Guide at a saved revision: point, highlight, annotate or clear. Thing guidance needs Write. This tool does not edit content.",
				parameters: obj({ ...fields, guide: KanbanGuideInputSchema }),
				structuredOutputSchema: union([
					obj({ guided: lit(true), board: KanbanBoardId, revision: RevisionSchema }),
					AgentGuideBoardResultSchema,
				]),
				replay: "unsafe",
				execute: async ({ guide, ...args }, api, context) =>
					answered(
						await chord(async (ctx) => {
							const target = targetOf(args);
							if (target.kind === "thing") {
								await check("guide", ctx);
								await (await admitThingTarget(KanbanBoardKind, target.thing, "write", ctx)).guideBoard(
									guide,
									ctx,
								);
								return { guided: true as const, board: target.thing, revision: guide.revision };
							}
							if (target.kind !== "file") throw invalid("args", "Specify a board or path.");
							return (await ctx.get(KanbanAgentService, { session })).guideBoard(
								{ ...(await file(target.path, args.machine, api, ctx)), guide },
								ctx,
							);
						}, context),
					),
			});
			return [
				["open", open],
				["close", close],
				["read", read],
				["change", change],
				["guide", guide],
				["change", create, true],
			] as const;
		};
		thingHarness(self, KanbanToolsKind, (things, { here }) => {
			const nearest = things.at(-1);
			const active = nearest && withTicks(nearest.ref, "use");
			const off = active?.disabled.value ?? [];
			const tools = entries(here)
				.filter(
					([name, , fileOnly]) =>
						!off.includes(name) && (!fileOnly || (nearest?.depth === 0 && nearest.granted.has("changeFiles"))),
				)
				.map(([, tool]) => ({
					...tool,
					namespace: {
						name: "rcarmo__kanban",
						description: "Inspect, guide or edit Kanban board Things and files.",
					},
				}));
			return {
				ownNamespace: "rcarmo__kanban",
				tools,
				...managedPart(off),
				...(active ? { again: againWhen([active.disabled], (value) => value.join(",")) } : {}),
			};
		});
	});
});
