// Shared wire schemas, personal preferences, runtime asset paths, and `WebtermService`
// server contract for `rcarmo.webterm`.

import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { webtermPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";
export {
	buildWebtermSpawnEnv,
	EXPORT_HTML_CSP,
	encodeWebtermKeys,
	formatTerminalExport,
	quoteWebtermUploadPaths,
	RetainedByteRing,
	sanitizeWebtermUploadName,
	stripVtToPlainText,
	VtMetadataScanner,
	type VtMetadataState,
	WEBTERM_EXPORT_MAX_BYTES,
	WEBTERM_RING_MAX_BYTES,
	WEBTERM_UPLOAD_MAX_BYTES,
	WEBTERM_UPLOAD_MAX_FILES,
} from "./vt-parser.ts";

export const WEBTERM_SCOPE = "rcarmo.webterm";
export const WEBTERM_RUNTIME_PREFIX = "/x/rcarmo.webterm/runtime/";
export const WEBTERM_RUNTIME_JS_PATH = "/x/rcarmo.webterm/runtime/ghostty-web.js";
export const WEBTERM_RUNTIME_WASM_PATH = "/x/rcarmo.webterm/runtime/ghostty-vt.wasm";
export const WEBTERM_SOCKET_PATH = "/x/rcarmo.webterm/pty/:ticket";

export const WebtermFontSizeSchema = oneOf(12, 13, 14, 15, 16, 18);
export type WebtermFontSize = Static<typeof WebtermFontSizeSchema>;

export const WebtermRendererSchema = oneOf("canvas", "webgpu");
export type WebtermRenderer = Static<typeof WebtermRendererSchema>;

export const WebtermExportFormatSchema = oneOf("text", "html", "vt");
export type WebtermExportFormat = Static<typeof WebtermExportFormatSchema>;

export const WebtermPanePreference = webtermPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

export const WebtermFontSizePreference = webtermPlugin.preference<WebtermFontSize>("font-size", {
	version: 1,
	schema: WebtermFontSizeSchema,
	default: 14,
});

export const WebtermRendererPreference = webtermPlugin.preference<WebtermRenderer>("renderer", {
	version: 1,
	schema: WebtermRendererSchema,
	default: "canvas",
});

export const WebtermBidiPreference = webtermPlugin.preference<boolean>("bidi", {
	version: 1,
	schema: bool(),
	default: false,
});

export const WebtermSummarySchema = obj({
	id: str({ min: 1, max: 128 }),
	session: SessionId,
	windowNumber: int({ min: 1 }),
	name: str(),
	machine: MachineId,
	cwd: str(),
	reportedCwd: str(),
	title: str(),
	running: bool(),
	exitCode: union([int(), nul()]),
	cols: int({ min: 2, max: 500 }),
	rows: int({ min: 1, max: 300 }),
	bellCount: int({ min: 0 }),
	programStatus: str(),
	progressPercent: union([int({ min: 0, max: 100 }), nul()]),
	promptCount: int({ min: 0 }),
	promptLines: arr(int({ min: 0 })),
	opener: oneOf("person", "agent"),
	createdAtMs: num(),
});
export type WebtermSummary = Static<typeof WebtermSummarySchema>;

export const WebtermUploadFileSchema = obj({
	name: str({ min: 1, max: 255 }),
	mime: str({ max: 128 }),
	base64: str({ max: 24 * 1024 * 1024 }),
});
export type WebtermUploadFile = Static<typeof WebtermUploadFileSchema>;

export function encodeShowTerminalId(terminalId: string): string {
	return terminalId.trim();
}

// A live request, not saved layout state. Reopening later cannot replay a close.
export const WebtermPaneCloseEvent = obj({});

export const WebtermPaneClose = webtermPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: WebtermPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export const WebtermService = webtermPlugin.remote("service", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		terminals: whileFollowed(arr(WebtermSummarySchema)),
	},
	methods: {
		openTerminal: method(
			obj({
				session: SessionId,
				machine: opt(MachineId),
				cwd: opt(str({ min: 1, max: 4096 })),
				name: opt(str({ max: 80 })),
				command: opt(str({ max: 8192 })),
				cols: opt(int({ min: 20, max: 400 })),
				rows: opt(int({ min: 5, max: 200 })),
				scheme: opt(oneOf("light", "dark")),
			}),
			WebtermSummarySchema,
		),
		listTerminals: method(
			obj({
				session: SessionId,
			}),
			obj({
				terminals: arr(WebtermSummarySchema),
			}),
		),
		mintAttachTicket: method(
			obj({
				session: SessionId,
				terminal: str({ min: 1, max: 128 }),
				takeover: opt(bool()),
			}),
			obj({
				socketPath: str(),
				access: oneOf("use", "read"),
				cols: int({ min: 2, max: 500 }),
				rows: int({ min: 1, max: 300 }),
			}),
		),
		sendInput: method(
			obj({
				session: SessionId,
				terminal: str({ min: 1, max: 128 }),
				text: opt(str({ max: 65536 })),
				keys: opt(arr(str({ max: 256 }), { max: 128 })),
			}),
			obj({
				sent: lit(true),
				running: bool(),
			}),
		),
		readOutput: method(
			obj({
				session: SessionId,
				terminal: str({ min: 1, max: 128 }),
				cursor: opt(int({ min: 0 })),
			}),
			obj({
				terminal: str(),
				windowNumber: int({ min: 1 }),
				output: str(),
				cursor: int({ min: 0 }),
				running: bool(),
				exitCode: union([int(), nul()]),
			}),
		),
		exportCapture: method(
			obj({
				session: SessionId,
				terminal: str({ min: 1, max: 128 }),
				format: WebtermExportFormatSchema,
			}),
			obj({
				filename: str(),
				mime: str(),
				content: str(),
			}),
		),
		uploadFiles: method(
			obj({
				session: SessionId,
				terminal: str({ min: 1, max: 128 }),
				files: arr(WebtermUploadFileSchema, { min: 1, max: 8 }),
			}),
			obj({
				paths: arr(str()),
				quotedText: str(),
			}),
		),
		closeTerminal: method(
			obj({
				session: SessionId,
				terminal: str({ min: 1, max: 128 }),
			}),
			obj({ closed: lit(true) }),
		),
	},
});
