import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	sessionOf,
	ThingsList,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner,
	person,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Canvas, FileEditor, FileService, PuckTools } from "../contract.ts";
import { decode, emptyDesign, encode } from "../model.ts";
import { stagePuck } from "./stage.ts";

it(
	"binds file changes to Work, a session-local File editor grant, an exact folder and live revision",
	{ timeout: 100_000 },
	async (t) => {
		const stage = await stagePuck();
		t.after(stage.close);
		const server = await testServer({ plugins: [stage.root, TEST_MODEL_PROVIDER] }, ctx);
		try {
			const as = await owner(server, ctx);
			const admin = await server.client(as, ctx);
			const machine = await admin.root(async (c) => {
				const ref = await c.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
				const list = await ref.list.watch(c);
				try {
					const id = list.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
					assert.ok(id);
					return id;
				} finally {
					await list.stop();
					ref.release();
				}
			}, ctx);
			const folder = join(server.home, "designs");
			await mkdir(folder);
			const data = encode(emptyDesign("Fixture"));
			const outside = join(server.home, "outside.puck.json");
			const path = join(folder, "trail.puck.json");
			const link = join(folder, "alias.puck.json");
			const malformed = join(folder, "incompatible.puck.json");
			await writeFile(outside, data);
			await writeFile(malformed, '{"format":"unknown"}');
			await symlink(outside, link);
			const h = await testHarness(
				server,
				{ plugins: [stage.plugin], location: { machine, folder: folder as FolderPath } },
				ctx,
			);
			const other = await testHarness(server, { plugins: [stage.plugin] }, ctx);
			try {
				const session = sessionOf(h.workspace);
				const { thing: settings } = await server.host.root(
					async (c) =>
						makeThing(
							await c.get(Things, {}),
							PuckTools,
							{
								workspace: h.workspace,
								name: "File tools",
								by: { kind: "person", person: as.person },
								input: { disabled: [] },
							},
							c,
						),
					ctx,
				);
				const extra = (on: boolean) =>
					admin.root(async (c) => {
						const shared = withTicks(await c.get(Workspace, { workspace: h.workspace }), "share");
						assert.ok(shared);
						return shared.setRoleExtra(
							{ thing: settings, party: { kind: "agent", session }, extra: FileEditor.name, on },
							c,
						);
					}, ctx);
				const worker = <T>(run: (c: Ctx<PiRoamPrincipal>) => Promise<T>) =>
					server.host.root(run, ctx, { principal: { kind: "worker", session } });
				const selected = { machine, path };
				const create = () =>
					worker(async (c) => (await c.get(FileService, { session })).create({ ...selected, content: data }, c));
				await assert.rejects(create, /File editor/);
				await extra(true);
				const seeded = await create();
				assert.equal(seeded.path, path);
				await assert.rejects(create, /already exists/);
				await worker(async (c) => {
					const files = await c.get(FileService, { session });
					await assert.rejects(files.read({ machine, path: outside }, c), /outside/);
					await assert.rejects(files.read({ machine, path: link }, c), /outside|symbolic/);
					await assert.rejects(files.create({ machine, path: malformed, content: data }, c), /already exists/);
					await assert.rejects(async () => {
						const wrong = await c.get(FileService, { session: sessionOf(other.workspace) });
						return wrong.read(selected, c);
					}, /session|admission/);
					const edited = await files.change(
						{
							...selected,
							expectedRevision: seeded.snapshot.revision,
							operations: [{ op: "add", board: "board-1", id: "cta", block: "Button" }],
						},
						c,
					);
					assert.ok(edited.ok);
					assert.equal(decode(edited.snapshot.content).artboards[0]?.data.content[0]?.props.id, "cta");
					const stale = await files.change(
						{
							...selected,
							expectedRevision: seeded.snapshot.revision,
							operations: [{ op: "new_board", id: "stale" }],
						},
						c,
					);
					assert.equal(stale.ok, false);
				});
				const newPath = join(folder, "agent-created.puck.json");
				h.respond([
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
const target = ${JSON.stringify(selected)};
const original = await tools.rcarmo__puck__design__inspect(target);
const saved = await tools.rcarmo__puck__design__change({...target,expectedRevision:original.revision,operations:[{op:"add",board:"board-1",id:"from-agent",block:"Heading",patch:{text:"Agent change"}}]});
const after = await tools.rcarmo__puck__design__inspect({...target,query:"Agent change"});
const creation = { machine: target.machine, path: ${JSON.stringify(newPath)}, name: "Agent file", operations: [{op:"new_board",id:"agent-board"}] };
const created = await tools.rcarmo__puck__design__create(creation);
let duplicateRefused = false;
try { await tools.rcarmo__puck__design__create({...creation, name:"Do not replace"}); } catch (error) { duplicateRefused = String(error).includes("already exists"); }
const reopened = await tools.rcarmo__puck__design__inspect({path: creation.path, machine: creation.machine, board:"agent-board"});
return { sameRevision: after.revision === saved.revision, node: after.entries[0]?.node, duplicateRefused, reopened:reopened.revision === created.revision };
`,
						}),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Done."),
				]);
				assert.equal((await h.ask("Change the file through the Puck tools", ctx)).status, "done");
				const result = h.results().at(-1)?.text ?? "";
				assert.match(result, /"sameRevision":true.*"node":"from-agent"/);
				assert.match(result, /"duplicateRefused":true.*"reopened":true/);
				assert.equal(decode(await readFile(newPath, "utf8")).name, "Agent file");
				assert.equal(decode(await readFile(path, "utf8")).artboards[0]?.data.content[1]?.props.id, "from-agent");
				await extra(false);
				await worker(async (c) => {
					const files = await c.get(FileService, { session });
					const { snapshot } = await files.read(selected, c);
					await assert.rejects(
						files.change(
							{
								...selected,
								expectedRevision: snapshot.revision,
								operations: [{ op: "new_board", id: "revoked" }],
							},
							c,
						),
						/File editor/,
					);
				});
				assert.equal(await readFile(malformed, "utf8"), '{"format":"unknown"}');
				assert.equal(await readFile(outside, "utf8"), data);
			} finally {
				await h.close(ctx);
				await other.close(ctx);
			}
		} finally {
			await server.close(ctx);
		}
	},
);

it(
	"gives native canvases separate read/write grants and rejects a stale generation after A → B → A",
	{ timeout: 100_000 },
	async (t) => {
		const stage = await stagePuck();
		t.after(stage.close);
		const server = await testServer({ plugins: [stage.root, TEST_MODEL_PROVIDER] }, ctx);
		try {
			const as = await owner(server, ctx);
			const h = await testHarness(server, { plugins: [stage.plugin] }, ctx);
			try {
				const { workspace } = h;
				const { thing } = await server.host.root(
					async (c) =>
						makeThing(
							await c.get(Things, {}),
							Canvas,
							{
								workspace,
								name: "Canvas fixture",
								input: { name: "A" },
								by: { kind: "person", person: as.person },
							},
							c,
						),
					ctx,
				);
				const viewer = await person(server, { name: "Read-only designer", in: [workspace], role: "viewer" }, ctx);
				const viewerClient = await server.client(viewer, ctx);
				const admin = await server.client(as, ctx);
				const original = await viewerClient.root(async (c) => {
					const ref = await c.get(Canvas.contract, { workspace, thing });
					assert.equal(withTicks(ref, "write"), undefined);
					const read = withTicks(ref, "read");
					assert.ok(read);
					const feed = await c.get(AgentConversation, {
						session: sessionOf(workspace),
						conversation: ROOT_CONVERSATION,
					});
					try {
						assert.equal(withTicks(feed, "send"), undefined);
					} finally {
						feed.release();
					}
					return read.readContent({}, c);
				}, ctx);
				await admin.root(async (c) => {
					const write = withTicks(await c.get(Canvas.contract, { workspace, thing }), "write");
					assert.ok(write);
					const b = await write.change(
						{ expectedRevision: original.revision, operations: [{ op: "document", name: "B" }] },
						c,
					);
					assert.ok(b.ok);
					const a = await write.save({ expectedRevision: b.snapshot.revision, content: original.content }, c);
					assert.ok(a.ok);
					assert.notEqual(a.snapshot.revision, original.revision);
					assert.deepEqual(
						await write.save({ expectedRevision: original.revision, content: original.content }, c),
						{ ok: false, reason: "stale", revision: a.snapshot.revision },
					);
				}, ctx);
			} finally {
				await h.close(ctx);
			}
		} finally {
			await server.close(ctx);
		}
	},
);
