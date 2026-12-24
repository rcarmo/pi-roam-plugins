// Worker facet for `rcarmo.editor`: exposes `rcarmo__editor__open` (`Shows.showPart`) so agents
// can open any file on the session's machine (including extensionless files) at a target line in the Editor pane.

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
	resolvedPath,
	str,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, SessionHarness, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { encodeShowPartSpot } from "./contract.ts";
import { editorPlugin } from "./plugin.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	contribute(host, editorPlugin.id("tools"), (self) => {
		const harness = self.registry(SessionHarness);

		const openTool = defineTool({
			name: "rcarmo__editor__open",
			description:
				"Open a workspace file (relative to the conversation's working directory or an absolute path) in the CodeMirror 6 Editor side-pane for everyone viewing this session, optionally scrolled to a 1-based `line`.",
			parameters: obj({
				path: str({ min: 1, max: 2048 }),
				line: opt(int({ min: 1 })),
				machine: opt(MachineId),
			}),
			structuredOutputSchema: obj({
				opened: lit(true),
				machine: MachineId,
				path: str(),
			}),
			replay: "safe",
			execute: async ({ path, line, machine: explicitMachine }, api, context) => {
				const open = harness.value;
				const convLoc = open ? await open.location(conversationKey(api.conversationId), context) : undefined;
				const resolvedMachine = explicitMachine ?? convLoc?.machine;
				if (!resolvedMachine) {
					throw invalid("args", "rcarmo.editor: session has no active machine; pass `machine` explicitly.");
				}
				const full = isFullPath(path)
					? (resolvedPath(path, "") ?? path)
					: convLoc?.folder
						? (resolvedPath(convLoc.folder, path) ?? path)
						: undefined;
				if (!full) {
					throw invalid("args", "rcarmo.editor: relative `path` requires an active session working folder.");
				}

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

		const extension = defineExtension({
			name: editorPlugin.id("extension"),
			namespace: {
				name: "rcarmo__editor",
				description:
					"CodeMirror 6 + Shiki file editor: open workspace files at optional line numbers in the Editor pane.",
			},
			tools: [openTool],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
