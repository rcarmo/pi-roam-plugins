import type { GraphDirection, GraphEdge, GraphNode, GraphProjection } from "./graph-contract.ts";

export const GROUP_COLOURS = ["blue", "violet", "green", "orange", "red", "cyan", "pink", "gold"] as const;
export type GroupColour = (typeof GROUP_COLOURS)[number];
export interface Group {
	readonly query: string;
	readonly colour: GroupColour;
}
export interface GraphForces {
	readonly center: number;
	readonly repel: number;
	readonly link: number;
	readonly distance: number;
}
export const DEFAULT_FORCES: GraphForces = { center: 0.12, repel: 0.65, link: 0.45, distance: 65 };
export interface GraphFilters {
	readonly tags: boolean;
	readonly attachments: boolean;
	readonly existing: boolean;
	readonly orphans: boolean;
	readonly center: string | null;
	readonly depth: number;
	readonly direction: GraphDirection;
	readonly neighbourLinks: boolean;
}
export const DEFAULT_FILTERS: GraphFilters = {
	tags: false,
	attachments: false,
	existing: false,
	orphans: true,
	center: null,
	depth: 1,
	direction: "both",
	neighbourLinks: true,
};
export interface Scene {
	readonly localMissing: boolean;
	readonly nodes: GraphNode[];
	readonly edges: GraphEdge[];
	readonly incoming: Map<string, string[]>;
	readonly outgoing: Map<string, string[]>;
	readonly groups: Map<string, number>;
}
const append = (m: Map<string, string[]>, key: string, item: string) => {
	const list = m.get(key);
	if (list) list.push(item);
	else m.set(key, [item]);
};

export function graphScene(data: GraphProjection, filters: GraphFilters, modified: number | null = null): Scene {
	if (filters.center && !data.nodes.some(({ id }) => id === filters.center))
		return { localMissing: true, nodes: [], edges: [], incoming: new Map(), outgoing: new Map(), groups: new Map() };
	const matched = data.matches ? new Set(data.matches) : null;
	const excluded = new Set(data.excluded);
	// Context nodes follow matching notes as well as matching themselves.
	const context = matched ? new Set(data.edges.filter(({ from }) => matched.has(from)).map(({ to }) => to)) : null;
	const show = new Set(
		data.nodes
			.filter(
				(node) =>
					node.id === filters.center ||
					(!excluded.has(node.id) &&
						(!matched || matched.has(node.id) || (node.kind !== "note" && context?.has(node.id))) &&
						(node.kind !== "tag" || filters.tags) &&
						(node.kind !== "attachment" || filters.attachments) &&
						(!(node.kind === "missing" || node.kind === "ambiguous") || !filters.existing) &&
						(modified === null || node.modified === null || node.modified <= modified)),
			)
			.map(({ id }) => id),
	);
	const incoming = new Map<string, string[]>();
	const outgoing = new Map<string, string[]>();
	const supported = data.edges.filter(({ from, to }) => {
		if (!show.has(from) || !show.has(to)) return false;
		append(incoming, to, from);
		append(outgoing, from, to);
		return true;
	});
	let walk: Map<string, number> | null = null;
	if (filters.center && show.has(filters.center)) {
		walk = new Map([[filters.center, 0]]);
		const queue = [filters.center];
		for (let i = 0; i < queue.length; i++) {
			const id = queue[i]!;
			const distance = walk.get(id)!;
			if (distance >= filters.depth) continue;
			const add = (key: string) => {
				if (!walk!.has(key)) {
					walk!.set(key, distance + 1);
					queue.push(key);
				}
			};
			if (filters.direction !== "outgoing") for (const key of incoming.get(id) ?? []) add(key);
			if (filters.direction !== "incoming") for (const key of outgoing.get(id) ?? []) add(key);
		}
	}
	const edges = supported.filter(({ from, to }) => {
		if (!walk) return true;
		const a = walk.get(from),
			b = walk.get(to);
		if (a === undefined || b === undefined) return false;
		if (filters.neighbourLinks && a > 0 && b > 0) return true;
		return (filters.direction !== "incoming" && b === a + 1) || (filters.direction !== "outgoing" && a === b + 1);
	});
	incoming.clear();
	outgoing.clear();
	for (const { from, to } of edges) {
		append(incoming, to, from);
		append(outgoing, from, to);
	}
	const nodes = data.nodes.filter(
		({ id }) =>
			show.has(id) &&
			(!walk || walk.has(id)) &&
			(filters.orphans || id === filters.center || incoming.has(id) || outgoing.has(id)),
	);
	const groups = new Map<string, number>();
	for (const [index, ids] of data.groups.entries()) for (const id of ids) groups.set(id, index);
	return { localMissing: false, nodes, edges, incoming, outgoing, groups };
}

export interface LayoutPoint {
	x: number;
	y: number;
	vx: number;
	vy: number;
}
function hash(id: string) {
	let h = 2166136261;
	for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
	return h >>> 0;
}
interface Cell {
	count: number;
	x: number;
	y: number;
	samples: number[];
}

/** Bounded spatial aggregation. Far cells use their centroid; near cells use a fixed sample. */
export class GraphLayout {
	readonly positions = new Map<string, LayoutPoint>();
	#nodes: LayoutPoint[] = [];
	#edges: [number, number][] = [];
	#fine = new Map<string, Cell>();
	#coarse: Cell[] = [];
	#cell = 64;
	#side = 640;
	#stage: "grid" | "repel" | "links" | "move" = "grid";
	#cursor = 0;
	#rounds = 0;
	pinned: string | null = null;
	get active() {
		return this.#rounds > 0;
	}

	update(scene: Scene) {
		const ids = new Set(scene.nodes.map(({ id }) => id));
		for (const id of this.positions.keys()) if (!ids.has(id)) this.positions.delete(id);
		const size = Math.max(60, Math.sqrt(scene.nodes.length) * 25);
		const order = new Map<string, number>();
		this.#nodes = scene.nodes.map(({ id }, index) => {
			order.set(id, index);
			const previous = this.positions.get(id);
			if (previous) return previous;
			const a = hash(id),
				b = hash(`@${id}`);
			const next = { x: (a / 2 ** 32 - 0.5) * size, y: (b / 2 ** 32 - 0.5) * size, vx: 0, vy: 0 };
			this.positions.set(id, next);
			return next;
		});
		this.#edges = scene.edges.flatMap(({ from, to }) => {
			const a = order.get(from),
				b = order.get(to);
			return a === undefined || b === undefined ? [] : [[a, b]];
		});
		this.wake();
	}
	wake() {
		this.#rounds = this.#nodes.length < 1500 ? 80 : this.#nodes.length < 8000 ? 42 : 26;
		this.#reset();
	}
	#reset() {
		this.#stage = "grid";
		this.#cursor = 0;
		this.#fine.clear();
		this.#coarse = Array.from({ length: 16 }, () => ({ count: 0, x: 0, y: 0, samples: [] }));
	}
	step(forces: GraphForces, timeMs = 5) {
		const until = performance.now() + timeMs;
		let moved = false;
		const n = this.#nodes.length;
		if (!n) {
			this.#rounds = 0;
			return false;
		}
		const pinned = this.pinned === null ? undefined : this.positions.get(this.pinned);
		const gridKey = (x: number, y: number) => `${x},${y}`;
		const coarseAt = (x: number, y: number) =>
			Math.max(0, Math.min(3, Math.floor(x / this.#side + 2))) +
			4 * Math.max(0, Math.min(3, Math.floor(y / this.#side + 2)));
		const repulse = (p: LayoutPoint, x: number, y: number, mass: number) => {
			const dx = p.x - x,
				dy = p.y - y;
			const d = 25 + dx * dx + dy * dy;
			const k = (forces.repel * 1550 * mass) / (d * Math.sqrt(d));
			p.vx += dx * k;
			p.vy += dy * k;
		};
		while (this.#rounds > 0 && performance.now() < until) {
			const stage = this.#stage;
			const total = stage === "links" ? this.#edges.length : n;
			const end = Math.min(this.#cursor + 192, total);
			if (stage === "grid" && !this.#cursor) {
				this.#cell = Math.max(16, forces.distance);
				this.#side = Math.max(this.#cell * 2, Math.sqrt(n) * 9);
			}
			for (let i = this.#cursor; i < end; i++) {
				const p = this.#nodes[i]!;
				if (stage === "links") {
					const [a, b] = this.#edges[i]!;
					const u = this.#nodes[a]!,
						v = this.#nodes[b]!;
					const dx = v.x - u.x,
						dy = v.y - u.y;
					const d = Math.hypot(dx, dy) || 1;
					const k = (0.075 * forces.link * (d - forces.distance)) / d;
					u.vx += dx * k;
					u.vy += dy * k;
					v.vx -= dx * k;
					v.vy -= dy * k;
				} else if (stage === "grid") {
					const k = gridKey(Math.floor(p.x / this.#cell), Math.floor(p.y / this.#cell));
					let cell = this.#fine.get(k);
					if (!cell) {
						cell = { count: 0, x: 0, y: 0, samples: [] };
						this.#fine.set(k, cell);
					}
					cell.count++;
					cell.x += p.x;
					cell.y += p.y;
					if (cell.samples.length < 8) cell.samples.push(i);
					const far = this.#coarse[coarseAt(p.x, p.y)]!;
					far.count++;
					far.x += p.x;
					far.y += p.y;
				} else if (stage === "repel") {
					p.vx -= p.x * forces.center * 0.008;
					p.vy -= p.y * forces.center * 0.008;
					const gx = Math.floor(p.x / this.#cell),
						gy = Math.floor(p.y / this.#cell),
						nearest = coarseAt(p.x, p.y);
					for (let j = 0; j < 16; j++) {
						const cell = this.#coarse[j]!;
						if (j !== nearest && cell.count) repulse(p, cell.x / cell.count, cell.y / cell.count, cell.count);
					}
					for (let y = -1; y <= 1; y++)
						for (let x = -1; x <= 1; x++) {
							const cell = this.#fine.get(gridKey(gx + x, gy + y));
							if (!cell?.count) continue;
							for (const sample of cell.samples)
								if (sample !== i) {
									const q = this.#nodes[sample]!;
									repulse(p, q.x, q.y, cell.count / cell.samples.length);
								}
						}
				} else {
					const cooling = 0.26 + Math.min(0.74, this.#rounds * 0.025);
					if (p !== pinned) {
						p.x += Math.max(-18, Math.min(18, p.vx * cooling));
						p.y += Math.max(-18, Math.min(18, p.vy * cooling));
					}
					p.vx *= 0.65;
					p.vy *= 0.65;
					moved = true;
				}
			}
			this.#cursor = end;
			if (end === total) {
				this.#cursor = 0;
				if (stage === "move") {
					this.#rounds--;
					this.#reset();
				} else this.#stage = stage === "grid" ? "repel" : stage === "repel" ? "links" : "move";
			}
		}
		return moved;
	}
}
