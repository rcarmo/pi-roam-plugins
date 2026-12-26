// Worker facet for `rcarmo.webterm`: exposes `rcarmo__webterm__terminal__*` Code Mode tools
// (`open`, `send`, `read`, `capture`, `list`, `close`) and `rcarmo__webterm__pane__{open,close}`.

import {
	arr,
	bool,
	contribute,
	defineFacet,
	type FacetHost,
	int,
	lit,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, SessionHarness, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { encodeShowTerminalId, WebtermExportFormatSchema, WebtermService, WebtermSummarySchema } from "./contract.ts";
import { serveWebtermPaneClose, WebtermPaneCloseRequests } from "./pane-close.worker.ts";
import { webtermPlugin } from "./plugin.ts";

export default defineFacet((host: FacetHost<PiRoamPrincipal>) => {
	serveWebtermPaneClose(host);
	contribute(host, webtermPlugin.id("tools"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);

		const openTool = defineTool({
			name: "rcarmo__webterm__terminal__open",
			description:
				"Open a persistent Ghostty + Kitty-graphics Webterm shell on the conversation's machine (showing it in the Webterm pane without stealing focus) and optionally send an initial command.",
			parameters: obj({
				name: opt(str({ max: 80 })),
				cwd: opt(str({ min: 1, max: 2048 })),
				command: opt(str({ max: 8192 })),
				machine: opt(MachineId),
			}),
			structuredOutputSchema: WebtermSummarySchema,
			replay: "safe",
			execute: async ({ name, cwd, command, machine: explicitMachine }, api, context) => {
				const session = runtime.value.session;
				const open = harness.value;
				const convLoc = open ? await open.location(conversationKey(api.conversationId), context) : undefined;
				const targetMachine = explicitMachine ?? convLoc?.machine;
				const targetCwd = cwd ?? convLoc?.folder;

				const created = await chord(async (ctx) => {
					const svc = await ctx.get(WebtermService, { session });
					const summary = await svc.openTerminal(
						{
							session,
							...(targetMachine ? { machine: targetMachine } : {}),
							...(targetCwd ? { cwd: targetCwd } : {}),
							...(name ? { name } : {}),
							...(command ? { command } : {}),
						},
						ctx,
					);
					await (await ctx.get(Shows, {})).showPart(
						{ part: webtermPlugin.id("pane"), value: encodeShowTerminalId(summary.id) },
						ctx,
					);
					return summary;
				}, context);

				return answered(created);
			},
		});

		const sendTool = defineTool({
			name: "rcarmo__webterm__terminal__send",
			description:
				"Send tmux-style key names (`Enter`, `C-c`, `C-d`, `Escape`, `Tab`, `Up`, `Down`) or raw text to a Webterm window.",
			parameters: obj({
				terminal: str({ min: 1, max: 128 }),
				keys: opt(arr(str({ max: 256 }), { max: 128 })),
				text: opt(str({ max: 65536 })),
			}),
			structuredOutputSchema: obj({
				sent: lit(true),
				running: bool(),
			}),
			replay: "safe",
			execute: async ({ terminal, keys, text }, _api, context) => {
				const session = runtime.value.session;
				const res = await chord(
					async (ctx) =>
						(await ctx.get(WebtermService, { session })).sendInput(
							{
								session,
								terminal,
								...(keys ? { keys } : {}),
								...(text ? { text } : {}),
							},
							ctx,
						),
					context,
				);
				return answered(res);
			},
		});

		const readTool = defineTool({
			name: "rcarmo__webterm__terminal__read",
			description: "Read incremental plain-text output from a Webterm window since byte offset `cursor`.",
			parameters: obj({
				terminal: str({ min: 1, max: 128 }),
				cursor: opt(int({ min: 0 })),
			}),
			structuredOutputSchema: obj({
				terminal: str(),
				windowNumber: int({ min: 1 }),
				output: str(),
				cursor: int({ min: 0 }),
				running: bool(),
				exitCode: union([int(), nul()]),
			}),
			replay: "safe",
			execute: async ({ terminal, cursor }, _api, context) => {
				const session = runtime.value.session;
				const res = await chord(
					async (ctx) =>
						(await ctx.get(WebtermService, { session })).readOutput(
							{
								session,
								terminal,
								...(cursor !== undefined ? { cursor } : {}),
							},
							ctx,
						),
					context,
				);
				return answered(res);
			},
		});

		const captureTool = defineTool({
			name: "rcarmo__webterm__terminal__capture",
			description: "Export retained Webterm scrollback as `text`, sanitised offline `html`, or raw `vt`.",
			parameters: obj({
				terminal: str({ min: 1, max: 128 }),
				format: opt(WebtermExportFormatSchema),
			}),
			structuredOutputSchema: obj({
				filename: str(),
				mime: str(),
				content: str(),
			}),
			replay: "safe",
			execute: async ({ terminal, format }, _api, context) => {
				const session = runtime.value.session;
				const res = await chord(
					async (ctx) =>
						(await ctx.get(WebtermService, { session })).exportCapture(
							{
								session,
								terminal,
								format: format ?? "text",
							},
							ctx,
						),
					context,
				);
				return answered(res);
			},
		});

		const listTool = defineTool({
			name: "rcarmo__webterm__terminal__list",
			description: "List all Webterm windows in the current session, including status, prompt counts, and bells.",
			parameters: obj({}),
			structuredOutputSchema: obj({
				terminals: arr(WebtermSummarySchema),
			}),
			replay: "safe",
			execute: async (_args, _api, context) => {
				const session = runtime.value.session;
				const res = await chord(
					async (ctx) => (await ctx.get(WebtermService, { session })).listTerminals({ session }, ctx),
					context,
				);
				return answered(res);
			},
		});

		const closeTool = defineTool({
			name: "rcarmo__webterm__terminal__close",
			description: "Close and terminate a Webterm window in the current session.",
			parameters: obj({
				terminal: str({ min: 1, max: 128 }),
			}),
			structuredOutputSchema: obj({
				closed: lit(true),
			}),
			replay: "safe",
			execute: async ({ terminal }, _api, context) => {
				const session = runtime.value.session;
				const res = await chord(
					async (ctx) => (await ctx.get(WebtermService, { session })).closeTerminal({ session, terminal }, ctx),
					context,
				);
				return answered(res);
			},
		});

		const openPaneTool = defineTool({
			name: "rcarmo__webterm__pane__open",
			description:
				"Show the Ghostty pane for viewers of the current session without creating or changing any shell.",
			parameters: obj({}),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async (_args, _api, context) => {
				await chord(
					async (ctx) => (await ctx.get(Shows, {})).showPart({ part: webtermPlugin.id("pane"), value: "" }, ctx),
					context,
				);
				return answered({ opened: true as const });
			},
		});

		const closePaneTool = defineTool({
			name: "rcarmo__webterm__pane__close",
			description: "Close the open Ghostty pane in the current session without terminating background shells.",
			parameters: obj({}),
			structuredOutputSchema: obj({
				closed: lit(true),
			}),
			replay: "unsafe",
			execute: async (_args, _api, context) => {
				await chord(async (ctx) => (await ctx.get(WebtermPaneCloseRequests, {})).close({}, ctx), context);
				return answered({ closed: true as const });
			},
		});

		const extension = defineExtension({
			name: webtermPlugin.id("extension"),
			namespace: {
				name: "rcarmo__webterm",
				description:
					"Ghostty terminals: show or hide the session pane; open, list and stop persistent shells; send keys or text; read output; and export captures.",
			},
			tools: [openTool, sendTool, readTool, captureTool, listTool, closeTool, openPaneTool, closePaneTool],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
