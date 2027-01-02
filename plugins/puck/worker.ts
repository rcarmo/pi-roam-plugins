import { createHash } from "node:crypto";
import {
	arr,
	bool,
	type Ctx,
	checkValue,
	contribute,
	defineFacet,
	event,
	int,
	invalid,
	lit,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	str,
	union,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationKey, ShownPart } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess, chord, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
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
import {
	admitPaneThing,
	admitThingTarget,
	assertThingEditorSwitch,
	editorTarget,
} from "../../shared/thing-editor/target.worker.ts";
import { resolveWorkspaceMachine, workspaceMachinePath } from "../../shared/workspace-finder/machine-target.ts";
import {
	Canvas,
	CanvasClose,
	CanvasId,
	CloseEvent,
	FileService,
	FileTarget,
	LayerId,
	NodePatch,
	Operations,
	PaneClose,
	Path,
	PUCK_PANE,
	PuckTools,
	Revision,
	type Snapshot,
	SWITCHES,
	type Switch,
} from "./contract.ts";
import { renderHtml, snapshotEntries } from "./export.ts";
import {
	apply,
	artboard,
	BLOCKS,
	decode,
	emptyDesign,
	encode,
	findNode,
	isDesignPath,
	MAX_BYTES,
	MAX_DEPTH,
	MAX_NODES,
	MAX_OPS,
	SPEC,
} from "./model.ts";
import { puckPlugin } from "./plugin.ts";
import { RECIPE_IDS, RECIPES, recipeOperations, recipeTitle } from "./recipes.ts";
import { formatSpot, identity, type Spot } from "./spot.ts";

const targetFields = { canvas: opt(CanvasId), path: opt(Path), machine: opt(str({ min: 1, max: 250 })) };
const pickFields = { board: opt(LayerId), node: opt(LayerId) };
type Args = { canvas?: CanvasId; path?: string; machine?: string; board?: string; node?: string };
type Bound = { canvas: CanvasId } | { file: FileTarget };
const targetResult = union([obj({ canvas: CanvasId }), obj({ file: FileTarget })]);
const resultFields = { target: targetResult, revision: Revision };
const row = obj({
	board: LayerId,
	node: opt(LayerId),
	parent: opt(LayerId),
	type: str(),
	name: str(),
	index: int({ min: 0 }),
	x: num(),
	y: num(),
	width: num(),
	height: num(),
	background: opt(str()),
	properties: opt(NodePatch),
});
const closeRequest = puckPlugin.local("close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(CloseEvent),
		request: method(obj({ file: opt(FileTarget), canvas: opt(CanvasId) }), obj({ requested: lit(true) })),
	},
});
const group = {
	name: "rcarmo__puck",
	description: "Inspect, preview, export and edit saved design Things and workspace files.",
};
const panes = { name: "rcarmo__puck", description: "Request opening or closing a Puck session pane." };
const boundedText = (content: string) => {
	if (new TextEncoder().encode(content).length > MAX_BYTES) throw invalid("args", "Design content exceeds 192 KiB.");
	return content;
};

export default defineFacet((host, self) => {
	switchesTools(self, PuckTools, { description: "Manage Puck agent tool switches.", names: SWITCHES, seed: "Puck" });
	const closeThing = thingCloseWorker(puckPlugin, CanvasClose, Canvas.name);
	closeThing.serve(host);
	host.serve(closeRequest, (_params, self) => {
		const requested = self.events<CloseEvent>();
		let sequence = 0;
		return {
			requested,
			request: async (target) => {
				requested.emit({ id: ++sequence, ...target });
				return { requested: true };
			},
		};
	});
	host.serve(
		PaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(closeRequest, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(PaneClose) },
	);
	thingMention(self, Canvas, {
		expand: async (ref, _budget, ctx) => {
			const read = withTicks(ref, "read");
			if (!read) return { kind: "unavailable" };
			const snap = await read.readContent({}, ctx);
			const design = decode(snap.content);
			return {
				kind: "expanded",
				content: [
					{
						type: "text",
						text: `Puck design canvas. ${design.artboards.length} artboard(s). Revision: ${snap.revision}. Inspect with rcarmo__puck__design__inspect.`,
					},
				],
			};
		},
	});
	thingTools(self, Canvas, {
		description: "Create a native Puck design canvas Thing.",
		tools: ({ here }) => [
			defineTool({
				name: "make",
				description:
					"Make a canvas in an admitted workspace with a blank artboard, or supply valid Puck design JSON.",
				parameters: obj({
					workspace: opt(WorkspaceId),
					name: opt(str({ min: 1, max: 120 })),
					content: opt(str({ max: MAX_BYTES })),
				}),
				structuredOutputSchema: obj({ canvas: CanvasId }),
				replay: "unsafe",
				execute: async ({ workspace, name = "Untitled", content }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							await assertThingEditorSwitch(here, PuckTools, "change", ctx);
							if (content !== undefined) decode(boundedText(content));
							return {
								canvas: await makeAsAgents(
									here,
									workspace,
									Canvas,
									{ name, input: { name, ...(content !== undefined ? { content } : {}) } },
									ctx,
								),
							};
						}, context),
					),
			}),
		],
	});
	contribute(host, puckPlugin.id("design-tools"), (self) => {
		const session = self.registry(WorkerRuntime).value.session;
		const harness = self.registry(SessionHarness);
		const seen = new Map<string, { revision: string; digest: string }>();
		const targetOf = (args: Args, empty = false) =>
			editorTarget({ thing: args.canvas, path: args.path, machine: args.machine }, empty);
		const file = async (
			path: string,
			machine: string | undefined,
			api: Parameters<CodeModeTool["execute"]>[1],
			ctx: Ctx<PiRoamPrincipal>,
		) => {
			const location = await harness.value?.location(conversationKey(api.conversationId), ctx);
			const selected =
				machine === undefined && location?.machine
					? location.machine
					: await resolveWorkspaceMachine(session, machine, ctx);
			const full = workspaceMachinePath(path, selected, location);
			if (!isDesignPath(full)) throw invalid("args", "Puck files end in .puck.json.");
			return { machine: selected, path: full };
		};
		function entries(here: SessionObjects["here"]) {
			const check = (tool: Switch, ctx: Ctx<PiRoamPrincipal>, needsSettings = false) =>
				assertThingEditorSwitch(here, PuckTools, tool, ctx, needsSettings);
			async function read(
				args: Args,
				tool: "open" | "close" | "inspect" | "render" | "export",
				api: Parameters<CodeModeTool["execute"]>[1],
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<{ target: Bound; snapshot: Snapshot; spot: Spot }> {
				const target = targetOf(args);
				await check(tool, ctx, target.kind === "file");
				if (target.kind === "thing") {
					const snap = await (await admitThingTarget(Canvas, target.thing, "read", ctx)).readContent({}, ctx);
					return {
						target: { canvas: target.thing },
						snapshot: snap,
						spot: { kind: "thing", thing: target.thing } as Spot,
					};
				}
				if (target.kind !== "file") throw invalid("args", "Choose a canvas Thing or file.");
				const reply = await (await ctx.get(FileService, { session })).read(
					{ ...(await file(target.path, args.machine, api, ctx)), tool },
					ctx,
				);
				const exact = { machine: reply.machine, path: reply.path };
				return { target: { file: exact }, snapshot: reply.snapshot, spot: { kind: "file", ...exact } as Spot };
			}
			function chosen(snapshot: Snapshot, args: Args) {
				const design = decode(snapshot.content);
				if (args.node && !args.board) throw invalid("args", "Pass the exact artboard with the layer ID.");
				if (args.board) {
					const board = artboard(design, args.board);
					if (args.node) findNode(board, args.node);
				}
				return design;
			}
			return [
				[
					"open",
					defineTool({
						name: "rcarmo__puck__pane__open",
						namespace: panes,
						description:
							"Open the design picker or a saved canvas/file, optionally at an artboard or layer. Does not create anything.",
						parameters: obj({ ...targetFields, ...pickFields }),
						structuredOutputSchema: obj({
							opened: lit(true),
							target: opt(targetResult),
							pickerFallback: opt(bool()),
						}),
						replay: "safe",
						execute: async (args, api, context) =>
							answered(
								await chord(async (ctx) => {
									const target = targetOf(args, true);
									if (target.kind === "none" && (args.board || args.node))
										throw invalid("args", "Choose a saved design for this selection.");
									await check("open", ctx, target.kind === "file");
									let value = "";
									let exact: Bound | undefined;
									if (target.kind !== "none") {
										if (target.kind === "thing") await admitPaneThing(Canvas, target.thing, ctx);
										const opened = await read(args, "open", api, ctx);
										chosen(opened.snapshot, args);
										exact = opened.target;
										value = formatSpot({ ...opened.spot, board: args.board, node: args.node });
									}
									const fallback = checkValue(ShownPart, { part: PUCK_PANE, value }) !== undefined;
									await (await ctx.get(Shows, {})).showPart(
										{ part: PUCK_PANE, value: fallback ? "" : value },
										ctx,
									);
									return {
										opened: true as const,
										...(exact ? { target: exact } : {}),
										...(fallback ? { pickerFallback: true } : {}),
									};
								}, context),
							),
					}),
				],
				[
					"close",
					defineTool({
						name: "rcarmo__puck__pane__close",
						namespace: panes,
						description:
							"Request closing clean Puck tabs in this session. Dirty, saving, conflicted or reviewed drafts stay open.",
						parameters: obj(targetFields),
						structuredOutputSchema: obj({ requested: lit(true) }),
						replay: "unsafe",
						execute: async (args, api, context) =>
							answered(
								await chord(async (ctx) => {
									const target = targetOf(args, true);
									await check("close", ctx, target.kind === "file");
									if (target.kind === "thing") {
										await admitPaneThing(Canvas, target.thing, ctx);
										await closeThing.requestInScope(target.thing, ctx, false);
									}
									const exact =
										target.kind === "file"
											? (await read(args, "close", api, ctx)).target
											: target.kind === "thing"
												? { canvas: target.thing }
												: {};
									return (await ctx.get(closeRequest, {})).request(exact, ctx);
								}, context),
							),
					}),
				],
				[
					"inspect",
					defineTool({
						name: "rcarmo__puck__design__catalogue",
						namespace: group,
						description:
							"List registered design components and batch limits. The change tool schema lists all property fields and operations.",
						parameters: obj({}),
						structuredOutputSchema: obj({
							blocks: arr(obj({ name: str(), group: str(), defaultWidth: int(), defaultHeight: int() })),
							maximumOperations: int(),
							maximumDepth: int(),
							maximumLayers: int(),
						}),
						replay: "safe",
						execute: async (_args, _api, context) =>
							answered(
								await chord(async (ctx) => {
									await check("inspect", ctx);
									return {
										blocks: BLOCKS.map((name) => {
											const [group, defaultWidth, defaultHeight] = SPEC[name];
											return { name, group, defaultWidth, defaultHeight };
										}),
										maximumOperations: MAX_OPS,
										maximumDepth: MAX_DEPTH,
										maximumLayers: MAX_NODES,
									};
								}, context),
							),
					}),
				],
				[
					"inspect",
					defineTool({
						name: "rcarmo__puck__design__templates",
						namespace: group,
						description:
							"List editable component recipes or expand one into ordinary add operations. Does not read or write a design.",
						parameters: obj({
							recipe: opt(oneOf(...RECIPE_IDS)),
							board: opt(LayerId),
							id: opt(LayerId),
							parent: opt(LayerId),
						}),
						structuredOutputSchema: obj({
							recipes: arr(obj({ id: str(), title: str(), category: oneOf("shared", "blueprints") })),
							operations: union([Operations, nul()]),
						}),
						replay: "safe",
						execute: async ({ recipe, board, id, parent }, _api, context) =>
							answered(
								await chord(async (ctx) => {
									await check("inspect", ctx);
									if (!recipe) {
										if (board || id || parent) throw invalid("args", "Pass a recipe to expand it.");
										return {
											recipes: RECIPE_IDS.map((key) => ({
												id: key,
												title: recipeTitle(key),
												category: RECIPES[key].group,
											})),
											operations: null,
										};
									}
									if (!board || !id) throw invalid("args", "Pass the exact artboard and a fresh layer ID.");
									return { recipes: [], operations: recipeOperations(recipe, { board, id, parent }) };
								}, context),
							),
					}),
				],
				[
					"inspect",
					defineTool({
						name: "rcarmo__puck__design__inspect",
						namespace: group,
						description:
							"Inspect a saved design tree or find layers by name, type, or ID. Pass board and node for exact selection; includeSvg retrieves only that SVG.",
						parameters: obj({
							...targetFields,
							...pickFields,
							query: opt(str({ max: 120 })),
							offset: opt(int({ min: 0, max: MAX_NODES + 12 })),
							includeSvg: opt(bool()),
						}),
						structuredOutputSchema: obj({
							...resultFields,
							name: str(),
							note: str(),
							tokens: arr(obj({ name: str(), color: str() })),
							entries: arr(row),
							total: int(),
							next: opt(int()),
							svg: opt(str()),
						}),
						replay: "safe",
						execute: async (args, api, context) =>
							answered(
								await chord(async (ctx) => {
									const { snapshot, target } = await read(args, "inspect", api, ctx);
									const design = chosen(snapshot, args);
									if (args.includeSvg && (!args.board || !args.node))
										throw invalid("args", "Choose the exact artboard and SVG layer.");
									const query = args.query?.toLowerCase();
									const results = snapshotEntries(design, args.board, args.node).filter(
										(entry) =>
											!query ||
											[entry.name, entry.node, entry.type, entry.properties?.text].some((value) =>
												value?.toLowerCase().includes(query),
											),
									);
									const at = args.offset ?? 0;
									const entries = results.slice(at, at + 16);
									const svg =
										args.includeSvg && args.board && args.node
											? findNode(artboard(design, args.board), args.node).node.props.svg
											: undefined;
									return {
										target,
										revision: snapshot.revision,
										name: design.name,
										note: design.note,
										tokens: design.tokens,
										entries,
										total: results.length,
										...(results.length > at + entries.length ? { next: at + entries.length } : {}),
										...(svg === undefined ? {} : { svg }),
									};
								}, context),
							),
					}),
				],
				[
					"render",
					defineTool({
						name: "rcarmo__puck__design__render",
						namespace: group,
						description:
							"Render a saved design or selected artboard/layer to offline static HTML. Compare with the last render of this exact selection in this conversation.",
						parameters: obj({ ...targetFields, ...pickFields }),
						structuredOutputSchema: obj({
							...resultFields,
							html: str(),
							before: opt(Revision),
							changed: union([bool(), nul()]),
						}),
						replay: "unsafe",
						execute: async (args, api, context) =>
							answered(
								await chord(async (ctx) => {
									const { snapshot, target, spot } = await read(args, "render", api, ctx);
									const html = renderHtml(chosen(snapshot, args), args.board, args.node);
									const key = JSON.stringify([
										api.conversationId,
										identity(spot),
										args.board ?? "",
										args.node ?? "",
									]);
									const previous = seen.get(key);
									seen.delete(key);
									const digest = createHash("sha256").update(html).digest("hex");
									seen.set(key, { revision: snapshot.revision, digest });
									if (seen.size > 48) seen.delete(seen.keys().next().value ?? "");
									return {
										target,
										revision: snapshot.revision,
										html,
										...(previous ? { before: previous.revision } : {}),
										changed: previous ? previous.digest !== digest : null,
									};
								}, context),
							),
					}),
				],
				[
					"change",
					defineTool({
						name: "rcarmo__puck__design__preview",
						namespace: group,
						description:
							"Validate a batch against an exact saved revision without writing. Returns the changed target IDs and the resulting artboard count.",
						parameters: obj({ ...targetFields, expectedRevision: Revision, operations: Operations }),
						structuredOutputSchema: obj({
							...resultFields,
							changedIds: arr(str()),
							artboards: int(),
							bytes: int(),
						}),
						replay: "safe",
						execute: async ({ expectedRevision, operations, ...args }, api, context) =>
							answered(
								await chord(async (ctx) => {
									await check("change", ctx, targetOf(args).kind === "file");
									const { target, snapshot } = await read(args, "inspect", api, ctx);
									if (snapshot.revision !== expectedRevision)
										throw invalid("args", "The revision is stale; inspect the saved design again.");
									const before = decode(snapshot.content),
										after = apply(before, operations),
										a = snapshotEntries(before, undefined, undefined, true),
										b = snapshotEntries(after, undefined, undefined, true);
									const by = (entries: typeof a) =>
										new Map(
											entries.map((entry) => [
												`${entry.node ? "node" : "board"}:${entry.node ?? entry.board}`,
												entry,
											]),
										);
									const old = by(a),
										next = by(b);
									const changedIds = new Set<string>();
									for (const key of new Set([...old.keys(), ...next.keys()])) {
										const entry = next.get(key) ?? old.get(key)!;
										if (JSON.stringify(old.get(key)) !== JSON.stringify(next.get(key)))
											changedIds.add(entry.node ?? entry.board);
									}
									return {
										target,
										revision: snapshot.revision,
										artboards: after.artboards.length,
										changedIds: [...changedIds],
										bytes: new TextEncoder().encode(encode(after)).length,
									};
								}, context),
							),
					}),
				],
				[
					"change",
					defineTool({
						name: "rcarmo__puck__design__change",
						namespace: group,
						description:
							"Atomically apply a structured batch to one saved design using its exact expected revision. No draft or active-tab access.",
						parameters: obj({ ...targetFields, expectedRevision: Revision, operations: Operations }),
						structuredOutputSchema: obj({ ...resultFields, previousRevision: Revision, applied: int() }),
						replay: "unsafe",
						execute: async ({ operations, expectedRevision, ...args }, api, context) =>
							answered(
								await chord(async (ctx) => {
									const target = targetOf(args);
									await check("change", ctx, target.kind === "file");
									const change = { expectedRevision, operations };
									const result =
										target.kind === "thing"
											? {
													exact: { canvas: target.thing },
													state: await (await admitThingTarget(Canvas, target.thing, "write", ctx)).change(
														change,
														ctx,
													),
												}
											: await (async () => {
													if (target.kind !== "file") throw invalid("args", "Choose a design target.");
													const selected = await file(target.path, args.machine, api, ctx);
													const service = await ctx.get(FileService, { session });
													const state = await service.change({ ...selected, ...change }, ctx);
													return { exact: { file: selected }, state };
												})();
									if (!result.state.ok)
										throw invalid(
											"args",
											`Design write refused (${result.state.reason}). Inspect the saved revision before retrying.`,
										);
									const exact: Bound = result.exact;
									return {
										target: exact,
										revision: result.state.snapshot.revision,
										previousRevision: expectedRevision,
										applied: operations.length,
									};
								}, context),
							),
					}),
				],
				[
					"change",
					defineTool({
						name: "rcarmo__puck__design__create",
						namespace: group,
						description:
							"Create a new .puck.json file at an unoccupied workspace path. Use the canvas make tool for a Thing.",
						parameters: obj({
							path: Path,
							machine: targetFields.machine,
							name: opt(str({ max: 120 })),
							operations: opt(Operations),
						}),
						structuredOutputSchema: obj(resultFields),
						replay: "unsafe",
						execute: async ({ path, machine, name = "Untitled", operations }, api, context) =>
							answered(
								await chord(async (ctx) => {
									await check("change", ctx, true);
									const selected = await file(path, machine, api, ctx);
									const initial = emptyDesign(name);
									const created = await (await ctx.get(FileService, { session })).create(
										{ ...selected, content: encode(operations ? apply(initial, operations) : initial) },
										ctx,
									);
									return {
										target: { file: { path: created.path, machine: created.machine } },
										revision: created.snapshot.revision,
									};
								}, context),
							),
					}),
					true,
				],
				[
					"export",
					defineTool({
						name: "rcarmo__puck__design__export",
						namespace: group,
						description:
							"Return saved Puck JSON or offline static HTML. HTML can select an artboard or layer. No files are written.",
						parameters: obj({ ...targetFields, ...pickFields, format: oneOf("json", "html") }),
						structuredOutputSchema: obj({ ...resultFields, mime: str(), content: str() }),
						replay: "safe",
						execute: async (args, api, context) =>
							answered(
								await chord(async (ctx) => {
									const { target, snapshot } = await read(args, "export", api, ctx);
									const design = chosen(snapshot, args);
									if (args.format === "json" && (args.board || args.node))
										throw invalid("args", "JSON exports the complete design; use HTML for a selection.");
									return {
										target,
										revision: snapshot.revision,
										mime: args.format === "json" ? "application/json" : "text/html",
										content:
											args.format === "json" ? snapshot.content : renderHtml(design, args.board, args.node),
									};
								}, context),
							),
					}),
				],
			] as const;
		}
		thingHarness(self, PuckTools, (things, { here }) => {
			const nearest = things.at(-1);
			const active = nearest && withTicks(nearest.ref, "use");
			const off = active?.disabled.value ?? [];
			const tools = entries(here)
				.filter(
					([key, , onlyFile]) =>
						!off.includes(key) && (!onlyFile || (nearest?.depth === 0 && nearest.granted.has("changeFiles"))),
				)
				.map(([, tool]) => tool);
			return {
				ownNamespace: "rcarmo__puck",
				tools,
				...managedPart(off),
				...(active ? { again: againWhen([active.disabled], (values) => values.join(",")) } : {}),
			};
		});
	});
});
