import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { Text } from "@codemirror/state";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ids, TEST_MODEL_PROVIDER, TEST_PLACES, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { extractMachineFromAddress } from "../contract.ts";
import { editorPaneRoute, encodeShowPartSpot } from "../contract.web.ts";
import { computeContentSha256, decodeEditableUtf8, hasOptimisticConflict } from "../file-ops.ts";
import { buildShikiDecorations } from "../shiki-decorations.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

it("validates UTF-8 text, detects SHA-256 optimistic conflicts, maps Shiki tokens to CM6 decorations, and parses FilePane routes", () => {
	const bytes = new TextEncoder().encode("export const x = 42;\n");
	assert.equal(decodeEditableUtf8(bytes), "export const x = 42;\n");

	// Rejects binary NUL bytes
	assert.throws(() => decodeEditableUtf8(new Uint8Array([0x89, 0x50, 0x00, 0x0a])), /Binary file/);

	const shaA = computeContentSha256("version A");
	const shaB = computeContentSha256("version B");
	assert.equal(
		hasOptimisticConflict({ exists: true, content: "version A", sha256: shaA, mtimeMs: 100, size: 9 }, shaA),
		false,
	);
	assert.equal(
		hasOptimisticConflict({ exists: true, content: "version B", sha256: shaB, mtimeMs: 200, size: 9 }, shaA),
		true,
	);
	assert.equal(
		hasOptimisticConflict({ exists: true, content: "version B", sha256: shaB, mtimeMs: 200, size: 9 }, shaA, true),
		false,
	);

	// Maps host Shiki `CodeColors` onto sorted CodeMirror 6 `DecorationSet` classes
	const doc = Text.of(["const answer = 42;", "// done"]);
	const deco = buildShikiDecorations(doc, {
		from: 0,
		lines: [
			[
				{ content: "const", color: "var(--semantic-color-text-code-keyword)" },
				{ content: " ", color: undefined },
				{ content: "answer", color: "var(--semantic-color-text-code-variable)" },
				{ content: " = ", color: "var(--semantic-color-text-code-punctuation)" },
				{ content: "42", color: "var(--semantic-color-text-code-number)" },
			],
			[{ content: "// done", color: "var(--semantic-color-text-code-comment)" }],
		],
	});
	let count = 0;
	deco.between(0, doc.length, () => {
		count += 1;
	});
	assert.equal(count, 5);

	// Extracts machine from `~side/pi.files.file/<machine>/<path…>`
	const mach = ids.thing("dev-box", Machine);
	const found = extractMachineFromAddress(
		`https://roam.local/s/123~side/pi.files.file/${mach}/home/pi/app.ts`,
		"/home/pi/app.ts",
	);
	assert.equal(found, mach);

	// Round-trips `Shows.showPart` spot encoding
	const encoded = encodeShowPartSpot({ machine: mach, path: "/home/pi/Makefile", line: 18 });
	const parsed = editorPaneRoute.parse([encoded]);
	assert.deepEqual(parsed?.value, { machine: mach, path: "/home/pi/Makefile", line: 18 });
});

it("exposes rcarmo__editor__open in Code Mode and opens workspace files cleanly", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "editor-isolated-"));
	await cp(ROOT, join(isolated, "editor"), { recursive: true });
	const pluginDir = join(isolated, "editor");
	const workDir = join(isolated, "workspace");
	await mkdtemp(join(tmpdir(), "editor-ws-")).then(async (d) => {
		await writeFile(join(d, "Makefile"), "all:\n\techo ok\n", "utf8");
		await rm(d, { recursive: true, force: true });
	});
	void workDir;

	const server = await testServer({ plugins: [pluginDir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const harness = await testHarness(server, { plugins: [pluginDir, TEST_PLACES] }, context);
		try {
			const explicitMachine = ids.thing("local", Machine);
			let toolOutput = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								return await tools.rcarmo__editor__open({
									path: "/workspace/Makefile",
									line: 2,
									machine: "${explicitMachine}"
								});
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					toolOutput = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Opened Makefile in Editor.");
				},
			]);

			const turn = await harness.ask("Open Makefile in editor", context);
			assert.equal(turn.status, "done");
			assert.match(toolOutput, /\\"opened\\":true/);
			assert.match(toolOutput, /\/workspace\/Makefile/);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});
