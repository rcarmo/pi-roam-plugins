import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { ids, owner, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { type DrawioDiagramId, DrawioDiagramKind } from "../contract.ts";
import { drawioPaneKey, drawioRoute, matchesDrawioClose } from "../contract.web.ts";
import { parseDiagram } from "../mxgraph-xml.ts";
import { diagramMention } from "../thing-mention.ts";
import { stageDrawio } from "./stage.ts";

const fixture = await readFile(new URL("fixtures/example.drawio", import.meta.url), "utf8");

it("normalizes independent Thing, file and machine close targets without falling through", () => {
	const id = ids.thing("example", DrawioDiagramKind);
	const other = ids.thing("different", DrawioDiagramKind);
	const machine = ids.thing("first", Machine);
	const path = "/some folder/demo.drawio";
	const file = { machine, path };
	const spot = { kind: "thing" as const, thing: id };
	const filePiece = drawioRoute.format(file);
	const thingPiece = drawioRoute.format(spot);
	assert.deepEqual(drawioRoute.parse(filePiece)?.value, file);
	assert.deepEqual(drawioRoute.parse(thingPiece)?.value, spot);
	assert.notEqual(drawioPaneKey(file), drawioPaneKey(spot));
	assert.equal(drawioRoute.parse([...thingPiece, ...filePiece]), undefined);
	assert.equal(drawioRoute.parse(["thing~bad:target.drawio"]), undefined);
	assert.equal(matchesDrawioClose(filePiece, { target: path, machine }), true);
	assert.equal(matchesDrawioClose(filePiece, { target: path, machine: ids.thing("second", Machine) }), false);
	assert.equal(matchesDrawioClose(filePiece, { diagram: id }), false);
	assert.equal(matchesDrawioClose(thingPiece, { target: path, machine }), false);
	assert.equal(matchesDrawioClose(thingPiece, { diagram: id }), true);
	assert.equal(matchesDrawioClose(thingPiece, { diagram: other }), false);
	assert.equal(matchesDrawioClose(thingPiece, { diagram: id, target: path }), false);
});

it("bounds diagram mentions without returning XML, page labels or cells", () => {
	const read = { ...parseDiagram(fixture).inspection, revision: "a".repeat(64) };
	const full = diagramMention(read, { lines: 4, bytes: 1024, images: 0 });
	assert.match(full.content[0]?.text ?? "", /pages: 1; nodes: 2; edges: 1/);
	assert.doesNotMatch(full.content[0]?.text ?? "", /<|Client|Server/);
	const line = full.content[0]!.text.split("\n")[0]!;
	const small = diagramMention(read, { lines: 1, bytes: 1024, images: 0 });
	assert.equal(small.content[0]?.text, line);
	assert.match(small.cut ?? "", /inspect/);
	assert.deepEqual(diagramMention(read, { lines: 4, bytes: line.length - 1, images: 0 }).content, []);
});

it(
	"offers native Make, checks Read and Write independently, and persists revisioned content across a restart",
	{ timeout: 90000 },
	async () => {
		const staged = await stageDrawio();
		try {
			let server = await testServer({ plugins: [staged.root, TEST_MODEL_PROVIDER] }, ctx);
			try {
				const as = await owner(server, ctx);
				const harness = await testHarness(server, { plugins: [staged.plugin] }, ctx);
				const other = await testHarness(server, { plugins: [staged.plugin] }, ctx);
				let diagram: DrawioDiagramId;
				let revision: string;
				const { workspace } = harness;
				try {
					const hidden = await server.host.root(
						async (c) =>
							(
								await makeThing(
									await c.get(Things, {}),
									DrawioDiagramKind,
									{
										workspace: other.workspace,
										name: "Hidden",
										by: { kind: "person", person: as.person },
										input: {},
									},
									c,
								)
							).thing,
						ctx,
					);
					async function script(code: string) {
						harness.respond([
							fauxAssistantMessage(fauxToolCall(CODEMODE_TOOL_NAME, { code }), { stopReason: "toolUse" }),
							fauxAssistantMessage("Done."),
						]);
						assert.equal((await harness.ask("Exercise Draw.io", ctx)).status, "done");
						const result = harness.results().at(-1);
						assert.ok(result && !result.isError, result?.text);
						return JSON.parse(result.text.slice(result.text.indexOf("{")));
					}
					const result = await script(`
const {diagram}=await tools.rcarmo__drawio__diagram__make({});
const before=await tools.rcarmo__drawio__diagram__inspect({diagram});
const xml=${JSON.stringify(fixture)};
const write=(args)=>tools.rcarmo__drawio__diagram__write(args);
const saved=await write({diagram,xml,expectedRevision:before.revision});
const names=await api("rcarmo__drawio");
const makeApi=await api("rcarmo__drawio__diagram__make");
const valid=await tools.rcarmo__drawio__diagram__validate({diagram});
const opened=await tools.rcarmo__drawio__diagram__open({diagram});
const closed=await tools.rcarmo__drawio__diagram__close({diagram});
const untargetedClose=await tools.rcarmo__drawio__diagram__close({});
const inline=await tools.rcarmo__drawio__diagram__inspect({xml});
const inlineValid=await tools.rcarmo__drawio__diagram__validate({xml});
const mixedValid=await tools.rcarmo__drawio__diagram__validate({diagram,xml});
let refused=0;
for(const run of [()=>write({diagram,xml,expectedRevision:before.revision}), ()=>write({diagram,xml}),
  ()=>tools.rcarmo__drawio__diagram__inspect({diagram,path:"/tmp/demo.drawio"}),
  ()=>tools.rcarmo__drawio__diagram__inspect({diagram,xml}),
  ()=>tools.rcarmo__drawio__diagram__close({machine:"unused"}),
  ()=>tools.rcarmo__drawio__diagram__inspect({diagram:${JSON.stringify(hidden)}})]){
  try { await run(); } catch { refused++; }
}
return {diagram,before,saved,names,makeApi,valid,opened,closed,untargetedClose,inline,inlineValid,mixedValid,refused};`);
					diagram = result.diagram;
					revision = result.saved.revision;
					assert.match(harness.sections().get("where") ?? "", /rcarmo__drawio__diagram__make/);
					assert.equal(result.makeApi.split("tools.rcarmo__drawio__diagram__make(").length, 2, result.makeApi);
					for (const name of ["validate", "inspect", "write", "open", "close"])
						assert.equal(result.names.split(`tools.rcarmo__drawio__diagram__${name}(`).length, 2, result.names);
					assert.equal(result.before.pages[0].nodeCount, 0);
					assert.match(revision, /^[0-9a-f]{64}$/);
					assert.notEqual(revision, result.before.revision);
					assert.equal(result.refused, 6);
					assert.equal(result.valid.valid, true);
					assert.equal(result.opened.diagram, diagram);
					assert.deepEqual(result.closed, { closed: true });
					assert.deepEqual(result.untargetedClose, { closed: true });
					assert.equal(result.inline.revision, undefined);
					assert.equal(result.inline.pages[0].nodeCount, 2);
					assert.equal(result.inlineValid.valid, true);
					assert.equal(result.mixedValid.valid, false);
					const admin = await server.client(as, ctx);
					await admin.root(async (c) => {
						const w = await c.get(Workspace, { workspace: other.workspace });
						await w.setRole!(
							{ thing: hidden, party: { kind: "agent", session: harness.session }, role: "viewer" },
							c,
						);
					}, ctx);
					const outside = await script(`
const diagram=${JSON.stringify(hidden)};
const readable=await tools.rcarmo__drawio__diagram__inspect({diagram});
const refused=[];
for (const name of ["open", "close"]) {
  try { await tools["rcarmo__drawio__diagram__" + name]({diagram}); } catch { refused.push(name); }
}
return {revision: readable.revision, refused};`);
					assert.match(outside.revision, /^[0-9a-f]{64}$/);
					assert.deepEqual(outside.refused, ["open", "close"]);
					await admin.root(async (c) => {
						const w = await c.get(Workspace, { workspace });
						await w.setRole!(
							{ thing: diagram, party: { kind: "agent", session: harness.session }, role: "viewer" },
							c,
						);
					}, ctx);
					const readOnly = await script(`
const diagram=${JSON.stringify(diagram)};
const saved=await tools.rcarmo__drawio__diagram__inspect({diagram});
let denied=false;
try { await tools.rcarmo__drawio__diagram__write({diagram,xml:${JSON.stringify(fixture)},expectedRevision:saved.revision}); } catch { denied=true; }
return { denied, revision: saved.revision };`);
					assert.deepEqual(readOnly, { denied: true, revision });
				} finally {
					await harness.close(ctx);
					await other.close(ctx);
				}
				server = await server.restart(ctx);
				await (await server.client(as, ctx)).root(async (c) => {
					const ref = withTicks(await c.get(DrawioDiagramKind.contract, { workspace, thing: diagram }), "read")!;
					const saved = await ref.openDiagram({}, c);
					assert.equal(saved.xml, fixture.trim());
					assert.equal(saved.revision, revision);
					assert.deepEqual(saved.summary, { pages: 1, nodes: 2, edges: 1 });
				}, ctx);
			} finally {
				await server.close(ctx);
			}
		} finally {
			await staged.close();
		}
	},
);
