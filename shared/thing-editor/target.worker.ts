import {
	type AnyKind,
	type Ctx,
	checkValue,
	type IdOf,
	invalid,
	type PiRoamPrincipal,
	type TickName,
} from "@earendil-works/pi-roam/v1";
import { ShownPart } from "@earendil-works/pi-roam/v1/harness";
import { getThingWith, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { encodeThingSpot, selectEditorTarget, type ThingEditorSpot } from "./target.ts";

export function editorTarget<T extends string>(args: Parameters<typeof selectEditorTarget<T>>[0], allowEmpty = false) {
	const target = selectEditorTarget<T>(args, allowEmpty);
	if (target.kind === "invalid") throw invalid("args", target.error);
	return target;
}

export function admitThingTarget<K extends AnyKind, const T extends TickName<K["contract"]>>(
	kind: K,
	id: IdOf<K>,
	tick: T,
	ctx: Ctx<PiRoamPrincipal>,
) {
	return getThingWith(kind, id, tick, ctx);
}

export async function showThingTarget<K extends AnyKind>(
	part: string,
	spot: ThingEditorSpot<K>,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	let value: string;
	try {
		value = encodeThingSpot(spot);
	} catch {
		throw invalid("args", "Invalid or oversized Thing target.");
	}
	const shown = { part, value };
	if (checkValue(ShownPart, shown) !== undefined) throw invalid("args", "Invalid Thing pane route.");
	await (await ctx.get(Shows, {})).showPart(shown, ctx);
}
