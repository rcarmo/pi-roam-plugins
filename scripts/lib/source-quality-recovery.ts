import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const biome = fileURLToPath(new URL("../../node_modules/.bin/biome", import.meta.url));
const run = promisify(execFile);
const maxBatchBytes = 16 * 1024 * 1024;
const maxBatchFiles = 32;
const rootMessage = "Module source file";
const literalMessage = "Module source literal";
const moduleSources = `language js
or {
  or { JsModule(), JsScript() } as $module where {
    register_diagnostic(span=$module, message="${rootMessage}", severity="info")
  },
  or { JsModuleSource(), TsImportType(), TsExternalModuleReference() } as $source where {
    register_diagnostic(span=$source, message="${literalMessage}", severity="info")
  }
}`;
const trivia = String.raw`(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029]|$))*`;
// Biome matches the AST node; this only extracts its first string token (including escapes).
const firstLiteral = new RegExp(
	String.raw`^${trivia}(?:(?:typeof${trivia})?(?:import|require)${trivia}\(${trivia})?("(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*')`,
);
const scanner = new Bun.Transpiler({ loader: "ts" });
const decoder = new TextDecoder("utf8", { fatal: true });
type Source = { file: string; text: string; bytes: Buffer };
type Snapshot = Source & { root: boolean; specifiers: Set<string> };

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

// Lezer 1.5.8 can recover past valid generic JSX and lose a following type import. Verify only
// these suspect modules with the locked Biome AST, over snapshots of the bytes already read.
export async function recoverModuleSources(
	files: ReadonlySet<string>,
	sources: ReadonlyMap<string, string>,
	signal?: AbortSignal,
): Promise<Map<string, Set<string>>> {
	const recovered = new Map<string, Set<string>>();
	let batch: Source[] = [];
	let size = 0;
	async function flush() {
		for (const [file, specifiers] of await recoverBatch(batch, signal)) recovered.set(file, specifiers);
		batch = [];
		size = 0;
	}
	for (const file of files) {
		signal?.throwIfAborted();
		const source = sources.get(file);
		if (source === undefined) throw new Error(`Missing type-import source: ${file}`);
		// Biome replaces an initial BOM in its diagnostic source. Omit it from the exact staged snapshot.
		const text = source.replace(/^\uFEFF/, "");
		const bytes = Buffer.from(text);
		if (bytes.length > maxBatchBytes)
			throw new Error(`${file}: type-import recovery source exceeds ${maxBatchBytes} bytes`);
		if (batch.length === maxBatchFiles || size + bytes.length > maxBatchBytes) await flush();
		batch.push({ file, text, bytes });
		size += bytes.length;
	}
	if (batch.length) await flush();
	return recovered;
}

async function recoverBatch(batch: readonly Source[], signal?: AbortSignal) {
	signal?.throwIfAborted();
	const dir = mkdtempSync(join(tmpdir(), "source-quality-imports-"));
	try {
		const snapshots = new Map<string, Snapshot>();
		for (const source of batch) {
			const id = `${snapshots.size}.${source.file.endsWith(".tsx") ? "tsx" : "ts"}`;
			snapshots.set(id, { ...source, root: false, specifiers: new Set() });
			writeFileSync(join(dir, id), source.bytes, { mode: 0o600 });
		}
		writeFileSync(join(dir, "module-sources.grit"), moduleSources);
		writeFileSync(
			join(dir, "biome.json"),
			'{"root":true,"linter":{"rules":{"recommended":false}},"plugins":["./module-sources.grit"]}\n',
		);
		const { stdout } = await run(
			biome,
			[
				"lint",
				"--reporter=json",
				"--max-diagnostics=none",
				"--vcs-enabled=false",
				`--config-path=${join(dir, "biome.json")}`,
				`--files-max-size=${Math.max(...batch.map(({ bytes }) => bytes.length)) + 1}`,
				...snapshots.keys(),
			],
			{
				cwd: dir,
				encoding: "utf8",
				signal,
				timeout: 30_000,
				killSignal: "SIGKILL",
				maxBuffer: 128 * 1024 * 1024,
			},
		).catch((error: unknown) => {
			signal?.throwIfAborted();
			throw new Error(`Biome could not verify type imports in ${batch.map(({ file }) => file).join(", ")}`, {
				cause: error instanceof Error ? error.message : undefined,
			});
		});
		const report = record(JSON.parse(stdout) as unknown);
		const summary = record(report?.summary);
		const diagnostics: unknown = report?.diagnostics;
		if (
			!Array.isArray(diagnostics) ||
			!summary ||
			summary.unchanged !== snapshots.size ||
			summary.changed !== 0 ||
			summary.skipped !== 0 ||
			summary.errors !== 0 ||
			summary.warnings !== 0 ||
			summary.diagnosticsNotPrinted !== 0 ||
			summary.infos !== diagnostics.length
		)
			throw new Error("Incomplete Biome type-import report");

		for (const item of diagnostics as unknown[]) {
			const diagnostic = record(item);
			const location = record(diagnostic?.location);
			const id = record(location?.path)?.file;
			const snapshot = typeof id === "string" ? snapshots.get(id) : undefined;
			const span = location?.span;
			if (
				diagnostic?.category !== "plugin" ||
				diagnostic.severity !== "information" ||
				!snapshot ||
				(diagnostic.description !== rootMessage && diagnostic.description !== literalMessage) ||
				location?.sourceCode !== snapshot.text ||
				!Array.isArray(span) ||
				span.length !== 2
			)
				throw new Error("Unexpected Biome type-import match");
			const [start, end] = span as unknown[];
			if (
				typeof start !== "number" ||
				typeof end !== "number" ||
				!Number.isSafeInteger(start) ||
				!Number.isSafeInteger(end) ||
				start < 0 ||
				start > end ||
				end > snapshot.bytes.length
			)
				throw new Error(`${snapshot.file}: invalid Biome type-import span`);
			if (diagnostic.description === rootMessage) {
				if (snapshot.root) throw new Error(`${snapshot.file}: duplicate Biome source match`);
				snapshot.root = true;
				continue;
			}
			const literal = firstLiteral.exec(decoder.decode(snapshot.bytes.subarray(start, end)))?.[1];
			const imports = literal ? scanner.scanImports(`import ${literal};`) : [];
			const edge = imports[0];
			if (imports.length !== 1 || !edge || edge.kind !== "import-statement") {
				throw new Error(`${snapshot.file}: invalid Biome type-import literal`);
			}
			snapshot.specifiers.add(edge.path);
		}
		return new Map(
			Array.from(snapshots.values(), ({ file, root, specifiers }) => {
				if (!root) throw new Error(`${file}: missing Biome source match`);
				return [file, specifiers] as const;
			}),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
