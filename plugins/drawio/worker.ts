import { bool, contribute, defineFacet, invalid, isFullPath, lit, obj, opt, str } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension, type ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, SessionHarness, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { DiagramInspection, DiagramValidation, diagramKind, MAX_DIAGRAM_BYTES, PANE_ID } from "./contract.ts";
import { fileText, parseForPath, readBytes, reason, requireDiagramPath } from "./file-ops.ts";
import { parseDiagram } from "./mxgraph-xml.ts";
import { drawioPlugin } from "./plugin.ts";

const pathArg = str({ min: 1, max: 4096 });
const xmlArg = str({ min: 1, max: MAX_DIAGRAM_BYTES });
const source = obj({ xml: opt(xmlArg), path: opt(pathArg) });

function needEnv(env: ExecutionEnv | undefined): ExecutionEnv {
	if (!env) throw invalid("args", "This conversation has no active execution environment.");
	return env;
}

import { DrawioPaneCloseRequests, serveDrawioPaneClose } from "./pane-close.worker.ts";

export default defineFacet((host) => {
	serveDrawioPaneClose(host);
	contribute(host, drawioPlugin.id("tools"), (self) => {
		const harness = self.registry(SessionHarness);
		const readSource = async (
			{ path, xml }: { path?: string; xml?: string },
			env: ExecutionEnv | undefined,
			ctx: Parameters<ExecutionEnv["absolutePath"]>[1],
		) => {
			if ((path === undefined) === (xml === undefined)) throw invalid("args", "Pass either xml or path.");
			if (xml !== undefined) return parseDiagram(xml).inspection;
			const fs = needEnv(env);
			const full = await fs.absolutePath(path!, ctx);
			if (!full.ok) throw invalid("args", full.error.message);
			requireDiagramPath(full.value);
			const resolved = await fs.canonicalPath(full.value, ctx);
			if (!resolved.ok) throw invalid("args", resolved.error.message);
			if (diagramKind(resolved.value) !== diagramKind(full.value))
				throw invalid("args", "Diagram path changes format through a symbolic link.");
			const bytes = await readBytes(fs, resolved.value, ctx);
			if (!bytes) throw invalid("args", "Diagram was not found.");
			return parseForPath(full.value, fileText(bytes)).inspection;
		};
		const validate = defineTool({
			name: "rcarmo__drawio__diagram__validate",
			description:
				"Validate Draw.io XML (mxfile, mxGraphModel or a Draw.io SVG). Pass exactly one of xml or path on the conversation's machine.",
			parameters: source,
			structuredOutputSchema: DiagramValidation,
			replay: "safe",
			execute: async (args, api, ctx) => {
				try {
					const parsed = await readSource(args, api.env, ctx);
					return answered({ valid: true as const, format: parsed.format, pages: parsed.pages.length });
				} catch (error) {
					return answered({ valid: false as const, error: reason(error).slice(0, 512) });
				}
			},
		});
		const inspect = defineTool({
			name: "rcarmo__drawio__diagram__inspect",
			description:
				"Inspect pages, nodes, edges, references and geometry in Draw.io XML or a diagram file on the conversation's machine. Labels are untrusted strings.",
			parameters: source,
			structuredOutputSchema: DiagramInspection,
			replay: "safe",
			execute: async (args, api, ctx) => {
				try {
					return answered(await readSource(args, api.env, ctx));
				} catch (error) {
					throw invalid("args", reason(error).slice(0, 512));
				}
			},
		});
		const write = defineTool({
			name: "rcarmo__drawio__diagram__write",
			description:
				"Validate and write mxGraph XML to a .drawio or .dio file on the conversation's machine. Existing files are refused unless overwrite is true. This is not a compare-and-swap.",
			parameters: obj({ path: pathArg, xml: xmlArg, overwrite: opt(bool()) }),
			structuredOutputSchema: obj({ path: str() }),
			execute: async ({ path, xml, overwrite }, api, ctx) => {
				const fs = needEnv(api.env);
				const full = await fs.absolutePath(path, ctx);
				if (!full.ok) throw invalid("args", full.error.message);
				if (diagramKind(full.value) !== "xml") throw invalid("args", "Write requires a .drawio or .dio target.");
				parseForPath(full.value, xml);
				const current = await fs.fileInfo(full.value, ctx);
				if (current.ok) {
					if (!overwrite || current.value.kind !== "file")
						throw invalid("args", "The target already exists or is not a regular file.");
				} else if (current.error.code !== "not_found") throw invalid("args", current.error.message);
				const written = await fs.writeFile(full.value, xml, ctx);
				if (!written.ok) throw invalid("args", written.error.message);
				return answered({ path: full.value });
			},
		});
		const open = defineTool({
			name: "rcarmo__drawio__diagram__open",
			description:
				"Open an existing diagram on the conversation's machine in the Draw.io pane. The pane checks each reader's access.",
			parameters: obj({ path: pathArg }),
			structuredOutputSchema: obj({ opened: lit(true), path: str() }),
			execute: async ({ path }, api, ctx) => {
				const env = needEnv(api.env);
				const location = await harness.value?.location(conversationKey(api.conversationId), ctx);
				if (!location?.machine) throw invalid("args", "This conversation has no active machine.");
				const full = await env.absolutePath(path, ctx);
				if (!full.ok || !isFullPath(full.value)) throw invalid("args", "Could not resolve the diagram path.");
				requireDiagramPath(full.value);
				const info = await env.fileInfo(full.value, ctx);
				if (!info.ok || info.value.kind !== "file") throw invalid("args", "Expected an existing diagram file.");
				await chord(
					async (call) =>
						(await call.get(Shows, {})).showPart(
							{ part: PANE_ID, value: `${location.machine}:${full.value}` },
							call,
						),
					ctx,
				);
				return answered({ opened: true as const, path: full.value });
			},
		});
		const close = defineTool({
			name: "rcarmo__drawio__diagram__close",
			description: "Request closing clean Draw.io side-panes in this session, optionally targeting an exact `path`.",
			parameters: obj({ path: opt(str({ min: 1, max: 2048 })) }),
			structuredOutputSchema: obj({ closed: lit(true) }),
			replay: "unsafe",
			execute: async ({ path }, api, ctx) => {
				let target = path;
				if (path !== undefined && !isFullPath(path)) {
					const full = await api.env?.absolutePath(path, ctx);
					if (!full?.ok) throw invalid("args", "Relative path requires an active working folder.");
					target = full.value;
				}
				await chord(
					async (call) =>
						(await call.get(DrawioPaneCloseRequests, {})).close(
							{ ...(target === undefined ? {} : { target }) },
							call,
						),
					ctx,
				);
				return answered({ closed: true as const });
			},
		});
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: drawioPlugin.id("extension"),
				namespace: {
					name: "rcarmo__drawio",
					description: "Validate, inspect, write, open and close local Draw.io diagrams.",
				},
				tools: [validate, inspect, write, open, close],
			}),
		]);
	});
});
