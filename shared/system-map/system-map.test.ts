import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { placeNote } from "./callouts.ts";
import { DEPLOYMENT_MAP_SPEC, SYSTEM_MAP_EXAMPLES } from "./examples.ts";
import { actionHistory, cards, checkFocus, parseMap } from "./interaction.ts";
import { applySystemMapFocus, layoutSystemMap, type SystemMapPoint, type SystemMapRect } from "./layout.ts";
import { renderSystemMapSvg } from "./svg.ts";

function rectsOverlapStrictly(a: SystemMapRect, b: SystemMapRect): boolean {
	return a.x < b.x + b.w - 0.5 && a.x + a.w > b.x + 0.5 && a.y < b.y + b.h - 0.5 && a.y + a.h > b.y + 0.5;
}

function segmentIntersectsRectInterior(p1: SystemMapPoint, p2: SystemMapPoint, r: SystemMapRect): boolean {
	const eps = 0.8;
	const rx1 = r.x + eps;
	const ry1 = r.y + eps;
	const rx2 = r.x + r.w - eps;
	const ry2 = r.y + r.h - eps;

	if (Math.abs(p1.y - p2.y) < 0.05) {
		const y = p1.y;
		if (y <= ry1 || y >= ry2) return false;
		const minX = Math.min(p1.x, p2.x);
		const maxX = Math.max(p1.x, p2.x);
		return maxX > rx1 && minX < rx2;
	}
	if (Math.abs(p1.x - p2.x) < 0.05) {
		const x = p1.x;
		if (x <= rx1 || x >= rx2) return false;
		const minY = Math.min(p1.y, p2.y);
		const maxY = Math.max(p1.y, p2.y);
		return maxY > ry1 && minY < ry2;
	}
	return true; // Non-orthogonal segment should never occur.
}

describe("shared/system-map layout and routing invariants", () => {
	for (const spec of SYSTEM_MAP_EXAMPLES) {
		test(`${spec.id ?? spec.title}: cards never overlap and stay inside their zones`, () => {
			const layout = layoutSystemMap(spec);
			assert.ok(layout.zones.length >= 3);
			assert.equal(layout.nodes.length, cards(spec).length);

			const zoneById = new Map(layout.zones.map((z) => [z.id, z]));
			for (let i = 0; i < layout.nodes.length; i++) {
				const a = layout.nodes[i]!;
				const z = zoneById.get(a.zoneId);
				assert.ok(z, `Missing zone ${a.zoneId}`);
				assert.ok(a.x >= z.x && a.x + a.w <= z.x + z.w, `Node ${a.id} overflows zone width`);
				assert.ok(a.y >= z.y + 24 && a.y + a.h <= z.y + z.h, `Node ${a.id} overflows zone height`);

				for (let j = i + 1; j < layout.nodes.length; j++) {
					const b = layout.nodes[j]!;
					assert.equal(rectsOverlapStrictly(a, b), false, `Cards ${a.id} and ${b.id} overlap`);
				}
			}
		});

		test(`${spec.id ?? spec.title}: connectors are strictly orthogonal, rounded, and avoid every card interior`, () => {
			const layout = layoutSystemMap(spec);
			assert.equal(layout.edges.length, spec.edges.length);

			for (const edge of layout.edges) {
				assert.ok(edge.points.length >= 2, `Edge ${edge.id} has fewer than 2 waypoints`);
				if (edge.points.length >= 3 && edge.renderChains.some((ch) => ch.length >= 3)) {
					assert.match(edge.pathD, /\bQ\s/, `Multi-segment edge ${edge.id} must use rounded Q corners`);
				}

				for (let i = 0; i < edge.points.length - 1; i++) {
					const p1 = edge.points[i]!;
					const p2 = edge.points[i + 1]!;
					const isHorizontal = Math.abs(p1.y - p2.y) < 0.05;
					const isVertical = Math.abs(p1.x - p2.x) < 0.05;
					assert.ok(isHorizontal || isVertical, `Non-orthogonal segment on ${edge.id}`);

					for (const node of layout.nodes) {
						assert.equal(
							segmentIntersectsRectInterior(p1, p2, node),
							false,
							`Edge ${edge.id} cuts through card ${node.id}`,
						);
					}
				}
			}
		});
	}

	test("focusing a node or named loop dynamically slices active nodes and applies contextual captions", () => {
		const byNode = layoutSystemMap(DEPLOYMENT_MAP_SPEC, { focus: { node: "workstation.agent" } });
		const agent = byNode.nodeById.get("workstation.agent")!;
		const cloudCode = byNode.nodeById.get("repo.cloud.code")!;
		const processor = byNode.nodeById.get("ext.cards")!;

		assert.equal(agent.selected, true);
		assert.equal(cloudCode.active, true);
		assert.equal(cloudCode.dimmed, false);
		assert.equal(cloudCode.activeSubtitle, "receives proposed changes");
		assert.equal(processor.dimmed, true);

		const byLoop = layoutSystemMap(DEPLOYMENT_MAP_SPEC, { focus: { loop: "prod-trouble" } });
		const region = byLoop.nodeById.get("host.region-c")!;
		assert.equal(region.active, true);
		assert.equal(region.activeSubtitle, "CPU 78%, p95 610 ms");

		// Card heights stay invariant across focus transitions so interactive clicks never shift positions.
		assert.equal(byNode.nodeById.get("host.region-c")!.y, region.y);
		assert.equal(byNode.nodeById.get("repo.cloud.code")!.h, byLoop.nodeById.get("repo.cloud.code")!.h);

		// Re-slicing a cached base layout produces the same active states and captions without re-routing.
		const base = layoutSystemMap(DEPLOYMENT_MAP_SPEC, { focus: null });
		const resliced = applySystemMapFocus(base, DEPLOYMENT_MAP_SPEC, { loop: "prod-trouble" });
		assert.deepEqual(
			resliced.nodes.map((n) => [n.id, n.active, n.dimmed, n.activeSubtitle]),
			byLoop.nodes.map((n) => [n.id, n.active, n.dimmed, n.activeSubtitle]),
		);
		assert.deepEqual(
			resliced.edges.map((e) => [e.id, e.active, e.dimmed]),
			byLoop.edges.map((e) => [e.id, e.active, e.dimmed]),
		);
	});

	test("renders valid standalone SVG in auto, dark, and light modes", () => {
		for (const theme of ["auto", "dark", "light"] as const) {
			const svg = renderSystemMapSvg(DEPLOYMENT_MAP_SPEC, { theme, includeChrome: true });
			assert.match(svg, /^<svg\b/);
			assert.match(svg, /<\/svg>$/);
			assert.match(svg, /High load in region C/);
			assert.match(svg, /data-node-id="workstation\.agent"/);
		}
	});
});

test("map validation accepts all bundled examples and rejects invalid cards, links and focus", () => {
	for (const spec of SYSTEM_MAP_EXAMPLES) assert.deepEqual(parseMap(JSON.stringify(spec)), spec);
	const photos = SYSTEM_MAP_EXAMPLES[0]!;
	assert.throws(
		() => parseMap(JSON.stringify({ ...photos, edges: [{ from: "api", to: "missing" }] })),
		/Invalid connection/,
	);
	assert.throws(() => parseMap(JSON.stringify({ ...photos, zones: [...photos.zones, ...photos.zones] })), /unique id/);
	assert.throws(() => checkFocus(photos, { loop: "missing" }), /known node/);
	assert.doesNotThrow(() => checkFocus(photos, { node: "api" }));
});
test("the frame retains the last 40 actions and can return only new ones", () => {
	const log = actionHistory();
	for (let i = 0; i < 45; i++) log.record("view", i);
	assert.equal(log.since().length, 40);
	assert.deepEqual(
		log.since(43).map((e) => e.detail),
		[43, 44],
	);
});

test("same-tone notes stay separate and attach to the bottom of their own cards", () => {
	const cards = [
		{ x: 34, y: 420, w: 135, h: 70 },
		{ x: 182, y: 420, w: 135, h: 70 },
	];
	const boxes: SystemMapRect[] = [];
	for (const card of cards) {
		const { box, pin, path } = placeNote(
			card,
			{ width: 167, height: 66 },
			{ width: 358, height: 600 },
			cards,
			boxes,
			true,
		);
		assert.deepEqual(pin, { x: card.x + card.w / 2, y: card.y + card.h });
		assert.equal(box.y - pin.y, 30);
		assert.ok(box.x >= 8 && box.x + box.w <= 350);
		assert.ok(!boxes.some((b) => rectsOverlapStrictly(box, b)));
		assert.match(path, /^M .* L /);
		boxes.push(box);
	}
});

test("a wrapped note uses a rounded outside route rather than covering another row", () => {
	const card = { x: 34, y: 236, w: 135, h: 44 };
	const obstacles = [card, { ...card, y: 110 }, { ...card, y: 360 }, { ...card, x: 182 }];
	const { box, pin, path } = placeNote(card, { width: 242, height: 66 }, { width: 358, height: 593 }, obstacles, []);
	assert.equal(pin.x, card.x);
	assert.match(path, / Q /);
	assert.ok(!obstacles.some((b) => rectsOverlapStrictly(box, b)));
});
