import {
	arr,
	Caller,
	type Ctx,
	callerKeyOf,
	event,
	type FacetHost,
	forbidden,
	invalid,
	method,
	obj,
	type PiRoamPrincipal,
	str,
	uuidv7,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Gives, thingServer } from "@earendil-works/pi-roam/v1/server";
import { checkThingText, serialThingCommits, thingRevision } from "../../shared/thing-editor/revision.server.ts";
import {
	applyMindmapOperations,
	diffMindmapDocuments,
	MINDMAP_MAX_BYTES,
	type MindmapChangeRecord,
	MindmapChangeRecordSchema,
	type MindmapDocument,
	type MindmapGuide,
	MindmapGuideSchema,
	MindmapId,
	MindmapKind,
	type MindmapLook,
	MindmapLookSchema,
	type MindmapMotion,
	MindmapMotionSchema,
	type MindmapOperation,
	MindmapThingSnapshot,
	type MindmapViewer,
	MindmapViewerSchema,
	parseMindmapYaml,
	serializeMindmapYaml,
} from "./contract.ts";
import { createMotionBudget, MAX_ROOM_ACTIVITY, MindmapViews, ROOM_LINGER_MS } from "./live.server.ts";
import { collectNodeIds } from "./mindmap-model.ts";
import { mindmapPlugin } from "./plugin.ts";

const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const starter = (title: string) => `id: root\ntitle: ${JSON.stringify(title)}\n`;
const Content = mindmapPlugin.thingValue(MindmapKind, "content", {
	version: 1,
	schema: MindmapThingSnapshot,
	empty: { content: starter("Mind map"), revision: "0".repeat(64), mtimeMs: 0 },
});
const Live = mindmapPlugin.local("thing-room", {
	version: 1,
	params: { workspace: WorkspaceId, map: MindmapId },
	members: {
		here: arr(MindmapViewerSchema),
		activity: arr(MindmapChangeRecordSchema),
		motion: event(MindmapMotionSchema),
		look: method(obj({ by: Caller, name: str(), look: MindmapLookSchema })),
		leave: method(obj({ by: Caller, tab: str() })),
		guide: method(obj({ by: Caller, name: str(), guide: MindmapGuideSchema })),
		move: method(MindmapMotionSchema),
		append: method(MindmapChangeRecordSchema),
	},
});
function parse(content: string): MindmapDocument {
	checkThingText(content, MINDMAP_MAX_BYTES);
	const parsed = parseMindmapYaml(content);
	if (!parsed.ok) throw invalid("args", parsed.diagnostics[0]?.message ?? "Unsupported mind map YAML.");
	return parsed.document;
}
function validate(document: MindmapDocument, value: Partial<MindmapLook> | MindmapGuide) {
	const ids = collectNodeIds(document.root);
	for (const id of [
		value.selectedNodeId,
		value.point,
		...(value.highlights ?? []),
		...(value.callouts?.map((row) => row.nodeId) ?? []),
		...("cursor" in value ? [value.cursor?.nodeId] : []),
	])
		if (id != null && !ids.has(id)) throw invalid("args", `Unknown mind map node "${id}".`);
	const edges = new Set(document.links.map(({ from, to }) => JSON.stringify([from, to])));
	for (const { from, to } of value.highlightedLinks ?? [])
		if (!edges.has(JSON.stringify([from, to]))) throw invalid("args", "Unknown mind map cross-reference.");
}

export function serveMindmapThings(host: FacetHost<PiRoamPrincipal>) {
	const serial = serialThingCommits();
	host.serve(
		Live,
		(_params, self) => {
			const views = new MindmapViews();
			const here = self.writable<MindmapViewer[]>([]);
			const activity = self.writable<MindmapChangeRecord[]>([]);
			const motion = self.events<MindmapMotion>();
			const budget = createMotionBudget();
			let flush: ReturnType<typeof setTimeout> | undefined;
			let expiry: ReturnType<typeof setTimeout> | undefined;
			let seq = 0;
			function publish(revision?: string) {
				clearTimeout(flush);
				flush = undefined;
				clearTimeout(expiry);
				const now = Date.now();
				views.expire(now, revision);
				here.set(views.list(revision));
				const next = views.nextExpiry();
				if (Number.isFinite(next)) expiry = setTimeout(publish, Math.max(10, next - now));
			}
			self.open(
				async () => null,
				() => {
					clearTimeout(flush);
					clearTimeout(expiry);
				},
			);
			return {
				here: self.derive([here], ([rows]) => [...rows]),
				activity: self.derive([activity], ([rows]) => [...rows]),
				motion,
				look: async ({ by, name, look }) => {
					views.look(by, name, look, Date.now());
					flush ??= setTimeout(publish, 80);
					return null;
				},
				leave: async ({ by, tab }) => {
					if (tab !== "guide" && views.leave(by, tab)) publish();
					return null;
				},
				guide: async ({ by, name, guide }) => {
					views.guide(by, name, guide, Date.now());
					publish(guide.clear ? undefined : guide.revision);
					return null;
				},
				move: async (value) => {
					if (value.at === null || budget(value.who)) motion.emit(value);
					return null;
				},
				append: async (record) => {
					activity.set([...activity.value, { ...record, seq: ++seq }].slice(-MAX_ROOM_ACTIVITY));
					publish(record.revision);
					return null;
				},
			};
		},
		{ linger: ROOM_LINGER_MS },
	);
	thingServer(host, MindmapKind, {
		values: [Content],
		making: async ({ thing, input }, ctx) => {
			const content = input.yaml ?? starter(input.title?.trim() || "Mind map");
			parse(content);
			await Content.start(thing, { content, revision: thingRevision(content), mtimeMs: Date.now() }, ctx);
		},
		implement: ({ thing, workspace, caller, self }) => {
			const stored = Content.at(self, thing);
			const grants = self.get(Gives, { workspace, callerKey: callerKeyOf(caller) }).answers;
			const live = self.get(Live, { workspace, map: thing });
			const name = (ctx: Ctx<PiRoamPrincipal>) =>
				ctx.principal?.kind === "person" ? ctx.principal.name.slice(0, 120) : "Agent";
			const requireTick = (tick: "read" | "write") => {
				if (!grants.value[thing]?.ticks.includes(tick)) throw forbidden(`Mind map ${tick} access changed.`);
			};
			let cached: { revision: string; document: MindmapDocument } | undefined;
			const check = (revision: string) => {
				const current = stored.value.value;
				if (revision !== current.revision) throw invalid("args", "Mind map revision changed; read the latest map.");
				if (cached?.revision !== revision) cached = { revision, document: parse(current.content) };
				return cached.document;
			};
			async function edit(
				expected: string,
				input: string | readonly MindmapOperation[],
				ctx: Ctx<PiRoamPrincipal>,
				summary?: string,
			) {
				return serial(thing, async () => {
					let before = stored.value.value,
						next = before;
					let result: ReturnType<typeof applyMindmapOperations> | undefined;
					let record: MindmapChangeRecord | undefined;
					let stale = false;
					await stored.update((current) => {
						ctx.abortSignal?.throwIfAborted();
						requireTick("write");
						before = next = { ...current };
						stale = current.revision !== expected;
						if (stale) return current;
						const old = parse(current.content);
						if (typeof input !== "string") {
							try {
								result = applyMindmapOperations(old, input);
							} catch (err) {
								throw invalid("args", err instanceof Error ? err.message : String(err));
							}
							if (result.yaml === serializeMindmapYaml(old)) {
								result = undefined;
								return current;
							}
						}
						const content = typeof input === "string" ? input : result!.yaml;
						if (content === current.content) return current;
						const document = parse(content);
						const diff = result?.diff ?? diffMindmapDocuments(old, document);
						next = { content, revision: thingRevision(content), mtimeMs: Date.now() };
						const cap = <T>(rows: readonly T[]) => rows.slice(0, 128);
						const link = ({ from, to, label }: MindmapDocument["links"][number]) => ({
							from,
							to,
							...(label !== undefined ? { label: label.slice(0, 1024) } : {}),
						});
						record = {
							id: uuidv7(),
							seq: 1,
							revision: next.revision,
							previousRevision: before.revision,
							at: next.mtimeMs,
							actor: {
								kind: caller.kind === "person" ? "person" : "agent",
								identity: callerKeyOf(caller).slice(0, 160),
								name: name(ctx),
							},
							summary: summary || diff.summary,
							addedNodeIds: cap(diff.addedNodeIds),
							updatedNodeIds: cap(diff.updatedNodeIds),
							movedNodeIds: cap(diff.movedNodeIds),
							deletedNodes: cap(diff.deletedNodes),
							addedLinks: cap(diff.addedLinks).map(link),
							updatedLinks: cap(diff.updatedLinks).map(link),
							removedLinks: cap(diff.removedLinks),
							...(diff.layoutChanged ? { layoutChanged: diff.layoutChanged } : {}),
							...(result ? { idRemaps: [...result.idRemaps] } : {}),
						};
						return next;
					}, ctx);
					// The document is committed even if the caller disconnects during notification.
					if (record) await live.append(record, ctx).catch(() => {});
					return { stale, next, result };
				});
			}
			return {
				content: () => stored.value,
				here: () => live.here,
				activity: () => live.activity,
				motion: () => live.motion,
				readMap: async () => {
					requireTick("read");
					return stored.value.value;
				},
				saveMap: async ({ expectedRevision, content }, ctx) => {
					const { stale, next } = await edit(expectedRevision, content, ctx);
					return stale
						? { ok: false as const, reason: "stale" as const, remote: next }
						: { ok: true as const, revision: next.revision, size: bytes(next.content), mtimeMs: next.mtimeMs };
				},
				changeMap: async ({ expectedRevision, operations, summary }, ctx) => {
					const { stale, next, result } = await edit(expectedRevision, operations, ctx, summary);
					return stale
						? {
								ok: false as const,
								conflict: true as const,
								reason: "stale" as const,
								error: "Read the current map before changing it.",
								currentRevision: next.revision,
							}
						: {
								ok: true as const,
								revision: next.revision,
								applied: operations.length,
								createdIds: [...(result?.createdIds ?? [])],
								idRemaps: [...(result?.idRemaps ?? [])],
								touchedNodeIds: [...(result?.touchedNodeIds ?? [])],
								removedNodeIds: [...(result?.removedNodeIds ?? [])],
								touchedLinks: [...(result?.touchedLinks ?? [])],
							};
				},
				look: async (look, ctx) => {
					requireTick("read");
					if (
						look.point !== null ||
						look.highlights.length ||
						look.highlightedLinks?.length ||
						look.callouts?.length
					)
						throw invalid("args", "Use the Write guidance action to publish highlights or annotations.");
					validate(check(look.revision), look);
					return live.look({ by: caller, name: name(ctx), look }, ctx);
				},
				leave: ({ tab }, ctx) => live.leave({ by: caller, tab }, ctx),
				point: async (point, ctx) => {
					requireTick("read");
					if (point.at) {
						const doc = check(point.revision);
						if (point.at.nodeId && !collectNodeIds(doc.root).has(point.at.nodeId))
							throw invalid("args", "Unknown cursor node.");
					}
					return live.move({ ...point, who: caller, name: name(ctx) }, ctx);
				},
				guide: async (guide, ctx) => {
					requireTick("write");
					if (!guide.clear) validate(check(guide.revision), guide);
					return live.guide({ by: caller, name: name(ctx), guide }, ctx);
				},
			};
		},
	});
}
