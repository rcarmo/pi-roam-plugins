import { checkValue } from "@earendil-works/pi-roam/v1";
import { type SystemMapFocus, type SystemMapSpec, SystemMapSpecSchema } from "./schema.ts";

export function cards(spec: SystemMapSpec) {
	return spec.zones.flatMap((zone) => zone.sections?.flatMap((s) => s.nodes) ?? zone.nodes ?? []);
}

/** Bound the cost of the routing grid and reject broken references before replacing a working map. */
export function parseMap(source: string): SystemMapSpec {
	if (new TextEncoder().encode(source).length > 131072) throw Error("Use at most 128 KiB of JSON.");
	const value = JSON.parse(source);
	const problem = checkValue(SystemMapSpecSchema, value);
	if (problem !== undefined) throw Error(String(problem));
	const map: SystemMapSpec = value;
	if (!map.zones.length || map.zones.length > 20 || map.edges.length > 100)
		throw Error("Use 1–20 zones and up to 100 connections.");
	const nodes = cards(map);
	if (!nodes.length || nodes.length > 64) throw Error("Use 1–64 cards.");
	if (nodes.some((n) => n.id.length > 160) || map.loops?.some((l) => l.id.length > 160))
		throw Error("Use at most 160 characters for card and path IDs.");
	if (nodes.some((n) => (n.chart?.values?.length ?? 0) > 512)) throw Error("Use at most 512 values per chart.");
	if ((map.loops?.length ?? 0) > 64 || map.zones.some((z) => (z.sections?.length ?? 0) > 64))
		throw Error("Use up to 64 paths and 64 sections per zone.");
	const ids = new Set(nodes.map((n) => n.id));
	if (ids.size !== nodes.length) throw Error("Each card needs a unique id.");
	if (new Set(map.zones.map((z) => z.id)).size !== map.zones.length) throw Error("Each zone needs a unique id.");
	if (map.zones.some((z) => Boolean(z.nodes) === Boolean(z.sections)))
		throw Error("Supply either nodes or sections for each zone.");
	const connections = new Set<string>();
	for (const edge of map.edges) {
		if (!ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to)
			throw Error(`Invalid connection: ${edge.from} → ${edge.to}`);
		if (edge.id) {
			if (connections.has(edge.id)) throw Error(`Duplicate edge: ${edge.id}`);
			connections.add(edge.id);
		}
		connections.add(`${edge.from}->${edge.to}`);
	}
	const loops = new Set<string>();
	for (const loop of map.loops ?? []) {
		if (loops.has(loop.id)) throw Error(`Duplicate loop: ${loop.id}`);
		loops.add(loop.id);
		for (const id of [...(loop.nodes ?? []), ...Object.keys(loop.captions ?? {})])
			if (!ids.has(id)) throw Error(`Unknown card: ${id}`);
		for (const id of loop.edges ?? []) if (!connections.has(id)) throw Error(`Unknown edge: ${id}`);
	}
	if (map.alert?.focusNode && !ids.has(map.alert.focusNode)) throw Error("Unknown alert card.");
	if (map.alert?.focusLoop && !loops.has(map.alert.focusLoop)) throw Error("Unknown alert loop.");
	if (map.defaultFocus) checkFocus(map, map.defaultFocus);
	return map;
}

export function checkFocus(spec: SystemMapSpec, focus: SystemMapFocus | null) {
	if (focus === null) return;
	if (focus.node && !focus.loop && cards(spec).some((n) => n.id === focus.node)) return;
	if (focus.loop && !focus.node && spec.loops?.some((l) => l.id === focus.loop)) return;
	throw Error("Choose a known node or loop.");
}

/** Frame-local, bounded action history. Never collect keystrokes or drafts. */
export function actionHistory() {
	let sequence = 0;
	const list: { seq: number; at: number; action: string; detail: unknown }[] = [];
	return {
		record(action: string, detail: unknown) {
			list.push({ seq: ++sequence, at: Date.now(), action, detail });
			if (list.length > 40) list.shift();
		},
		since(after = 0) {
			return list.filter((e) => e.seq > after);
		},
	};
}
