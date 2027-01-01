// Worker facet for `rcarmo.editor`: exposes `rcarmo__editor__open` (`Shows.showPart`) and
// `rcarmo__editor__close` (`EditorPaneClose`) so agents can open any file on the session's
// machine (including extensionless files) at a target line or close open Editor panes.

import {
	contribute,
	defineFacet,
	int,
	invalid,
	isFullPath,
	lit,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { DocumentId, DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { chord, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, SessionHarness, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { admitThingTarget, editorTarget, showThingTarget } from "../../shared/thing-editor/target.worker.ts";
import { resolveWorkspaceMachine, workspaceMachinePath } from "../../shared/workspace-finder/machine-target.ts";
import { encodeShowPartSpot } from "./contract.ts";
import { EditorPaneCloseRequests, serveEditorPaneClose } from "./pane-close.worker.ts";
import { editorPlugin } from "./plugin.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	serveEditorPaneClose(host);
	contribute(host, editorPlugin.id("tools"), (self) => {
		const harness = self.registry(SessionHarness);
		const runtime = self.registry(WorkerRuntime);

		const openTool = defineTool({
			name: "rcarmo__editor__open",
			description:
				"Open a workspace file (relative to the conversation's working directory or an absolute path) in the CodeMirror 6 Editor side-pane for everyone viewing this session, optionally scrolled to a 1-based `line`, or open a readable Markdown document Thing by `document` (without `path`, `line` or `machine`). For files, `machine` accepts an ID or name. Use an absolute or ~/ path for another machine.",
			parameters: obj({
				path: opt(str({ min: 1, max: 2048 })),
				document: opt(DocumentId),
				line: opt(int({ min: 1 })),
				machine: opt(MachineId),
			}),
			structuredOutputSchema: obj({
				opened: lit(true),
				machine: opt(MachineId),
				path: opt(str()),
				document: opt(DocumentId),
			}),
			replay: "safe",
			execute: async ({ path: file, document, line, machine: explicitMachine }, api, context) => {
				const target = editorTarget({ path: file, thing: document, line, machine: explicitMachine });
				if (target.kind === "thing") {
					await chord(async (ctx) => {
						await admitThingTarget(DocumentKind, target.thing, "read", ctx);
						await showThingTarget<typeof DocumentKind>(editorPlugin.id("pane"), target, ctx);
					}, context);
					return answered({ opened: true as const, document: target.thing });
				}
				if (target.kind !== "file") throw invalid("args", "Specify path or document.");
				const { path } = target;
				const open = harness.value;
				const convLoc = open ? await open.location(conversationKey(api.conversationId), context) : undefined;
				const resolvedMachine = await chord(
					(ctx) => resolveWorkspaceMachine(runtime.value.session, explicitMachine ?? convLoc?.machine, ctx),
					context,
				);
				const full = workspaceMachinePath(path, resolvedMachine, convLoc);

				const encoded = encodeShowPartSpot({
					machine: resolvedMachine,
					path: full,
					...(line !== undefined ? { line } : {}),
				});

				await chord(
					async (ctx) =>
						(await ctx.get(Shows, {})).showPart({ part: editorPlugin.id("pane"), value: encoded }, ctx),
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
			name: "rcarmo__editor__close",
			description:
				"Request closing clean Editor side-panes in this session, optionally targeting an exact `path` or a readable Markdown document Thing by `document`.",
			parameters: obj({
				path: opt(str({ min: 1, max: 2048 })),
				document: opt(DocumentId),
			}),
			structuredOutputSchema: obj({
				closed: lit(true),
			}),
			replay: "unsafe",
			execute: async ({ path, document }, api, context) => {
				const selected = editorTarget({ path, thing: document }, true);
				if (selected.kind === "thing") {
					await chord(async (ctx) => {
						await admitThingTarget(DocumentKind, selected.thing, "read", ctx);
						await (await ctx.get(EditorPaneCloseRequests, {})).close({ document: selected.thing }, ctx);
					}, context);
					return answered({ closed: true as const });
				}
				let target = path;
				if (path !== undefined && !isFullPath(path)) {
					const full = await api.env?.absolutePath(path, context);
					if (!full?.ok) throw invalid("args", "Relative path requires an active working folder.");
					target = full.value;
				}
				await chord(
					async (ctx) =>
						(await ctx.get(EditorPaneCloseRequests, {})).close(
							{ ...(target === undefined ? {} : { target }) },
							ctx,
						),
					context,
				);
				return answered({ closed: true as const });
			},
		});

		const extension = defineExtension({
			name: editorPlugin.id("extension"),
			namespace: {
				name: "rcarmo__editor",
				description:
					"CodeMirror 6 + Shiki file editor: open workspace files at optional line numbers and close Editor panes.",
			},
			tools: [openTool, closeTool],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
