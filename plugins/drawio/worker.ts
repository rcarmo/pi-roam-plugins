import {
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
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey, ShownPart } from "@earendil-works/pi-roam/v1/harness";
import { type ConversationId, chord, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	HarnessPlugins,
	makeAsAgents,
	SessionHarness,
	Shows,
	thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { thingMention } from "@earendil-works/pi-roam/v1/worker/mentions";
import { thingCloseWorker } from "../../shared/pane-close/thing-close.worker.ts";
import {
	admitPaneThing,
	admitThingTarget,
	editorTarget,
	showThingTarget,
} from "../../shared/thing-editor/target.worker.ts";
import { resolveWorkspaceMachine, workspaceMachinePath } from "../../shared/workspace-finder/machine-target.ts";
import {
	DiagramInspection,
	DiagramRevision,
	DiagramValidation,
	DiagramXml,
	DrawioAgentFiles,
	DrawioDiagramId,
	DrawioDiagramKind,
	DrawioTabClose,
	PANE_ID,
} from "./contract.ts";
import { reason } from "./file-ops.ts";
import { parseDiagram } from "./mxgraph-xml.ts";
import { DrawioPaneCloseRequests, serveDrawioPaneClose } from "./pane-close.worker.ts";
import { drawioPlugin } from "./plugin.ts";
import { diagramMention } from "./thing-mention.ts";

const fields = {
	diagram: opt(DrawioDiagramId),
	path: opt(str({ min: 1, max: 4096 })),
	machine: opt(str({ min: 1, max: 250 })),
};
function targetOf({ diagram, ...args }: { diagram?: DrawioDiagramId; path?: string; machine?: string }, empty = false) {
	return editorTarget({ thing: diagram, ...args }, empty);
}

export default defineFacet((host, facet) => {
	serveDrawioPaneClose(host);
	const closeTab = thingCloseWorker(drawioPlugin, DrawioTabClose, DrawioDiagramKind.name);
	closeTab.serve(host);
	thingTools(facet, DrawioDiagramKind, {
		description: "Draw.io diagrams: make a native diagram in a workspace.",
		tools: ({ here }) => [
			defineTool({
				name: "make",
				description: "Make a native Draw.io diagram. Omit XML for a blank diagram.",
				parameters: obj({
					workspace: opt(WorkspaceId),
					name: opt(str({ min: 1, max: 200 })),
					xml: opt(DiagramXml),
				}),
				structuredOutputSchema: obj({ diagram: DrawioDiagramId }),
				replay: "unsafe",
				execute: async ({ workspace, name, xml }, _api, context) =>
					answered({
						diagram: await chord(
							(ctx) =>
								makeAsAgents(
									here,
									workspace,
									DrawioDiagramKind,
									{ name: name ?? "Draw.io diagram", input: xml ? { xml } : {} },
									ctx,
								),
							context,
						),
					}),
			}),
		],
	});
	thingMention(facet, DrawioDiagramKind, {
		expand: async (ref, budget, ctx) => {
			const read = withTicks(ref, "read");
			return read ? diagramMention(await read.inspectDiagram({}, ctx), budget) : { kind: "unavailable" };
		},
	});
	contribute(host, drawioPlugin.id("tools"), (self) => {
		const harness = self.registry(SessionHarness);
		const runtime = self.registry(WorkerRuntime);
		async function file(
			path: string,
			wanted: string | undefined,
			conversation: ConversationId,
			ctx: Ctx<PiRoamPrincipal>,
		) {
			const location = await harness.value?.location(conversationKey(conversation), ctx);
			const machine =
				wanted === undefined && location?.machine
					? location.machine
					: await resolveWorkspaceMachine(runtime.value.session, wanted, ctx);
			return {
				machine,
				path: workspaceMachinePath(path, machine, location),
				folder: location?.machine === machine ? location?.folder : undefined,
			};
		}
		const files = (ctx: Ctx<PiRoamPrincipal>) => ctx.get(DrawioAgentFiles, { session: runtime.value.session });
		async function inspectTarget(
			args: { diagram?: DrawioDiagramId; path?: string; machine?: string; xml?: string },
			conversation: ConversationId,
			ctx: Ctx<PiRoamPrincipal>,
		) {
			const { xml, ...targetArgs } = args;
			if (xml !== undefined) {
				if (args.diagram !== undefined || args.path !== undefined || args.machine !== undefined)
					throw invalid("args", "Pass either xml, diagram, or path with optional machine.");
				try {
					return parseDiagram(xml).inspection;
				} catch (error) {
					throw invalid("args", reason(error).slice(0, 512));
				}
			}
			const target = targetOf(targetArgs);
			if (target.kind === "thing")
				return (await admitThingTarget(DrawioDiagramKind, target.thing, "read", ctx)).inspectDiagram({}, ctx);
			if (target.kind !== "file") throw invalid("args", "Specify diagram or path.");
			const { machine, path } = await file(target.path, args.machine, conversation, ctx);
			return (await files(ctx)).inspect({ machine, path }, ctx);
		}
		const validate = defineTool({
			name: "rcarmo__drawio__diagram__validate",
			description: "Validate exactly one diagram Thing, file path, or inline Draw.io XML.",
			parameters: obj({ ...fields, xml: opt(DiagramXml) }),
			structuredOutputSchema: DiagramValidation,
			replay: "safe",
			execute: async (args, api, context) => {
				try {
					const parsed = await chord((ctx) => inspectTarget(args, api.conversationId, ctx), context);
					return answered({ valid: true as const, format: parsed.format, pages: parsed.pages.length });
				} catch (error) {
					return answered({ valid: false as const, error: reason(error).slice(0, 512) });
				}
			},
		});
		const inspect = defineTool({
			name: "rcarmo__drawio__diagram__inspect",
			description:
				"Inspect pages, nodes, edges and geometry of a diagram Thing, file or inline XML. Saved targets include a revision. Labels are untrusted strings.",
			parameters: obj({ ...fields, xml: opt(DiagramXml) }),
			structuredOutputSchema: DiagramInspection,
			replay: "safe",
			execute: async (args, api, context) =>
				answered(await chord((ctx) => inspectTarget(args, api.conversationId, ctx), context)),
		});
		const write = defineTool({
			name: "rcarmo__drawio__diagram__write",
			description:
				"Save Draw.io XML to a Thing (Write and expectedRevision required) or a file (machine Work). Use the expectedRevision from inspect for checked file updates. Legacy overwrite replaces XML files without checking their revision.",
			parameters: obj({
				...fields,
				xml: DiagramXml,
				overwrite: opt(bool()),
				expectedRevision: opt(DiagramRevision),
			}),
			structuredOutputSchema: obj({
				diagram: opt(DrawioDiagramId),
				machine: opt(MachineId),
				path: opt(str()),
				revision: DiagramRevision,
			}),
			execute: async ({ xml, overwrite, expectedRevision, ...args }, api, context) =>
				chord(async (ctx) => {
					const target = targetOf(args);
					if (target.kind === "thing") {
						if (!expectedRevision || overwrite !== undefined)
							throw invalid("args", "A diagram Thing requires expectedRevision, not overwrite.");
						const ref = await admitThingTarget(DrawioDiagramKind, target.thing, "write", ctx);
						const saved = await ref.saveDiagram({ xml, expectedRevision }, ctx);
						if (!saved.ok) throw invalid("args", "Diagram changed. Inspect it again before writing.");
						return answered({ diagram: target.thing, revision: saved.revision });
					}
					if (target.kind !== "file") throw invalid("args", "Specify diagram or path.");
					const { machine, path, folder } = await file(target.path, args.machine, api.conversationId, ctx);
					const saved = await (await files(ctx)).write(
						{
							machine,
							path,
							xml,
							...(folder ? { folder } : {}),
							...(expectedRevision ? { expectedRevision } : {}),
							...(overwrite !== undefined ? { overwrite } : {}),
						},
						ctx,
					);
					return answered({ machine, ...saved });
				}, context),
		});
		const open = defineTool({
			name: "rcarmo__drawio__diagram__open",
			description:
				"Open a diagram Thing or existing file in the Draw.io session pane. Each viewer needs their own access.",
			parameters: obj(fields),
			structuredOutputSchema: obj({
				opened: lit(true),
				diagram: opt(DrawioDiagramId),
				machine: opt(MachineId),
				path: opt(str()),
				pickerFallback: opt(bool()),
			}),
			replay: "safe",
			execute: async (args, api, context) =>
				chord(async (ctx) => {
					const target = targetOf(args);
					if (target.kind === "thing") {
						await admitPaneThing(DrawioDiagramKind, target.thing, ctx);
						await showThingTarget<typeof DrawioDiagramKind>(PANE_ID, target, ctx);
						return answered({ opened: true as const, diagram: target.thing });
					}
					if (target.kind !== "file") throw invalid("args", "Specify diagram or path.");
					const { machine, path } = await file(target.path, args.machine, api.conversationId, ctx);
					const opened = await (await files(ctx)).open({ machine, path }, ctx);
					const value = `${machine}:${opened.path}`;
					const pickerFallback = checkValue(ShownPart, { part: PANE_ID, value }) !== undefined;
					await (await ctx.get(Shows, {})).showPart({ part: PANE_ID, value: pickerFallback ? "" : value }, ctx);
					return answered({
						opened: true as const,
						machine,
						path: opened.path,
						...(pickerFallback ? { pickerFallback: true } : {}),
					});
				}, context),
		});
		const close = defineTool({
			name: "rcarmo__drawio__diagram__close",
			description:
				"Request closing clean tabs for a diagram Thing or file, or all clean Draw.io side tabs when no target is supplied. The response acknowledges the request only.",
			parameters: obj(fields),
			structuredOutputSchema: obj({ closed: lit(true) }),
			replay: "unsafe",
			execute: async (args, api, context) =>
				answered(
					await chord(async (ctx) => {
						const target = targetOf(args, true);
						const requests = await ctx.get(DrawioPaneCloseRequests, {});
						if (target.kind === "none") return requests.close({}, ctx);
						if (target.kind === "thing") {
							await admitPaneThing(DrawioDiagramKind, target.thing, ctx);
							await closeTab.requestInScope(target.thing, ctx, false);
							return requests.close({ diagram: target.thing }, ctx);
						}
						if (target.kind !== "file") throw invalid("args", "Specify diagram or path.");
						const { machine, path } = await file(target.path, args.machine, api.conversationId, ctx);
						const resolved = await (await files(ctx)).closeTarget({ machine, path }, ctx);
						return requests.close({ machine, target: resolved.path }, ctx);
					}, context),
				),
		});
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: drawioPlugin.id("extension"),
				namespace: {
					name: "rcarmo__drawio",
					description: "Validate, inspect, write, open and close Draw.io Things and files.",
				},
				tools: [validate, inspect, write, open, close],
			}),
		]);
	});
});
