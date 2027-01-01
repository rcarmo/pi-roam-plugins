import {
	type AnyKind,
	type Ctx,
	checkValue,
	forbidden,
	type IdOf,
	invalid,
	type PiRoamPrincipal,
	type Reference,
	type TickName,
	type Watchable,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ShownPart } from "@earendil-works/pi-roam/v1/harness";
import { getThingWith, inEffectAt, type SessionObjects, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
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

/** Pane routes address the session's workspace, not a Thing in another reachable workspace. */
export async function admitPaneThing<K extends AnyKind>(kind: K, id: IdOf<K>, ctx: Ctx<PiRoamPrincipal>) {
	const principal = ctx.principal;
	if (principal?.kind !== "worker") throw forbidden("A session worker is required.");
	const ref = (await ctx.get(kind.contract, { workspace: principal.session, thing: id })) as Reference<K["contract"]>;
	if (!withTicks(ref, "read" as TickName<K["contract"]>)) throw forbidden("Thing Read is required in this session.");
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

/** Call in the same scope as a native Thing action: no switch Thing means no extra gate. */
export async function assertThingEditorSwitch<K extends AnyKind>(
	here: SessionObjects["here"],
	kind: K,
	name: string,
	ctx: Ctx<PiRoamPrincipal>,
	requireSettings = false,
): Promise<void> {
	const ref = (await inEffectAt(here, undefined, kind, ctx)) as
		| { readonly granted: ReadonlySet<string>; readonly disabled: Watchable<readonly string[]> }
		| undefined;
	if (!ref) {
		if (requireSettings) throw forbidden("Configure the plugin tools before targeting files.");
		return;
	}
	const check = () => {
		if (!ref.granted.has("use")) throw forbidden(`${name}: plugin tool use is not granted in this session.`);
	};
	check();
	const off = await ref.disabled.watch(ctx);
	try {
		check();
		if (off.value.includes(name)) throw forbidden(`${name}: this tool is switched off.`);
	} finally {
		await off.stop();
	}
}
