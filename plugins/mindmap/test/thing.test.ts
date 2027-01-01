import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until, withTicks } from "@earendil-works/pi-roam/v1";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { MindmapKind } from "../contract.ts";
import server from "../server.ts";

it("stores native map edits and checks the revision inside the write transaction", async (t) => {
	const host = await kindServer(
		{ name: "rcarmo.mindmap", root: `${import.meta.dirname}/..`, server },
		MindmapKind,
		ctx,
	);
	t.after(() => host.close());
	const map = await host.thingIn(host.pi, "Map", {});
	const alice = await host.person("Alice");
	const bob = await host.person("Bob");
	const reader = await host.person("Reader");
	await host.role(host.pi, host.pi, { kind: "person", person: reader.person }, "viewer");
	assert.ok((await host.granted(reader, host.pi, map)).includes("read"));
	assert.ok(!(await host.granted(reader, host.pi, map)).includes("write"));
	await assert.rejects(host.thingIn(host.pi, "Malformed", { yaml: "title: A\nunknown: true" }));
	const pair = await host.holders([alice, bob], host.pi, map);
	try {
		const [a, b] = pair.held;
		const left = withTicks(a!.ref, "write")!;
		const right = withTicks(b!.ref, "write")!;
		const original = await left.readMap({}, a!.ctx);
		assert.match(original.content, /Mind map/);
		assert.match(original.revision, /^[0-9a-f]{64}$/);
		await left.guide({ revision: original.revision, point: "root" }, a!.ctx);
		assert.equal((await until(right.here, (rows) => rows.length > 0, b!.ctx))[0]?.name, "Alice");
		await assert.rejects(left.guide({ revision: original.revision, point: "not-a-node" }, a!.ctx));
		const results = await Promise.all([
			left.saveMap({ expectedRevision: original.revision, content: "id: root\ntitle: First\n" }, a!.ctx),
			right.saveMap({ expectedRevision: original.revision, content: "id: root\ntitle: Second\n" }, b!.ctx),
		]);
		assert.equal(results.filter((result) => result.ok).length, 1);
		const next = await right.readMap({}, b!.ctx);
		assert.notEqual(next.revision, original.revision);
		assert.equal((await until(right.activity, (rows) => rows.length > 0, b!.ctx)).at(-1)?.revision, next.revision);
		const restored = await right.saveMap({ expectedRevision: next.revision, content: original.content }, b!.ctx);
		assert.ok(restored.ok);
		assert.notEqual(restored.revision, original.revision);
		await host.reload();
		await host.holding(reader, host.pi, map, async (ref, c) => {
			assert.deepEqual(await withTicks(ref, "read")!.readMap({}, c), {
				...original,
				revision: restored.revision,
				mtimeMs: restored.mtimeMs,
			});
		});
	} finally {
		await pair.release();
	}
});
