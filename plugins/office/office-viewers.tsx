// Client-side Office and tabular viewers for `pi.files` (`FileViewers`) and `OfficePane`,
// powered by PiClaw's exact libraries:
// - `docx-preview` (0.4.1) inside an isolated ShadowRoot (`adoptedStyleSheets`) with DOM/CSS sanitization
// - `@e965/xlsx` (0.20.3) for multi-sheet `.xlsx` / `.ods` / `.xls` workbooks
// - `pptxviewjs` (1.2.0) + `chart.js` (4.6.3) + `jszip` (3.10.2) for `.pptx` slide decks
// - `csv-grid.ts` for sortable, filterable `.csv` / `.tsv` data grids

import * as XLSX from "@e965/xlsx";
import { type Context, lastName, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { type DownloadLasts, Files } from "@earendil-works/pi-roam/v1/files";
import { ErrorLine, NotAvailable, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { FileViewerProps, ViewedFile, ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { renderAsync } from "docx-preview";
import JSZip from "jszip";
import { PPTXViewer } from "pptxviewjs";
import {
	type KeyboardEvent,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	OFFICE_DOC_EXTENSIONS,
	OFFICE_GRID_EXTENSIONS,
	OFFICE_SHEET_EXTENSIONS,
	OFFICE_SLIDE_EXTENSIONS,
	type OfficeSpot,
	officeExtensionOf,
} from "./contract.ts";
import {
	delimiterLabel,
	filterAndSortGridRows,
	type GridSortState,
	parseCsvGrid,
	splitSearchHighlights,
} from "./csv-grid.ts";
import { sanitizeCssForShadowSheet, sanitizeRenderedSubtree, sanitizeSafeHref } from "./dom-sanitize.ts";
import { messages } from "./messages.ts";
import styles from "./office.module.css";

const INITIAL_ROW_LIMIT = 500;
const ROW_PAGE_STEP = 500;
const MAX_SHEET_COLS = 200;
const EMPTY_HOLD_READ = [] as const;

// ── Shared Async Viewer Loader ────────────────────────────────────────────────

function useOfficeLoader<T>(
	file: ViewedFile,
	load: (file: ViewedFile, ctx: Context) => Promise<T>,
	onStatus: (status: ViewerStatus) => void,
): T | undefined {
	const action = useAction();
	const [loaded, setLoaded] = useState<{ readonly file: ViewedFile; readonly value: T }>();
	const runOverlap = useEffectEvent(action.overlap);
	const reportStatus = useEffectEvent(onStatus);

	useEffect(() => {
		const controller = new AbortController();
		void runOverlap((ctx) => load(file, withAbortSignal(controller.signal, ctx))).then((res) => {
			if (controller.signal.aborted) return;
			if (res.kind === "failed") {
				reportStatus({ kind: "failed", text: res.error });
				return;
			}
			setLoaded({ file, value: res.value });
		});
		return () => {
			controller.abort();
		};
	}, [file, load]);

	const currentValue = loaded?.file === file ? loaded.value : undefined;
	const readyFile = currentValue !== undefined ? file : undefined;
	useEffect(() => {
		if (readyFile !== undefined) {
			reportStatus({ kind: "shown" });
		}
	}, [readyFile]);

	return currentValue;
}

async function fetchViewedBytes(file: ViewedFile, ctx: Context): Promise<Uint8Array> {
	const url = await file.url("once", ctx);
	if (!url) {
		throw new Error("Could not obtain download URL for Office document.");
	}
	const response = await fetch(url, { signal: ctx.abortSignal });
	if (!response.ok) {
		throw new Error(`HTTP ${response.status}`);
	}
	const buf = await response.arrayBuffer();
	return new Uint8Array(buf);
}

interface PackageMetaSummary {
	readonly summary: string;
}

async function readZipMetaSummary(bytes: Uint8Array): Promise<string> {
	try {
		const zip = await JSZip.loadAsync(bytes);
		const coreEntry = zip.file("docProps/core.xml");
		const appEntry = zip.file("docProps/app.xml");
		const coreXml = coreEntry ? await coreEntry.async("string") : "";
		const appXml = appEntry ? await appEntry.async("string") : "";
		const pick = (xml: string, tag: string): string => {
			const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tag}\\b[^>]*>([^<]+)</(?:[a-zA-Z0-9_-]+:)?${tag}>`, "i");
			return re.exec(xml)?.[1]?.trim() ?? "";
		};
		const parts: string[] = [];
		const title = coreXml ? pick(coreXml, "title") : "";
		const creator = coreXml ? pick(coreXml, "creator") : "";
		const pages = appXml ? pick(appXml, "Pages") : "";
		const words = appXml ? pick(appXml, "Words") : "";
		const slides = appXml ? pick(appXml, "Slides") : "";
		if (title) parts.push(title);
		if (creator) parts.push(`by ${creator}`);
		if (pages) parts.push(`${pages} pages`);
		if (words) parts.push(`${words} words`);
		if (slides) parts.push(`${slides} slides`);
		return parts.join(" · ");
	} catch {
		return "";
	}
}

function HighlightedCellText({ text, query }: { readonly text: string; readonly query: string }) {
	const segments = useMemo(() => splitSearchHighlights(text, query), [text, query]);
	if (segments.length === 1 && !segments[0]!.match) {
		return <>{text}</>;
	}
	return (
		<>
			{segments.map((seg, idx) =>
				seg.match ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: deterministic split segments
					<mark className={styles.matchMark} key={idx}>
						{seg.text}
					</mark>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: deterministic split segments
					<span key={idx}>{seg.text}</span>
				),
			)}
		</>
	);
}

function triggerClientDownload(blob: Blob, filename: string): void {
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = filename;
	document.body.appendChild(anchor);
	anchor.click();
	setTimeout(() => {
		URL.revokeObjectURL(url);
		anchor.remove();
	}, 200);
}

// ── 1. DOCX Document Viewer (`docx-preview` + ShadowRoot isolation) ───────────

interface LoadedDocxData extends PackageMetaSummary {
	readonly bytes: Uint8Array;
}

async function loadDocxFile(file: ViewedFile, ctx: Context): Promise<LoadedDocxData> {
	const bytes = await fetchViewedBytes(file, ctx);
	const summary = await readZipMetaSummary(bytes);
	return { bytes, summary };
}

const SHADOW_DOCX_BASE_CSS = `
:host {
  display: block;
  width: 100%;
  min-height: 100%;
  color: #111827;
}
.office-docx-stage {
  min-height: 100%;
  padding: 20px 16px 32px;
  display: flex;
  flex-direction: column;
  align-items: center;
  background: color-mix(in srgb, var(--semantic-color-surface-secondary, #f3f4f6) 85%, #0f172a 15%);
}
.office-docx-zoom {
  transform-origin: top center;
}
.docx-wrapper {
  background: transparent !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;
}
.docx-wrapper > section.docx {
  background: #ffffff;
  color: #111827;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.16);
  border-radius: 3px;
  margin-bottom: 0 !important;
}
mark.docx-search-hit {
  background: rgba(220, 157, 38, 0.42);
  color: inherit;
  border-radius: 2px;
}
`;

function highlightShadowTextNodes(root: ParentNode, rawQuery: string): number {
	for (const existing of Array.from(root.querySelectorAll("mark.docx-search-hit"))) {
		const parent = existing.parentNode;
		if (parent) {
			parent.replaceChild(document.createTextNode(existing.textContent ?? ""), existing);
			parent.normalize();
		}
	}
	const query = rawQuery.trim();
	if (!query) return 0;
	const lowerQuery = query.toLowerCase();
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const textNodes: Text[] = [];
	let current = walker.nextNode();
	while (current) {
		if (current.nodeType === Node.TEXT_NODE && (current.nodeValue ?? "").trim()) {
			textNodes.push(current as Text);
		}
		current = walker.nextNode();
	}

	let count = 0;
	for (const node of textNodes) {
		const text = node.nodeValue ?? "";
		const lower = text.toLowerCase();
		let idx = lower.indexOf(lowerQuery);
		if (idx < 0) continue;
		const frag = document.createDocumentFragment();
		let start = 0;
		while (idx >= 0) {
			if (idx > start) {
				frag.appendChild(document.createTextNode(text.slice(start, idx)));
			}
			const mark = document.createElement("mark");
			mark.className = "docx-search-hit";
			mark.textContent = text.slice(idx, idx + query.length);
			frag.appendChild(mark);
			count += 1;
			start = idx + query.length;
			idx = lower.indexOf(lowerQuery, start);
		}
		if (start < text.length) {
			frag.appendChild(document.createTextNode(text.slice(start)));
		}
		node.parentNode?.replaceChild(frag, node);
	}
	const first = root.querySelector("mark.docx-search-hit");
	if (first && "scrollIntoView" in first && typeof first.scrollIntoView === "function") {
		first.scrollIntoView({ block: "center" });
	}
	return count;
}

export function OfficeDocumentViewer({ file, onStatus }: FileViewerProps) {
	const { t } = useMessages(messages);
	const loaded = useOfficeLoader(file, loadDocxFile, onStatus);
	const shadowHostRef = useRef<HTMLDivElement>(null);
	const stageContentRef = useRef<HTMLDivElement | null>(null);
	const reportStatus = useEffectEvent(onStatus);

	const [scale, setScale] = useState(1);
	const [continuous, setContinuous] = useState(false);
	const [showChanges, setShowChanges] = useState(false);
	const [showComments, setShowComments] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [matchCount, setMatchCount] = useState<number | undefined>(undefined);
	const scaleRef = useRef(scale);
	const searchQueryRef = useRef(searchQuery);
	scaleRef.current = scale;
	searchQueryRef.current = searchQuery;

	useEffect(() => {
		if (!loaded) return;
		const hostEl = shadowHostRef.current;
		if (!hostEl) return;

		let cancelled = false;
		const bodyStaging = hostEl.ownerDocument.createElement("div");
		const styleStaging = hostEl.ownerDocument.createElement("div");
		const inputBuffer = loaded.bytes.buffer.slice(
			loaded.bytes.byteOffset,
			loaded.bytes.byteOffset + loaded.bytes.byteLength,
		);

		void renderAsync(inputBuffer, bodyStaging, styleStaging, {
			className: "docx",
			inWrapper: true,
			ignoreWidth: continuous,
			ignoreHeight: continuous,
			ignoreFonts: false,
			breakPages: !continuous,
			ignoreLastRenderedPageBreak: true,
			experimental: false,
			renderHeaders: true,
			renderFooters: true,
			renderFootnotes: true,
			renderEndnotes: true,
			renderChanges: showChanges,
			renderComments: showComments,
			renderAltChunks: false,
			useBase64URL: true,
		})
			.then(() => {
				if (cancelled) return;
				sanitizeRenderedSubtree(bodyStaging);
				const rawCss = Array.from(styleStaging.querySelectorAll("style"))
					.map((s) => s.textContent ?? "")
					.join("\n");
				const cleanCss = `${SHADOW_DOCX_BASE_CSS}\n${sanitizeCssForShadowSheet(rawCss)}`;

				const shadow = hostEl.shadowRoot ?? hostEl.attachShadow({ mode: "open" });
				shadow.replaceChildren();

				if (typeof CSSStyleSheet !== "undefined" && "adoptedStyleSheets" in shadow) {
					try {
						const sheet = new CSSStyleSheet();
						sheet.replaceSync(cleanCss);
						shadow.adoptedStyleSheets = [sheet];
					} catch {
						// Ignore CSSOM parse differences in minimal DOM test shims.
					}
				}

				const stage = hostEl.ownerDocument.createElement("div");
				stage.className = "office-docx-stage";
				const zoomBox = hostEl.ownerDocument.createElement("div");
				zoomBox.className = "office-docx-zoom";
				zoomBox.style.zoom = String(scaleRef.current);
				while (bodyStaging.firstChild) {
					zoomBox.appendChild(bodyStaging.firstChild);
				}
				stage.appendChild(zoomBox);
				shadow.appendChild(stage);
				stageContentRef.current = zoomBox;

				const currentQuery = searchQueryRef.current;
				if (currentQuery.trim()) {
					setMatchCount(highlightShadowTextNodes(zoomBox, currentQuery));
				} else {
					setMatchCount(undefined);
				}
			})
			.catch((err: unknown) => {
				if (cancelled) return;
				reportStatus({
					kind: "failed",
					text: err instanceof Error ? err.message : t("parseFailed"),
				});
			});

		return () => {
			cancelled = true;
		};
	}, [loaded, continuous, showChanges, showComments, t]);

	useLayoutEffect(() => {
		const zoomBox = stageContentRef.current;
		if (!zoomBox) return;
		zoomBox.style.zoom = String(scale);
	}, [scale]);

	useEffect(() => {
		const zoomBox = stageContentRef.current;
		if (!zoomBox) return;
		if (!searchQuery.trim()) {
			highlightShadowTextNodes(zoomBox, "");
			setMatchCount(undefined);
			return;
		}
		setMatchCount(highlightShadowTextNodes(zoomBox, searchQuery));
	}, [searchQuery]);

	if (!loaded) return null;

	const fitToPane = () => {
		const hostEl = shadowHostRef.current;
		const zoomBox = stageContentRef.current;
		if (!hostEl || !zoomBox) return;
		const section = zoomBox.querySelector("section.docx") as HTMLElement | null;
		const naturalWidth = section?.offsetWidth || 816;
		const available = Math.max(280, hostEl.clientWidth - 40);
		setScale(Math.max(0.35, Math.min(2.5, Number((available / naturalWidth).toFixed(2)))));
	};

	return (
		<div className={styles.viewerRoot} data-office-viewer="document">
			<div className={styles.toolbar}>
				<div className={styles.toolbarGroup}>
					<button
						aria-label={t("zoomOut")}
						className={styles.toolBtn}
						onClick={() => setScale((s) => Math.max(0.35, Number((s / 1.15).toFixed(2))))}
						type="button"
					>
						−
					</button>
					<span className={styles.zoomLabel}>{Math.round(scale * 100)}%</span>
					<button
						aria-label={t("zoomIn")}
						className={styles.toolBtn}
						onClick={() => setScale((s) => Math.min(3, Number((s * 1.15).toFixed(2))))}
						type="button"
					>
						+
					</button>
					<button className={styles.toolBtn} onClick={fitToPane} type="button">
						{t("zoomFit")}
					</button>
					<button className={styles.toolBtn} onClick={() => setScale(1)} type="button">
						{t("zoomReset")}
					</button>
				</div>
				<span className={styles.sep} />
				<div className={styles.toolbarGroup}>
					<button
						aria-pressed={continuous}
						className={`${styles.toolBtn}${continuous ? ` ${styles.toolBtnActive}` : ""}`}
						onClick={() => setContinuous((v) => !v)}
						type="button"
					>
						{t("toggleContinuous")}
					</button>
					<button
						aria-pressed={showChanges}
						className={`${styles.toolBtn}${showChanges ? ` ${styles.toolBtnActive}` : ""}`}
						onClick={() => setShowChanges((v) => !v)}
						type="button"
					>
						{t("toggleChanges")}
					</button>
					<button
						aria-pressed={showComments}
						className={`${styles.toolBtn}${showComments ? ` ${styles.toolBtnActive}` : ""}`}
						onClick={() => setShowComments((v) => !v)}
						type="button"
					>
						{t("toggleComments")}
					</button>
				</div>
				<span className={styles.toolbarSpacer} />
				{loaded.summary ? <span className={styles.metaSummary}>{loaded.summary}</span> : null}
				{matchCount !== undefined ? <span className={styles.badge}>{matchCount} matches</span> : null}
				<input
					aria-label={t("searchPlaceholder")}
					className={styles.searchInput}
					onChange={(e) => setSearchQuery(e.target.value)}
					placeholder={t("searchPlaceholder")}
					type="search"
					value={searchQuery}
				/>
			</div>
			<div className={styles.scrollArea}>
				<div className={styles.docxShadowHost} data-office-docx-host="" ref={shadowHostRef} />
			</div>
		</div>
	);
}

// ── 2. XLSX / ODS / XLS Spreadsheet Viewer (`@e965/xlsx`) ────────────────────

interface LoadedWorkbookData extends PackageMetaSummary {
	readonly workbook: XLSX.WorkBook;
}

async function loadSpreadsheetFile(file: ViewedFile, ctx: Context): Promise<LoadedWorkbookData> {
	const bytes = await fetchViewedBytes(file, ctx);
	const workbook = XLSX.read(bytes, {
		type: "array",
		cellFormula: true,
		cellNF: true,
		cellDates: true,
	});
	const summary = await readZipMetaSummary(bytes);
	return { workbook, summary };
}

interface SheetCellDisplay {
	readonly text: string;
	readonly formula?: string | undefined;
	readonly href?: string | undefined;
	readonly comment?: string | undefined;
}

interface ParsedSheetModel {
	readonly colLetters: readonly string[];
	readonly rowCount: number;
	readonly startRow: number;
	readonly startCol: number;
	readonly cells: readonly (readonly SheetCellDisplay[])[];
	readonly mergeOrigins: ReadonlyMap<string, { readonly rowSpan: number; readonly colSpan: number }>;
	readonly coveredCells: ReadonlySet<string>;
}

function buildSheetModel(ws: XLSX.WorkSheet | undefined): ParsedSheetModel {
	if (!ws || !ws["!ref"]) {
		return {
			colLetters: [],
			rowCount: 0,
			startRow: 0,
			startCol: 0,
			cells: [],
			mergeOrigins: new Map(),
			coveredCells: new Set(),
		};
	}
	const range = XLSX.utils.decode_range(ws["!ref"]);
	const startRow = range.s.r;
	const startCol = range.s.c;
	const endCol = Math.min(range.e.c, startCol + MAX_SHEET_COLS - 1);
	const endRow = range.e.r;

	const colLetters: string[] = [];
	for (let c = startCol; c <= endCol; c += 1) {
		colLetters.push(XLSX.utils.encode_col(c));
	}

	const mergeOrigins = new Map<string, { readonly rowSpan: number; readonly colSpan: number }>();
	const coveredCells = new Set<string>();
	for (const merge of ws["!merges"] ?? []) {
		const mrEndCol = Math.min(merge.e.c, endCol);
		if (merge.s.c > endCol) continue;
		const rowSpan = merge.e.r - merge.s.r + 1;
		const colSpan = mrEndCol - merge.s.c + 1;
		if (rowSpan > 1 || colSpan > 1) {
			mergeOrigins.set(`${merge.s.r}:${merge.s.c}`, { rowSpan, colSpan });
			for (let r = merge.s.r; r <= merge.e.r; r += 1) {
				for (let c = merge.s.c; c <= mrEndCol; c += 1) {
					if (r === merge.s.r && c === merge.s.c) continue;
					coveredCells.add(`${r}:${c}`);
				}
			}
		}
	}

	const cells: SheetCellDisplay[][] = [];
	for (let r = startRow; r <= endRow; r += 1) {
		const rowArr: SheetCellDisplay[] = [];
		for (let c = startCol; c <= endCol; c += 1) {
			const addr = XLSX.utils.encode_cell({ r, c });
			const cell = ws[addr] as XLSX.CellObject | undefined;
			if (!cell) {
				rowArr.push({ text: "" });
				continue;
			}
			let text = "";
			try {
				text = XLSX.utils.format_cell(cell);
			} catch {
				text = cell.v !== undefined && cell.v !== null ? String(cell.v) : "";
			}
			const formula = cell.f ? `=${cell.f}` : undefined;
			const href = cell.l?.Target ? sanitizeSafeHref(cell.l.Target) : undefined;
			const comment =
				cell.c && cell.c.length > 0
					? cell.c.map((entry) => (entry.a ? `${entry.a}: ${entry.t ?? ""}` : (entry.t ?? ""))).join("\n")
					: undefined;
			rowArr.push({
				text,
				...(formula !== undefined ? { formula } : {}),
				...(href !== undefined ? { href } : {}),
				...(comment !== undefined ? { comment } : {}),
			});
		}
		cells.push(rowArr);
	}

	return {
		colLetters,
		rowCount: cells.length,
		startRow,
		startCol,
		cells,
		mergeOrigins,
		coveredCells,
	};
}

export function OfficeSpreadsheetViewer({ file, onStatus }: FileViewerProps) {
	const { t } = useMessages(messages);
	const loaded = useOfficeLoader(file, loadSpreadsheetFile, onStatus);

	const [selectedSheet, setSelectedSheet] = useState<string>("");
	const [showFormulae, setShowFormulae] = useState(false);
	const [showComments, setShowComments] = useState(true);
	const [searchQuery, setSearchQuery] = useState("");
	const [sortState, setSortState] = useState<GridSortState | undefined>(undefined);
	const [rowLimit, setRowLimit] = useState(INITIAL_ROW_LIMIT);

	const sheetNames = loaded?.workbook.SheetNames ?? [];
	const activeSheet = selectedSheet && sheetNames.includes(selectedSheet) ? selectedSheet : (sheetNames[0] ?? "");

	const sheetModel = useMemo(() => {
		if (!loaded || !activeSheet) return undefined;
		return buildSheetModel(loaded.workbook.Sheets[activeSheet]);
	}, [loaded, activeSheet]);

	const toggleSortColumn = useCallback((colIdx: number) => {
		setSortState((prev) => {
			if (!prev || prev.column !== colIdx) return { column: colIdx, direction: "asc" };
			if (prev.direction === "asc") return { column: colIdx, direction: "desc" };
			return undefined;
		});
	}, []);

	const visibleRows = useMemo(() => {
		if (!sheetModel) return [];
		const plainRows = sheetModel.cells.map((row) =>
			row.map((cell) => (showFormulae && cell.formula ? cell.formula : cell.text)),
		);
		return filterAndSortGridRows(plainRows, searchQuery, sortState);
	}, [sheetModel, showFormulae, searchQuery, sortState]);

	if (!loaded || !sheetModel) return null;

	const isFilteredOrSorted = searchQuery.trim().length > 0 || sortState !== undefined;
	const cappedRows = visibleRows.slice(0, rowLimit);

	const handleExportCsv = () => {
		const ws = loaded.workbook.Sheets[activeSheet];
		if (!ws) return;
		const csv = XLSX.utils.sheet_to_csv(ws);
		triggerClientDownload(new Blob([csv], { type: "text/csv;charset=utf-8" }), `${activeSheet || "sheet"}.csv`);
	};

	const handleExportJson = () => {
		const ws = loaded.workbook.Sheets[activeSheet];
		if (!ws) return;
		const json = JSON.stringify(XLSX.utils.sheet_to_json(ws, { defval: null }), null, 2);
		triggerClientDownload(
			new Blob([json], { type: "application/json;charset=utf-8" }),
			`${activeSheet || "sheet"}.json`,
		);
	};

	return (
		<div className={styles.viewerRoot} data-office-viewer="spreadsheet">
			<div className={styles.toolbar}>
				<div className={styles.toolbarGroup}>
					<button
						aria-pressed={showFormulae}
						className={`${styles.toolBtn}${showFormulae ? ` ${styles.toolBtnActive}` : ""}`}
						onClick={() => setShowFormulae((v) => !v)}
						type="button"
					>
						{t("toggleFormulae")}
					</button>
					<button
						aria-pressed={showComments}
						className={`${styles.toolBtn}${showComments ? ` ${styles.toolBtnActive}` : ""}`}
						onClick={() => setShowComments((v) => !v)}
						type="button"
					>
						{t("toggleComments")}
					</button>
				</div>
				<span className={styles.sep} />
				<div className={styles.toolbarGroup}>
					<button className={styles.toolBtn} onClick={handleExportCsv} type="button">
						{t("exportCsv")} ↓
					</button>
					<button className={styles.toolBtn} onClick={handleExportJson} type="button">
						{t("exportJson")} ↓
					</button>
				</div>
				<span className={styles.toolbarSpacer} />
				{loaded.summary ? <span className={styles.metaSummary}>{loaded.summary}</span> : null}
				<span className={styles.badge}>
					{visibleRows.length} × {sheetModel.colLetters.length}
				</span>
				<input
					aria-label={t("searchPlaceholder")}
					className={styles.searchInput}
					onChange={(e) => {
						setSearchQuery(e.target.value);
						setRowLimit(INITIAL_ROW_LIMIT);
					}}
					placeholder={t("searchPlaceholder")}
					type="search"
					value={searchQuery}
				/>
			</div>

			{sheetModel.rowCount === 0 ? (
				<div className={styles.emptyState}>{t("emptySheet")}</div>
			) : (
				<div className={styles.scrollArea}>
					<table className={styles.gridTable}>
						<thead>
							<tr>
								<th className={`${styles.gridHeaderCell} ${styles.gridCornerCell}`} scope="col">
									#
								</th>
								{sheetModel.colLetters.map((colLetter, colIdx) => {
									const isSorted = sortState?.column === colIdx;
									const ariaSort = isSorted
										? sortState.direction === "asc"
											? "ascending"
											: "descending"
										: "none";
									return (
										<th aria-sort={ariaSort} className={styles.gridHeaderCell} key={colLetter} scope="col">
											<button
												className={styles.sortHeaderBtn}
												onClick={() => toggleSortColumn(colIdx)}
												type="button"
											>
												<span>{colLetter}</span>
												<span aria-hidden="true" className={styles.sortIndicator}>
													{isSorted ? (sortState.direction === "asc" ? "▲" : "▼") : ""}
												</span>
											</button>
										</th>
									);
								})}
							</tr>
						</thead>
						<tbody>
							{cappedRows.map((rowItem, visualIdx) => {
								const zeroBasedOffset = rowItem.sourceRowNumber - 1;
								const absRow = sheetModel.startRow + zeroBasedOffset;
								const richCells = sheetModel.cells[zeroBasedOffset] ?? [];
								return (
									<tr
										className={visualIdx % 2 === 1 ? styles.dataRowEven : undefined}
										key={rowItem.sourceRowNumber}
									>
										<td className={styles.rowNumberCell}>{absRow + 1}</td>
										{sheetModel.colLetters.map((colLetter, colIdx) => {
											const absCol = sheetModel.startCol + colIdx;
											const coordKey = `${absRow}:${absCol}`;
											if (!isFilteredOrSorted && sheetModel.coveredCells.has(coordKey)) {
												return null;
											}
											const mergeSpan = !isFilteredOrSorted
												? sheetModel.mergeOrigins.get(coordKey)
												: undefined;
											const rich = richCells[colIdx] ?? { text: "" };
											const displayText = showFormulae && rich.formula ? rich.formula : rich.text;
											const isFormulaShown = Boolean(showFormulae && rich.formula);
											const commentText = showComments ? rich.comment : undefined;

											return (
												<td
													className={`${styles.dataCell}${isFormulaShown ? ` ${styles.formulaText}` : ""}`}
													colSpan={mergeSpan?.colSpan}
													key={colLetter}
													rowSpan={mergeSpan?.rowSpan}
													title={commentText}
												>
													{rich.href && !isFormulaShown ? (
														<a
															className={styles.cellLink}
															href={rich.href}
															rel="noopener noreferrer"
															target="_blank"
														>
															<HighlightedCellText query={searchQuery} text={displayText || rich.href} />
														</a>
													) : (
														<HighlightedCellText query={searchQuery} text={displayText} />
													)}
													{commentText ? (
														<span aria-label="Cell comment" className={styles.commentPip} role="img" />
													) : null}
												</td>
											);
										})}
									</tr>
								);
							})}
						</tbody>
					</table>
					{visibleRows.length > rowLimit ? (
						<div className={styles.loadMoreBar}>
							<button
								className={styles.toolBtn}
								onClick={() => setRowLimit((n) => n + ROW_PAGE_STEP)}
								type="button"
							>
								{t("loadMoreRows")} ({visibleRows.length - rowLimit})
							</button>
						</div>
					) : null}
				</div>
			)}

			{sheetNames.length > 0 ? (
				<div className={styles.sheetTabsBar} role="tablist">
					{sheetNames.map((name, idx) => {
						const isActive = name === activeSheet;
						const isHidden = Boolean(loaded.workbook.Workbook?.Sheets?.[idx]?.Hidden);
						return (
							<button
								aria-selected={isActive}
								className={`${styles.sheetTab}${isActive ? ` ${styles.sheetTabActive}` : ""}${isHidden ? ` ${styles.sheetTabHidden}` : ""}`}
								key={name}
								onClick={() => {
									setSelectedSheet(name);
									setSortState(undefined);
									setRowLimit(INITIAL_ROW_LIMIT);
								}}
								role="tab"
								type="button"
							>
								{name}
							</button>
						);
					})}
				</div>
			) : null}
		</div>
	);
}

// ── 3. PPTX Presentation Viewer (`pptxviewjs` + `jszip`) ─────────────────────

const PPTX_EMU_PER_PX = 9525;
const DEFAULT_PPTX_WIDTH_PX = 1280;
const DEFAULT_PPTX_HEIGHT_PX = 720;

export function computeFittedSlideSize(
	stageWidth: number,
	stageHeight: number,
	slideWidth: number,
	slideHeight: number,
	zoom: number,
): { readonly width: number; readonly height: number } {
	const safeSlideW = Math.max(1, slideWidth);
	const safeSlideH = Math.max(1, slideHeight);
	const availW = Math.max(120, stageWidth - 32);
	const availH = Math.max(90, stageHeight - 32);
	const baseFit = Math.min(availW / safeSlideW, availH / safeSlideH);
	const effectiveScale = Math.max(0.1, Math.min(4, baseFit * zoom));
	const width = Math.max(1, Math.round(safeSlideW * effectiveScale));
	const height = Math.max(1, Math.round((width * safeSlideH) / safeSlideW));
	return { width, height };
}

interface LoadedPptxData extends PackageMetaSummary {
	readonly bytes: Uint8Array;
	readonly slideTexts: readonly string[];
	readonly slideWidthPx: number;
	readonly slideHeightPx: number;
}

async function loadPptxFile(file: ViewedFile, ctx: Context): Promise<LoadedPptxData> {
	const bytes = await fetchViewedBytes(file, ctx);
	const summary = await readZipMetaSummary(bytes);
	const slideTexts: string[] = [];
	let slideWidthPx = DEFAULT_PPTX_WIDTH_PX;
	let slideHeightPx = DEFAULT_PPTX_HEIGHT_PX;
	try {
		const zip = await JSZip.loadAsync(bytes);
		const presEntry = zip.file("ppt/presentation.xml");
		if (presEntry) {
			const presXml = await presEntry.async("string");
			const sldSzTag = presXml.match(/<(?:[a-zA-Z0-9_-]+:)?sldSz\b[^>]*>/)?.[0];
			if (sldSzTag) {
				const cx = Number.parseInt(sldSzTag.match(/\bcx="(\d+)"/)?.[1] ?? "0", 10);
				const cy = Number.parseInt(sldSzTag.match(/\bcy="(\d+)"/)?.[1] ?? "0", 10);
				if (cx > 0 && cy > 0) {
					slideWidthPx = Math.max(160, Math.round(cx / PPTX_EMU_PER_PX));
					slideHeightPx = Math.max(120, Math.round(cy / PPTX_EMU_PER_PX));
				}
			}
		}
		const slidePaths = Object.keys(zip.files)
			.filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
			.sort((a, b) => {
				const na = Number.parseInt(a.match(/slide(\d+)\.xml$/)?.[1] ?? "0", 10);
				const nb = Number.parseInt(b.match(/slide(\d+)\.xml$/)?.[1] ?? "0", 10);
				return na - nb;
			});
		for (const path of slidePaths) {
			const entry = zip.file(path);
			if (!entry) continue;
			const xml = await entry.async("string");
			const doc = new DOMParser().parseFromString(xml, "application/xml");
			const lines: string[] = [];
			for (const pNode of Array.from(doc.getElementsByTagName("*"))) {
				if ((pNode.localName || pNode.nodeName) !== "p") continue;
				const runs: string[] = [];
				for (const child of Array.from(pNode.getElementsByTagName("*"))) {
					if ((child.localName || child.nodeName) === "t" && child.textContent) {
						runs.push(child.textContent);
					}
				}
				const line = runs.join("").trim();
				if (line) lines.push(line);
			}
			slideTexts.push(lines.join("\n"));
		}
	} catch {
		// Fall back to PPTXViewer slide count.
	}
	return { bytes, summary, slideTexts, slideWidthPx, slideHeightPx };
}

function supportsBrowserCanvas2d(): boolean {
	if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) {
		return false;
	}
	if (typeof document === "undefined") return false;
	const probe = document.createElement("canvas");
	return typeof probe.getContext === "function" && probe.getContext("2d") !== null;
}

export function OfficePresentationViewer({ file, onStatus }: FileViewerProps) {
	const { t } = useMessages(messages);
	const loaded = useOfficeLoader(file, loadPptxFile, onStatus);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	const viewerRef = useRef<PPTXViewer | null>(null);
	const reportStatus = useEffectEvent(onStatus);

	const [slideState, setSlideState] = useState<{
		readonly loaded: LoadedPptxData | undefined;
		readonly index: number;
		readonly count: number;
	}>({ loaded, index: 0, count: 0 });
	if (slideState.loaded !== loaded) {
		setSlideState({ loaded, index: 0, count: 0 });
	}
	const slideIndex = slideState.loaded === loaded ? slideState.index : 0;
	const viewerSlideCount = slideState.loaded === loaded ? slideState.count : 0;
	const setSlideIndex = useCallback((updater: number | ((prev: number) => number)) => {
		setSlideState((prev) => ({
			...prev,
			index: typeof updater === "function" ? updater(prev.index) : updater,
		}));
	}, []);

	const [zoom, setZoom] = useState(1);
	const [searchQuery, setSearchQuery] = useState("");
	const canRenderCanvas = useMemo(() => supportsBrowserCanvas2d(), []);

	const totalSlides = Math.max(viewerSlideCount, loaded?.slideTexts.length ?? 0);
	const clampedSlideIndex = totalSlides > 0 ? Math.max(0, Math.min(slideIndex, totalSlides - 1)) : 0;
	const intrinsicSlideW = loaded?.slideWidthPx ?? DEFAULT_PPTX_WIDTH_PX;
	const intrinsicSlideH = loaded?.slideHeightPx ?? DEFAULT_PPTX_HEIGHT_PX;

	const syncCanvasScale = useCallback(
		(currentZoom: number): { readonly width: number; readonly height: number } | undefined => {
			const stage = stageRef.current;
			if (!stage) return undefined;
			const rect = typeof stage.getBoundingClientRect === "function" ? stage.getBoundingClientRect() : undefined;
			const stageW = stage.clientWidth || Math.round(rect?.width ?? 0) || intrinsicSlideW;
			const stageH = stage.clientHeight || Math.round(rect?.height ?? 0) || intrinsicSlideH;
			const fitted = computeFittedSlideSize(stageW, stageH, intrinsicSlideW, intrinsicSlideH, currentZoom);
			stage.dataset.fittedSize = `${fitted.width}x${fitted.height}`;
			const canvas = canvasRef.current;
			if (canvas) {
				canvas.style.aspectRatio = `${intrinsicSlideW} / ${intrinsicSlideH}`;
				canvas.style.width = `${fitted.width}px`;
				canvas.style.height = `${fitted.height}px`;
			}
			return fitted;
		},
		[intrinsicSlideW, intrinsicSlideH],
	);

	const zoomRef = useRef(zoom);
	zoomRef.current = zoom;
	const renderQueueRef = useRef<Promise<void>>(Promise.resolve());

	const scheduleSlideRedraw = useCallback(() => {
		const viewer = viewerRef.current;
		const canvas = canvasRef.current;
		if (!viewer || !canvas || viewer.getSlideCount() === 0) return;
		syncCanvasScale(zoomRef.current);
		renderQueueRef.current = renderQueueRef.current
			.then(async () => {
				if (viewerRef.current !== viewer) return;
				syncCanvasScale(zoomRef.current);
				await viewer.render(canvas, { quality: "high" });
			})
			.catch(() => {});
	}, [syncCanvasScale]);

	useEffect(() => {
		if (!loaded || !canRenderCanvas) return;
		const canvas = canvasRef.current;
		if (!canvas) return;

		let cancelled = false;
		// Pre-size the canvas CSS box to the presentation's exact intrinsic aspect ratio BEFORE first render
		// so PptxViewJS never initializes against the default 300×150 (2:1) HTML canvas box.
		syncCanvasScale(zoomRef.current);
		const viewer = new PPTXViewer({ canvas, enableThumbnails: false });
		viewerRef.current = viewer;

		void viewer
			.loadFile(loaded.bytes)
			.then(async () => {
				if (cancelled) return;
				setSlideState((prev) => ({ ...prev, count: viewer.getSlideCount() }));
				syncCanvasScale(zoomRef.current);
				await viewer.render(canvas, { quality: "high" });
				syncCanvasScale(zoomRef.current);
			})
			.catch((err: unknown) => {
				if (cancelled) return;
				reportStatus({
					kind: "failed",
					text: err instanceof Error ? err.message : t("parseFailed"),
				});
			});

		return () => {
			cancelled = true;
			viewerRef.current = null;
			viewer.destroy();
		};
	}, [loaded, canRenderCanvas, syncCanvasScale, t]);

	useEffect(() => {
		const viewer = viewerRef.current;
		const canvas = canvasRef.current;
		if (!viewer || !canvas || viewer.getSlideCount() === 0) return;
		if (viewer.getCurrentSlideIndex() === clampedSlideIndex) return;
		syncCanvasScale(zoomRef.current);
		renderQueueRef.current = renderQueueRef.current
			.then(async () => {
				if (viewerRef.current !== viewer) return;
				await viewer.goToSlide(clampedSlideIndex, canvas);
				syncCanvasScale(zoomRef.current);
				await viewer.render(canvas, { quality: "high" });
			})
			.catch(() => {});
	}, [clampedSlideIndex, syncCanvasScale]);

	useLayoutEffect(() => {
		syncCanvasScale(zoom);
		const timer = setTimeout(() => {
			scheduleSlideRedraw();
		}, 90);
		return () => clearTimeout(timer);
	}, [zoom, syncCanvasScale, scheduleSlideRedraw]);

	useEffect(() => {
		if (!loaded) return;
		const stage = stageRef.current;
		if (!stage) return;
		let debounceTimer: ReturnType<typeof setTimeout> | undefined;
		const handleResize = () => {
			syncCanvasScale(zoomRef.current);
			if (debounceTimer !== undefined) clearTimeout(debounceTimer);
			debounceTimer = setTimeout(() => {
				scheduleSlideRedraw();
			}, 120);
		};
		handleResize();
		const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(handleResize) : undefined;
		observer?.observe(stage);
		window.addEventListener("resize", handleResize);
		return () => {
			observer?.disconnect();
			window.removeEventListener("resize", handleResize);
			if (debounceTimer !== undefined) clearTimeout(debounceTimer);
		};
	}, [loaded, syncCanvasScale, scheduleSlideRedraw]);

	const matchingSlides = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		if (!q || !loaded) return [];
		const hits: number[] = [];
		loaded.slideTexts.forEach((txt, idx) => {
			if (txt.toLowerCase().includes(q)) hits.push(idx);
		});
		return hits;
	}, [loaded, searchQuery]);

	useEffect(() => {
		if (matchingSlides.length > 0 && !matchingSlides.includes(clampedSlideIndex)) {
			setSlideIndex(matchingSlides[0]!);
		}
	}, [matchingSlides, clampedSlideIndex, setSlideIndex]);

	const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		if ((e.target as HTMLElement | null)?.tagName === "INPUT") return;
		if (e.key === "ArrowLeft") {
			e.preventDefault();
			setSlideIndex((idx) => Math.max(0, idx - 1));
		} else if (e.key === "ArrowRight") {
			e.preventDefault();
			setSlideIndex((idx) => Math.min(Math.max(0, totalSlides - 1), idx + 1));
		}
	};

	if (!loaded) return null;

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: slide deck keyboard left/right navigation
		<div className={styles.viewerRoot} data-office-viewer="presentation" onKeyDown={handleKeyDown} tabIndex={-1}>
			<div className={styles.toolbar}>
				<div className={styles.toolbarGroup}>
					<button
						aria-label={t("zoomOut")}
						className={styles.toolBtn}
						onClick={() => setZoom((z) => Math.max(0.4, Number((z / 1.15).toFixed(2))))}
						type="button"
					>
						−
					</button>
					<span className={styles.zoomLabel}>{Math.round(zoom * 100)}%</span>
					<button
						aria-label={t("zoomIn")}
						className={styles.toolBtn}
						onClick={() => setZoom((z) => Math.min(3, Number((z * 1.15).toFixed(2))))}
						type="button"
					>
						+
					</button>
					<button className={styles.toolBtn} onClick={() => setZoom(1)} type="button">
						{t("zoomFit")}
					</button>
				</div>
				<span className={styles.toolbarSpacer} />
				{loaded.summary ? <span className={styles.metaSummary}>{loaded.summary}</span> : null}
				{searchQuery.trim() ? <span className={styles.badge}>{matchingSlides.length} slides</span> : null}
				<input
					aria-label={t("searchPlaceholder")}
					className={styles.searchInput}
					onChange={(e) => setSearchQuery(e.target.value)}
					placeholder={t("searchPlaceholder")}
					type="search"
					value={searchQuery}
				/>
			</div>

			{totalSlides === 0 && !canRenderCanvas ? (
				<div className={styles.emptyState}>{t("emptyPresentation")}</div>
			) : (
				<div
					className={`${styles.pptxStage}${zoom > 1 ? ` ${styles.pptxStageZoomed}` : ""}`}
					data-office-pptx-stage=""
					ref={stageRef}
				>
					<div className={zoom > 1 ? styles.pptxStageViewportZoomed : styles.pptxStageViewportFit}>
						{canRenderCanvas ? (
							<canvas className={styles.pptxCanvas} data-office-pptx-canvas="" ref={canvasRef} />
						) : (
							<div className={styles.pptxOutlineCard} data-office-pptx-outline="">
								<div className={styles.pptxOutlineHeader}>
									Slide {clampedSlideIndex + 1} of {totalSlides}
								</div>
								<div className={styles.pptxOutlineBody}>
									<HighlightedCellText query={searchQuery} text={loaded.slideTexts[clampedSlideIndex] ?? ""} />
								</div>
							</div>
						)}
					</div>
				</div>
			)}

			{totalSlides > 0 ? (
				<div className={styles.pptxNavBar}>
					<button
						aria-label={t("slidePrev")}
						className={styles.toolBtn}
						disabled={clampedSlideIndex <= 0}
						onClick={() => setSlideIndex((i) => Math.max(0, i - 1))}
						type="button"
					>
						◀
					</button>
					<input
						aria-label="Slide number"
						className={styles.slideInput}
						max={totalSlides}
						min={1}
						onChange={(e) => {
							const next = Number.parseInt(e.target.value, 10);
							if (Number.isFinite(next)) {
								setSlideIndex(Math.max(0, Math.min(totalSlides - 1, next - 1)));
							}
						}}
						type="number"
						value={clampedSlideIndex + 1}
					/>
					<span className={styles.metaSummary}>/ {totalSlides}</span>
					<button
						aria-label={t("slideNext")}
						className={styles.toolBtn}
						disabled={clampedSlideIndex >= totalSlides - 1}
						onClick={() => setSlideIndex((i) => Math.min(totalSlides - 1, i + 1))}
						type="button"
					>
						▶
					</button>
				</div>
			) : null}
		</div>
	);
}

// ── 4. CSV / TSV Sortable & Filterable Data Grid (`holds: "text"`) ───────────

async function loadDelimitedText(file: ViewedFile, ctx: Context): Promise<string> {
	const direct = await file.text(ctx);
	if (direct !== undefined) return direct;
	const bytes = await fetchViewedBytes(file, ctx);
	return new TextDecoder("utf-8").decode(bytes);
}

export function OfficeGridViewer({ file, line, onStatus }: FileViewerProps) {
	const { t } = useMessages(messages);
	const text = useOfficeLoader(file, loadDelimitedText, onStatus);

	const [searchQuery, setSearchQuery] = useState("");
	const [sortState, setSortState] = useState<GridSortState | undefined>(undefined);
	const [rowLimit, setRowLimit] = useState(INITIAL_ROW_LIMIT);

	const parsed = useMemo(() => (text === undefined ? undefined : parseCsvGrid(text, file.name)), [text, file.name]);

	const visibleRows = useMemo(() => {
		if (!parsed) return [];
		return filterAndSortGridRows(parsed.rows, searchQuery, sortState);
	}, [parsed, searchQuery, sortState]);

	const toggleSortColumn = useCallback((colIdx: number) => {
		setSortState((prev) => {
			if (!prev || prev.column !== colIdx) return { column: colIdx, direction: "asc" };
			if (prev.direction === "asc") return { column: colIdx, direction: "desc" };
			return undefined;
		});
	}, []);

	if (!parsed) return null;

	const cappedRows = visibleRows.slice(0, rowLimit);
	const targetDataRow = line !== undefined && line >= 2 ? line - 1 : undefined;

	return (
		<div className={styles.viewerRoot} data-office-viewer="grid">
			<div className={styles.toolbar}>
				<span className={styles.badge}>{delimiterLabel(parsed.delimiter)}</span>
				<span className={styles.metaSummary}>
					{visibleRows.length === parsed.rows.length
						? `${parsed.rows.length} rows × ${parsed.headers.length} cols`
						: `${visibleRows.length} of ${parsed.rows.length} rows × ${parsed.headers.length} cols`}
				</span>
				<span className={styles.toolbarSpacer} />
				<input
					aria-label={t("searchPlaceholder")}
					className={styles.searchInput}
					onChange={(e) => {
						setSearchQuery(e.target.value);
						setRowLimit(INITIAL_ROW_LIMIT);
					}}
					placeholder={t("searchPlaceholder")}
					type="search"
					value={searchQuery}
				/>
			</div>

			{parsed.headers.length === 0 ? (
				<div className={styles.emptyState}>{t("emptyGrid")}</div>
			) : (
				<div className={styles.scrollArea}>
					<table className={styles.gridTable}>
						<thead>
							<tr>
								<th className={`${styles.gridHeaderCell} ${styles.gridCornerCell}`} scope="col">
									#
								</th>
								{parsed.headers.map((header, colIdx) => {
									const isSorted = sortState?.column === colIdx;
									const ariaSort = isSorted
										? sortState.direction === "asc"
											? "ascending"
											: "descending"
										: "none";
									return (
										<th
											aria-sort={ariaSort}
											className={styles.gridHeaderCell}
											key={`${colIdx}-${header}`}
											scope="col"
										>
											<button
												className={styles.sortHeaderBtn}
												onClick={() => toggleSortColumn(colIdx)}
												type="button"
											>
												<span>{header}</span>
												<span aria-hidden="true" className={styles.sortIndicator}>
													{isSorted ? (sortState.direction === "asc" ? "▲" : "▼") : ""}
												</span>
											</button>
										</th>
									);
								})}
							</tr>
						</thead>
						<tbody>
							{cappedRows.map((rowItem, visualIdx) => {
								const isMarked = targetDataRow === rowItem.sourceRowNumber;
								const rowCls = [
									visualIdx % 2 === 1 ? styles.dataRowEven : "",
									isMarked ? styles.dataRowMarked : "",
								]
									.filter(Boolean)
									.join(" ");
								return (
									<tr
										className={rowCls || undefined}
										{...(isMarked ? { "data-files-line-mark": "" } : {})}
										key={rowItem.sourceRowNumber}
									>
										<td className={styles.rowNumberCell}>{rowItem.sourceRowNumber}</td>
										{parsed.headers.map((_, colIdx) => (
											// biome-ignore lint/suspicious/noArrayIndexKey: column index is stable
											<td className={styles.dataCell} key={colIdx}>
												<HighlightedCellText query={searchQuery} text={rowItem.cells[colIdx] ?? ""} />
											</td>
										))}
									</tr>
								);
							})}
						</tbody>
					</table>
					{visibleRows.length > rowLimit ? (
						<div className={styles.loadMoreBar}>
							<button
								className={styles.toolBtn}
								onClick={() => setRowLimit((n) => n + ROW_PAGE_STEP)}
								type="button"
							>
								{t("loadMoreRows")} ({visibleRows.length - rowLimit})
							</button>
						</div>
					) : null}
				</div>
			)}
		</div>
	);
}

// ── Companion `OfficeSidePane` (`~side/rcarmo.office.pane`) ───────────────────

function pickViewerKindForExtension(
	ext: string | undefined,
): "document" | "spreadsheet" | "presentation" | "grid" | undefined {
	if (!ext) return undefined;
	if ((OFFICE_DOC_EXTENSIONS as readonly string[]).includes(ext)) return "document";
	if ((OFFICE_SHEET_EXTENSIONS as readonly string[]).includes(ext)) return "spreadsheet";
	if ((OFFICE_SLIDE_EXTENSIONS as readonly string[]).includes(ext)) return "presentation";
	if ((OFFICE_GRID_EXTENSIONS as readonly string[]).includes(ext)) return "grid";
	return undefined;
}

function SidePaneOpenedFile({
	session,
	machine,
	path,
}: {
	readonly session: SessionId;
	readonly machine: MachineId;
	readonly path: string;
}) {
	const { t } = useMessages(messages);
	const filesHold = useHeld(Files, { workspace: session, machine }, EMPTY_HOLD_READ);
	const [status, setStatus] = useState<ViewerStatus>({ kind: "loading" });

	const viewedFile = useMemo<ViewedFile | undefined>(() => {
		if (filesHold.kind !== "ready") return undefined;
		const plain = filesHold.held.plain;
		return {
			name: lastName(path),
			path,
			size: 0,
			text: async (ctx: Context) => {
				const res = await plain.read({ path }, ctx);
				return res.kind === "text" ? res.text : undefined;
			},
			url: async (lasts: DownloadLasts, ctx: Context) => (await plain.download({ path, lasts }, ctx)).url,
			page: async (ctx: Context) => (await plain.page({ path }, ctx)).url,
		};
	}, [filesHold, path]);

	if (filesHold.kind === "unavailable") {
		return filesHold.why ? <div className={styles.emptyState}>{filesHold.why}</div> : <NotAvailable />;
	}
	if (filesHold.kind === "failed") {
		return <ErrorLine text={filesHold.error} />;
	}
	if (filesHold.kind !== "ready" || !viewedFile) {
		return <div className={styles.emptyState}>…</div>;
	}

	const ext = officeExtensionOf(path);
	const viewerKind = pickViewerKindForExtension(ext);
	if (!viewerKind) {
		return <div className={styles.emptyState}>{t("parseFailed")}</div>;
	}

	return (
		<div className={styles.sidePaneShell} data-office-side-file={path}>
			<div className={styles.sidePaneHeader}>
				<span className={styles.sidePanePath} title={path}>
					{path}
				</span>
				<span className={styles.badge}>{(ext ?? "").toUpperCase()}</span>
			</div>
			{status.kind === "failed" ? (
				<div className={styles.emptyState} role="alert">
					{status.text}
				</div>
			) : null}
			{viewerKind === "document" ? (
				<OfficeDocumentViewer file={viewedFile} onStatus={setStatus} />
			) : viewerKind === "spreadsheet" ? (
				<OfficeSpreadsheetViewer file={viewedFile} onStatus={setStatus} />
			) : viewerKind === "presentation" ? (
				<OfficePresentationViewer file={viewedFile} onStatus={setStatus} />
			) : (
				<OfficeGridViewer file={viewedFile} onStatus={setStatus} />
			)}
		</div>
	);
}

export function OfficeSidePane({ session, route }: SidePartProps<OfficeSpot | undefined>) {
	const { t } = useMessages(messages);
	const spot = route.value;
	if (!spot) {
		return (
			<div className={styles.emptyState} data-office-side-empty="">
				{t("noOpenDocument")}
			</div>
		);
	}
	return (
		<SidePaneOpenedFile
			key={`${session}:${spot.machine}:${spot.path}`}
			machine={spot.machine}
			path={spot.path}
			session={session}
		/>
	);
}
