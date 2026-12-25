import {
	BACKGROUND_CONTEXT,
	type Ctx,
	type PiRoamPrincipal,
	until,
	uuidv7,
	type WithTicks,
} from "@earendil-works/pi-roam/v1";
import {
	type CursorTarget,
	createCursorMemory,
	enclosingCursorRegion,
	walkCursorTargets,
} from "../../shared/presence-cursor/motion.ts";
import { parseMap } from "../../shared/system-map/interaction.ts";
import { layoutSystemMap, type SystemMapNodeLayout } from "../../shared/system-map/layout.ts";
import type { SystemMapSpec } from "../../shared/system-map/schema.ts";
import type { Callout, Guide, MapId, MapKind, Snapshot } from "./contract.ts";
import { validateSelection } from "./validate.ts";

export type MapEditRef = WithTicks<typeof MapKind.contract, readonly ["edit"]>;

export interface RawEditStep {
	readonly targetNodeId?: string;
	readonly removedNodeId?: string;
	readonly spec: SystemMapSpec;
}

const cursorMemory = createCursorMemory(30_000);

function isValidStepSpec(spec: SystemMapSpec): boolean {
	try {
		parseMap(JSON.stringify(spec));
		return true;
	} catch {
		return false;
	}
}

function cardAnchor(node: SystemMapNodeLayout, exactGuide = false) {
	return {
		x: Math.round((node.x + node.w - 8) * 10) / 10,
		y: Math.round((node.y + (exactGuide ? 3 : 6)) * 10) / 10,
		box: { x: node.x, y: node.y, w: node.w, h: node.h },
	};
}

/** Converts incremental `change` mutations into cursor targets and valid intermediate stage specs. */
export function planEditTargets(before: SystemMapSpec, steps: readonly RawEditStep[]): CursorTarget<SystemMapSpec>[] {
	if (steps.length === 0) return [];
	const out: CursorTarget<SystemMapSpec>[] = [];
	let prevLayout = layoutSystemMap(before);
	for (const step of steps) {
		const valid = isValidStepSpec(step.spec);
		if (step.removedNodeId) {
			const removed = prevLayout.nodeById.get(step.removedNodeId);
			if (valid) prevLayout = layoutSystemMap(step.spec);
			const node = removed ?? prevLayout.nodes[0];
			if (node) {
				out.push({ ...cardAnchor(node), data: valid ? step.spec : undefined });
			}
			continue;
		}
		const nextLayout = valid ? layoutSystemMap(step.spec) : prevLayout;
		if (valid) prevLayout = nextLayout;
		const node = (step.targetNodeId ? nextLayout.nodeById.get(step.targetNodeId) : undefined) ?? nextLayout.nodes[0];
		if (node) {
			out.push({ ...cardAnchor(node), data: valid ? step.spec : undefined });
		}
	}
	return out;
}

/** Plans a natural cursor sweep across added/modified cards when `write` replaces a whole spec. */
export function planWriteTargets(before: SystemMapSpec, after: SystemMapSpec): CursorTarget<SystemMapSpec>[] {
	const beforeLayout = layoutSystemMap(before);
	const afterLayout = layoutSystemMap(after);
	const touched: SystemMapNodeLayout[] = [];
	for (const node of afterLayout.nodes) {
		const prev = beforeLayout.nodeById.get(node.id);
		if (
			!prev ||
			prev.title !== node.title ||
			prev.restingSubtitle !== node.restingSubtitle ||
			prev.status !== node.status ||
			prev.kind !== node.kind ||
			JSON.stringify(prev.chart) !== JSON.stringify(node.chart) ||
			prev.noteLines.join("\n") !== node.noteLines.join("\n")
		) {
			touched.push(node);
		}
	}
	const chosen = (touched.length > 0 ? touched : afterLayout.nodes.slice(0, 1)).slice(0, 6);
	return chosen.map((node, idx) => ({
		...cardAnchor(node),
		data: idx === chosen.length - 1 ? after : undefined,
	}));
}

/** Walks the Agent cursor across `targets` and streams live staged specs when a person is watching. */
export async function walkMapEdit<T>(
	map: MapId,
	ref: MapEditRef,
	revision: number,
	targets: readonly CursorTarget<SystemMapSpec>[],
	commit: () => Promise<T>,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<T> {
	if (targets.length === 0) return commit();
	const watched = (await until(ref.here, () => true, ctx)).some(({ by }) => by.kind === "person");
	if (!watched) return commit();

	const tab = `agent-${uuidv7()}`;
	const viewport = enclosingCursorRegion(targets, 48);
	await ref
		.look({ tab, revision, cursor: null, viewport, focus: null, point: null, highlights: [] }, ctx)
		.catch(() => null);

	try {
		const end = await walkCursorTargets({
			targets,
			from: cursorMemory.get(map),
			signal: ctx.abortSignal,
			move: (pt) => ref.point(pt, ctx),
			onTarget: (target) => (target.data ? ref.stage({ revision, spec: target.data }, ctx).catch(() => null) : null),
		});
		if (end) cursorMemory.set(map, end);
	} catch (error) {
		if (ctx.abortSignal?.aborted === true) {
			await cleanupWalk(ref, tab);
			throw error;
		}
	}

	let committed = false;
	try {
		const result = await commit();
		committed = true;
		return result;
	} finally {
		// Viewers keep the last frame between tools. A failed edit must not leave a phantom pointer.
		await cleanupWalk(ref, tab, committed);
	}
}

/** Walks the Agent cursor naturally across pointed, highlighted or annotated cards when watched. */
export async function walkMapGuide(
	map: MapId,
	ref: MapEditRef,
	snapshot: Snapshot,
	update: Guide,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	validateSelection(snapshot, {
		revision: update.revision,
		point: update.point ?? null,
		focus: update.focus ?? null,
		highlights: update.highlights ?? [],
		callouts: update.callouts ?? [],
	});
	const watched = (await until(ref.here, () => true, ctx)).some(({ by }) => by.kind === "person");
	if (!watched || update.clear) {
		await ref.guide(update, ctx);
		if (update.clear || update.point === null) {
			cursorMemory.clear(map);
			await ref.point(null, ctx).catch(() => null);
		}
		return;
	}

	const orderedIds: string[] = [];
	const seen = new Set<string>();
	const pushId = (id: string) => {
		if (!seen.has(id)) {
			seen.add(id);
			orderedIds.push(id);
		}
	};
	for (const id of update.highlights ?? []) {
		if (id !== update.point) pushId(id);
	}
	for (const c of update.callouts ?? []) {
		if (c.node !== update.point) pushId(c.node);
	}
	if (typeof update.point === "string") pushId(update.point);

	if (orderedIds.length === 0) {
		if (update.point === null) {
			cursorMemory.clear(map);
			await ref.point(null, ctx).catch(() => null);
		}
		await ref.guide(update, ctx);
		return;
	}

	const layout = layoutSystemMap(snapshot.spec, { focus: update.focus ?? null });
	const highlightSet = new Set(update.highlights ?? []);
	const calloutsByNode = new Map<string, Callout[]>();
	for (const c of update.callouts ?? []) {
		const list = calloutsByNode.get(c.node) ?? [];
		list.push(c);
		calloutsByNode.set(c.node, list);
	}

	const progressiveHighlights: string[] = [];
	const progressiveCallouts: Callout[] = [];
	const targets: CursorTarget<Guide>[] = [];
	for (let i = 0; i < orderedIds.length; i++) {
		const id = orderedIds[i]!;
		const node = layout.nodeById.get(id);
		if (!node) continue;
		if (highlightSet.has(id)) progressiveHighlights.push(id);
		const nodeCallouts = calloutsByNode.get(id);
		if (nodeCallouts) progressiveCallouts.push(...nodeCallouts);
		const isLast = i === orderedIds.length - 1;
		const stepGuide: Guide = isLast
			? update
			: {
					revision: update.revision,
					...(update.focus !== undefined ? { focus: update.focus } : {}),
					...(update.highlights !== undefined ? { highlights: [...progressiveHighlights] } : {}),
					...(update.callouts !== undefined ? { callouts: [...progressiveCallouts] } : {}),
				};
		targets.push({ ...cardAnchor(node, true), data: stepGuide });
	}

	const tab = `agent-${uuidv7()}`;
	const viewport = enclosingCursorRegion(targets, 48);
	await ref
		.look({ tab, revision: update.revision, cursor: null, viewport, focus: null, point: null, highlights: [] }, ctx)
		.catch(() => null);

	let delivered = false;
	try {
		const end = await walkCursorTargets({
			targets,
			from: cursorMemory.get(map),
			dwellMs: 680,
			signal: ctx.abortSignal,
			move: (pt) => ref.point(pt, ctx),
			onTarget: async ({ data }) => {
				if (!data) return;
				await ref.guide(data, ctx);
				delivered = data === update;
			},
		});
		if (end) cursorMemory.set(map, end);
	} catch (error) {
		if (ctx.abortSignal?.aborted === true) {
			await cleanupWalk(ref, tab);
			throw error;
		}
	}

	try {
		if (!delivered) await ref.guide(update, ctx);
		delivered = true;
	} finally {
		if (!delivered || update.point !== undefined) await ref.point(null, BACKGROUND_CONTEXT).catch(() => null);
		await ref.leave({ tab }, BACKGROUND_CONTEXT).catch(() => null);
	}
}

async function cleanupWalk(ref: MapEditRef, tab: string, keepCursor = false): Promise<void> {
	await ref.stage(null, BACKGROUND_CONTEXT).catch(() => null);
	if (!keepCursor) await ref.point(null, BACKGROUND_CONTEXT).catch(() => null);
	await ref.leave({ tab }, BACKGROUND_CONTEXT).catch(() => null);
}
