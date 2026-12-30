// Shared wire schemas, personal preferences and the `FlintService` server
// contract for `rcarmo.flint`: an Obsidian-style vault note editor. Notes are
// plain Markdown files on a machine; the buffer is the source text itself, so
// opening and saving an untouched note never rewrites it.

import {
	arr,
	bool,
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
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	FindFilesInputSchema,
	FindFilesResultSchema,
	TypeaheadItemSchema,
} from "../../shared/workspace-finder/schema.ts";
import { flintPlugin } from "./plugin.ts";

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
	encodeSentinelImagePath,
	FLINT_IMAGE_SENTINEL_PREFIX,
	findHeadingElementByAnchor,
	inferMarkdownImageMime,
	parseMarkdownLinkTarget,
	type ResolvedMarkdownLink,
	resolveRelativeMarkdownImagePath,
	resolveRelativePathAgainstFile,
	slugifyMarkdownHeading,
} from "./markdown-links.ts";
export { messages } from "./messages.ts";

/** Maximum UTF-8 note size editable in-browser (4 MiB; Obsidian notes are small, vault indexes are not). */
export const FLINT_MAX_BYTES = 4 * 1024 * 1024;

/** Maximum image size read into a Blob URL or written from paste/drop/crop (16 MiB). */
export const FLINT_MAX_IMAGE_BYTES = 16 * 1024 * 1024;

export const FLINT_FILE_EXTENSIONS: readonly string[] = ["md", "markdown", "mdx", "mdown", "mkd"];

export const FlintModeSchema = oneOf("live", "source", "reading");
export type FlintMode = Static<typeof FlintModeSchema>;

export const FlintFontSizeSchema = oneOf(12, 13, 14, 15, 16, 17, 18, 20);
export type FlintFontSize = Static<typeof FlintFontSizeSchema>;
export const FLINT_FONT_SIZES: readonly FlintFontSize[] = [12, 13, 14, 15, 16, 17, 18, 20];

export const FlintProseFontSchema = oneOf("sans", "serif");
export type FlintProseFont = Static<typeof FlintProseFontSchema>;

export const FlintPanePreference = flintPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

const VaultLocation = union([lit(false), obj({ machine: MachineId, folder: str({ min: 1, max: 4096 }) })]);
export const FlintVaultPreference = flintPlugin.preference<Static<typeof VaultLocation>>("vault", {
	version: 1,
	schema: VaultLocation,
	default: false,
});

export const FlintDefaultModePreference = flintPlugin.preference<FlintMode>("default-mode", {
	version: 1,
	schema: FlintModeSchema,
	default: "live",
});

/** Obsidian saves continuously; Flint debounces and still checks the on-disk hash before every write. */
export const FlintAutosavePreference = flintPlugin.preference<boolean>("autosave", {
	version: 1,
	schema: bool(),
	default: true,
});

export const FlintVimPreference = flintPlugin.preference<boolean>("vim-mode", {
	version: 1,
	schema: bool(),
	default: false,
});

export const FlintFontSizePreference = flintPlugin.preference<FlintFontSize>("font-size", {
	version: 1,
	schema: FlintFontSizeSchema,
	default: 14,
});

export const FlintProseFontPreference = flintPlugin.preference<FlintProseFont>("prose-font", {
	version: 1,
	schema: FlintProseFontSchema,
	default: "sans",
});

export const FlintLineWrapPreference = flintPlugin.preference<boolean>("line-wrap", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Obsidian's "Readable line length": cap the text column and centre it. */
export const FlintReadableLinePreference = flintPlugin.preference<boolean>("readable-line", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Insert `[[wikilinks]]` (true, Obsidian default) or Markdown links for new internal links. */
export const FlintWikilinksPreference = flintPlugin.preference<boolean>("wikilinks", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Subfolder (relative to the note) for pasted/dropped images; empty means beside the note. */
export const FlintAttachmentFolderPreference = flintPlugin.preference<string>("attachment-folder", {
	version: 1,
	schema: str({ max: 200 }),
	default: "",
});

/** Vault-relative template folder; empty falls back to `.obsidian/templates.json`, then `Templates`. */
export const FlintTemplateFolderPreference = flintPlugin.preference<string>("template-folder", {
	version: 1,
	schema: str({ max: 200 }),
	default: "",
});

/** Obsidian's "Deleted files" setting: vault `.trash`, or permanent deletion. */
export const FlintTrashPreference = flintPlugin.preference<"trash" | "permanent">("deleted-files", {
	version: 1,
	schema: oneOf("trash", "permanent"),
	default: "trash",
});

/** Rewrite wikilinks/Markdown links across the vault when a note is renamed or moved. */
export const FlintUpdateLinksPreference = flintPlugin.preference<boolean>("update-links", {
	version: 1,
	schema: bool(),
	default: true,
});

/**
 * Custom callout styles as JSON: `{"recipe": {"icon": "tip", "hue": 2}}`.
 * Icons are Flint's built-in names; hue is a palette slot from 0 to 11.
 */
export const FlintCalloutsPreference = flintPlugin.preference<string>("custom-callouts", {
	version: 1,
	schema: str({ max: 4000 }),
	default: "",
});

export const FlintNoteSnapshotSchema = obj({
	machine: MachineId,
	path: str({ min: 1 }),
	content: str(),
	size: int({ min: 0 }),
	mtimeMs: num(),
	sha256: str({ min: 16, max: 64 }),
	writable: bool(),
});
export type FlintNoteSnapshot = Static<typeof FlintNoteSnapshotSchema>;

export const FlintSaveResultSchema = union([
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
export type FlintSaveResult = Static<typeof FlintSaveResultSchema>;

export { FindFilesResultSchema as FlintFindFilesResultSchema, TypeaheadItemSchema as FlintTypeaheadItemSchema };
export type FlintFindFilesResult = Static<typeof FindFilesResultSchema>;
export type FlintTypeaheadItem = Static<typeof TypeaheadItemSchema>;

export const FlintResolvedTargetSchema = obj({
	machine: MachineId,
	resolvedPath: str(),
	kind: oneOf("file", "directory", "missing"),
});
export type FlintResolvedTarget = Static<typeof FlintResolvedTargetSchema>;

export const FlintAssetSchema = obj({
	machine: MachineId,
	path: str(),
	mime: str(),
	size: int({ min: 0 }),
	base64: str(),
});
export type FlintAsset = Static<typeof FlintAssetSchema>;

export const FlintFolderEntrySchema = obj({
	name: str(),
	path: str(),
	kind: oneOf("file", "directory"),
});
export type FlintFolderEntry = Static<typeof FlintFolderEntrySchema>;

export const FlintSearchHitSchema = obj({
	path: str(),
	line: int({ min: 1 }),
	snippet: str(),
});
export type FlintSearchHit = Static<typeof FlintSearchHitSchema>;

export const FlintPropertyTypeSchema = oneOf(
	"text",
	"multitext",
	"number",
	"checkbox",
	"date",
	"datetime",
	"tags",
	"aliases",
	"cssclasses",
);
export type FlintPropertyType = Static<typeof FlintPropertyTypeSchema>;

export const FlintIndexEntrySchema = obj({
	path: str(),
	title: str(),
	aliases: arr(str()),
	tags: arr(str()),
	headings: arr(str()),
	cssclasses: arr(str()),
});
export type FlintIndexEntry = Static<typeof FlintIndexEntrySchema>;

export const FlintRenameChangeSchema = obj({
	path: str(),
	replacements: int({ min: 0 }),
	samples: arr(str()),
});
export type FlintRenameChange = Static<typeof FlintRenameChangeSchema>;

const TargetInput = {
	workspace: WorkspaceId,
	machine: opt(MachineId),
	folder: opt(str({ max: 4096 })),
	path: str({ min: 1, max: 4096 }),
};

/**
 * Server remote for vault files across local and remote `pi-env` machines.
 * Every method re-checks `placeReachNow` RBAC and confines paths with
 * `reachablePath`; writes additionally require `use` access and, for notes,
 * a matching SHA-256 so external edits are never silently clobbered.
 */
export const FlintService = flintPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		findFiles: method(FindFilesInputSchema, FindFilesResultSchema),
		readNote: method(obj({ ...TargetInput, vaultOnly: opt(bool()) }), FlintNoteSnapshotSchema),
		resolveTarget: method(obj(TargetInput), FlintResolvedTargetSchema),
		/** Resolve an Obsidian wikilink target (`Note`, `Folder/Note`, `Note.md`) by vault search. */
		resolveWikilink: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				note: str({ min: 1, max: 1024 }),
			}),
			FlintResolvedTargetSchema,
		),
		readAsset: method(obj(TargetInput), FlintAssetSchema),
		saveNote: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				path: str({ min: 1, max: 4096 }),
				content: str({ max: FLINT_MAX_BYTES }),
				expectedSha256: str({ min: 16, max: 64 }),
			}),
			FlintSaveResultSchema,
		),
		/** Write a binary attachment (paste/drop/crop). Refuses to overwrite unless `overwrite` is set. */
		writeAsset: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
				base64: str({ max: Math.ceil(FLINT_MAX_IMAGE_BYTES * 1.4) }),
				overwrite: opt(bool()),
			}),
			obj({ path: str(), size: int({ min: 0 }), sha256: str({ min: 16, max: 64 }) }),
		),
		createNote: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
				content: opt(str({ max: FLINT_MAX_BYTES })),
			}),
			FlintNoteSnapshotSchema,
		),
		listFolder: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				path: str({ max: 4096 }),
			}),
			obj({ machine: MachineId, path: str(), entries: arr(FlintFolderEntrySchema) }),
		),
		/** Bounded full-text search over Markdown files under `folder` (vault search / backlinks). */
		searchNotes: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				query: str({ min: 1, max: 512 }),
				limit: opt(int({ min: 1, max: 200 })),
			}),
			obj({ machine: MachineId, hits: arr(FlintSearchHitSchema), truncated: bool() }),
		),
		/**
		 * Vault index snapshot (#353): titles, aliases, tags, headings and the
		 * property-type registry for the detected vault root. Incremental on
		 * the server; `truncated` is honest when caps stopped the walk.
		 */
		vaultIndex: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				// Check for a nested Obsidian vault before falling back to the conversation folder.
				notePath: opt(str({ min: 1, max: 4096 })),
			}),
			obj({
				machine: MachineId,
				root: str(),
				hasObsidian: bool(),
				entries: arr(FlintIndexEntrySchema),
				attachments: arr(str()),
				tags: arr(str()),
				propertyTypes: arr(obj({ key: str(), type: FlintPropertyTypeSchema })),
				inferredTypes: arr(obj({ key: str(), kind: str() })),
				templateFolder: str(),
				dailyFolder: str(),
				dailyFormat: str(),
				dailyTemplate: str(),
				fileCount: int({ min: 0 }),
				truncated: bool(),
				builtAtMs: num(),
			}),
		),
		/** Backlinks from the vault index (wikilinks, embeds, aliases, Markdown links). */
		backlinks: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
				limit: opt(int({ min: 1, max: 500 })),
			}),
			obj({ machine: MachineId, hits: arr(FlintSearchHitSchema), truncated: bool() }),
		),
		/** Persist one property type into `.obsidian/types.json` (SHA-checked). */
		setPropertyType: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				key: str({ min: 1, max: 200 }),
				type: FlintPropertyTypeSchema,
			}),
			obj({ ok: bool(), root: str(), error: opt(str()) }),
		),
		/**
		 * Rename/move a note or folder. With `planOnly`, returns the link
		 * rewrite preview and changes nothing. Otherwise renames first, then
		 * applies SHA-checked link rewrites, reporting every skip.
		 */
		renameEntry: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				from: str({ min: 1, max: 4096 }),
				to: str({ min: 1, max: 4096 }),
				updateLinks: bool(),
				planOnly: bool(),
				expectedRevision: opt(str({ min: 64, max: 64 })),
			}),
			obj({
				machine: MachineId,
				from: str(),
				to: str(),
				kind: oneOf("file", "directory"),
				changes: arr(FlintRenameChangeSchema),
				skipped: arr(obj({ path: str(), reason: str() })),
				totalReplacements: int({ min: 0 }),
				truncated: bool(),
				applied: bool(),
				revision: str({ min: 64, max: 64 }),
			}),
		),
		/** Delete a note/folder to the vault `.trash` or permanently. */
		deleteEntry: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
				mode: oneOf("trash", "permanent"),
				recursive: bool(),
			}),
			obj({ machine: MachineId, path: str(), trashedTo: opt(str()) }),
		),
		createFolder: method(
			obj({
				workspace: WorkspaceId,
				machine: opt(MachineId),
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
			}),
			obj({ machine: MachineId, path: str() }),
		),
	},
});

export const FlintPaneCloseEvent = obj({ id: int({ min: 1 }), target: opt(str({ min: 1, max: 2048 })) });

export const FlintPaneClose = flintPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: FlintPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export interface FlintSpot {
	readonly machine: MachineId;
	readonly path: string;
	readonly line?: number | undefined;
	readonly heading?: string | undefined;
}

export function encodeFlintSpot(spot: FlintSpot): string {
	return `${spot.machine}:${spot.line ?? 0}:${spot.path}`;
}
