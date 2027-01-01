import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type FolderPath, idOf, ThingsList, withTicks } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	builtInPlugin,
	owner,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { makeFixtureMachine, stageRemoteMachine } from "../../../shared/test/remote-machine.node.ts";
import { KanbanService, KanbanToolsKind } from "../../kanban/contract.ts";
import { MindmapService, MindmapToolsKind } from "../contract.ts";

it(
	"opens map and board files on a named remote machine without borrowing the local folder",
	{ timeout: 90000 },
	async () => {
		const root = await mkdtemp(join(tmpdir(), "map-board-remote-"));
		try {
			const { fixture, remoteHome } = await stageRemoteMachine(root);
			const catalogue = join(root, "catalogue");
			const mapPlugin = await stagePlugin(catalogue, "mindmap", ["yaml"]);
			const boardPlugin = await stagePlugin(catalogue, "kanban");
			const map = join(remoteHome, "tmp", "run.myaml");
			const board = join(remoteHome, "tmp", "run.kanban.md");
			await writeFile(map, "id: root\ntitle: Remote map\n");
			await writeFile(board, "## Remote board\n\n- [ ] One\n");
			const server = await testServer({ plugins: [catalogue, fixture, TEST_MODEL_PROVIDER, TEST_PLACES] }, ctx);
			try {
				const as = await owner(server, ctx);
				const { ordinary, tao, admin } = await makeFixtureMachine(server, as);
				const h = await testHarness(
					server,
					{
						plugins: [mapPlugin, boardPlugin, fixture, TEST_PLACES, builtInPlugin("environments")],
						settings: "fixture",
						location: { machine: ordinary, folder: server.home as FolderPath },
					},
					ctx,
				);
				try {
					const { workspace } = h;
					// The server admits the remote folder, while the worker fixture keeps its local conversation folder.
					await admin.root(async (c) => {
						const held = await (
							await c.get(ThingsList, { workspace, kind: AgentKind.name, from: "here" })
						).list.watch(c);
						try {
							const agent = held.value.rows.map((row) => idOf(AgentKind, row)).find(Boolean);
							assert.ok(agent);
							const configure = withTicks(
								await c.get(AgentKind.contract, { workspace, thing: agent }),
								"configure",
							)!;
							await configure.moveLocation({ location: { machine: tao, folder: remoteHome } }, c);
						} finally {
							await held.stop();
						}
					}, ctx);
					await server.host.root(async (c) => {
						const store = await c.get(Things, {});
						const by = { kind: "person" as const, person: as.person };
						await makeThing(
							store,
							MindmapToolsKind,
							{ workspace, name: "Mindmap", by, input: { disabled: [] } },
							c,
						);
						await makeThing(
							store,
							KanbanToolsKind,
							{ workspace, name: "Kanban", by, input: { disabled: [] } },
							c,
						);
					}, ctx);
					const q = JSON.stringify;
					h.respond([
						fauxAssistantMessage(
							fauxToolCall(CODEMODE_TOOL_NAME, {
								code: `
const map = tools.rcarmo__mindmap__pane__open;
const board = tools.rcarmo__kanban__board__open;
const opened = [await map({machine:"TAO",path:"~/tmp/run.myaml"}), await map({machine:${q(tao)},path:${q(map)}}),
                await board({machine:"tao",path:"~/tmp/run.kanban.md"}), await board({machine:${q(tao)},path:${q(board)}})];
let refused = 0;
try { await map({machine:"tao",path:"tmp/run.myaml"}); } catch (e) { if (String(e).includes("target machine")) refused++; }
try { await board({machine:"tao",path:"tmp/run.kanban.md"}); } catch (e) { if (String(e).includes("target machine")) refused++; }
return { opened, refused };`,
							}),
							{ stopReason: "toolUse" },
						),
						fauxAssistantMessage("Done."),
					]);
					assert.equal((await h.ask("Open the remote files", ctx)).status, "done");
					const output = h.results().at(-1);
					assert.ok(output && !output.isError, output?.text);
					const result = JSON.parse(output.text.slice(output.text.indexOf("{")));
					assert.deepEqual(
						result.opened.map((item: { machine: string; path: string }) => [item.machine, item.path]),
						[
							[tao, map],
							[tao, map],
							[tao, board],
							[tao, board],
						],
					);
					assert.equal(result.refused, 2);
					await admin.root(async (c) => {
						const m = await (await c.get(MindmapService, {})).resolveTarget(
							{ workspace, machine: "TAO" as MachineId, path: "~/tmp/run.myaml" },
							c,
						);
						assert.deepEqual(m, { machine: tao, kind: "mindmap", resolvedPath: map });
						const b = await (await c.get(KanbanService, {})).resolveTarget(
							{ workspace, machine: "tao" as MachineId, target: "~/tmp/run.kanban.md" },
							c,
						);
						assert.deepEqual(b, { machine: tao, kind: "board", resolvedPath: board });
					}, ctx);
				} finally {
					await h.close(ctx);
				}
			} finally {
				await server.close(ctx);
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);
