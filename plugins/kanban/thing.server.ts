import {
	type Ctx,
	callerKeyOf,
	type FacetHost,
	forbidden,
	invalid,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { Gives, thingServer } from "@earendil-works/pi-roam/v1/server";
import { checkThingText, serialThingCommits, thingRevision } from "../../shared/thing-editor/revision.server.ts";
import {
	applyKanbanOperations,
	diffKanbanBoards,
	KANBAN_MAX_BYTES,
	KanbanBoardKind,
	type KanbanOperation,
	KanbanThingSnapshot,
	parseKanbanMarkdown,
	readKanbanOutline,
} from "./contract.ts";
import { actor, type Rooms } from "./live.server.ts";
import { kanbanPlugin } from "./plugin.ts";

const DEFAULT = ["Backlog", "In progress", "Done"] as const;
const ZERO = "0".repeat(64);
const byteSize = (text: string) => new TextEncoder().encode(text).byteLength;
function board(text: string) {
	checkThingText(text, KANBAN_MAX_BYTES);
	const parsed = parseKanbanMarkdown(text);
	if (!parsed.editable) throw invalid("args", parsed.unsupportedReason ?? "Unsupported board Markdown.");
	return parsed;
}
function starter(lanes: readonly string[]) {
	return applyKanbanOperations(
		board(""),
		ZERO,
		lanes.map((title) => ({ op: "add_lane", title })),
	).markdown;
}
const Content = kanbanPlugin.thingValue(KanbanBoardKind, "content", {
	version: 1,
	schema: KanbanThingSnapshot,
	empty: { markdown: starter(DEFAULT), revision: ZERO, mtimeMs: 0 },
});

export function serveBoardThings(host: FacetHost<PiRoamPrincipal>, rooms: Rooms) {
	const serial = serialThingCommits();
	thingServer(host, KanbanBoardKind, {
		values: [Content],
		making: async ({ thing, input }, ctx) => {
			const markdown = starter(input.lanes ?? DEFAULT);
			board(markdown);
			await Content.start(thing, { markdown, revision: thingRevision(markdown), mtimeMs: Date.now() }, ctx);
		},
		implement: ({ thing, workspace, caller, self }) => {
			const stored = Content.at(self, thing);
			const grants = self.get(Gives, { workspace, callerKey: callerKeyOf(caller) }).answers;
			const allowed = (tick: "read" | "write") => grants.value[thing]?.ticks.includes(tick) === true;
			const requireTick = (tick: "read" | "write") => {
				if (!allowed(tick)) throw forbidden(`Board ${tick} access changed.`);
			};
			const currentRoom = () => rooms.at({ workspace, board: thing });
			const source = (snapshot: KanbanThingSnapshot) => ({
				revision: snapshot.revision,
				content: snapshot.markdown,
			});
			const getActor = (ctx: Ctx<PiRoamPrincipal>) =>
				ctx.principal ? actor(ctx.principal) : { by: caller, name: "Agent" };
			async function edit(expected: string, input: string | readonly KanbanOperation[], ctx: Ctx<PiRoamPrincipal>) {
				return serial(thing, async () => {
					let before = stored.value.value,
						next = before;
					let appliedCount = 0;
					let diff: ReturnType<typeof diffKanbanBoards> = {
						summary: "No board changes",
						totalChanges: 0,
						items: [],
					};
					let stale = false;
					await stored.update((current) => {
						ctx.abortSignal?.throwIfAborted();
						requireTick("write");
						before = next = { ...current };
						stale = current.revision !== expected;
						if (stale) return current;
						const old = board(current.markdown);
						let operations: ReturnType<typeof applyKanbanOperations> | undefined;
						if (typeof input !== "string") {
							try {
								operations = applyKanbanOperations(old, current.revision, input);
							} catch (err) {
								throw invalid("args", err instanceof Error ? err.message : String(err));
							}
						}
						const markdown = typeof input === "string" ? input : operations!.markdown;
						const parsed = board(markdown);
						appliedCount = operations?.appliedCount ?? 0;
						if (markdown === current.markdown) return current;
						diff = operations?.diff ?? diffKanbanBoards(old, parsed);
						next = { markdown, revision: thingRevision(markdown), mtimeMs: Date.now() };
						return next;
					}, ctx);
					if (!stale && next.revision !== before.revision) {
						const room = currentRoom();
						room.observe(source(before));
						room.observe(source(next), getActor(ctx), diff);
					}
					return { stale, before, next, diff, appliedCount };
				});
			}
			return {
				content: () => stored.value,
				readContent: async () => {
					requireTick("read");
					return stored.value.value;
				},
				readBoard: async () => {
					requireTick("read");
					const snapshot = stored.value.value;
					const size = byteSize(snapshot.markdown);
					if (size > 256 * 1024) throw invalid("args", "Board too large for structured read (256 KiB).");
					const room = currentRoom();
					room.observe(source(snapshot));
					const outline = readKanbanOutline(board(snapshot.markdown), snapshot.revision);
					const card = (c: (typeof outline.archive)[number]) => ({ ...c, links: [...c.links] });
					const result = {
						...outline,
						size,
						mtimeMs: snapshot.mtimeMs,
						views: room.list(),
						lanes: outline.lanes.map((lane) => ({ ...lane, cards: lane.cards.map(card) })),
						archive: outline.archive.map(card),
					};
					if (byteSize(JSON.stringify(result)) > 512 * 1024)
						throw invalid("args", "Structured board exceeds 512 KiB.");
					return result;
				},
				saveBoard: async ({ expectedRevision, markdown }, ctx) => {
					const { stale, next } = await edit(expectedRevision, markdown, ctx);
					return stale
						? { ok: false as const, reason: "conflict" as const, remote: next }
						: {
								ok: true as const,
								revision: next.revision,
								mtimeMs: next.mtimeMs,
								size: byteSize(next.markdown),
							};
				},
				changeBoard: async ({ expectedRevision, operations }, ctx) => {
					const { stale, before, next, diff, appliedCount } = await edit(expectedRevision, operations, ctx);
					return stale
						? {
								ok: false as const,
								reason: "conflict" as const,
								error: "Read the current board before changing it.",
								currentRevision: next.revision,
								mtimeMs: next.mtimeMs,
							}
						: {
								ok: true as const,
								revision: next.revision,
								previousRevision: before.revision,
								size: byteSize(next.markdown),
								mtimeMs: next.mtimeMs,
								appliedCount,
								...diff,
								items: [...diff.items],
							};
				},
				guideBoard: async (guide, ctx) => {
					requireTick("write");
					rooms.budget(caller, 24);
					const room = currentRoom();
					room.observe(source(stored.value.value));
					room.guide(getActor(ctx), guide);
					return null;
				},
				sync: async (look, ctx) => {
					requireTick("read");
					rooms.budget(caller, 24);
					const room = currentRoom();
					const snapshot = stored.value.value;
					room.observe(source(snapshot));
					room.look(getActor(ctx), look);
					return {
						revision: snapshot.revision,
						writable: allowed("write"),
						here: room.list(),
						activity: room.activity,
					};
				},
				leave: async ({ tab }) => {
					rooms.find({ workspace, board: thing })?.leave(caller, tab);
					return null;
				},
			};
		},
	});
}
