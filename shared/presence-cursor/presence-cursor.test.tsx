import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	createCursorMemory,
	enclosingCursorRegion,
	minimumJerk,
	sampleCursorArc,
	walkCursorTargets,
} from "./motion.ts";
import { cursorColor, PresenceCursor } from "./presence-cursor.tsx";

test("presence cursor uses sender colours, escapes names and clips to the view", () => {
	const render = (x: number) =>
		renderToStaticMarkup(
			<PresenceCursor identity="a" name="<Pi>" x={x} y={42} bounds={{ width: 300, height: 180 }} />,
		);
	assert.equal(cursorColor("a"), "var(--semantic-color-text-message-sender-2)");
	assert.match(render(288), /data-left="true"/);
	assert.match(render(24), /aria-hidden="true"/);
	assert.match(render(24), /translate3d\(20px, 38px, 0\)/);
	assert.match(render(24), /&lt;Pi&gt;/);
	for (const x of [-1, 300, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(render(x), "");

	const glided = renderToStaticMarkup(
		<PresenceCursor identity="agent" name="Agent" x={120} y={80} shape="arrow" glide pulseKey={3} />,
	);
	assert.match(glided, /data-glide="true"/);
	assert.match(glided, /data-presence-pulse=""/);
	assert.match(glided, />Agent</);
	assert.match(glided, /data-shape="arrow"/);
	assert.match(glided, /<svg.*<path/);
	assert.doesNotMatch(render(24), /<svg/);
});

test("cursor motion follows minimum-jerk arcs, stages targets in order, and respects walk budgets", async () => {
	assert.equal(minimumJerk(0), 0);
	assert.equal(minimumJerk(0.5), 0.5);
	assert.equal(minimumJerk(1), 1);
	// Minimum-jerk accelerates from rest and decelerates into the target.
	assert.ok(minimumJerk(0.2) < 0.2);
	assert.ok(minimumJerk(0.8) > 0.8);

	const arc = sampleCursorArc({ x: 0, y: 0 }, { x: 200, y: 0 }, 6, 1);
	assert.equal(arc.length, 6);
	assert.deepEqual(arc.at(-1), { x: 200, y: 0 });
	// Mid-flight points arc gently away from the straight horizontal line.
	assert.ok(arc.slice(0, -1).some((pt) => pt.y !== 0));

	const region = enclosingCursorRegion(
		[
			{ x: 100, y: 80, box: { x: 60, y: 50, w: 120, h: 70 } },
			{ x: 300, y: 220, box: { x: 240, y: 180, w: 140, h: 90 } },
		],
		30,
	);
	assert.deepEqual(region, { x: 30, y: 20, w: 380, h: 280 });

	const events: string[] = [];
	let slept = 0;
	const end = await walkCursorTargets({
		targets: [
			{ x: 100, y: 120, data: "first" },
			{ x: 260, y: 210, data: "second" },
		],
		frameMs: 32,
		dwellMs: 60,
		maxDurationMs: 500,
		move: (pt) => {
			events.push(`move:${pt.x},${pt.y}`);
		},
		onTarget: (t) => {
			events.push(`land:${t.data}`);
		},
		sleep: async (ms) => {
			slept += ms;
		},
	});
	assert.deepEqual(end, { x: 260, y: 210 });
	assert.ok(slept <= 560);
	const firstLand = events.indexOf("land:first");
	const secondLand = events.indexOf("land:second");
	assert.ok(firstLand > 0);
	assert.ok(events[firstLand - 1] === "move:100,120");
	assert.ok(secondLand > firstLand);
	assert.ok(events[secondLand - 1] === "move:260,210");

	const mem = createCursorMemory(100);
	mem.set("map-1", { x: 140.24, y: 88.81 }, 1_000);
	assert.deepEqual(mem.get("map-1", 1_050), { x: 140.2, y: 88.8 });
	assert.equal(mem.get("map-1", 1_200), null);
});

test("a watched edit leaves time to see the landing before the next flight", async () => {
	let now = 0;
	const arrivals: number[] = [];
	let nextMove = 0;
	await walkCursorTargets({
		targets: [
			{ x: 40, y: 20 },
			{ x: 240, y: 20 },
		],
		sleep: async (ms) => {
			now += ms;
		},
		move: () => {
			if (arrivals.length === 1 && !nextMove) nextMove = now;
		},
		onTarget: () => {
			arrivals.push(now);
		},
	});
	assert.ok(arrivals[0]! >= 450);
	assert.ok(nextMove - arrivals[0]! >= 500);
	assert.ok(arrivals[1]! - nextMove >= 600);
	assert.ok(now - arrivals[1]! >= 500);
});
