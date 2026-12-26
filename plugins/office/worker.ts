// Worker facet for `rcarmo.office`: exposes `rcarmo__office` Code Mode tools
// (`doc__read`, `doc__write_xlsx`, `doc__write_docx`, and `doc__open`) operating on the
// conversation's active `pi-env` machine (`This device` or remote SSH/Radius machines).

import {
	arr,
	bool,
	type Context,
	contribute,
	defineFacet,
	int,
	invalid,
	isFullPath,
	lit,
	obj,
	opt,
	type PiRoamPrincipal,
	resolvedPath,
	str,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension, type ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, SessionHarness, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	ALL_OFFICE_VIEWER_EXTENSIONS,
	encodeOfficeShowSpot,
	OFFICE_MAX_READ_BYTES,
	OfficeOpenResultSchema,
	OfficeReadResultSchema,
	OfficeSheetInputSchema,
	OfficeWriteDocxResultSchema,
	OfficeWriteXlsxResultSchema,
	officeExtensionOf,
} from "./contract.ts";
import { generateDocxBytes, generateXlsxBytes, readOfficeDocument } from "./office-codec.ts";
import { officePlugin } from "./plugin.ts";

function stripLeadingAt(rawPath: string): string {
	const trimmed = rawPath.trim();
	return trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
}

function requireExecutionEnv(env: ExecutionEnv | undefined): ExecutionEnv {
	if (!env) {
		throw invalid("args", "rcarmo.office: conversation has no active execution environment.");
	}
	return env;
}

async function resolveEnvFilePath(env: ExecutionEnv, rawPath: string, context: Context): Promise<string> {
	const cleaned = stripLeadingAt(rawPath);
	if (!cleaned) {
		throw invalid("args", "rcarmo.office: `path` must not be empty.");
	}
	const absRes = await env.absolutePath(cleaned, context);
	if (!absRes.ok) {
		throw invalid("args", `rcarmo.office: invalid path "${cleaned}": ${absRes.error.message}`);
	}
	return absRes.value;
}

async function checkWriteTarget(env: ExecutionEnv, path: string, overwrite: boolean | undefined, ctx: Context) {
	const info = await env.fileInfo(path, ctx);
	if (!info.ok) {
		if (info.error.code === "not_found") return;
		throw invalid("args", `rcarmo.office: cannot inspect target: ${info.error.message}`);
	}
	if (info.value.kind !== "file") throw invalid("args", "rcarmo.office: target is not a regular file.");
	if (!overwrite) throw invalid("args", "rcarmo.office: target already exists. Pass overwrite: true to replace it.");
}

function parentDirectoryOf(fullPath: string): string | undefined {
	const normalized = fullPath.replace(/\\/g, "/");
	const idx = normalized.lastIndexOf("/");
	if (idx <= 0) return undefined;
	return fullPath.slice(0, idx);
}

const VIEWABLE_SET = new Set<string>(ALL_OFFICE_VIEWER_EXTENSIONS);

import { OfficePaneCloseRequests, serveOfficePaneClose } from "./pane-close.worker.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	serveOfficePaneClose(host);
	contribute(host, officePlugin.id("tools"), (self) => {
		const harness = self.registry(SessionHarness);

		const readTool = defineTool({
			name: "rcarmo__office__doc__read",
			description:
				"Read an Office or delimited tabular file (.docx, .odt, .xlsx, .ods, .xls, .pptx, .odp, .csv, .tsv) on the conversation's active machine and return structured Markdown plus document metadata.",
			parameters: obj({
				path: str({ min: 1, max: 2048 }),
				maxChars: opt(int({ min: 256, max: 500_000 })),
			}),
			structuredOutputSchema: OfficeReadResultSchema,
			replay: "safe",
			execute: async ({ path, maxChars }, api, context) => {
				const env = requireExecutionEnv(api.env);
				const fullPath = await resolveEnvFilePath(env, path, context);
				const infoRes = await env.fileInfo(fullPath, context);
				if (!infoRes.ok) {
					throw invalid("args", `rcarmo.office: cannot read "${fullPath}": ${infoRes.error.message}`);
				}
				if (infoRes.value.kind === "directory") {
					throw invalid("args", `rcarmo.office: "${fullPath}" is a directory.`);
				}
				if (infoRes.value.size > OFFICE_MAX_READ_BYTES) {
					throw invalid(
						"args",
						`rcarmo.office: "${fullPath}" exceeds the 32 MiB Office read limit (${infoRes.value.size} bytes).`,
					);
				}

				const bytesRes = await env.readBinaryFile(fullPath, context);
				if (!bytesRes.ok) {
					throw invalid("args", `rcarmo.office: failed reading "${fullPath}": ${bytesRes.error.message}`);
				}

				try {
					const parsed = readOfficeDocument(
						bytesRes.value,
						fullPath,
						maxChars !== undefined ? { maxChars } : undefined,
					);
					return answered(parsed);
				} catch (err) {
					throw invalid("args", `rcarmo.office: ${err instanceof Error ? err.message : String(err)}`);
				}
			},
		});

		const writeXlsxTool = defineTool({
			name: "rcarmo__office__doc__write_xlsx",
			description:
				"Generate an Excel workbook (.xlsx) on the conversation's active machine from either Markdown pipe tables (`markdown`) or structured `sheets: [{ name, rows }]`. Replacing a regular file requires overwrite: true.",
			parameters: obj({
				path: str({ min: 1, max: 2048 }),
				markdown: opt(str({ max: 2_000_000 })),
				sheets: opt(arr(OfficeSheetInputSchema, { min: 1, max: 64 })),
				overwrite: opt(bool()),
			}),
			structuredOutputSchema: OfficeWriteXlsxResultSchema,
			execute: async ({ path, markdown, sheets, overwrite }, api, context) => {
				const env = requireExecutionEnv(api.env);
				const fullPath = await resolveEnvFilePath(env, path, context);
				if (officeExtensionOf(fullPath) !== "xlsx") {
					throw invalid("args", `rcarmo.office: output path "${fullPath}" must end with .xlsx.`);
				}
				if (markdown === undefined && (!sheets || sheets.length === 0)) {
					throw invalid("args", "rcarmo.office: provide either `markdown` or `sheets` for write_xlsx.");
				}

				let built: { readonly bytes: Uint8Array; readonly sheets: string[] };
				try {
					built = generateXlsxBytes({ markdown, sheets });
				} catch (err) {
					throw invalid("args", `rcarmo.office: ${err instanceof Error ? err.message : String(err)}`);
				}

				const parentDir = parentDirectoryOf(fullPath);
				if (parentDir) {
					await env.createDir(parentDir, { recursive: true }, context);
				}

				await checkWriteTarget(env, fullPath, overwrite, context);
				const writeRes = await env.writeFile(fullPath, built.bytes, context);
				if (!writeRes.ok) {
					throw invalid("args", `rcarmo.office: failed writing "${fullPath}": ${writeRes.error.message}`);
				}

				return answered({
					path: fullPath,
					format: "xlsx" as const,
					bytes: built.bytes.byteLength,
					sheets: built.sheets,
				});
			},
		});

		const writeDocxTool = defineTool({
			name: "rcarmo__office__doc__write_docx",
			description:
				"Generate a Word document (.docx) on the conversation's active machine from Markdown (`markdown`) with headings, inline formatting, hyperlinks, lists, code blocks, and shaded tables. Replacing a regular file requires overwrite: true.",
			parameters: obj({
				path: str({ min: 1, max: 2048 }),
				markdown: str({ max: 2_000_000 }),
				title: opt(str({ max: 512 })),
				overwrite: opt(bool()),
			}),
			structuredOutputSchema: OfficeWriteDocxResultSchema,
			execute: async ({ path, markdown, title, overwrite }, api, context) => {
				const env = requireExecutionEnv(api.env);
				const fullPath = await resolveEnvFilePath(env, path, context);
				if (officeExtensionOf(fullPath) !== "docx") {
					throw invalid("args", `rcarmo.office: output path "${fullPath}" must end with .docx.`);
				}

				let bytes: Uint8Array;
				try {
					bytes = generateDocxBytes({ markdown, title });
				} catch (err) {
					throw invalid("args", `rcarmo.office: ${err instanceof Error ? err.message : String(err)}`);
				}

				const parentDir = parentDirectoryOf(fullPath);
				if (parentDir) {
					await env.createDir(parentDir, { recursive: true }, context);
				}

				await checkWriteTarget(env, fullPath, overwrite, context);
				const writeRes = await env.writeFile(fullPath, bytes, context);
				if (!writeRes.ok) {
					throw invalid("args", `rcarmo.office: failed writing "${fullPath}": ${writeRes.error.message}`);
				}

				return answered({
					path: fullPath,
					format: "docx" as const,
					bytes: bytes.byteLength,
				});
			},
		});

		const openTool = defineTool({
			name: "rcarmo__office__doc__open",
			description:
				"Open an Office or CSV/TSV file (.docx, .xlsx, .ods, .xls, .pptx, .csv, .tsv) in the Office side-pane for everyone viewing this session.",
			parameters: obj({
				path: str({ min: 1, max: 2048 }),
				machine: opt(MachineId),
			}),
			structuredOutputSchema: OfficeOpenResultSchema,
			replay: "safe",
			execute: async ({ path, machine: explicitMachine }, api, context) => {
				const cleaned = stripLeadingAt(path);
				const ext = officeExtensionOf(cleaned);
				if (!ext || !VIEWABLE_SET.has(ext)) {
					throw invalid(
						"args",
						`rcarmo.office: "${cleaned}" is not a viewable Office/tabular file (${ALL_OFFICE_VIEWER_EXTENSIONS.map((e) => `.${e}`).join(", ")}).`,
					);
				}

				const open = harness.value;
				const convLoc = open ? await open.location(conversationKey(api.conversationId), context) : undefined;
				const resolvedMachine = explicitMachine ?? convLoc?.machine;
				if (!resolvedMachine) {
					throw invalid("args", "rcarmo.office: session has no active machine; pass `machine` explicitly.");
				}

				const full = isFullPath(cleaned)
					? (resolvedPath(cleaned, "") ?? cleaned)
					: convLoc?.folder
						? (resolvedPath(convLoc.folder, cleaned) ?? cleaned)
						: api.env && (await api.env.absolutePath(cleaned, context)).ok
							? await resolveEnvFilePath(api.env, cleaned, context)
							: undefined;

				if (!full) {
					throw invalid("args", "rcarmo.office: relative `path` requires an active session working folder.");
				}

				const encoded = encodeOfficeShowSpot({
					machine: resolvedMachine,
					path: full,
				});

				await chord(
					async (ctx) =>
						(await ctx.get(Shows, {})).showPart({ part: officePlugin.id("pane"), value: encoded }, ctx),
					context,
				);

				return answered({
					opened: true as const,
					machine: resolvedMachine,
					path: full,
				});
			},
		});

		const closeTool = defineTool({
			name: "rcarmo__office__doc__close",
			description: "Close open Office side-panes in this session, optionally targeting an exact `path`.",
			parameters: obj({
				path: opt(str({ min: 1, max: 2048 })),
			}),
			structuredOutputSchema: obj({
				closed: lit(true),
			}),
			replay: "unsafe",
			execute: async ({ path }, api, context) => {
				let target = path;
				if (path !== undefined && !isFullPath(path)) {
					const full = await api.env?.absolutePath(path, context);
					if (!full?.ok) throw invalid("args", "Relative path requires an active working folder.");
					target = full.value;
				}
				await chord(
					async (ctx) =>
						(await ctx.get(OfficePaneCloseRequests, {})).close(
							{ ...(target === undefined ? {} : { target }) },
							ctx,
						),
					context,
				);
				return answered({ closed: true as const });
			},
		});

		const extension = defineExtension({
			name: officePlugin.id("extension"),
			namespace: {
				name: "rcarmo__office",
				description:
					"Office document & tabular tools: read DOCX/ODT/XLSX/ODS/XLS/PPTX/ODP/CSV/TSV to Markdown, write XLSX workbooks and DOCX documents, and open or close Office files in the session viewer.",
			},
			tools: [readTool, writeXlsxTool, writeDocxTool, openTool, closeTool],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
