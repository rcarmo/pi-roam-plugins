import assert from "node:assert/strict";
import { mkdir, readFile, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type FolderPath, idOf, PI_WORKSPACE, ThingsList } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import {
	builtInPlugin,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { CLIENT_ARCHIVE } from "../client-archive.ts";
import { DrawioService } from "../contract.ts";
import { filesTarget } from "../protocol.ts";

import { stageDrawio } from "./stage.ts";

const xml = await readFile(new URL("fixtures/example.drawio", import.meta.url), "utf8");
const svg = await readFile(new URL("fixtures/example.drawio.svg", import.meta.url), "utf8");

it("uses real machine ticks and environment I/O, detects conflicts and exposes the Code Mode tools", async (test) => {
	// A stale setting from 0.1.0 must not change which bytes the server serves.
	const oldWar = process.env.RCARMO_DRAWIO_WAR;
	process.env.RCARMO_DRAWIO_WAR = "/nonexistent/obsolete/draw.war";
	test.after(() => {
		if (oldWar === undefined) delete process.env.RCARMO_DRAWIO_WAR;
		else process.env.RCARMO_DRAWIO_WAR = oldWar;
	});
	const { root, plugin, close } = await stageDrawio();
	test.after(close);
	const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER, TEST_PLACES] }, ctx);
	try {
		const admin = await server.client(await owner(server, ctx), ctx);
		const machine = await admin.root(async (call) => {
			const ref = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
			const list = await ref.list.watch(call);
			try {
				const machine = list.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
				assert.ok(machine);
				return machine;
			} finally {
				await list.stop();
			}
		}, ctx);
		const folder = join(server.home, "diagrams");
		await mkdir(folder);
		const path = join(folder, "example.drawio");
		const svgPath = join(folder, "example.dio.svg");
		const outside = join(server.home, "outside.drawio");
		const escaped = join(folder, "link.drawio");
		await Promise.all([
			writeFile(path, xml),
			writeFile(svgPath, svg),
			writeFile(outside, xml),
			symlink(outside, escaped),
		]);
		const harness = await testHarness(
			server,
			{
				plugins: [root, TEST_PLACES, builtInPlugin("environments")],
				settings: "agent thing",
				location: { machine, folder: folder as FolderPath },
			},
			ctx,
		);
		try {
			const workspace = harness.workspace;
			const target = { workspace, machine, path };
			const reader = await server.client(
				await person(server, { name: "Reader", in: [workspace], role: "viewer" }, ctx),
				ctx,
			);
			const guest = await server.client(await person(server, { name: "Outsider" }, ctx), ctx);
			await admin.root(async (call) => {
				const files = await call.get(Files, { workspace, machine });
				const { url } = await files.download({ path, lasts: "once" }, call);
				assert.deepEqual(filesTarget(url, `http://127.0.0.1:${server.port}`, path), target);
				const service = await call.get(DrawioService, {});
				// Simulate a broken install before the first open. The XML still reaches the Files viewer.
				const archive = join(plugin, CLIENT_ARCHIVE);
				await rename(archive, `${archive}.away`);
				try {
					const missing = await service.open(target, call);
					assert.equal(missing.xml, xml.trim());
					assert.equal(missing.frame, undefined);
					assert.match(missing.setupError ?? "", /editor is missing.*Reinstall or update/);
				} finally {
					await rename(`${archive}.away`, archive);
				}
				const original = await service.open(target, call);
				assert.equal(original.writable, true);
				assert.equal(original.xml, xml.trim());
				assert.ok(original.frame, original.setupError);
				const response = await fetch(`http://127.0.0.1:${server.port}${original.frame}`);
				assert.equal(response.status, 200);
				assert.match(response.headers.get("content-security-policy") ?? "", /sandbox allow-scripts/);
				const script = new URL("js/bootstrap.js", response.url);
				const js = await fetch(script, {
					headers: { origin: "null", "sec-fetch-site": "cross-site", "sec-fetch-dest": "script" },
				});
				assert.equal(js.status, 200);
				assert.match(js.headers.get("content-type") ?? "", /^text\/javascript/);
				assert.match(await js.text(), /urlParams/);
				const image = await fetch(new URL("images/spin.gif", response.url), {
					headers: { origin: "null", "sec-fetch-site": "cross-site", "sec-fetch-dest": "image" },
				});
				assert.equal(image.status, 200);
				assert.match(image.headers.get("content-type") ?? "", /^image\/svg\+xml/);
				assert.match(await image.text(), /href="data:image\/gif;base64,/);
				const edited = xml.replace("Client", "Browser edit");
				const saved = await service.save({ target, content: edited, expected: original.revision }, call);
				assert.equal(saved.ok, true);
				assert.equal(await readFile(path, "utf8"), edited);
				assert.deepEqual(await service.save({ target, content: xml, expected: original.revision }, call), {
					ok: false,
					conflict: true,
				});
				assert.equal(await readFile(path, "utf8"), edited);
				const svgTarget = { ...target, path: svgPath };
				const embedded = await service.open(svgTarget, call);
				assert.equal(embedded.xml, xml.trim());
				await assert.rejects(
					service.save({ target: svgTarget, content: xml, expected: embedded.revision }, call),
					/Expected an SVG/,
				);
				const svgEdited = svg.replaceAll("Client", "SVG edit");
				assert.equal(
					(await service.save({ target: svgTarget, content: svgEdited, expected: embedded.revision }, call)).ok,
					true,
				);
				assert.equal(await readFile(svgPath, "utf8"), svgEdited);
				await unlink(svgPath);
				assert.deepEqual(
					await service.save({ target: svgTarget, content: svgEdited, expected: embedded.revision }, call),
					{ ok: false, conflict: true },
				);
				await writeFile(svgPath, "<svg/>");
				await assert.rejects(service.open(svgTarget, call), /does not contain/);
			}, ctx);
			await reader.root(async (call) => {
				const service = await call.get(DrawioService, {});
				const snapshot = await service.open(target, call);
				assert.equal(snapshot.writable, false);
				assert.ok(snapshot.frame, snapshot.setupError);
				await assert.rejects(
					service.save({ target, content: xml, expected: snapshot.revision }, call),
					/requires Use/,
				);
				await assert.rejects(service.open({ ...target, path: outside }, call), /outside this place's folders/);
				await assert.rejects(service.open({ ...target, path: escaped }, call), /outside this place's folders/);
			}, ctx);
			await guest.root(async (call) => {
				const service = await call.get(DrawioService, {});
				await assert.rejects(service.open(target, call), /machine|access/i);
			}, ctx);
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
					const validate = await tools.rcarmo__drawio__diagram__validate({ path: "example.drawio" });
					const corrupt = await tools.rcarmo__drawio__diagram__validate({ xml: "<mxfile" });
					const inspect = await tools.rcarmo__drawio__diagram__inspect({ path: "example.drawio" });
					const write = await tools.rcarmo__drawio__diagram__write({ path: "authored.dio", xml: ${JSON.stringify(xml)} });
					let linkRefused = false;
					try {
						await tools.rcarmo__drawio__diagram__write({ path: "link.drawio", overwrite: true, xml: ${JSON.stringify(xml)} });
					} catch (error) { linkRefused = String(error).includes("not a regular file"); }
					const open = await tools.rcarmo__drawio__diagram__open({ path: "authored.dio" });
					const closed = await tools.rcarmo__drawio__diagram__close({ path: "authored.dio" });
					return { validate, corrupt, inspect, write, open, closed, linkRefused };
				`,
						}),
						{ stopReason: "toolUse" },
					),
				() => fauxAssistantMessage("Diagram checked."),
			]);
			assert.equal((await harness.ask("Exercise the diagram tools", ctx)).status, "done");
			const result = harness.results().at(-1);
			assert.ok(result && !result.isError, result?.text);
			assert.match(result.text, /"valid":true/);
			assert.match(result.text, /"valid":false/);
			assert.match(result.text, /"nodeCount":2/);
			assert.match(result.text, /"opened":true/);
			assert.match(result.text, /"closed":true/);
			assert.match(result.text, /"linkRefused":true/);
			assert.equal(await readFile(join(folder, "authored.dio"), "utf8"), xml);
			assert.deepEqual(server.errors, []);
		} finally {
			await harness.close(ctx);
		}
	} finally {
		await server.close(ctx);
	}
});
