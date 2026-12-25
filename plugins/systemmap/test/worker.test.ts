import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf, until, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { owner, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { PHOTO_MAP_SPEC } from "../../../shared/system-map/examples.ts";
import { MapKind } from "../contract.ts";
import { mapMention } from "../worker.ts";

it("keeps mentions inside the text budget without emitting partial JSON, markup or pictures", () => {
	const snapshot = { revision: 12, spec: { ...PHOTO_MAP_SPEC, title: "</mention> 🧪 &" } };
	const budget = { bytes: 50000, lines: 1, images: 1 };
	const full = mapMention(snapshot, budget);
	assert.equal(full.content.length, 1);
	const json = full.content[0]!.text;
	assert.doesNotMatch(json, /[<>&]/);
	assert.deepEqual(JSON.parse(json), snapshot);
	const small = mapMention(snapshot, { ...budget, bytes: Buffer.byteLength(json) - 1 });
	assert.match(small.cut!, /rcarmo__systemmap__map__read/);
	assert.ok(JSON.parse(small.content[0]!.text).nodes.length > 0);
	const large = mapMention({ revision: 5, spec: { ...PHOTO_MAP_SPEC, headline: "🎨".repeat(6000) } }, budget);
	assert.ok(Buffer.byteLength(large.content[0]!.text) <= 8192);
	assert.deepEqual(mapMention(snapshot, { ...budget, bytes: 1 }).content, []);
	assert.deepEqual(mapMention(snapshot, { ...budget, lines: 0 }).content, []);
});

it("uses the session's current ticks for map edits, guidance, rendering and live views", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "systemmap-worker-"));
	try {
		const plugin = await stagePlugin(root, "systemmap");
		const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);
		try {
			const harness = await testHarness(server, { plugins: [plugin] }, context);
			try {
				async function script(code: string) {
					harness.respond([
						fauxAssistantMessage(fauxToolCall(CODEMODE_TOOL_NAME, { code }), { stopReason: "toolUse" }),
						fauxAssistantMessage("Done."),
					]);
					assert.equal((await harness.ask(t.name, context)).status, "done");
					return harness.results().at(-1)!.text;
				}
				// No page holds the map yet. Guidance must survive between tool calls.
				const made = await script(`
					const { map } = await tools.rcarmo__systemmap__map__make({name: "Uploads", example: "photos"});
					const { revision } = await tools.rcarmo__systemmap__map__read({map});
					await tools.rcarmo__systemmap__map__point({map, revision, node:"worker"});
					return {map, views:(await tools.rcarmo__systemmap__map__read({map})).views};
				`);
				const { map, views } = JSON.parse(made.slice(made.indexOf("{")));
				assert.equal(views[0]?.point, "worker", made);
				const principal = await owner(server, context);
				const output = await server.host.root(
					async (ctx) => {
						const viewer = withTicks(
							await ctx.get(MapKind.contract, { workspace: harness.workspace, thing: map }),
							"read",
						);
						assert.ok(viewer);
						const snapshot = await viewer.readMap({}, ctx);
						await viewer.look(
							{
								revision: snapshot.revision,
								tab: "browser",
								focus: { loop: "upload" },
								cursor: { x: 1, y: 2 },
								viewport: null,
								point: null,
								highlights: [],
							},
							ctx,
						);
						await until(viewer.here, (rows) => rows.some((row) => row.tab === "browser"), ctx);
						const agentMoves: { x: number; y: number }[] = [];
						let stagedSeen = 0;
						const motionSub = await viewer.motion.on((ev) => {
							if (ev.value.who.kind === "agent" && ev.value.at) agentMoves.push(ev.value.at);
							if (ev.value.who.kind === "agent" && ev.value.stage) stagedSeen++;
						}, ctx);
						try {
							const out = await script(`
							const map = ${JSON.stringify(map)};
							const { revision } = await tools.rcarmo__systemmap__map__read({map});
							const view = await tools.rcarmo__systemmap__map__view({map, focus: {node:"worker"}});
							const worker = view.nodes.find(n => n.id === "worker");
							await tools.rcarmo__systemmap__map__highlight({map, revision, nodes:["api"], focus:{loop:"generate"}});
							await tools.rcarmo__systemmap__map__annotate({map, revision, callouts:[{node:"worker", text:"Backlog growing", tone:"warning"}]});
							const { views } = await tools.rcarmo__systemmap__map__read({map});
							await tools.rcarmo__systemmap__map__clear({map, revision});
							const cleared = await tools.rcarmo__systemmap__map__read({map});
							const saved = await tools.rcarmo__systemmap__map__write({map, revision, spec: {
								zones:[{id:"agents", title:"Processes", sections:[{nodes:[{id:"queue", title:"Jobs", note:"Old"}]}]}], edges:[]
							}});
							const change = changes => tools.rcarmo__systemmap__map__change({map, revision:saved.revision, changes});
							const patch = {id:"queue", status:"active", note:null};
							const refused = [];
							try { await change([patch,{id:"missing",title:"No"}]); } catch(e) { refused.push(String(e)); }
							const updated = await change([patch]);
							try { await change([patch]); } catch(e) { refused.push(String(e)); }
							const expanded = await tools.rcarmo__systemmap__map__change({
								map,
								revision: updated.revision,
								headline: "Live queue",
								alert: { text: "Queue busy", status: "warning", focusNode: "queue" },
								addNodes: [{ zone: "agents", node: { id: "dlq", title: "Dead letters", status: "warning" } }],
								addEdges: [{ id: "q-dlq", from: "queue", to: "dlq" }],
								upsertLoops: [{ id: "retry", label: "Retry path", nodes: ["queue", "dlq"] }],
							});
							const pruned = await tools.rcarmo__systemmap__map__change({
								map,
								revision: expanded.revision,
								removeNodes: ["dlq"],
								alert: null,
							});
							const final = await tools.rcarmo__systemmap__map__read({map});
							return {guide:views.find(v=>v.tab==="guide"), cleared:cleared.views, refused, card:final.spec.zones[0].sections[0].nodes[0],
								headline: final.spec.headline, alert: final.spec.alert ?? null, edges: final.spec.edges.length,
								updated: pruned.revision === final.revision && final.revision === revision + 4,
								rendered: view.svg.startsWith("<svg") && worker.w > 0 && worker.h > 0 && view.revision === revision};
						`);
							assert.ok(agentMoves.length >= 6, `expected streamed agent cursor path, got ${agentMoves.length}`);
							assert.ok(stagedSeen >= 2, `expected live staged edit previews, got ${stagedSeen}`);
							return out;
						} finally {
							motionSub.stop();
						}
					},
					context,
					{ principal },
				);
				assert.ok(output.includes('"rendered":true'), output);
				const result = JSON.parse(output.slice(output.indexOf("{")));
				assert.equal(result.updated, true);
				assert.deepEqual(result.card, { id: "queue", title: "Jobs", status: "active" });
				assert.equal(result.headline, "Live queue");
				assert.equal(result.alert, null);
				assert.equal(result.edges, 0);
				assert.match(result.refused[0], /missing/);
				assert.match(result.refused[1], /Map changed/);
				assert.equal(result.guide.point, "worker");
				assert.deepEqual(result.guide.highlights, ["api"]);
				assert.deepEqual(result.guide.callouts, [{ node: "worker", text: "Backlog growing", tone: "warning" }]);
				assert.deepEqual(result.guide.focus, { loop: "generate" });
				assert.equal(result.cleared.length, 1);
				assert.deepEqual(result.cleared[0].cursor, { x: 1, y: 2 });
				assert.deepEqual(result.cleared[0].focus, { loop: "upload" });

				await server.host.root(
					async (ctx) => {
						const here = await ctx.get(Workspace, { workspace: harness.workspace });
						await here.setRole!(
							{ party: { kind: "agent", session: sessionOf(harness.workspace) }, role: "viewer" },
							ctx,
						);
					},
					context,
					{ principal },
				);
				const denied = await script(`
					const map = ${JSON.stringify(map)};
					const {revision} = await tools.rcarmo__systemmap__map__read({map});
					return await tools.rcarmo__systemmap__map__point({map, revision, node:"queue"});
				`);
				assert.match(denied, /you may read .* but not edit/);
			} finally {
				await harness.close(context);
			}
		} finally {
			await server.close(context);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
