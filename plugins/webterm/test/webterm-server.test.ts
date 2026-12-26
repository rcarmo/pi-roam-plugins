import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId, until, uuidv7 } from "@earendil-works/pi-roam/v1";
import { type ShownPart, ShownThings } from "@earendil-works/pi-roam/v1/harness";
import {
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import {
	buildWebtermSpawnEnv,
	EXPORT_HTML_CSP,
	encodeWebtermKeys,
	formatTerminalExport,
	quoteWebtermUploadPaths,
	RetainedByteRing,
	sanitizeWebtermUploadName,
	stripVtToPlainText,
	VtMetadataScanner,
	WebtermService,
} from "../contract.ts";
import { webtermRoute } from "../contract.web.ts";

it("scans OSC 0/7/133/7501 & standalone BEL, bounds retained ring, encodes tmux keys, and exports offline CSP HTML", () => {
	const ring = new RetainedByteRing(16);
	ring.append(new TextEncoder().encode("0123456789"));
	ring.append(new TextEncoder().encode("abcdefghij"));
	assert.equal(ring.byteLength, 16);
	assert.equal(ring.startOffset, 4);
	assert.equal(ring.endOffset, 20);
	assert.equal(new TextDecoder().decode(ring.snapshotFrom(0).bytes), "456789abcdefghij");

	const scanner = new VtMetadataScanner();
	// OSC 0 title terminated by BEL should NOT increment bellCount; standalone \x07 SHOULD!
	const sampleStream = new TextEncoder().encode(
		"\x1b]0;cargo test\x07" +
			"\x1b]7;file://host/home/pi/project\x07" +
			"\x1b]133;A\x07$ " +
			"\x1b]7501;compiling;65\x07" +
			"\x1b_Ga=T,f=100;AAAA\x1b\\" +
			"\x1b[1;32mPASS\x1b[0m\r\n\x07",
	);
	assert.equal(scanner.feed(sampleStream), true);
	assert.equal(scanner.state.title, "cargo test");
	assert.equal(scanner.state.reportedCwd, "/home/pi/project");
	assert.equal(scanner.state.promptCount, 1);
	assert.equal(scanner.state.programStatus, "compiling");
	assert.equal(scanner.state.progressPercent, 65);
	assert.equal(scanner.state.bellCount, 1, "counts standalone BEL but ignores OSC terminator BEL");

	assert.equal(stripVtToPlainText(sampleStream), "$ PASS\n");

	const htmlExport = formatTerminalExport(sampleStream, "html", "Build <script>alert(1)</script>");
	assert.match(htmlExport.content, new RegExp(EXPORT_HTML_CSP.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	assert.equal(htmlExport.content.includes("<script>"), false, "escapes untrusted title HTML");
	assert.match(htmlExport.content, /font-weight:700/);
	assert.match(htmlExport.content, /PASS/);

	const encodedKeys = encodeWebtermKeys(["C-c", "echo hi", "Enter"]);
	assert.deepEqual(Array.from(encodedKeys), [3, ...Array.from(new TextEncoder().encode("echo hi\r"))]);

	assert.equal(sanitizeWebtermUploadName("../shot 1.png"), ".._shot 1.png");
	assert.equal(quoteWebtermUploadPaths(["/tmp/my file.png"], "posix"), "'/tmp/my file.png'");

	const env = buildWebtermSpawnEnv("dark", "/tmp/ghostty");
	assert.equal(env.PI_IMAGE_PROTOCOL, "kitty");
	assert.equal(env.GHOSTTY_RESOURCES_DIR, "/tmp/ghostty");
	assert.equal(webtermRoute.parse(webtermRoute.format("wt_123"))?.value, "wt_123");
});

it("publishes agent-opened Webterms to current and late authorized viewers", async (test) => {
	const stageRoot = await mkdtemp(join(tmpdir(), "rcarmo-webterm-stage-"));
	test.after(() => rm(stageRoot, { recursive: true, force: true }));
	const stagedPlugin = await stagePlugin(stageRoot, "webterm");

	const server = await testServer({ plugins: [stageRoot, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const harness = await testHarness(server, { plugins: [stagedPlugin, TEST_PLACES] }, context);
		try {
			const { session } = harness;
			const admin = await server.client(await owner(server, context), context);
			const runTools = async (code: string) => {
				harness.respond([
					() => fauxAssistantMessage(fauxToolCall(CODEMODE_TOOL_NAME, { code }), { stopReason: "toolUse" }),
					() => fauxAssistantMessage("Webterm verified."),
				]);
				assert.equal((await harness.ask("Run these Webterm tools", context)).status, "done");
				const result = harness.results().at(-1);
				assert.ok(result && !result.isError, result?.text);
				return result.text;
			};

			await harness.host.root(async (call) => {
				const shown = await call.get(ShownThings, { session });
				const pane = Promise.withResolvers<ShownPart>();
				assert.ok(shown.shownPart);
				const subscription = await shown.shownPart.on(({ value }) => pane.resolve(value), call);
				let deadline: ReturnType<typeof setTimeout> | undefined;
				try {
					const shownResult = await runTools("return await tools.rcarmo__webterm__pane__open({});");
					assert.match(shownResult, /"opened":true/);
					const event = await Promise.race([
						pane.promise,
						new Promise<never>((_, reject) => {
							deadline = setTimeout(() => reject(new Error("Missing Webterm pane open event")), 5000);
						}),
					]);
					assert.deepEqual(event, { part: "rcarmo.webterm.pane", value: "" });
				} finally {
					clearTimeout(deadline);
					await subscription.stop();
				}
			}, context);

			await admin.root(async (call) => {
				const service = await call.get(WebtermService, { session });
				const followed = await service.terminals.watch(call);
				let socket: WebSocket | undefined;
				try {
					assert.deepEqual(followed.value, []);
					assert.deepEqual((await service.listTerminals({ session }, call)).terminals, []);
					const result = await runTools(`
						const opened = await tools.rcarmo__webterm__terminal__open({
							name: "build",
							command: "printf 'WEBTERM_OK\\n'"
						});
						await tools.rcarmo__webterm__terminal__send({ terminal: opened.id, keys: ["echo SECOND_LINE", "Enter"] });
						const listed = await tools.rcarmo__webterm__terminal__list({});
						const cap = await tools.rcarmo__webterm__terminal__capture({ terminal: opened.id, format: "html" });
						return { count: listed.terminals.length, mime: cap.mime };
					`);
					assert.match(result, /"count":1/);
					assert.match(result, /text\/html/);
					const [opened] = await until(service.terminals, (rows) => rows.length === 1, within("agent open", call));
					assert.ok(opened);
					assert.equal(opened.name, "build");
					assert.equal(opened.opener, "agent");

					const late = await server.client(
						await person(server, { name: "Late viewer", in: [session], role: "viewer" }, context),
						context,
					);
					const ticket = await late.root(async (lateCall) => {
						const lateService = await lateCall.get(WebtermService, { session });
						const lateState = await lateService.terminals.watch(lateCall);
						try {
							assert.deepEqual(
								lateState.value.map((row) => row.id),
								[opened.id],
							);
							return await lateService.mintAttachTicket({ session, terminal: opened.id }, lateCall);
						} finally {
							await lateState.stop();
						}
					}, context);
					assert.equal(ticket.access, "read");
					const attached = new WebSocket(`ws://127.0.0.1:${server.port}${ticket.socketPath}`);
					socket = attached;
					await new Promise<void>((resolve, reject) => {
						const deadline = setTimeout(() => reject(new Error("No ready frame from Webterm")), 10_000);
						attached.addEventListener(
							"close",
							({ code, reason }) => {
								clearTimeout(deadline);
								reject(new Error(`Webterm closed before replay: ${code} ${reason}`));
							},
							{ once: true },
						);
						attached.addEventListener("message", ({ data }) => {
							if (typeof data === "string" && data.startsWith('["ready",')) {
								clearTimeout(deadline);
								resolve();
							}
						});
					});

					const outsider = await server.client(await person(server, { name: "Outsider" }, context), context);
					await assert.rejects(
						outsider.root(async (guestCall) => {
							const uninvited = await guestCall.get(WebtermService, { session });
							const unread = await uninvited.terminals.watch(guestCall);
							await unread.stop();
						}, context),
						/no access to this session/,
					);
					await assert.rejects(
						service.listTerminals({ session: uuidv7() as SessionId }, call),
						/scoped to its session/,
					);

					const paneClosed = await runTools("return await tools.rcarmo__webterm__pane__close({});");
					assert.match(paneClosed, /"closed":true/);
					assert.equal(
						(await service.listTerminals({ session }, call)).terminals.some((row) => row.id === opened.id),
						true,
					);
					assert.equal(attached.readyState, WebSocket.OPEN);
					const closed = await runTools(`return await tools.rcarmo__webterm__terminal__close({
						terminal: ${JSON.stringify(opened.id)}
					});`);
					assert.match(closed, /"closed":true/);
					await until(service.terminals, (rows) => rows.length === 0, within("agent close", call));
				} finally {
					socket?.close();
					await followed.stop();
				}
			}, context);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
	}
});
