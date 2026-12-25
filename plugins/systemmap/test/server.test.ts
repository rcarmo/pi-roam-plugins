import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until, withTicks } from "@earendil-works/pi-roam/v1";
import { ids, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { PHOTO_MAP_SPEC } from "../../../shared/system-map/examples.ts";
import { type Look, MapKind } from "../contract.ts";
import { Views } from "../live.ts";
import server from "../server.ts";

const plugin = { name: "rcarmo.systemmap", root: `${import.meta.dirname}/..`, server };
const look: Look = {
	tab: "t1",
	revision: 1,
	focus: { node: "api" },
	point: null,
	highlights: [],
	cursor: { x: 50, y: 42 },
	viewport: { x: 0, y: 0, w: 400, h: 500 },
};

it("separates live views by caller, drops stale guides and expires abandoned tabs", () => {
	const by = { kind: "agent" as const, session: ids.session("one") };
	const second = { kind: "agent" as const, session: ids.session("two") };
	const views = new Views();
	views.look({ ...look, by, name: "" }, 0);
	views.look({ ...look, by: second, name: "" }, 0);
	views.leave(by, "t1");
	assert.deepEqual(
		views.list().map((v) => v.by),
		[second],
	);
	views.guide(by, "", { revision: 1, point: "worker" }, 0);
	views.guide(
		by,
		"",
		{ revision: 1, highlights: ["api"], callouts: [{ node: "worker", text: "Queue rising", tone: "warning" }] },
		100,
	);
	assert.equal(views.list()[1]?.point, "worker");
	assert.equal(views.list()[1]?.callouts?.[0]?.text, "Queue rising");
	views.guide(by, "", { revision: 2, point: "cache" }, 200);
	assert.deepEqual(views.list()[1]?.highlights, []);
	assert.deepEqual(views.list()[1]?.callouts, []);
	views.expire(30_050);
	assert.deepEqual(
		views.list().map((v) => v.point),
		["cache"],
	);
	views.expire(300_201);
	assert.equal(views.list().length, 0);
});

it("shares edits, checks revisions at commit and keeps cursors out of persistent state", async (t) => {
	const host = await kindServer(plugin, MapKind, ctx);
	t.after(() => host.close());
	const alice = await host.person("Editor");
	const bob = await host.person("Reviewer");
	const map = await host.thingIn(host.pi, "Shared diagram");
	const other = await host.thingIn(host.pi, "Other diagram");
	const pair = await host.holders([alice, bob], host.pi, map);
	try {
		const [a, b] = pair.held;
		const left = withTicks(a!.ref, "edit")!;
		const right = withTicks(b!.ref, "edit")!;
		const first = await left.readMap({}, a!.ctx);
		assert.equal(first.revision, 1);
		await left.look(look, a!.ctx);
		const present = await until(right.here, (rows) => rows.length === 1, b!.ctx);
		assert.equal(present[0]?.name, "Editor");
		assert.deepEqual(present[0]?.focus, look.focus);
		await host.holding(bob, host.pi, other, async (ref, c) => {
			assert.deepEqual(await until(withTicks(ref, "read")!.here, () => true, c), []);
		});
		await assert.rejects(left.guide({ revision: 1, point: "unknown" }, a!.ctx));
		await assert.rejects(left.guide({ revision: 1, callouts: [{ node: "unknown", text: "Nope" }] }, a!.ctx));
		const seen: { x: number; y: number }[] = [];
		const stagedTitles: (string | null)[] = [];
		const sub = await right.motion.on((ev) => {
			if (ev.value.at) seen.push(ev.value.at);
			if (ev.value.stage !== undefined) {
				stagedTitles.push(ev.value.stage ? (ev.value.stage.spec.title ?? "") : null);
			}
		}, b!.ctx);
		await left.point({ x: 142, y: 88 }, a!.ctx);
		await left.stage({ revision: 1, spec: { ...PHOTO_MAP_SPEC, title: "Preview" } }, a!.ctx);
		await left.stage(null, a!.ctx);
		await assert.rejects(left.stage({ revision: 9, spec: PHOTO_MAP_SPEC }, a!.ctx));
		await assert.rejects(
			left.stage({ revision: 1, spec: { ...PHOTO_MAP_SPEC, edges: [{ from: "missing", to: "worker" }] } }, a!.ctx),
		);
		await new Promise((r) => setTimeout(r, 40));
		sub.stop();
		assert.deepEqual(seen, [{ x: 142, y: 88 }]);
		assert.deepEqual(stagedTitles, ["Preview", null]);
		await left.guide(
			{
				revision: 1,
				point: "worker",
				highlights: ["api"],
				callouts: [{ node: "worker", text: "12 jobs queued", tone: "warning" }],
			},
			a!.ctx,
		);
		await until(
			right.here,
			(rows) => rows.some((row) => row.point === "worker" && row.callouts?.[0]?.text === "12 jobs queued"),
			b!.ctx,
		);
		await left.guide({ revision: 1, clear: true }, a!.ctx);
		await left.leave({ tab: "t1" }, a!.ctx);
		await until(right.here, (rows) => rows.length === 0, b!.ctx);
		await assert.rejects(
			right.write({ revision: 1, spec: { ...PHOTO_MAP_SPEC, edges: [{ from: "missing", to: "worker" }] } }, b!.ctx),
		);
		const results = await Promise.allSettled([
			left.write({ revision: 1, spec: { ...PHOTO_MAP_SPEC, title: "First" } }, a!.ctx),
			right.write({ revision: 1, spec: { ...PHOTO_MAP_SPEC, title: "Second" } }, b!.ctx),
		]);
		assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
		const updated = await until(right.snapshot, (v) => v.revision === 2, b!.ctx);
		assert.ok(["First", "Second"].includes(updated.spec.title!));
		await assert.rejects(left.look(look, a!.ctx));
		await left.look({ ...look, revision: 2 }, a!.ctx);
	} finally {
		await pair.release();
	}
	await host.reload();
	await host.holding(alice, host.pi, map, async (ref, c) => {
		const held = withTicks(ref, "read")!;
		assert.equal((await held.readMap({}, c)).revision, 2);
		assert.deepEqual(await until(held.here, () => true, c), []);
	});
});

it("viewers can follow and point, but cannot edit or send to an unrelated workspace", async (t) => {
	const host = await kindServer(plugin, MapKind, ctx);
	t.after(() => host.close());
	const reader = await host.person("Reader");
	const map = await host.thingIn(host.pi);
	await host.role(host.pi, host.pi, { kind: "person", person: reader.person }, "viewer");
	const granted = await host.granted(reader, host.pi, map);
	assert.ok(granted.includes("look") && granted.includes("point") && granted.includes("motion"));
	assert.ok(!granted.includes("propose") && !granted.includes("feeds") && !granted.includes("sources"));
	assert.ok(!granted.includes("write") && !granted.includes("stage") && !granted.includes("guide"));
	await host.holding(reader, host.pi, map, async (ref, c) => {
		const read = withTicks(ref, "read")!;
		await read.look(look, c);
		await read.point({ x: 80, y: 90 }, c);
		await read.point(null, c);
		await assert.rejects(
			read.send({ requestId: "review", revision: 1, focus: null, point: null, highlights: [] }, c),
		);
	});
});
