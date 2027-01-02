import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { PuckTools } from "../contract.ts";
import { stagePuck } from "./stage.ts";

it("uses actual Code Mode to create, inspect, preview, render and change a canvas", { timeout: 180_000 }, async (t) => {
	const staged = await stagePuck();
	t.after(staged.close);
	const server = await testServer({ plugins: [staged.root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const h = await testHarness(server, { plugins: [staged.plugin] }, ctx);
		try {
			function respond(code: string) {
				h.respond([
					fauxAssistantMessage(fauxToolCall(CODEMODE_TOOL_NAME, { code }), { stopReason: "toolUse" }),
					fauxAssistantMessage("Done."),
				]);
			}
			const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
			const legacyThing = JSON.parse(await fixture("legacy-v1-thing-input.json"));
			const legacyPayloads = JSON.parse(await fixture("legacy-v1-agent-payloads.json"));
			respond(`
const expected = ${JSON.stringify(legacyPayloads)};
const legacy = await tools.rcarmo__puck__canvas__make(${JSON.stringify(legacyThing)});
const canvas = legacy.canvas;
const cat = await tools.rcarmo__puck__design__catalogue({});
const first = await tools.rcarmo__puck__design__inspect({canvas});
const entries = [...first.entries];
for (let offset=first.next; offset !== undefined;) {
 const page = await tools.rcarmo__puck__design__inspect({canvas,offset});
 entries.push(...page.entries); offset = page.next;
}
const art = await tools.rcarmo__puck__design__inspect({canvas,board:"board-1",node:"svg",includeSvg:true});
const preview = await tools.rcarmo__puck__design__preview({canvas,expectedRevision:first.revision,operations:expected.operations});
const saved = await tools.rcarmo__puck__design__export({canvas,format:"json"});
const keys = (value) => Array.isArray(value) ? value.map(keys) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,keys(value[k])])) : value;
const same = (a,b) => JSON.stringify(keys(a))===JSON.stringify(keys(b));
return {catalogue:same(cat,expected.catalogue), inspect:same(entries,expected.inspect), rawSvg:art.svg===expected.svg,
 saved:saved.content===${JSON.stringify(legacyThing.content)}, preview:same({changedIds:preview.changedIds,bytes:preview.bytes,artboards:preview.artboards},expected.preview)};
`);
			assert.equal((await h.ask("Check frozen v1 Puck payloads", ctx)).status, "done");
			const legacyResult = h.results().at(-1)?.text ?? "";
			assert.deepEqual(JSON.parse(legacyResult.slice(legacyResult.indexOf("{"))), {
				catalogue: true,
				inspect: true,
				rawSvg: true,
				saved: true,
				preview: true,
			});

			respond(`
const { canvas } = await tools.rcarmo__puck__canvas__make({name:"Mock trail"});
const info = await tools.rcarmo__puck__design__inspect({canvas});
const initial = await tools.rcarmo__puck__design__render({canvas,board:"board-1"});
const other = await tools.rcarmo__puck__design__render({canvas});
const args = {canvas,expectedRevision:info.revision,operations:[{op:"add",board:"board-1",id:"go",block:"Button",patch:{text:"Start",hierarchy:"primary"}}]};
const preview = await tools.rcarmo__puck__design__preview(args);
const change = await tools.rcarmo__puck__design__change(args);
let stale=false,mixed=false;
try { await tools.rcarmo__puck__design__change(args); } catch { stale=true; }
try { await tools.rcarmo__puck__design__inspect({canvas,path:"/tmp/mock.puck.json"}); } catch { mixed=true; }
const after = await tools.rcarmo__puck__design__render({canvas,board:"board-1"});
const same = await tools.rcarmo__puck__design__render({canvas,board:"board-1"});
const read = await tools.rcarmo__puck__design__inspect({canvas,query:"Start"});
const exportResult = await tools.rcarmo__puck__design__export({canvas,format:"json"});
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#123456"/></svg>';
const art = await tools.rcarmo__puck__design__change({canvas,expectedRevision:read.revision,operations:[{op:"new_board",id:"art",patch:{background:"#ABCDEF"}},{op:"add",board:"art",id:"cover",block:"Svg",patch:{svg}}]});
const inspected = await tools.rcarmo__puck__design__inspect({canvas,board:"art"});
const artwork = await tools.rcarmo__puck__design__preview({canvas,expectedRevision:art.revision,operations:[{op:"set",board:"art",node:"cover",patch:{svg:svg.replace("#123456","#654321")}},{op:"set_board",board:"art",patch:{background:"#0A0B0C"}}]});
const opened = await tools.rcarmo__puck__pane__open({canvas,board:"board-1",node:"go"});
const closed = await tools.rcarmo__puck__pane__close({canvas});
return {canvas, info, preview, change, stale, mixed, first:initial.changed, other:other.changed, edited:after.changed, same:same.changed, saved:JSON.parse(exportResult.content).artboards[0].data.content[0].type, found:read.total, opened, closed, artboard:inspected.entries[0], privateSvg:Object.hasOwn(inspected.entries[1].properties,"svg"), artwork:artwork.changedIds};
`);
			assert.equal((await h.ask("Check Puck tools", ctx)).status, "done");
			const result = h.results().at(-1)?.text ?? "";
			assert.match(result, /"canvas"/, result);
			const data = JSON.parse(result.slice(result.indexOf("{")));
			assert.deepEqual(
				{
					stale: data.stale,
					mixed: data.mixed,
					first: data.first,
					other: data.other,
					edited: data.edited,
					same: data.same,
					saved: data.saved,
					closed: data.closed,
				},
				{
					stale: true,
					mixed: true,
					first: null,
					other: null,
					edited: true,
					same: false,
					saved: "Button",
					closed: { requested: true },
				},
			);
			assert.equal(data.opened.target.canvas, data.canvas);
			assert.deepEqual(data.preview.changedIds, ["go"]);
			assert.equal(data.artboard.index, 1);
			assert.equal(data.artboard.background, "#ABCDEF");
			assert.equal(data.privateSvg, false);
			assert.deepEqual(data.artwork, ["art", "cover"]);
			respond(`
const list = await tools.rcarmo__puck__design__templates({});
let recipes=0, nodes=0, editable=0, copied=0;
const used = list.recipes.map(({id})=>id);
for (const recipe of used) {
 const {canvas} = await tools.rcarmo__puck__canvas__make({name:"Recipe fixture"});
 const before = await tools.rcarmo__puck__design__inspect({canvas});
 const {operations} = await tools.rcarmo__puck__design__templates({recipe,board:"board-1",id:"fixture"});
 const plan = {canvas, expectedRevision:before.revision,operations};
 await tools.rcarmo__puck__design__preview(plan);
 const unchanged = await tools.rcarmo__puck__design__inspect({canvas});
 if (before.revision!==unchanged.revision) throw new Error("Preview mutated a recipe Thing");
 await tools.rcarmo__puck__design__change(plan);
 const after = await tools.rcarmo__puck__design__inspect({canvas,board:"board-1",node:"fixture"});
 const child = after.entries.find(entry=>entry.parent==="fixture");
 if (!child) continue;
 await tools.rcarmo__puck__design__change({canvas, expectedRevision:after.revision,operations:[{op:"set",board:"board-1",node:child.node,patch:{name:"Changed recipe child"}},{op:"duplicate",board:"board-1",node:"fixture",id:"copy"}]});
 const verified = await tools.rcarmo__puck__design__inspect({canvas,board:"board-1",node:child.node});
 if (verified.entries[0].name==="Changed recipe child") editable++;
 const duplicate = await tools.rcarmo__puck__design__inspect({canvas,board:"board-1",node:"copy"});
 if (duplicate.total===after.total && duplicate.entries.some(entry=>entry.parent==="copy" && entry.node!==child.node && entry.name==="Changed recipe child")) copied++;
 recipes++; nodes+=after.total;
}
return {catalogue:list.recipes.length, recipes, nodes, editable, copied};
`);
			assert.equal((await h.ask("Expand and edit ordinary recipe layers", ctx)).status, "done");
			const recipeResult = h.results().at(-1)?.text ?? "";
			const tested = JSON.parse(recipeResult.slice(recipeResult.indexOf("{")));
			assert.ok(tested.catalogue >= 51);
			assert.equal(tested.recipes, tested.catalogue);
			assert.equal(tested.editable, tested.catalogue);
			assert.equal(tested.copied, tested.catalogue);
			assert.ok(tested.nodes > 60);

			const admin = await owner(server, ctx);
			const { thing } = await server.host.root(
				async (call) =>
					makeThing(
						await call.get(Things, {}),
						PuckTools,
						{
							workspace: h.workspace,
							name: "Puck switches",
							input: { disabled: ["change"] },
							by: { kind: "person", person: admin.person },
						},
						call,
					),
				ctx,
			);
			await h.held(thing, (held) => held.granted.has("use"), ctx);
			respond(`let hidden=false,refused=false;
try { await tools.rcarmo__puck__design__change({}); } catch (error) { hidden=String(error).includes("does not exist"); }
try { await tools.rcarmo__puck__canvas__make({}); } catch (error) { refused=String(error).includes("switched off"); }
return {hidden,refused};`);
			assert.equal((await h.ask("Check Puck switches", ctx)).status, "done");
			const switched = h.results().at(-1)?.text ?? "";
			assert.match(switched, /"hidden":true/);
			assert.match(switched, /"refused":true/);
		} finally {
			await h.close(ctx);
		}
	} finally {
		await server.close(ctx);
	}
});
