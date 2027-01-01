import { type AnyKind, checkValue, type IdOf, type Schema, ThingId } from "@earendil-works/pi-roam/v1";

export type ThingEditorSpot<K extends AnyKind> = { readonly kind: "thing"; readonly thing: IdOf<K> };

const PREFIX = "thing~";
// Also fits a Shows value. The bound is on the encoded segment, not the decoded ID.
export const THING_SPOT_MAX = 200;

export function isThingSpot<K extends AnyKind>(spot: unknown): spot is ThingEditorSpot<K> {
	return (
		typeof spot === "object" &&
		spot !== null &&
		"kind" in spot &&
		spot.kind === "thing" &&
		"thing" in spot &&
		typeof spot.thing === "string"
	);
}

export function hasThingSegment(segments: readonly string[]): boolean {
	return segments[0]?.startsWith(PREFIX) ?? false;
}

function validId(id: string): boolean {
	return (
		id.length > 0 &&
		id.length <= THING_SPOT_MAX - PREFIX.length &&
		!/\s/u.test(id) &&
		!Array.from(id).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
		checkValue(ThingId, id) === undefined
	);
}

export function encodeThingSpot<K extends AnyKind>(spot: ThingEditorSpot<K>): string {
	if (!validId(spot.thing)) throw new TypeError("Invalid Thing ID");
	const segment = `${PREFIX}${encodeURIComponent(spot.thing)}`;
	if (segment.length > THING_SPOT_MAX) throw new RangeError("Thing target is too long");
	return segment;
}

export function decodeThingSpot<K extends AnyKind>(
	segments: readonly string[],
	idSchema: Schema<IdOf<K>>,
): ThingEditorSpot<K> | undefined {
	const segment = segments[0];
	if (segments.length !== 1 || segment === undefined || segment.length > THING_SPOT_MAX || !hasThingSegment(segments))
		return undefined;
	try {
		const thing = decodeURIComponent(segment.slice(PREFIX.length));
		if (
			!validId(thing) ||
			checkValue(idSchema, thing) !== undefined ||
			encodeURIComponent(thing) !== segment.slice(PREFIX.length)
		)
			return undefined;
		return { kind: "thing", thing: thing as IdOf<K> };
	} catch {
		return undefined;
	}
}

export function thingSpotKey<K extends AnyKind>({ thing }: ThingEditorSpot<K>): string {
	return JSON.stringify(["thing", thing]);
}

export type EditorTarget<T extends string> =
	| { readonly kind: "thing"; readonly thing: T }
	| { readonly kind: "file"; readonly path: string }
	| { readonly kind: "none" }
	| { readonly kind: "invalid"; readonly error: string };

export function selectEditorTarget<T extends string>(
	args: {
		readonly path?: string | undefined;
		readonly thing?: T | undefined;
		readonly machine?: string | undefined;
		readonly line?: number | undefined;
	},
	allowEmpty = false,
): EditorTarget<T> {
	if (args.thing !== undefined) {
		if (!validId(args.thing)) return { kind: "invalid", error: "Invalid Thing ID." };
		if (args.path !== undefined || args.machine !== undefined || args.line !== undefined)
			return { kind: "invalid", error: "A Thing target cannot be combined with path, machine or line." };
		return { kind: "thing", thing: args.thing };
	}
	if (args.path !== undefined) return { kind: "file", path: args.path };
	if (allowEmpty && args.machine === undefined && args.line === undefined) return { kind: "none" };
	return { kind: "invalid", error: "Specify a file path or a Thing target." };
}
