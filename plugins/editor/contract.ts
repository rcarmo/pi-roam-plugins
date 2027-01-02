// Shared wire schemas, personal editor preferences, supported extensions,
// URL spot parser, and `EditorService` server contract for `rcarmo.editor`.

import {
	bool,
	checkValue,
	int,
	lit,
	method,
	num,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	segmentsPath,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { DocumentId } from "@earendil-works/pi-roam/v1/markdown-documents";
import { type DocumentViewPreference, documentViewPreference } from "../../shared/document-editor/preference.ts";
import {
	FindFilesInputSchema,
	FindFilesResultSchema,
	TypeaheadItemSchema,
} from "../../shared/workspace-finder/schema.ts";
import { editorPlugin } from "./plugin.ts";

export {
	type FrontmatterEntry,
	type FrontmatterFieldKind,
	type FrontmatterTokenRole,
	type FrontmatterTokenSpan,
	formatFrontmatterDate,
	inferFrontmatterFieldKind,
	isMarkdownLanguage,
	normalizeEditorLanguage,
	type ParsedFrontmatter,
	parseMarkdownFrontmatter,
	tokenizeFrontmatterSpans,
} from "../../shared/markdown-properties/frontmatter.ts";
export {
	type FuzzyMatchResult,
	type HighlightSegment,
	LruQueryCache,
	matchFuzzyPath,
	narrowCachedCandidates,
	splitHighlightedLabel,
	TYPEAHEAD_CACHE_MAX,
	TYPEAHEAD_CACHE_TTL_MS,
	TYPEAHEAD_DEBOUNCE_MS,
	TYPEAHEAD_LIMIT_DEFAULT,
	type TypeaheadCandidate,
} from "../../shared/workspace-finder/typeahead.ts";
export {
	classifyLivePreviewLinkHref,
	decodeSentinelImagePath,
	EDITOR_IMAGE_SENTINEL_PREFIX,
	encodeSentinelImagePath,
	findHeadingElementByAnchor,
	inferMarkdownImageMime,
	parseMarkdownLinkTarget,
	type ResolvedMarkdownLink,
	resolveRelativeMarkdownImagePath,
	resolveRelativePathAgainstFile,
	slugifyMarkdownHeading,
} from "./markdown-links.ts";
export { messages } from "./messages.ts";

/** Maximum UTF-8 file size editable in-browser (2 MiB). */
export const EDITOR_MAX_BYTES = 2 * 1024 * 1024;
/**
 * The most text one call of a save carries, in characters. Pi Roam closes the connection on a message over 1 MiB, and
 * a character can take six bytes as JSON.
 */
export const EDITOR_SAVE_PART_CHARS = 128 * 1024;
const MAX_STAGED_PARTS = Math.ceil(EDITOR_MAX_BYTES / (EDITOR_SAVE_PART_CHARS - 1)) - 1;
const SaveUploadSchema = obj({
	id: str({ min: 16, max: 64 }),
	parts: int({ min: 1, max: MAX_STAGED_PARTS }),
});
export type EditorSaveUpload = Static<typeof SaveUploadSchema>;
const saveTarget = {
	workspace: WorkspaceId,
	machine: MachineId,
	path: str({ min: 1, max: 4096 }),
	expectedSha256: str({ min: 16, max: 64 }),
};
const SaveTargetSchema = obj(saveTarget);
export type EditorSaveTarget = Static<typeof SaveTargetSchema>;

/** Maximum relative Markdown image size read into a Blob URL (16 MiB). */
export const EDITOR_MAX_IMAGE_BYTES = 16 * 1024 * 1024;

/**
 * File extensions registered in `pi.files` `FileViewers` (`holds: "text"`).
 * Note: `pi.files` precedes `rcarmo.editor` alphabetically, so `.md` and `.html` keep their rendered
 * preview first with `Edit` second in the viewer switcher, while code/config files open directly in `Edit`.
 */
export const EDITOR_FILE_EXTENSIONS: readonly string[] = [
	"ts",
	"tsx",
	"mts",
	"cts",
	"js",
	"jsx",
	"mjs",
	"cjs",
	"json",
	"jsonc",
	"json5",
	"py",
	"pyi",
	"rs",
	"go",
	"mod",
	"sum",
	"c",
	"h",
	"cc",
	"cpp",
	"cxx",
	"hpp",
	"hh",
	"cs",
	"java",
	"kt",
	"kts",
	"swift",
	"rb",
	"php",
	"lua",
	"zig",
	"nim",
	"ex",
	"exs",
	"erl",
	"ml",
	"mli",
	"hs",
	"clj",
	"scala",
	"r",
	"jl",
	"pl",
	"pm",
	"sh",
	"bash",
	"zsh",
	"fish",
	"ps1",
	"sql",
	"graphql",
	"gql",
	"proto",
	"prisma",
	"yaml",
	"yml",
	"toml",
	"ini",
	"cfg",
	"conf",
	"env",
	"properties",
	"dockerfile",
	"mk",
	"cmake",
	"nix",
	"tf",
	"hcl",
	"xml",
	"plist",
	"css",
	"scss",
	"sass",
	"less",
	"html",
	"htm",
	"vue",
	"svelte",
	"astro",
	"md",
	"mdx",
	"markdown",
	"mdown",
	"mkd",
	"txt",
	"log",
	"diff",
	"patch",
];

export const EditorTabSizeSchema = oneOf(2, 4, 8);
export type EditorTabSize = Static<typeof EditorTabSizeSchema>;

export const EditorFontSizeSchema = oneOf(12, 13, 14, 15, 16, 18);
export type EditorFontSize = Static<typeof EditorFontSizeSchema>;

export const EditorProseFontSchema = oneOf("sans", "serif");
export type EditorProseFont = Static<typeof EditorProseFontSchema>;

/** Personal preference toggling whether the standalone Editor pane appears in session `+` menus. */
export const EditorPanePreference = editorPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

export const EditorCopilotPreference = editorPlugin.preference<boolean>("copilot", {
	version: 1,
	schema: bool(),
	default: false,
});

/** Personal preference enabling `@replit/codemirror-vim` modal editing (`:w` to save). */
export const EditorVimPreference = editorPlugin.preference<boolean>("vim-mode", {
	version: 1,
	schema: bool(),
	default: false,
});

/** Personal preference enabling PiClaw-style cursor-aware Markdown Live Preview in Edit mode (on by default). */
export const EditorLivePreviewPreference = editorPlugin.preference<boolean>("live-preview", {
	version: 1,
	schema: bool(),
	default: true,
});

export const EDITOR_FONT_SIZES: readonly EditorFontSize[] = [12, 13, 14, 15, 16, 18];

/** Personal preference setting the consistent font size (px) across View, Edit, and Source (`14px` = `0.875rem` native side-pane & code size). */
export const EditorFontSizePreference = editorPlugin.preference<EditorFontSize>("font-size", {
	version: 4,
	schema: EditorFontSizeSchema,
	default: 14,
	migrate: (old) =>
		typeof old === "number" && EDITOR_FONT_SIZES.includes(old as EditorFontSize) ? (old as EditorFontSize) : 14,
});

/** Personal preference choosing sans-serif (default) or serif for rendered Markdown prose. */
export const EditorProseFontPreference = editorPlugin.preference<EditorProseFont>("prose-font", {
	version: 1,
	schema: EditorProseFontSchema,
	default: "sans",
});

/** Personal preference setting indentation / tab width (`2`, `4`, or `8` spaces). */
export const EditorTabSizePreference = editorPlugin.preference<EditorTabSize>("tab-size", {
	version: 1,
	schema: EditorTabSizeSchema,
	default: 2,
});

/** Personal preference toggling visible space, tab, and trailing-whitespace markers. */
export const EditorWhitespacePreference = editorPlugin.preference<boolean>("whitespace", {
	version: 1,
	schema: bool(),
	default: false,
});

/** Personal preference toggling horizontal soft-wrapping of long lines (on by default). */
export const EditorLineWrapPreference = editorPlugin.preference<boolean>("line-wrap", {
	version: 2,
	schema: bool(),
	default: true,
	migrate: (old) => (typeof old === "boolean" ? old : true),
});

export const EditorFileSnapshotSchema = obj({
	machine: MachineId,
	path: str({ min: 1 }),
	content: str(),
	size: int({ min: 0 }),
	mtimeMs: num(),
	sha256: str({ min: 16, max: 64 }),
	writable: bool(),
});
export type EditorFileSnapshot = Static<typeof EditorFileSnapshotSchema>;

export const SaveFileResultSchema = union([
	obj({
		ok: lit(true),
		path: str(),
		size: int({ min: 0 }),
		mtimeMs: num(),
		sha256: str({ min: 16, max: 64 }),
	}),
	obj({
		ok: lit(false),
		conflict: lit(true),
		error: str(),
		remoteContent: str(),
		remoteMtimeMs: num(),
		remoteSha256: str({ min: 16, max: 64 }),
	}),
]);
export type SaveFileResult = Static<typeof SaveFileResultSchema>;

export { FindFilesResultSchema as EditorFindFilesResultSchema, TypeaheadItemSchema as EditorTypeaheadItemSchema };
export type EditorFindFilesResult = Static<typeof FindFilesResultSchema>;
export type EditorTypeaheadItem = Static<typeof TypeaheadItemSchema>;

/**
 * Server remote contract reading, fuzzy-searching, and saving workspace files across local and remote SSH
 * `pi-env` machines, enforcing `placeReachNow` RBAC (`Use` required to write; `Read` receives `writable: false`)
 * and SHA-256 / `mtimeMs` optimistic concurrency.
 */
export const EditorResolvedTargetSchema = obj({
	machine: MachineId,
	resolvedPath: str(),
	kind: oneOf("file", "directory", "missing"),
});
export type EditorResolvedTarget = Static<typeof EditorResolvedTargetSchema>;

export const EditorMarkdownAssetSchema = obj({
	machine: MachineId,
	path: str(),
	mime: str(),
	size: int({ min: 0 }),
	base64: str(),
});
export type EditorMarkdownAsset = Static<typeof EditorMarkdownAssetSchema>;

export const EditorService = editorPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		findFiles: method(FindFilesInputSchema, FindFilesResultSchema),
		readFile: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
			}),
			EditorFileSnapshotSchema,
		),
		resolveMarkdownTarget: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
			}),
			EditorResolvedTargetSchema,
		),
		readMarkdownAsset: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
			}),
			EditorMarkdownAssetSchema,
		),
		// The first part checks admission and path reach. Finalization rechecks both and writes the file.
		savePart: method(
			obj({
				...saveTarget,
				upload: SaveUploadSchema,
				index: int({ min: 0, max: MAX_STAGED_PARTS - 1 }),
				text: str({ min: 1, max: EDITOR_SAVE_PART_CHARS }),
			}),
			obj({ received: lit(true) }),
		),
		saveFile: method(
			obj({
				...saveTarget,
				/** The whole text, or its bounded tail when earlier parts were staged. */
				content: str({ max: EDITOR_MAX_BYTES }),
				upload: opt(SaveUploadSchema),
				expectedMtimeMs: opt(num()),
				// Legacy callers may send force; a save still checks expectedSha256.
				force: opt(bool()),
			}),
			SaveFileResultSchema,
		),
	},
});

// A live request, not saved layout state. Reopening later cannot replay a close.
export const EditorDocumentViewPreference = editorPlugin.preference<DocumentViewPreference>(
	"document-view",
	documentViewPreference,
);

const closeTarget = { target: opt(str({ min: 1, max: 2048 })), document: opt(DocumentId) };
export const EditorPaneCloseTarget = obj(closeTarget);
export const EditorPaneCloseEvent = obj({ id: int({ min: 1 }), ...closeTarget });

export const EditorPaneClose = editorPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: EditorPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export interface EditorSpot {
	readonly machine: MachineId;
	readonly path: string;
	readonly line?: number | undefined;
}

export function encodeShowPartSpot(spot: EditorSpot): string {
	return `${spot.machine}:${spot.line ?? 0}:${spot.path}`;
}

/**
 * Extracts `{ machine, path }` from a Pi Roam browser URL containing `pi.files.file/<machine>/<path…>`
 * or `rcarmo.editor.pane/<machine>/<path…>` matching `targetPath` (if provided).
 */
export function extractMachineFromAddress(address: string, targetPath?: string): MachineId | undefined {
	// Compatibility helper only. A page URL is not the identity of a mounted viewer.
	const matches = new Set<MachineId>();
	for (const piece of address.split(/[?#&~]/)) {
		const match = /(?:^|\/)(?:pi\.files\.file|rcarmo\.editor\.pane)\/(.+)$/.exec(piece);
		if (!match) continue;
		try {
			const [machine, ...names] = match[1]!.split("/").map(decodeURIComponent);
			if (!machine || checkValue(MachineId, machine) !== undefined) continue;
			if (!targetPath || segmentsPath(names) === targetPath) matches.add(machine as MachineId);
		} catch {
			return undefined;
		}
	}
	return matches.size === 1 ? [...matches][0] : undefined;
}
