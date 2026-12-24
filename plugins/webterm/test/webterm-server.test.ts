import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, TEST_PLACES, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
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
} from "../contract.ts";
import { webtermRoute } from "../contract.web.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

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

it("opens, sends input, reads output, exports HTML, lists, and closes terminals via rcarmo__webterm Code Mode tools", async () => {
	const stageRoot = await mkdtemp(join(tmpdir(), "rcarmo-webterm-stage-"));
	const stagedPlugin = join(stageRoot, "webterm");
	await cp(ROOT, stagedPlugin, { recursive: true });

	const server = await testServer({ plugins: [stagedPlugin, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const harness = await testHarness(server, { plugins: [stagedPlugin, TEST_PLACES] }, context);
		try {
			let toolOutput = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								const opened = await tools.rcarmo__webterm__terminal__open({
									name: "build",
									command: "printf 'WEBTERM_OK\\\\n'"
								});
								await tools.rcarmo__webterm__terminal__send({
									terminal: opened.id,
									keys: ["echo SECOND_LINE", "Enter"]
								});
								const listed = await tools.rcarmo__webterm__terminal__list({});
								const cap = await tools.rcarmo__webterm__terminal__capture({
									terminal: opened.id,
									format: "html"
								});
								const closed = await tools.rcarmo__webterm__terminal__close({
									terminal: opened.id
								});
								return { id: opened.id, count: listed.terminals.length, mime: cap.mime, closed: closed.closed };
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					toolOutput = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Webterm verified.");
				},
			]);

			const turn = await harness.ask("Run webterm lifecycle", context);
			assert.equal(turn.status, "done");
			assert.match(toolOutput, /\\"count\\":1/);
			assert.match(toolOutput, /text\/html/);
			assert.match(toolOutput, /\\"closed\\":true/);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(stageRoot, { recursive: true, force: true });
	}
});
