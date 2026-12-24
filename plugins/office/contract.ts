// Shared schemas, MIME types, file extension sets, and route helpers for `rcarmo.office`.

import {
	arr,
	bool,
	int,
	lit,
	nul,
	num,
	obj,
	opt,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { FileType } from "@earendil-works/pi-roam/v1/files";
import { officePlugin } from "./plugin.ts";

/** Binary Word-processing formats rendered by the Document viewer (`docx-preview`). */
export const OFFICE_DOC_EXTENSIONS = ["docx"] as const;

/** Binary spreadsheet formats rendered by the Spreadsheet viewer (`@e965/xlsx`). */
export const OFFICE_SHEET_EXTENSIONS = ["xlsx", "ods", "xls"] as const;

/** Binary presentation formats rendered by the Presentation viewer (`pptxviewjs`). */
export const OFFICE_SLIDE_EXTENSIONS = ["pptx"] as const;

/** Delimited text formats rendered by the sortable/filterable Grid viewer (`holds: "text"`). */
export const OFFICE_GRID_EXTENSIONS = ["csv", "tsv"] as const;

/** All extensions handled by `rcarmo.office` viewers and tools. */
export const ALL_OFFICE_VIEWER_EXTENSIONS = [
	...OFFICE_DOC_EXTENSIONS,
	...OFFICE_SHEET_EXTENSIONS,
	...OFFICE_SLIDE_EXTENSIONS,
	...OFFICE_GRID_EXTENSIONS,
] as const;

/** Extensions accepted by `rcarmo__office__doc__read`. */
export const READABLE_OFFICE_EXTENSIONS = ["docx", "odt", "xlsx", "ods", "xls", "pptx", "odp", "csv", "tsv"] as const;

/** Maximum Office file size read into memory by Code Mode tools (32 MiB). */
export const OFFICE_MAX_READ_BYTES = 32 * 1024 * 1024;

/** Default Markdown character budget returned by `rcarmo__office__doc__read` (matches PiClaw). */
export const OFFICE_DEFAULT_MAX_CHARS = 100_000;

/**
 * Additional MIME types contributed to `pi.files` `FileTypes` (note: `csv` is already
 * registered by `pi.files` `KNOWN_TYPES`, so we register only missing Office/tabular extensions).
 */
export const OFFICE_FILE_TYPES: readonly FileType[] = [
	{
		extension: "docx",
		type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	},
	{
		extension: "odt",
		type: "application/vnd.oasis.opendocument.text",
	},
	{
		extension: "xlsx",
		type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	},
	{
		extension: "ods",
		type: "application/vnd.oasis.opendocument.spreadsheet",
	},
	{
		extension: "xls",
		type: "application/vnd.ms-excel",
	},
	{
		extension: "pptx",
		type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	},
	{
		extension: "odp",
		type: "application/vnd.oasis.opendocument.presentation",
	},
	{
		extension: "tsv",
		type: "text/tab-separated-values",
	},
];

export const OfficeMetadataSchema = obj({
	title: opt(str()),
	creator: opt(str()),
	description: opt(str()),
	modified: opt(str()),
	application: opt(str()),
	pages: opt(int({ min: 0 })),
	words: opt(int({ min: 0 })),
	slides: opt(int({ min: 0 })),
	sheets: opt(int({ min: 0 })),
});

export type OfficeMetadata = Static<typeof OfficeMetadataSchema>;

export const OfficeReadResultSchema = obj({
	path: str(),
	format: str(),
	markdown: str(),
	chars: int({ min: 0 }),
	truncated: bool(),
	sheetNames: opt(arr(str())),
	slideCount: opt(int({ min: 0 })),
	metadata: opt(OfficeMetadataSchema),
});

export type OfficeReadResult = Static<typeof OfficeReadResultSchema>;

export const OfficeCellScalarSchema = union([str(), num(), bool(), nul()]);
export type OfficeCellScalar = Static<typeof OfficeCellScalarSchema>;

export const OfficeSheetInputSchema = obj({
	name: str({ min: 1, max: 128 }),
	rows: arr(arr(OfficeCellScalarSchema)),
});

export type OfficeSheetInput = Static<typeof OfficeSheetInputSchema>;

export const OfficeWriteXlsxResultSchema = obj({
	path: str(),
	format: lit("xlsx"),
	bytes: int({ min: 0 }),
	sheets: arr(str()),
});

export type OfficeWriteXlsxResult = Static<typeof OfficeWriteXlsxResultSchema>;

export const OfficeWriteDocxResultSchema = obj({
	path: str(),
	format: lit("docx"),
	bytes: int({ min: 0 }),
});

export type OfficeWriteDocxResult = Static<typeof OfficeWriteDocxResultSchema>;

export const OfficeOpenResultSchema = obj({
	opened: lit(true),
	machine: MachineId,
	path: str(),
});

export type OfficeOpenResult = Static<typeof OfficeOpenResultSchema>;

// A live request, not saved layout state. Reopening later cannot replay a close.
export const OfficePaneCloseEvent = obj({ id: int({ min: 1 }), target: opt(str({ min: 1, max: 2048 })) });

export const OfficePaneClose = officePlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: OfficePaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export interface OfficeSpot {
	readonly machine: MachineId;
	readonly path: string;
}

/** Encodes an `OfficeSpot` into a single segment for `Shows.showPart`. */
export function encodeOfficeShowSpot(spot: OfficeSpot): string {
	return `${spot.machine}::${spot.path}`;
}

/** Lowercase extension without leading dot; `undefined` for dotfiles or extensionless names. */
export function officeExtensionOf(nameOrPath: string): string | undefined {
	const slash = Math.max(nameOrPath.lastIndexOf("/"), nameOrPath.lastIndexOf("\\"));
	const base = slash >= 0 ? nameOrPath.slice(slash + 1) : nameOrPath;
	const dot = base.lastIndexOf(".");
	return dot <= 0 ? undefined : base.slice(dot + 1).toLowerCase();
}
