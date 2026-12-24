// Worker facet for `rcarmo.viewer`: exposes `rcarmo__viewer__view__*` Code Mode tools
// (`open`, `files`, `reload`, `vendor`, `close`) so agents can preview SVG diagrams, STEP/IGES/STL
// and glTF 3D models, interactive Three.js HTML scenes, media, PDFs, and filtered directory
// pinboards beside the conversation without stealing focus, or close open Viewer panes.

import {
	arr,
	bool,
	contribute,
	defineFacet,
	type FacetHost,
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
import { chord, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, SessionHarness, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { encodeShowSlot, VENDOR_THREE_MANIFEST, ViewerService } from "./contract.ts";
import { viewerPlugin } from "./plugin.ts";

type ConvIdArg = Parameters<typeof conversationKey>[0];

import { serveViewerPaneClose, ViewerPaneCloseRequests } from "./pane-close.worker.ts";

export default defineFacet((host: FacetHost<PiRoamPrincipal>) => {
	serveViewerPaneClose(host);
	contribute(host, viewerPlugin.id("tools"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);

		const resolveLocation = async (
			explicitMachine: MachineId | undefined,
			rawPath: string,
			convId: ConvIdArg,
			context: import("@earendil-works/pi-roam/v1").Context,
		): Promise<{ readonly machine: MachineId; readonly fullPath: string }> => {
			const open = harness.value;
			const convLoc = open ? await open.location(conversationKey(convId), context) : undefined;
			const machine = explicitMachine ?? convLoc?.machine;
			if (!machine) {
				throw invalid("args", "rcarmo.viewer: session has no active machine; pass `machine` explicitly.");
			}
			const trimmed = rawPath.trim();
			const fullPath = isFullPath(trimmed)
				? (resolvedPath(trimmed, "") ?? trimmed)
				: convLoc?.folder
					? trimmed === "." || trimmed === "./"
						? convLoc.folder
						: (resolvedPath(convLoc.folder, trimmed) ?? trimmed)
					: undefined;
			if (!fullPath) {
				throw invalid("args", "rcarmo.viewer: relative `path` requires an active session working folder.");
			}
			return { machine, fullPath };
		};

		const openTool = defineTool({
			name: "rcarmo__viewer__view__open",
			description:
				'Open or update a workspace file (SVG, STEP/IGES/STL/GLB/OBJ/PLY 3D model, interactive HTML scene with offline `./_vendor/three/*`, image, PDF, video, or Markdown) in the live-reloading Viewer side-pane without stealing focus. Reuses `slot` (`"preview"` by default) in place.',
			parameters: obj({
				path: str({ min: 1, max: 2048 }),
				slot: opt(str({ min: 1, max: 64 })),
				watch: opt(bool()),
				machine: opt(MachineId),
			}),
			structuredOutputSchema: obj({
				opened: lit(true),
				slot: str(),
				machine: MachineId,
				path: str(),
				revision: int({ min: 1 }),
			}),
			replay: "safe",
			execute: async ({ path, slot, watch, machine: explicitMachine }, api, context) => {
				const session = runtime.value.session;
				const { machine, fullPath } = await resolveLocation(explicitMachine, path, api.conversationId, context);
				const slotName = slot?.trim() || "preview";
				const updated = await chord(async (ctx) => {
					const svc = await ctx.get(ViewerService, {});
					const target = await svc.setSlot(
						{
							workspace: session,
							slot: slotName,
							machine,
							path: fullPath,
							tree: false,
							...(watch !== undefined ? { watch } : {}),
						},
						ctx,
					);
					await (await ctx.get(Shows, {})).showPart(
						{ part: viewerPlugin.id("pane"), value: encodeShowSlot(slotName) },
						ctx,
					);
					return target;
				}, context);

				return answered({
					opened: true as const,
					slot: updated.slot,
					machine: updated.machine,
					path: updated.path,
					revision: updated.revision,
				});
			},
		});

		const filesTool = defineTool({
			name: "rcarmo__viewer__view__files",
			description:
				'Open a compact, filterable workspace directory pinboard in the Viewer side-pane (defaulting to the conversation\'s working folder) where clicked files open into `targetSlot` (`"preview"` by default) or `FilePane`.',
			parameters: obj({
				path: opt(str({ min: 1, max: 2048 })),
				filter: opt(str({ max: 256 })),
				depth: opt(int({ min: 0, max: 6 })),
				slot: opt(str({ min: 1, max: 64 })),
				machine: opt(MachineId),
			}),
			structuredOutputSchema: obj({
				opened: lit(true),
				slot: str(),
				machine: MachineId,
				path: str(),
				revision: int({ min: 1 }),
			}),
			replay: "safe",
			execute: async ({ path, filter, depth, slot, machine: explicitMachine }, api, context) => {
				const session = runtime.value.session;
				const { machine, fullPath } = await resolveLocation(
					explicitMachine,
					path ?? ".",
					api.conversationId,
					context,
				);
				const slotName = slot?.trim() || "files";
				const updated = await chord(async (ctx) => {
					const svc = await ctx.get(ViewerService, {});
					const target = await svc.setSlot(
						{
							workspace: session,
							slot: slotName,
							machine,
							path: fullPath,
							tree: true,
							...(filter !== undefined ? { filter } : {}),
							...(depth !== undefined ? { depth } : {}),
						},
						ctx,
					);
					await (await ctx.get(Shows, {})).showPart(
						{ part: viewerPlugin.id("pane"), value: encodeShowSlot(slotName) },
						ctx,
					);
					return target;
				}, context);

				return answered({
					opened: true as const,
					slot: updated.slot,
					machine: updated.machine,
					path: updated.path,
					revision: updated.revision,
				});
			},
		});

		const reloadTool = defineTool({
			name: "rcarmo__viewer__view__reload",
			description:
				"Force an immediate reload of open Viewer side-panes in this session (optionally scoped to `slot`).",
			parameters: obj({
				slot: opt(str({ min: 1, max: 64 })),
			}),
			structuredOutputSchema: obj({
				reloaded: lit(true),
				revision: int({ min: 1 }),
			}),
			replay: "safe",
			execute: async ({ slot }, _api, context) => {
				const session = runtime.value.session;
				const res = await chord(
					async (ctx) =>
						(await ctx.get(ViewerService, {})).bumpReload(
							{
								workspace: session,
								...(slot ? { slot } : {}),
							},
							ctx,
						),
					context,
				);
				return answered({ reloaded: true as const, revision: res.revision });
			},
		});

		const vendorTool = defineTool({
			name: "rcarmo__viewer__view__vendor",
			description:
				"Return the offline vendored browser ES module manifest (`./_vendor/three/three.module.js` and `./_vendor/three/addons.js`) available at any directory depth inside Viewer HTML scenes.",
			parameters: obj({}),
			structuredOutputSchema: obj({
				three: obj({
					version: str(),
					module: str(),
					addons: str(),
					exports: arr(str()),
					importMapHtml: str(),
				}),
			}),
			replay: "safe",
			execute: async () =>
				answered({
					three: {
						version: VENDOR_THREE_MANIFEST.three.version,
						module: VENDOR_THREE_MANIFEST.three.module,
						addons: VENDOR_THREE_MANIFEST.three.addons,
						exports: [...VENDOR_THREE_MANIFEST.three.exports],
						importMapHtml: VENDOR_THREE_MANIFEST.three.importMapHtml,
					},
				}),
		});

		const closeTool = defineTool({
			name: "rcarmo__viewer__view__close",
			description: "Close open Viewer side-panes in this session, optionally targeting an exact preview `slot`.",
			parameters: obj({
				slot: opt(str({ min: 1, max: 64 })),
			}),
			structuredOutputSchema: obj({
				closed: lit(true),
			}),
			replay: "unsafe",
			execute: async ({ slot }, _api, context) => {
				const target = slot === undefined ? undefined : slot.trim() || "preview";
				await chord(
					async (ctx) =>
						(await ctx.get(ViewerPaneCloseRequests, {})).close(
							{ ...(target === undefined ? {} : { target }) },
							ctx,
						),
					context,
				);
				return answered({ closed: true as const });
			},
		});

		const extension = defineExtension({
			name: viewerPlugin.id("extension"),
			namespace: {
				name: "rcarmo__viewer",
				description:
					"Workspace Viewer: preview SVG diagrams, STEP/IGES/STL/glTF 3D CAD models, offline Three.js HTML scenes (`./_vendor/three/*`), and filtered directory pinboards with live file-watch reload, or close open Viewer panes.",
			},
			tools: [openTool, filesTool, reloadTool, vendorTool, closeTool],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
