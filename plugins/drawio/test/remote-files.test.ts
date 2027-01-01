import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type FolderPath } from "@earendil-works/pi-roam/v1";
import {
	builtInPlugin,
	owner,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { makeFixtureMachine, stageRemoteMachine } from "../../../shared/test/remote-machine.node.ts";
import { stageDrawio } from "./stage.ts";

it(
	"opens and writes files by remote machine name and ID without borrowing the local folder",
	{ timeout: 90000 },
	async () => {
		const staged = await stageDrawio();
		try {
			const { fixture, remoteHome } = await stageRemoteMachine(staged.root);
			const path = join(remoteHome, "tmp", "run.drawio");
			const xml = await readFile(new URL("fixtures/example.drawio", import.meta.url), "utf8");
			await writeFile(path, xml);
			const server = await testServer({ plugins: [staged.root, fixture, TEST_MODEL_PROVIDER, TEST_PLACES] }, ctx);
			try {
				const { ordinary, tao } = await makeFixtureMachine(server, await owner(server, ctx));
				const h = await testHarness(
					server,
					{
						plugins: [staged.plugin, fixture, TEST_PLACES, builtInPlugin("environments")],
						settings: "agent thing",
						location: { machine: ordinary, folder: server.home as FolderPath },
					},
					ctx,
				);
				try {
					const changed = xml.replace("Client", "Remote edit");
					const latest = changed.replace("Remote edit", "Named machine");
					const q = JSON.stringify;
					h.respond([
						fauxAssistantMessage(
							fauxToolCall(CODEMODE_TOOL_NAME, {
								code: `
const open=tools.rcarmo__drawio__diagram__open;
const inspect=tools.rcarmo__drawio__diagram__inspect;
const write=tools.rcarmo__drawio__diagram__write;
const named={machine:"TAO",path:"~/tmp/run.drawio"};
const id={machine:${q(tao)},path:${q(path)}};
const opened=await Promise.all([open(named),open(id)]);
const before=await inspect(named);
const first=await write({...id,xml:${q(changed)},expectedRevision:before.revision});
const second=await write({...named,xml:${q(latest)},expectedRevision:first.revision});
let refused=false;
try { await open({machine:"tao",path:"tmp/run.drawio"}); } catch(e) { refused=String(e).includes("target machine"); }
return {opened,first,second,refused};`,
							}),
							{ stopReason: "toolUse" },
						),
						fauxAssistantMessage("Done."),
					]);
					assert.equal((await h.ask("Open the remote diagram", ctx)).status, "done");
					const result = h.results().at(-1);
					assert.ok(result && !result.isError, result?.text);
					const { opened, first, second, refused } = JSON.parse(result.text.slice(result.text.indexOf("{")));
					assert.deepEqual(
						opened.map(({ machine, path }: { machine: string; path: string }) => [machine, path]),
						[
							[tao, path],
							[tao, path],
						],
					);
					assert.equal(first.machine, tao);
					assert.equal(second.machine, tao);
					assert.notEqual(first.revision, second.revision);
					assert.equal(refused, true);
					assert.equal(await readFile(path, "utf8"), latest);
				} finally {
					await h.close(ctx);
				}
			} finally {
				await server.close(ctx);
			}
		} finally {
			await staged.close();
		}
	},
);
