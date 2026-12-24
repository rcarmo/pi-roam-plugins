// Shared wire schemas, preferences, file-type classifications, Three.js vendor manifest,
// and `ViewerService` server contract for `rcarmo.viewer`.

import {
	arr,
	bool,
	checkValue,
	int,
	lit,
	method,
	num,
	obj,
	oneOf,
	opt,
	pathSegments,
	Server,
	Session,
	SessionId,
	type Static,
	segmentsPath,
	str,
	WorkspaceId,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { FileType } from "@earendil-works/pi-roam/v1/files";
import { FindFilesInputSchema, FindFilesResultSchema } from "../../shared/workspace-finder/schema.ts";
import { viewerPlugin } from "./plugin.ts";

export {
	isBrepCadExtension,
	type ParsedCadMesh,
	parseCadMeshByExtension,
	parseObjBuffer,
	parsePlyBuffer,
	parseStlBuffer,
} from "./cad-parsers.ts";
export { messages } from "./messages.ts";
export { type ExtractedStepMesh, extractStepGlbMesh, parseGltfContainerMesh } from "./step-glb.ts";
export {
	DEFAULT_STEP_ANGLE_DEGREES,
	DEFAULT_STEP_RELATIVE_TOLERANCE,
	instantiateStepwright,
	type StepwrightRuntime,
} from "./stepwright-wasm.ts";

/** Capability-scoped HTTP frame prefix (`GET /x/rcarmo.viewer/frame/:token/*`). */
export const VIEWER_FRAME_PATH = "/x/rcarmo.viewer/frame";
export const VIEWER_STEPWRIGHT_WASM_PATH = "/x/rcarmo.viewer/wasm/stepwright.wasm";

/** Maximum file size tessellated for STEP/IGES/STL/glTF CAD models (64 MiB). */
export const VIEWER_MAX_CAD_BYTES = 64 * 1024 * 1024;

/** Maximum inline UTF-8/binary asset served per capability subresource (32 MiB). */
export const VIEWER_MAX_ASSET_BYTES = 32 * 1024 * 1024;

export const VIEWER_SVG_EXTENSIONS: readonly string[] = ["svg"];

export const VIEWER_CAD_EXTENSIONS: readonly string[] = [
	"stl",
	"step",
	"stp",
	"p21",
	"iges",
	"igs",
	"glb",
	"gltf",
	"obj",
	"ply",
];

export const VIEWER_SCENE_EXTENSIONS: readonly string[] = ["html", "htm", "xhtml"];

/**
 * Additional MIME registrations contributed to `pi.files` `FileTypes`.
 * Omits extensions already owned by `pi.files` (`svg`, `html`, `htm`, etc.) so `collectedByKey`
 * never reports duplicate extension keys.
 */
export const VIEWER_FILE_TYPES: readonly FileType[] = [
	{ extension: "stl", type: "model/stl" },
	{ extension: "step", type: "model/step" },
	{ extension: "stp", type: "model/step" },
	{ extension: "p21", type: "model/step" },
	{ extension: "iges", type: "model/iges" },
	{ extension: "igs", type: "model/iges" },
	{ extension: "glb", type: "model/gltf-binary" },
	{ extension: "gltf", type: "model/gltf+json" },
	{ extension: "obj", type: "model/obj" },
	{ extension: "ply", type: "model/ply" },
	{ extension: "xhtml", type: "application/xhtml+xml" },
];

export const VENDOR_THREE_MANIFEST = {
	three: {
		version: "0.188.0",
		module: "./_vendor/three/three.module.js",
		addons: "./_vendor/three/addons.js",
		exports: [
			"OrbitControls",
			"STLLoader",
			"STLExporter",
			"OBJLoader",
			"GLTFLoader",
			"PLYLoader",
			"RoomEnvironment",
		] as const,
		importMapHtml:
			'<script type="importmap">{"imports":{"three":"./_vendor/three/three.module.js","three/addons":"./_vendor/three/addons.js"}}</script>',
	},
} as const;

export const ViewerWatchIntervalSchema = oneOf(1000, 2000, 5000);
export type ViewerWatchInterval = Static<typeof ViewerWatchIntervalSchema>;

export const ViewerBackdropSchema = oneOf("theme", "light", "dark", "grid");
export type ViewerBackdrop = Static<typeof ViewerBackdropSchema>;

export const ViewerPanePreference = viewerPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

export const ViewerWatchPreference = viewerPlugin.preference<boolean>("watch", {
	version: 1,
	schema: bool(),
	default: true,
});

export const ViewerWatchIntervalPreference = viewerPlugin.preference<ViewerWatchInterval>("watch-interval", {
	version: 1,
	schema: ViewerWatchIntervalSchema,
	default: 1000,
});

export const ViewerBackdropPreference = viewerPlugin.preference<ViewerBackdrop>("backdrop", {
	version: 1,
	schema: ViewerBackdropSchema,
	default: "theme",
});

export const ViewerContentKindSchema = oneOf(
	"svg",
	"cad",
	"html",
	"image",
	"video",
	"audio",
	"pdf",
	"markdown",
	"text",
	"directory",
	"binary",
);
export type ViewerContentKind = Static<typeof ViewerContentKindSchema>;

export type TreeItemVisualKind =
	| "folder"
	| "cad"
	| "markdown"
	| "code"
	| "config"
	| "web"
	| "image"
	| "pdf"
	| "media"
	| "file";

const EXT_VISUAL_MAP = new Map<string, Exclude<TreeItemVisualKind, "folder">>([
	...VIEWER_CAD_EXTENSIONS.map((e) => [e, "cad"] as const),
	...["md", "markdown", "mdown", "mkd", "mdx"].map((e) => [e, "markdown"] as const),
	...[
		"ts",
		"tsx",
		"mts",
		"cts",
		"js",
		"jsx",
		"mjs",
		"cjs",
		"go",
		"rs",
		"py",
		"c",
		"h",
		"cc",
		"cpp",
		"hpp",
		"java",
		"kt",
		"swift",
		"rb",
		"php",
		"lua",
		"zig",
		"sh",
		"bash",
		"zsh",
		"sql",
		"graphql",
		"proto",
		"mk",
	].map((e) => [e, "code"] as const),
	...["json", "jsonc", "yaml", "yml", "toml", "ini", "conf", "cfg", "env", "lock", "xml"].map(
		(e) => [e, "config"] as const,
	),
	...["html", "htm", "xhtml", "css", "scss", "less"].map((e) => [e, "web"] as const),
	...["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "ico"].map((e) => [e, "image"] as const),
	["pdf", "pdf"],
	...["mp4", "m4v", "webm", "ogv", "mov", "mp3", "wav", "ogg", "flac", "m4a", "aac"].map((e) => [e, "media"] as const),
]);

const FILENAME_VISUAL_MAP = new Map<string, Exclude<TreeItemVisualKind, "folder">>([
	["makefile", "code"],
	["gnumakefile", "code"],
	["dockerfile", "code"],
	["containerfile", "code"],
	["justfile", "code"],
	[".gitignore", "config"],
	[".gitattributes", "config"],
	[".editorconfig", "config"],
	[".env", "config"],
]);

export function extensionOfPath(filePath: string): string {
	const clean = filePath.replace(/\/+$/, "");
	const base = clean.slice(clean.lastIndexOf("/") + 1).toLowerCase();
	const dot = base.lastIndexOf(".");
	return dot > 0 ? base.slice(dot + 1) : "";
}

export function classifyTreeItemKind(itemPath: string, isDirectory: boolean): TreeItemVisualKind {
	if (isDirectory) return "folder";
	const clean = itemPath.replace(/\/+$/, "");
	const base = clean.slice(clean.lastIndexOf("/") + 1).toLowerCase();
	const byName = FILENAME_VISUAL_MAP.get(base);
	if (byName) return byName;
	const ext = extensionOfPath(clean);
	return (ext ? EXT_VISUAL_MAP.get(ext) : undefined) ?? "file";
}

export function classifyViewerPath(filePath: string): { readonly kind: ViewerContentKind; readonly mime: string } {
	const ext = extensionOfPath(filePath);
	switch (ext) {
		case "svg":
			return { kind: "svg", mime: "image/svg+xml" };
		case "stl":
			return { kind: "cad", mime: "model/stl" };
		case "step":
		case "stp":
		case "p21":
			return { kind: "cad", mime: "model/step" };
		case "iges":
		case "igs":
			return { kind: "cad", mime: "model/iges" };
		case "glb":
			return { kind: "cad", mime: "model/gltf-binary" };
		case "gltf":
			return { kind: "cad", mime: "model/gltf+json" };
		case "obj":
			return { kind: "cad", mime: "model/obj" };
		case "ply":
			return { kind: "cad", mime: "model/ply" };
		case "html":
		case "htm":
			return { kind: "html", mime: "text/html; charset=utf-8" };
		case "xhtml":
			return { kind: "html", mime: "application/xhtml+xml; charset=utf-8" };
		case "png":
			return { kind: "image", mime: "image/png" };
		case "jpg":
		case "jpeg":
			return { kind: "image", mime: "image/jpeg" };
		case "gif":
			return { kind: "image", mime: "image/gif" };
		case "webp":
			return { kind: "image", mime: "image/webp" };
		case "avif":
			return { kind: "image", mime: "image/avif" };
		case "bmp":
			return { kind: "image", mime: "image/bmp" };
		case "ico":
			return { kind: "image", mime: "image/x-icon" };
		case "pdf":
			return { kind: "pdf", mime: "application/pdf" };
		case "mp4":
		case "m4v":
			return { kind: "video", mime: "video/mp4" };
		case "webm":
			return { kind: "video", mime: "video/webm" };
		case "ogv":
			return { kind: "video", mime: "video/ogg" };
		case "mov":
			return { kind: "video", mime: "video/quicktime" };
		case "mp3":
			return { kind: "audio", mime: "audio/mpeg" };
		case "wav":
			return { kind: "audio", mime: "audio/wav" };
		case "ogg":
		case "oga":
		case "opus":
			return { kind: "audio", mime: "audio/ogg" };
		case "flac":
			return { kind: "audio", mime: "audio/flac" };
		case "m4a":
		case "aac":
			return { kind: "audio", mime: "audio/mp4" };
		case "md":
		case "markdown":
		case "mdown":
		case "mkd":
		case "mdx":
			return { kind: "markdown", mime: "text/markdown; charset=utf-8" };
		case "css":
			return { kind: "text", mime: "text/css; charset=utf-8" };
		case "js":
		case "mjs":
		case "cjs":
			return { kind: "text", mime: "text/javascript; charset=utf-8" };
		case "json":
		case "map":
			return { kind: "text", mime: "application/json; charset=utf-8" };
		case "xml":
			return { kind: "text", mime: "application/xml; charset=utf-8" };
		case "wasm":
			return { kind: "binary", mime: "application/wasm" };
		case "woff2":
			return { kind: "binary", mime: "font/woff2" };
		case "woff":
			return { kind: "binary", mime: "font/woff" };
		case "ttf":
			return { kind: "binary", mime: "font/ttf" };
		case "otf":
			return { kind: "binary", mime: "font/otf" };
		default: {
			const vis = classifyTreeItemKind(filePath, false);
			if (vis === "code" || vis === "config" || ext === "txt" || ext === "log" || ext === "csv" || ext === "tsv") {
				return { kind: "text", mime: "text/plain; charset=utf-8" };
			}
			return { kind: "binary", mime: "application/octet-stream" };
		}
	}
}

export function joinViewerPath(baseDir: string, relItemPath: string): string {
	const cleanItem = relItemPath.replace(/^\/+/, "").replace(/\/+$/, "");
	const trimmedBase = baseDir.trim();
	if (!trimmedBase || trimmedBase === ".") return cleanItem || ".";
	const cleanBase = trimmedBase.replace(/\/+$/, "");
	if (!cleanBase) return cleanItem ? `/${cleanItem}` : "/";
	if (!cleanItem) return cleanBase;
	return `${cleanBase}/${cleanItem}`;
}

export function parentViewerPath(baseDir: string): string | null {
	const trimmed = baseDir.trim();
	if (!trimmed || trimmed === "." || trimmed === "/") return null;
	const clean = trimmed.replace(/\/+$/, "");
	if (!clean) return null;
	const isAbs = clean.startsWith("/");
	const parts = clean.split("/").filter(Boolean);
	if (parts.length === 0) return null;
	parts.pop();
	if (isAbs) return parts.length === 0 ? "/" : `/${parts.join("/")}`;
	return parts.length === 0 ? "." : parts.join("/");
}

/**
 * Matches `/_vendor/three/...` at any directory depth inside a capability frame path.
 */
export function matchVendoredThreeAsset(
	relPath: string,
): { readonly kind: "core" } | { readonly kind: "addons" } | { readonly kind: "jsm"; readonly subPath: string } | null {
	const normalized = relPath.replace(/^\/+/, "");
	const marker = "_vendor/three/";
	const idx = normalized.startsWith(marker) ? 0 : normalized.indexOf(`/${marker}`);
	if (idx < 0) return null;
	const tail = normalized.startsWith(marker)
		? normalized.slice(marker.length)
		: normalized.slice(idx + marker.length + 1);
	if (tail === "three.module.js") return { kind: "core" };
	if (tail === "addons.js") return { kind: "addons" };
	if (tail.startsWith("jsm/") && tail.endsWith(".js") && !tail.includes("..")) {
		return { kind: "jsm", subPath: tail.slice(4) };
	}
	return null;
}

export const ViewerCapabilitySnapshotSchema = obj({
	token: str(),
	frameUrl: str(),
	machine: MachineId,
	resolvedPath: str(),
	rootPath: str(),
	entryRelPath: str(),
	status: oneOf("ready", "missing"),
	kind: ViewerContentKindSchema,
	mime: str(),
	size: int({ min: 0 }),
	mtimeMs: num(),
});
export type ViewerCapabilitySnapshot = Static<typeof ViewerCapabilitySnapshotSchema>;

export const ViewerStatSnapshotSchema = obj({
	status: oneOf("ready", "missing"),
	kind: ViewerContentKindSchema,
	mime: str(),
	size: int({ min: 0 }),
	mtimeMs: num(),
	entryRelPath: str(),
});
export type ViewerStatSnapshot = Static<typeof ViewerStatSnapshotSchema>;

export const ViewerDirectoryEntrySchema = obj({
	name: str(),
	relPath: str(),
	kind: oneOf("file", "directory"),
	size: opt(int({ min: 0 })),
});
export type ViewerDirectoryEntry = Static<typeof ViewerDirectoryEntrySchema>;

export const ViewerSlotTargetSchema = obj({
	machine: MachineId,
	path: str({ min: 1, max: 4096 }),
	slot: str({ min: 1, max: 128 }),
	tree: opt(bool()),
	filter: opt(str({ max: 256 })),
	depth: opt(int({ min: 0, max: 6 })),
	watch: opt(bool()),
	revision: int({ min: 1 }),
});
export type ViewerSlotTarget = Static<typeof ViewerSlotTargetSchema>;

export function encodeShowSlot(slot: string): string {
	return `slot:${slot.trim() || "preview"}`;
}

export function extractMachineFromAddress(address: string, targetPath?: string): MachineId | undefined {
	const decodedParts = address.split(/[/?#&~]+/).filter((s) => s.length > 0);
	for (let i = 0; i < decodedParts.length - 1; i += 1) {
		const token = decodedParts[i];
		if (token !== "pi.files.file" && token !== "rcarmo.viewer.pane") continue;
		const candidateMachine = decodedParts[i + 1];
		if (!candidateMachine || checkValue(MachineId, candidateMachine) !== undefined) continue;
		if (!targetPath) return candidateMachine as MachineId;
		const targetSegs = pathSegments(targetPath);
		if (targetSegs.length > 0) {
			const slice = decodedParts.slice(i + 2, i + 2 + targetSegs.length).map((s) => {
				try {
					return decodeURIComponent(s);
				} catch {
					return s;
				}
			});
			if (segmentsPath(slice) === targetPath) return candidateMachine as MachineId;
		}
		return candidateMachine as MachineId;
	}
	return undefined;
}

export const ViewerReloadEntrySchema = obj({
	key: str(),
	revision: int({ min: 0 }),
});
export type ViewerReloadEntry = Static<typeof ViewerReloadEntrySchema>;

export const ViewerSlotEntrySchema = obj({
	key: str(),
	target: ViewerSlotTargetSchema,
});
export type ViewerSlotEntry = Static<typeof ViewerSlotEntrySchema>;

// A live request, not saved layout state. Reopening later cannot replay a close.
export const ViewerPaneCloseEvent = obj({ id: int({ min: 1 }), target: opt(str({ min: 1, max: 2048 })) });

export const ViewerPaneClose = viewerPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: ViewerPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export const ViewerService = viewerPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		reloads: whileFollowed(arr(ViewerReloadEntrySchema)),
		slots: whileFollowed(arr(ViewerSlotEntrySchema)),
	},
	methods: {
		findFiles: method(FindFilesInputSchema, FindFilesResultSchema),
		setSlot: method(
			obj({
				workspace: WorkspaceId,
				slot: str({ min: 1, max: 128 }),
				machine: MachineId,
				path: str({ min: 1, max: 4096 }),
				tree: opt(bool()),
				filter: opt(str({ max: 256 })),
				depth: opt(int({ min: 0, max: 6 })),
				watch: opt(bool()),
			}),
			ViewerSlotTargetSchema,
		),
		openCapability: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ min: 1, max: 4096 })),
				path: str({ min: 1, max: 4096 }),
				tree: opt(bool()),
			}),
			ViewerCapabilitySnapshotSchema,
		),
		statTarget: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				path: str({ min: 1, max: 4096 }),
				tree: opt(bool()),
			}),
			ViewerStatSnapshotSchema,
		),
		readBytesBase64: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				path: str({ min: 1, max: 4096 }),
			}),
			obj({
				base64: str(),
				mime: str(),
				size: int({ min: 0 }),
				mtimeMs: num(),
			}),
		),
		listDirectory: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ min: 1, max: 4096 })),
				path: str({ min: 1, max: 4096 }),
				sub: opt(str({ min: 1, max: 2048 })),
			}),
			obj({
				machine: MachineId,
				resolvedPath: str(),
				entries: arr(ViewerDirectoryEntrySchema),
				truncated: bool(),
			}),
		),
		revokeCapability: method(
			obj({
				token: str({ min: 1, max: 128 }),
			}),
			obj({ revoked: lit(true) }),
		),
		bumpReload: method(
			obj({
				workspace: WorkspaceId,
				slot: opt(str({ min: 1, max: 128 })),
			}),
			obj({ revision: int({ min: 1 }) }),
		),
	},
});
