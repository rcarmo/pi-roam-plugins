import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { MindmapToolsKind } from "../contract.ts";

it("runs native mindmap tools without File editor or a tools Thing", async () => {
	const root = await mkdtemp(join(tmpdir(), "mindmap-thing-tools-"));
	try {
		const plugin = await stagePlugin(root, "mindmap", ["yaml"]);
		const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);
		try {
			const h = await testHarness(server, { plugins: [plugin] }, context);
			try {
				h.respond([
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
const { map } = await tools.rcarmo__mindmap__map__make({});
const before = await tools.rcarmo__mindmap__map__read({map});
const input = {map,expectedRevision:before.revision,operations:[{op:"updateNode",id:"root",text:"Changed"}]};
const changed = await tools.rcarmo__mindmap__map__change(input);
const stale = await tools.rcarmo__mindmap__map__change(input);
let mixed = false;
try { await tools.rcarmo__mindmap__map__read({map,path:"/tmp/not-ours.md"}); } catch { mixed = true; }
const opened = await tools.rcarmo__mindmap__pane__open({map});
const closed = await tools.rcarmo__mindmap__map__close({map});
return {map, before, changed, stale, mixed, opened, closed};
`,
						}),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Done."),
				]);
				assert.equal((await h.ask("Native Thing tool check", context)).status, "done");
				const result = h.results().at(-1)?.text ?? "";
				assert.match(result, /Mind map/);
				const value = JSON.parse(result.slice(result.indexOf("{")));
				assert.ok(value.map);
				assert.equal(value.changed.ok, true);
				assert.equal(value.stale.ok, false);
				assert.equal(value.mixed, true);
				assert.equal(value.opened.map, value.map);
				assert.deepEqual(value.closed, { requested: true });
				assert.match(h.sections().get("where") ?? "", /rcarmo__mindmap__map__make/);
				const admin = await owner(server, context);
				const { thing: config } = await server.host.root(
					async (ctx) =>
						makeThing(
							await ctx.get(Things, {}),
							MindmapToolsKind,
							{
								workspace: h.workspace,
								name: "Editor switches",
								input: { disabled: ["change"] },
								by: { kind: "person", person: admin.person },
							},
							ctx,
						),
					context,
				);
				await h.held(config, (held) => held.granted.has("use"), context);
				h.respond([
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
const map = ${JSON.stringify(value.map)};
const saved = await tools.rcarmo__mindmap__map__read({map});
let changedHidden = false;
try { await tools.rcarmo__mindmap__map__change({}); } catch (err) { changedHidden = String(err).includes("does not exist"); }
let makeRefused = false;
try { await tools.rcarmo__mindmap__map__make({}); } catch (err) { makeRefused = String(err).includes("switched off"); }
return { changedHidden, makeRefused, revision: saved.revision };`,
						}),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Done."),
				]);
				assert.equal((await h.ask("Check the native change switch", context)).status, "done");
				const switched = h.results().at(-1)?.text ?? "";
				assert.match(switched, /"changedHidden":true/);
				assert.match(switched, /"makeRefused":true/);
				assert.ok(switched.includes(value.changed.revision));
			} finally {
				await h.close(context);
			}
		} finally {
			await server.stop(context);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
