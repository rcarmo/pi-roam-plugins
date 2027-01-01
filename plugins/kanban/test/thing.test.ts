import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, withTicks } from "@earendil-works/pi-roam/v1";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { KanbanBoardKind } from "../contract.ts";
import server from "../server.ts";

it("stores native boards and produces revision-scoped activity and item IDs", async (t) => {
	const host = await kindServer(
		{ name: "rcarmo.kanban", root: `${import.meta.dirname}/..`, server },
		KanbanBoardKind,
		ctx,
	);
	t.after(() => host.close());
	const board = await host.thingIn(host.pi, "Board", {});
	const alice = await host.person("Alice");
	const bob = await host.person("Bob");
	const reader = await host.person("Reader");
	await host.role(host.pi, host.pi, { kind: "person", person: reader.person }, "viewer");
	assert.ok((await host.granted(reader, host.pi, board)).includes("read"));
	assert.ok(!(await host.granted(reader, host.pi, board)).includes("write"));
	const pair = await host.holders([alice, bob], host.pi, board);
	try {
		const [a, b] = pair.held;
		const left = withTicks(a!.ref, "write")!;
		const right = withTicks(b!.ref, "write")!;
		const first = await left.readBoard({}, a!.ctx);
		const original = await left.readContent({}, a!.ctx);
		assert.deepEqual(
			first.lanes.map((lane) => lane.title),
			["Backlog", "In progress", "Done"],
		);
		const lane = { id: first.lanes[0]!.id };
		const writes = await Promise.all([
			left.changeBoard(
				{ expectedRevision: first.revision, operations: [{ op: "add_card", lane, title: "First" }] },
				a!.ctx,
			),
			right.changeBoard(
				{ expectedRevision: first.revision, operations: [{ op: "add_card", lane, title: "Second" }] },
				b!.ctx,
			),
		]);
		assert.equal(writes.filter((write) => write.ok).length, 1);
		const next = await right.readBoard({}, b!.ctx);
		assert.equal(next.lanes[0]?.cards.length, 1);
		assert.notEqual(next.lanes[0]?.id, lane.id);
		await assert.rejects(right.guideBoard({ revision: first.revision, clear: true }, b!.ctx));
		await right.guideBoard({ revision: next.revision, focusTargetId: next.lanes[0]!.cards[0]!.id }, b!.ctx);
		const live = await left.sync(
			{ tab: "a", revision: next.revision, cursor: null, focusTargetId: null, editingTargetId: null },
			a!.ctx,
		);
		assert.equal(live.here.find((row) => row.tab === "guide")?.name, "Bob");
		assert.equal(live.activity[0]?.revision, next.revision);
		const restored = await left.saveBoard({ expectedRevision: next.revision, markdown: original.markdown }, a!.ctx);
		assert.ok(restored.ok);
		assert.notEqual(restored.revision, original.revision);
		await host.reload();
		await host.holding(reader, host.pi, board, async (ref, c) => {
			assert.deepEqual(await withTicks(ref, "read")!.readContent({}, c), {
				...original,
				revision: restored.revision,
				mtimeMs: restored.mtimeMs,
			});
		});
	} finally {
		await pair.release();
	}
});
