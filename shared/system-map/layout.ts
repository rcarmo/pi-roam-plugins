import type {
	SystemMapAlertSpec,
	SystemMapChartSpec,
	SystemMapEdgeKindSpec,
	SystemMapEdgeStyle,
	SystemMapFocus,
	SystemMapLoopSpec,
	SystemMapNodeKind,
	SystemMapPortSide,
	SystemMapSpec,
	SystemMapStatus,
} from "./schema.ts";

/** Default monochrome stroke grammar for operational maps. */
export const DEFAULT_SYSTEM_MAP_EDGE_KINDS: readonly SystemMapEdgeKindSpec[] = [
	{ id: "code", label: "Code", style: "solid-strong" },
	{ id: "data", label: "Data", style: "solid-thin" },
	{ id: "signals", label: "Signals", style: "dashed" },
	{ id: "requests", label: "Requests", style: "dotted" },
];

export interface SystemMapPoint {
	readonly x: number;
	readonly y: number;
}

export interface SystemMapRect {
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
}

export interface SystemMapNodeLayout extends SystemMapRect {
	readonly id: string;
	readonly zoneId: string;
	readonly column: number;
	readonly title: string;
	readonly titleLines: readonly string[];
	readonly kind: SystemMapNodeKind;
	readonly status: SystemMapStatus;
	readonly restingSubtitle: string;
	readonly activeSubtitle: string;
	readonly subtitleLines: readonly string[];
	readonly noteLines: readonly string[];
	readonly chart: SystemMapChartSpec | undefined;
	readonly chartRect: SystemMapRect | undefined;
	readonly selected: boolean;
	readonly active: boolean;
	readonly dimmed: boolean;
}

export interface SystemMapSectionLayout {
	readonly id: string;
	readonly label: string | undefined;
	readonly labelX: number;
	readonly labelY: number;
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
	readonly nodeIds: readonly string[];
}

export interface SystemMapZoneLayout extends SystemMapRect {
	readonly id: string;
	readonly title: string;
	readonly meta: string | undefined;
	readonly column: number;
	readonly status: SystemMapStatus;
	readonly active: boolean;
	readonly dimmed: boolean;
	readonly sections: readonly SystemMapSectionLayout[];
}

export interface SystemMapEdgeSegment {
	readonly x1: number;
	readonly y1: number;
	readonly x2: number;
	readonly y2: number;
}

export interface SystemMapEdgeLayout {
	readonly id: string;
	readonly from: string;
	readonly to: string;
	readonly kind: string;
	readonly style: SystemMapEdgeStyle;
	readonly bidirectional: boolean;
	readonly fromSide: SystemMapPortSide;
	readonly toSide: SystemMapPortSide;
	readonly points: readonly SystemMapPoint[];
	/** Renderable waypoint chains after deduplicating shared trunk prefixes within the same `(from, kind)` group. */
	readonly renderChains: readonly (readonly SystemMapPoint[])[];
	readonly pathD: string;
	readonly active: boolean;
	readonly dimmed: boolean;
}

export interface SystemMapLayout {
	readonly width: number;
	readonly height: number;
	readonly headline: string | undefined;
	readonly alert: SystemMapAlertSpec | undefined;
	readonly loopPrompt: string;
	readonly loops: readonly SystemMapLoopSpec[];
	readonly edgeKinds: readonly SystemMapEdgeKindSpec[];
	readonly focus: SystemMapFocus | null;
	readonly hasFocus: boolean;
	readonly zones: readonly SystemMapZoneLayout[];
	readonly nodes: readonly SystemMapNodeLayout[];
	readonly nodeById: ReadonlyMap<string, SystemMapNodeLayout>;
	readonly edges: readonly SystemMapEdgeLayout[];
}

export interface LayoutSystemMapOptions {
	readonly focus?: SystemMapFocus | null;
	readonly cornerRadius?: number;
}

const OUTER_PAD_X = 58;
const OUTER_PAD_Y = 50;
const DEFAULT_COLUMN_WIDTH = 368;
const DEFAULT_COLUMN_GAP = 68;
const ZONE_GAP_Y = 38;
const ZONE_PAD_X = 14;
const ZONE_PAD_TOP = 14;
const ZONE_PAD_BOTTOM = 14;
const ZONE_HEADER_H = 26;
const SECTION_GAP_Y = 14;
const SECTION_LABEL_H = 19;
const CARD_COL_GAP = 16;
const CARD_ROW_GAP = 14;
const CARD_PAD_X = 12;
const CARD_PAD_TOP = 10;
const CARD_PAD_BOTTOM = 10;
const TITLE_FONT_PX = 12;
const TITLE_LINE_H = 15.5;
const SUBTITLE_FONT_PX = 11;
const SUBTITLE_LINE_H = 14.5;
const NOTE_FONT_PX = 10.5;
const NOTE_LINE_H = 14;
const GLYPH_RESERVE_PX = 14;
const OBSTACLE_HALO_PX = 4.5;

/** Estimate rendered pixel width of a string for proportional sans-serif UI text. */
export function estimateTextWidth(text: string, fontSizePx: number): number {
	let units = 0;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if ("ilI1.,:;'!|` ".includes(ch)) {
			units += ch === " " ? 0.31 : 0.33;
		} else if ("mwMW@%—".includes(ch)) {
			units += 0.84;
		} else if (ch >= "A" && ch <= "Z") {
			units += 0.65;
		} else if (ch >= "0" && ch <= "9") {
			units += 0.58;
		} else if ("ftjr()-/".includes(ch)) {
			units += 0.42;
		} else {
			units += 0.55;
		}
	}
	return units * fontSizePx;
}

/** Deterministically wrap text into lines that fit inside `maxWidthPx`. */
export function wrapTextLines(
	text: string | undefined,
	maxWidthPx: number,
	fontSizePx: number,
	maxLines = 4,
): string[] {
	if (!text) return [];
	const trimmed = text.trim();
	if (!trimmed) return [];

	const safeMax = Math.max(40, maxWidthPx);
	const paragraphs = trimmed.split(/\r?\n/);
	const out: string[] = [];

	for (const para of paragraphs) {
		const words = para.trim().split(/\s+/).filter(Boolean);
		if (words.length === 0) continue;
		let current = "";

		for (const word of words) {
			const candidate = current ? `${current} ${word}` : word;
			if (!current || estimateTextWidth(candidate, fontSizePx) <= safeMax) {
				current = candidate;
				continue;
			}
			out.push(truncateLineToWidth(current, safeMax, fontSizePx));
			current = word;
			if (out.length >= maxLines) break;
		}
		if (out.length >= maxLines) {
			break;
		}
		if (current) {
			out.push(truncateLineToWidth(current, safeMax, fontSizePx));
		}
		if (out.length >= maxLines) break;
	}

	if (out.length > maxLines) {
		out.length = maxLines;
	}
	return out;
}

function truncateLineToWidth(line: string, maxWidthPx: number, fontSizePx: number): string {
	if (estimateTextWidth(line, fontSizePx) <= maxWidthPx) return line;
	let cut = Math.min(line.length, Math.ceil(maxWidthPx / (fontSizePx * 0.3)) + 4);
	while (cut > 4 && estimateTextWidth(`${line.slice(0, cut).trimEnd()}...`, fontSizePx) > maxWidthPx) {
		cut--;
	}
	return `${line.slice(0, cut).trimEnd()}...`;
}

interface FocusResolution {
	readonly focus: SystemMapFocus | null;
	readonly hasFocus: boolean;
	readonly selectedNodeId: string | undefined;
	readonly activeNodeIds: ReadonlySet<string>;
	readonly activeEdgeIds: ReadonlySet<string>;
	readonly captionOverrides: ReadonlyMap<string, string>;
}

export function edgeIdentifier(
	edge: { id?: string | undefined; from: string; to: string; kind?: string | undefined },
	idx: number,
): string {
	return edge.id ?? `e${idx}:${edge.from}->${edge.to}:${edge.kind ?? "data"}`;
}

export function resolveSystemMapFocus(spec: SystemMapSpec, explicitFocus?: SystemMapFocus | null): FocusResolution {
	const focus = explicitFocus === undefined ? (spec.defaultFocus ?? null) : explicitFocus;
	const allNodeIds = new Set<string>();
	for (const zone of spec.zones) {
		for (const n of zone.nodes ?? []) allNodeIds.add(n.id);
		for (const sec of zone.sections ?? []) {
			for (const n of sec.nodes) allNodeIds.add(n.id);
		}
	}

	const activeNodeIds = new Set<string>();
	const activeEdgeIds = new Set<string>();
	const captionOverrides = new Map<string, string>();

	if (focus?.loop) {
		const loop = (spec.loops ?? []).find((item) => item.id === focus.loop);
		if (loop) {
			const seededNodes = new Set(loop.nodes ?? []);
			const explicitEdges = loop.edges ? new Set(loop.edges) : null;

			spec.edges.forEach((edge, idx) => {
				const id = edgeIdentifier(edge, idx);
				const matchExplicit =
					explicitEdges !== null && (explicitEdges.has(id) || explicitEdges.has(`${edge.from}->${edge.to}`));
				const matchImplicit = explicitEdges === null && seededNodes.has(edge.from) && seededNodes.has(edge.to);
				if (matchExplicit || matchImplicit) {
					activeEdgeIds.add(id);
					activeNodeIds.add(edge.from);
					activeNodeIds.add(edge.to);
					if (edge.targetCaption && !captionOverrides.has(edge.to)) {
						captionOverrides.set(edge.to, edge.targetCaption);
					}
				}
			});

			for (const nid of seededNodes) {
				if (allNodeIds.has(nid)) activeNodeIds.add(nid);
			}
			if (loop.captions) {
				for (const [nid, text] of Object.entries(loop.captions)) {
					captionOverrides.set(nid, text);
				}
			}

			return {
				focus,
				hasFocus: true,
				selectedNodeId: undefined,
				activeNodeIds,
				activeEdgeIds,
				captionOverrides,
			};
		}
	}

	if (focus?.node && allNodeIds.has(focus.node)) {
		const focal = focus.node;
		activeNodeIds.add(focal);
		spec.edges.forEach((edge, idx) => {
			const id = edgeIdentifier(edge, idx);
			if (edge.from === focal || edge.to === focal) {
				activeEdgeIds.add(id);
				activeNodeIds.add(edge.from);
				activeNodeIds.add(edge.to);
				if (edge.from === focal && edge.targetCaption && edge.to !== focal) {
					captionOverrides.set(edge.to, edge.targetCaption);
				} else if (edge.to === focal && edge.sourceCaption && edge.from !== focal) {
					captionOverrides.set(edge.from, edge.sourceCaption);
				}
			}
		});
		return {
			focus,
			hasFocus: true,
			selectedNodeId: focal,
			activeNodeIds,
			activeEdgeIds,
			captionOverrides,
		};
	}

	spec.edges.forEach((edge, idx) => {
		activeEdgeIds.add(edgeIdentifier(edge, idx));
	});
	return {
		focus: null,
		hasFocus: false,
		selectedNodeId: undefined,
		activeNodeIds: allNodeIds,
		activeEdgeIds,
		captionOverrides,
	};
}

function collectPossibleSubtitles(spec: SystemMapSpec): Map<string, string[]> {
	const map = new Map<string, string[]>();
	const push = (id: string, text: string | undefined) => {
		if (!text) return;
		let list = map.get(id);
		if (!list) {
			list = [];
			map.set(id, list);
		}
		if (!list.includes(text)) list.push(text);
	};

	for (const zone of spec.zones) {
		for (const n of zone.nodes ?? []) push(n.id, n.subtitle);
		for (const sec of zone.sections ?? []) {
			for (const n of sec.nodes) push(n.id, n.subtitle);
		}
	}
	for (const edge of spec.edges) {
		push(edge.to, edge.targetCaption);
		push(edge.from, edge.sourceCaption);
	}
	for (const loop of spec.loops ?? []) {
		if (!loop.captions) continue;
		for (const [id, text] of Object.entries(loop.captions)) {
			push(id, text);
		}
	}
	return map;
}

/** Build a deterministic multi-column card layout and obstacle-free orthogonal connector routes. */
export function layoutSystemMap(spec: SystemMapSpec, options: LayoutSystemMapOptions = {}): SystemMapLayout {
	const focusState = resolveSystemMapFocus(spec, options.focus);
	const possibleSubtitles = collectPossibleSubtitles(spec);
	const columnWidth = spec.columnWidth ?? DEFAULT_COLUMN_WIDTH;
	const columnGap = spec.columnGap ?? DEFAULT_COLUMN_GAP;
	const edgeKinds = spec.edgeKinds && spec.edgeKinds.length > 0 ? spec.edgeKinds : DEFAULT_SYSTEM_MAP_EDGE_KINDS;
	const edgeStyleById = new Map<string, SystemMapEdgeStyle>();
	for (const ek of edgeKinds) edgeStyleById.set(ek.id, ek.style);

	// Group zones into columns (preserving declaration order within each column).
	const zonesByCol = new Map<number, typeof spec.zones>();
	spec.zones.forEach((zone, index) => {
		const col = zone.column ?? index % 3;
		const bucket = zonesByCol.get(col) ?? [];
		bucket.push(zone);
		zonesByCol.set(col, bucket);
	});
	const sortedCols = [...zonesByCol.keys()].sort((a, b) => a - b);
	const colIndexMap = new Map<number, number>();
	for (let idx = 0; idx < sortedCols.length; idx++) {
		colIndexMap.set(sortedCols[idx]!, idx);
	}

	const zonesOut: SystemMapZoneLayout[] = [];
	const nodesOut: SystemMapNodeLayout[] = [];
	const nodeById = new Map<string, SystemMapNodeLayout>();
	const labelObstacles: SystemMapRect[] = [];
	const internalVerticalTracks = new Set<number>();
	const internalHorizontalTracks = new Set<number>();
	const interZoneHorizontalChannels: { top: number; bottom: number }[] = [];

	let maxBottom = OUTER_PAD_Y;

	for (const rawCol of sortedCols) {
		const colIdx = colIndexMap.get(rawCol)!;
		const colX = OUTER_PAD_X + colIdx * (columnWidth + columnGap);
		let cursorY = OUTER_PAD_Y;
		const colZones = zonesByCol.get(rawCol)!;

		for (let zIdx = 0; zIdx < colZones.length; zIdx++) {
			const zoneSpec = colZones[zIdx]!;
			const zoneX = colX;
			const zoneY = cursorY;
			const innerX = zoneX + ZONE_PAD_X;
			const innerW = columnWidth - ZONE_PAD_X * 2;
			const defaultCols = Math.max(1, Math.min(4, Math.round(zoneSpec.columns ?? 2)));

			// Reserve the zone header bar as a routing obstacle so lines never cross titles.
			labelObstacles.push({
				x: zoneX + 8,
				y: zoneY + 6,
				w: columnWidth - 16,
				h: ZONE_HEADER_H,
			});

			const rawSections =
				zoneSpec.sections && zoneSpec.sections.length > 0
					? zoneSpec.sections
					: [{ id: `${zoneSpec.id}__main`, label: undefined, columns: defaultCols, nodes: zoneSpec.nodes ?? [] }];

			let secCursorY = zoneY + ZONE_PAD_TOP + ZONE_HEADER_H + 6;
			const sectionLayouts: SystemMapSectionLayout[] = [];
			let zoneHasActiveNode = false;

			for (let sIdx = 0; sIdx < rawSections.length; sIdx++) {
				const sec = rawSections[sIdx]!;
				const secCols = Math.max(1, Math.min(4, Math.round(sec.columns ?? defaultCols)));
				const secStartY = secCursorY;
				let labelY = secStartY;

				if (sec.label) {
					labelY = secCursorY + 11;
					const labelW = Math.min(innerW, estimateTextWidth(sec.label, 11.5) + 10);
					labelObstacles.push({
						x: innerX - 2,
						y: secCursorY - 1,
						w: labelW + 4,
						h: SECTION_LABEL_H - 2,
					});
					secCursorY += SECTION_LABEL_H;
				}

				const unitW = (innerW - CARD_COL_GAP * (secCols - 1)) / secCols;
				for (let c = 1; c < secCols; c++) {
					const alleyCenter = innerX + c * unitW + (c - 0.5) * CARD_COL_GAP;
					internalVerticalTracks.add(roundHalf(alleyCenter));
				}

				// Pack nodes into rows of `secCols`.
				interface PendingCard {
					spec: (typeof sec.nodes)[number];
					colStart: number;
					span: number;
					w: number;
					titleLines: string[];
					activeSubtitle: string;
					subtitleLines: string[];
					maxSubtitleLineCount: number;
					noteLines: string[];
					naturalH: number;
				}
				const rows: PendingCard[][] = [];
				let currentRow: PendingCard[] = [];
				let colUsed = 0;

				for (const nodeSpec of sec.nodes) {
					const span = Math.max(1, Math.min(secCols, Math.round(nodeSpec.span ?? 1)));
					if (colUsed + span > secCols && currentRow.length > 0) {
						rows.push(currentRow);
						currentRow = [];
						colUsed = 0;
					}
					const cardW = span * unitW + (span - 1) * CARD_COL_GAP;
					const titleAvailW = cardW - CARD_PAD_X * 2 - GLYPH_RESERVE_PX;
					const bodyAvailW = cardW - CARD_PAD_X * 2;
					const titleLines = wrapTextLines(nodeSpec.title, titleAvailW, TITLE_FONT_PX, 2);

					const restingSub = nodeSpec.subtitle ?? "";
					const activeSub = focusState.captionOverrides.get(nodeSpec.id) ?? restingSub;
					const subtitleLines = wrapTextLines(activeSub, bodyAvailW, SUBTITLE_FONT_PX, 3);

					// Stabilise card height across resting and focused loop captions.
					let maxSubtitleLineCount = subtitleLines.length;
					for (const candidate of possibleSubtitles.get(nodeSpec.id) ?? []) {
						const wrapped = wrapTextLines(candidate, bodyAvailW, SUBTITLE_FONT_PX, 3);
						if (wrapped.length > maxSubtitleLineCount) {
							maxSubtitleLineCount = wrapped.length;
						}
					}

					const noteLines = wrapTextLines(nodeSpec.note, bodyAvailW, NOTE_FONT_PX, 3);
					const chartH = nodeSpec.chart
						? (nodeSpec.chart.height ?? (nodeSpec.chart.type === "threshold" ? 18 : 28))
						: 0;

					let naturalH = CARD_PAD_TOP + Math.max(1, titleLines.length) * TITLE_LINE_H + CARD_PAD_BOTTOM;
					if (maxSubtitleLineCount > 0) {
						naturalH += 3 + maxSubtitleLineCount * SUBTITLE_LINE_H;
					}
					if (noteLines.length > 0) {
						naturalH += 5 + noteLines.length * NOTE_LINE_H;
					}
					if (chartH > 0) {
						naturalH += 8 + chartH;
					}
					if (nodeSpec.minHeight && nodeSpec.minHeight > naturalH) {
						naturalH = nodeSpec.minHeight;
					}

					currentRow.push({
						spec: nodeSpec,
						colStart: colUsed,
						span,
						w: cardW,
						titleLines,
						activeSubtitle: activeSub,
						subtitleLines,
						maxSubtitleLineCount,
						noteLines,
						naturalH: Math.ceil(naturalH),
					});
					colUsed += span;
				}
				if (currentRow.length > 0) rows.push(currentRow);

				const secNodeIds: string[] = [];
				let rowY = secCursorY;

				for (let rIdx = 0; rIdx < rows.length; rIdx++) {
					const row = rows[rIdx]!;
					const rowH = row.reduce((acc, item) => Math.max(acc, item.naturalH), 50);

					for (const item of row) {
						const cardX = roundHalf(innerX + item.colStart * (unitW + CARD_COL_GAP));
						const cardY = roundHalf(rowY);
						const cardW = roundHalf(item.w);
						const isSelected = focusState.selectedNodeId === item.spec.id;
						const isActive = focusState.activeNodeIds.has(item.spec.id);
						if (isActive) zoneHasActiveNode = true;

						let chartRect: SystemMapRect | undefined;
						if (item.spec.chart) {
							const ch = item.spec.chart.height ?? (item.spec.chart.type === "threshold" ? 18 : 28);
							chartRect = {
								x: cardX + CARD_PAD_X,
								y: cardY + rowH - CARD_PAD_BOTTOM - ch,
								w: cardW - CARD_PAD_X * 2,
								h: ch,
							};
						}

						const kind: SystemMapNodeKind =
							item.spec.kind ??
							(zoneSpec.status === "offline" || item.spec.status === "offline" ? "stopped" : "process");
						const status: SystemMapStatus =
							item.spec.status ?? (zoneSpec.status === "offline" ? "offline" : "normal");

						const nodeLayout: SystemMapNodeLayout = {
							id: item.spec.id,
							zoneId: zoneSpec.id,
							column: colIdx,
							x: cardX,
							y: cardY,
							w: cardW,
							h: rowH,
							title: item.spec.title,
							titleLines: item.titleLines,
							kind,
							status,
							restingSubtitle: item.spec.subtitle ?? "",
							activeSubtitle: item.activeSubtitle,
							subtitleLines: item.subtitleLines,
							noteLines: item.noteLines,
							chart: item.spec.chart,
							chartRect,
							selected: isSelected,
							active: isActive,
							dimmed: focusState.hasFocus && !isActive,
						};
						nodesOut.push(nodeLayout);
						nodeById.set(nodeLayout.id, nodeLayout);
						secNodeIds.push(nodeLayout.id);
					}

					rowY += rowH;
					if (rIdx < rows.length - 1) {
						internalHorizontalTracks.add(roundHalf(rowY + CARD_ROW_GAP / 2));
						rowY += CARD_ROW_GAP;
					}
				}

				const secEndY = rowY;
				sectionLayouts.push({
					id: sec.id ?? `${zoneSpec.id}__s${sIdx}`,
					label: sec.label,
					labelX: innerX,
					labelY,
					x: innerX,
					y: secStartY,
					w: innerW,
					h: Math.max(0, secEndY - secStartY),
					nodeIds: secNodeIds,
				});

				if (sIdx < rawSections.length - 1) {
					internalHorizontalTracks.add(roundHalf(secEndY + SECTION_GAP_Y / 2));
					secCursorY = secEndY + SECTION_GAP_Y;
				} else {
					secCursorY = secEndY;
				}
			}

			const zoneH = Math.ceil(secCursorY - zoneY + ZONE_PAD_BOTTOM);
			const zoneStatus: SystemMapStatus = zoneSpec.status ?? "normal";
			zonesOut.push({
				id: zoneSpec.id,
				title: zoneSpec.title,
				meta: zoneSpec.meta,
				column: colIdx,
				x: zoneX,
				y: zoneY,
				w: columnWidth,
				h: zoneH,
				status: zoneStatus,
				active: !focusState.hasFocus || zoneHasActiveNode,
				dimmed: focusState.hasFocus && !zoneHasActiveNode,
				sections: sectionLayouts,
			});

			const nextZoneTop = zoneY + zoneH + ZONE_GAP_Y;
			if (zIdx < colZones.length - 1) {
				interZoneHorizontalChannels.push({ top: zoneY + zoneH, bottom: nextZoneTop });
			}
			cursorY = nextZoneTop;
		}

		if (cursorY - ZONE_GAP_Y + OUTER_PAD_Y > maxBottom) {
			maxBottom = cursorY - ZONE_GAP_Y + OUTER_PAD_Y;
		}
	}

	const numCols = Math.max(1, sortedCols.length);
	const totalWidth = Math.ceil(OUTER_PAD_X * 2 + numCols * columnWidth + (numCols - 1) * columnGap);
	const totalHeight = Math.ceil(Math.max(240, maxBottom));

	const routedEdges = routeSystemMapEdges({
		spec,
		width: totalWidth,
		height: totalHeight,
		columnWidth,
		columnGap,
		numCols,
		zones: zonesOut,
		nodes: nodesOut,
		nodeById,
		labelObstacles,
		internalVerticalTracks,
		internalHorizontalTracks,
		interZoneHorizontalChannels,
		edgeStyleById,
		focusState,
		cornerRadius: options.cornerRadius ?? 7,
	});

	return {
		width: totalWidth,
		height: totalHeight,
		headline: spec.headline,
		alert: spec.alert,
		loopPrompt: spec.loopPrompt ?? "Follow a loop",
		loops: spec.loops ?? [],
		edgeKinds,
		focus: focusState.focus,
		hasFocus: focusState.hasFocus,
		zones: zonesOut,
		nodes: nodesOut,
		nodeById,
		edges: routedEdges,
	};
}

/** Re-slice an already routed layout for a new focus without re-running orthogonal edge routing. */
export function applySystemMapFocus(
	base: SystemMapLayout,
	spec: SystemMapSpec,
	focus?: SystemMapFocus | null,
): SystemMapLayout {
	const focusState = resolveSystemMapFocus(spec, focus);
	const activeZoneIds = new Set<string>();
	const nodes: SystemMapNodeLayout[] = [];
	const nodeById = new Map<string, SystemMapNodeLayout>();
	for (const node of base.nodes) {
		const selected = focusState.selectedNodeId === node.id;
		const active = focusState.activeNodeIds.has(node.id);
		if (active) activeZoneIds.add(node.zoneId);
		const activeSubtitle = focusState.captionOverrides.get(node.id) ?? node.restingSubtitle;
		const subtitleLines =
			activeSubtitle === node.activeSubtitle
				? node.subtitleLines
				: wrapTextLines(activeSubtitle, node.w - CARD_PAD_X * 2, SUBTITLE_FONT_PX, 3);
		const next: SystemMapNodeLayout = {
			...node,
			activeSubtitle,
			subtitleLines,
			selected,
			active,
			dimmed: focusState.hasFocus && !active,
		};
		nodes.push(next);
		nodeById.set(next.id, next);
	}
	const zones: SystemMapZoneLayout[] = base.zones.map((zone) => {
		const hasActive = activeZoneIds.has(zone.id);
		return {
			...zone,
			active: !focusState.hasFocus || hasActive,
			dimmed: focusState.hasFocus && !hasActive,
		};
	});
	const edges: SystemMapEdgeLayout[] = base.edges.map((edge) => {
		const active = focusState.activeEdgeIds.has(edge.id);
		return { ...edge, active, dimmed: focusState.hasFocus && !active };
	});
	return {
		...base,
		focus: focusState.focus,
		hasFocus: focusState.hasFocus,
		zones,
		nodes,
		nodeById,
		edges,
	};
}

interface RouterInput {
	readonly spec: SystemMapSpec;
	readonly width: number;
	readonly height: number;
	readonly columnWidth: number;
	readonly columnGap: number;
	readonly numCols: number;
	readonly zones: readonly SystemMapZoneLayout[];
	readonly nodes: readonly SystemMapNodeLayout[];
	readonly nodeById: ReadonlyMap<string, SystemMapNodeLayout>;
	readonly labelObstacles: readonly SystemMapRect[];
	readonly internalVerticalTracks: ReadonlySet<number>;
	readonly internalHorizontalTracks: ReadonlySet<number>;
	readonly interZoneHorizontalChannels: readonly { top: number; bottom: number }[];
	readonly edgeStyleById: ReadonlyMap<string, SystemMapEdgeStyle>;
	readonly focusState: FocusResolution;
	readonly cornerRadius: number;
}

interface PortCandidate {
	readonly side: SystemMapPortSide;
	readonly xi: number;
	readonly yi: number;
	readonly outDir: 0 | 1 | 2 | 3; // 0=R, 1=L, 2=D, 3=U
	readonly sidePenalty: number;
}

const DX = [1, -1, 0, 0] as const;
const DY = [0, 0, 1, -1] as const;
const OPP_DIR = [1, 0, 3, 2] as const;

function routeSystemMapEdges(input: RouterInput): SystemMapEdgeLayout[] {
	const {
		spec,
		width,
		height,
		columnWidth,
		columnGap,
		numCols,
		zones,
		nodes,
		nodeById,
		labelObstacles,
		internalVerticalTracks,
		internalHorizontalTracks,
		interZoneHorizontalChannels,
		edgeStyleById,
		focusState,
		cornerRadius,
	} = input;

	// 1. Collect orthogonal X and Y routing tracks across outer margins, gutters, alleys, and card ports.
	const xSet = new Set<number>();
	const ySet = new Set<number>();

	const addCoord = (set: Set<number>, value: number, limit: number) => {
		const v = roundHalf(value);
		if (v >= 4 && v <= limit - 4) set.add(v);
	};

	// Outer left and right vertical bus lanes (8px spacing).
	for (const offset of [10, 18, 26, 34, 42, 48]) {
		addCoord(xSet, OUTER_PAD_X - offset, width);
		addCoord(xSet, width - OUTER_PAD_X + offset, width);
	}
	// Inter-column vertical bus lanes.
	for (let c = 0; c < numCols - 1; c++) {
		const gStart = OUTER_PAD_X + (c + 1) * columnWidth + c * columnGap;
		const lanes = 6;
		const step = (columnGap - 20) / (lanes - 1);
		for (let i = 0; i < lanes; i++) {
			addCoord(xSet, gStart + 10 + i * step, width);
		}
	}
	for (const tx of internalVerticalTracks) addCoord(xSet, tx, width);

	// Outer top and bottom horizontal bus lanes.
	for (const offset of [10, 18, 26, 34]) {
		addCoord(ySet, OUTER_PAD_Y - offset, height);
		addCoord(ySet, height - OUTER_PAD_Y + offset, height);
	}
	// Inter-zone horizontal channels.
	for (const ch of interZoneHorizontalChannels) {
		const mid = (ch.top + ch.bottom) / 2;
		addCoord(ySet, mid - 8, height);
		addCoord(ySet, mid, height);
		addCoord(ySet, mid + 8, height);
	}
	for (const ty of internalHorizontalTracks) addCoord(ySet, ty, height);

	// Card boundary coordinates + 3 separated port slots along each card side.
	for (const node of nodes) {
		addCoord(xSet, node.x, width);
		addCoord(xSet, node.x + node.w, width);
		addCoord(xSet, node.x - 8, width);
		addCoord(xSet, node.x + node.w + 8, width);
		const cx = node.x + node.w / 2;
		for (const dx of [-8, 0, 8]) addCoord(xSet, cx + dx, width);

		addCoord(ySet, node.y, height);
		addCoord(ySet, node.y + node.h, height);
		addCoord(ySet, node.y - 7, height);
		addCoord(ySet, node.y + node.h + 7, height);
		const cy = node.y + node.h / 2;
		for (const dy of [-7, 0, 7]) addCoord(ySet, cy + dy, height);
	}

	const xs = [...xSet].sort((a, b) => a - b);
	const ys = [...ySet].sort((a, b) => a - b);
	const nx = xs.length;
	const ny = ys.length;
	const xIndex = new Map<number, number>();
	const yIndex = new Map<number, number>();
	for (let i = 0; i < xs.length; i++) xIndex.set(xs[i]!, i);
	for (let i = 0; i < ys.length; i++) yIndex.set(ys[i]!, i);

	// Precompute which zone (if any) contains the midpoint of each grid segment, and block tracks
	// that ride directly along a zone's outer border stroke.
	const hSegStatus = new Int16Array((nx - 1) * ny);
	const vSegStatus = new Int16Array(nx * (ny - 1));
	const hSegZoneOwner = new Int16Array((nx - 1) * ny);
	const vSegZoneOwner = new Int16Array(nx * (ny - 1));
	hSegZoneOwner.fill(-1);
	vSegZoneOwner.fill(-1);

	const zoneIndexById = new Map<string, number>();
	for (let zi = 0; zi < zones.length; zi++) {
		zoneIndexById.set(zones[zi]!.id, zi);
	}

	const nodeIndexById = new Map<string, number>();
	for (let idx = 0; idx < nodes.length; idx++) {
		nodeIndexById.set(nodes[idx]!.id, idx);
	}

	for (let yi = 0; yi < ny; yi++) {
		const y = ys[yi]!;
		for (let xi = 0; xi < nx - 1; xi++) {
			const x1 = xs[xi]!;
			const x2 = xs[xi + 1]!;
			const idx = yi * (nx - 1) + xi;
			if (ridesZoneHorizontalBorder(x1, x2, y, zones)) {
				hSegStatus[idx] = -1;
				continue;
			}
			hSegStatus[idx] = classifyHorizontalSegment(x1, x2, y, nodes, labelObstacles);
			hSegZoneOwner[idx] = findContainingZoneIndex((x1 + x2) / 2, y, zones);
		}
	}

	for (let xi = 0; xi < nx; xi++) {
		const x = xs[xi]!;
		for (let yi = 0; yi < ny - 1; yi++) {
			const y1 = ys[yi]!;
			const y2 = ys[yi + 1]!;
			const idx = yi * nx + xi;
			if (ridesZoneVerticalBorder(x, y1, y2, zones)) {
				vSegStatus[idx] = -1;
				continue;
			}
			vSegStatus[idx] = classifyVerticalSegment(x, y1, y2, nodes, labelObstacles);
			vSegZoneOwner[idx] = findContainingZoneIndex(x, (y1 + y2) / 2, zones);
		}
	}

	// Build candidate port points for each node.
	const portsByNode = new Map<string, PortCandidate[]>();
	for (const node of nodes) {
		const list: PortCandidate[] = [];
		const xLeft = xIndex.get(roundHalf(node.x));
		const xRight = xIndex.get(roundHalf(node.x + node.w));
		const yTop = yIndex.get(roundHalf(node.y));
		const yBottom = yIndex.get(roundHalf(node.y + node.h));
		const cy = node.y + node.h / 2;
		const cx = node.x + node.w / 2;

		for (const dy of [0, -7, 7]) {
			const yi = yIndex.get(roundHalf(cy + dy));
			if (yi === undefined) continue;
			const slotPenalty = dy === 0 ? 0 : 3;
			if (xLeft !== undefined) {
				list.push({ side: "left", xi: xLeft, yi, outDir: 1, sidePenalty: slotPenalty });
			}
			if (xRight !== undefined) {
				list.push({ side: "right", xi: xRight, yi, outDir: 0, sidePenalty: slotPenalty });
			}
		}
		for (const dx of [0, -8, 8]) {
			const xi = xIndex.get(roundHalf(cx + dx));
			if (xi === undefined) continue;
			const slotPenalty = dx === 0 ? 0 : 3;
			if (yTop !== undefined) {
				list.push({ side: "top", xi, yi: yTop, outDir: 3, sidePenalty: 16 + slotPenalty });
			}
			if (yBottom !== undefined) {
				list.push({ side: "bottom", xi, yi: yBottom, outDir: 2, sidePenalty: 16 + slotPenalty });
			}
		}
		portsByNode.set(node.id, list);
	}

	// Occupancy maps for trunk bundling (same `(from, kind)` group) vs lane separation (different groups).
	const hSegOwners = new Map<number, Set<string>>();
	const vSegOwners = new Map<number, Set<string>>();
	const portVertexOwners = new Map<number, Set<string>>();

	// Route active edges first so focal paths claim the cleanest, straightest channels,
	// while keeping deterministic ordering within active/inactive tiers.
	const indexedEdges = spec.edges
		.map((edge, idx) => ({
			edge,
			idx,
			id: edgeIdentifier(edge, idx),
			active: focusState.activeEdgeIds.has(edgeIdentifier(edge, idx)),
		}))
		.filter((item) => nodeById.has(item.edge.from) && nodeById.has(item.edge.to) && item.edge.from !== item.edge.to);

	const routingOrder = [...indexedEdges].sort((a, b) => {
		if (a.active !== b.active) return a.active ? -1 : 1;
		return a.idx - b.idx;
	});

	// Reusable A* buffers across edges.
	const numStates = nx * ny * 4;
	const gScore = new Float64Array(numStates);
	const parentState = new Int32Array(numStates);
	const closedStamp = new Int32Array(numStates);
	let searchStamp = 1;
	const heap = new MinStateHeap();

	interface RawRouteResult {
		fromSide: SystemMapPortSide;
		toSide: SystemMapPortSide;
		gridChain: SystemMapPoint[];
		waypoints: SystemMapPoint[];
		groupKey: string;
	}
	const rawResults = new Map<string, RawRouteResult>();

	for (const item of routingOrder) {
		const { edge, id } = item;
		const srcNode = nodeById.get(edge.from)!;
		const dstNode = nodeById.get(edge.to)!;
		const srcTag = nodeIndexById.get(edge.from)! + 1;
		const dstTag = nodeIndexById.get(edge.to)! + 1;
		const srcZoneIdx = zoneIndexById.get(srcNode.zoneId) ?? -2;
		const dstZoneIdx = zoneIndexById.get(dstNode.zoneId) ?? -2;
		const kindId = edge.kind ?? "data";
		const groupKey = `${edge.from}::${kindId}`;

		const srcCandidates = (portsByNode.get(edge.from) ?? []).filter(
			(p) => !edge.fromSide || p.side === edge.fromSide,
		);
		const dstCandidates = (portsByNode.get(edge.to) ?? []).filter((p) => !edge.toSide || p.side === edge.toSide);

		gScore.fill(Number.POSITIVE_INFINITY);
		parentState.fill(-1);
		heap.clear();
		searchStamp++;

		// Map target state `(xi, yi, arriveDir)` ->PortCandidate
		const targetCostByState = new Map<number, { port: PortCandidate; extraPenalty: number }>();
		for (const tp of dstCandidates) {
			const arriveDir = OPP_DIR[tp.outDir]!;
			const state = (tp.yi * nx + tp.xi) * 4 + arriveDir;
			const vKey = tp.yi * nx + tp.xi;
			const owners = portVertexOwners.get(vKey);
			let extra = tp.sidePenalty;
			if (owners && (owners.size > 1 || !owners.has(groupKey))) {
				extra += 160;
			}
			// Prefer entering from the side facing the source column when distances tie.
			if (dstNode.column > srcNode.column && tp.side === "left") extra -= 4;
			if (dstNode.column < srcNode.column && tp.side === "right") extra -= 4;
			targetCostByState.set(state, { port: tp, extraPenalty: extra });
		}

		// Target bounding centre for admissible Manhattan heuristic.
		const dstCx = dstNode.x + dstNode.w / 2;
		const dstCy = dstNode.y + dstNode.h / 2;
		const heuristic = (xi: number, yi: number) =>
			Math.max(0, Math.abs(xs[xi]! - dstCx) + Math.abs(ys[yi]! - dstCy) - (dstNode.w + dstNode.h)) * 0.2;

		const startSideByState = new Map<number, SystemMapPortSide>();
		for (const sp of srcCandidates) {
			const state = (sp.yi * nx + sp.xi) * 4 + sp.outDir;
			const vKey = sp.yi * nx + sp.xi;
			const owners = portVertexOwners.get(vKey);
			let startCost = Math.max(0, sp.sidePenalty);
			if (owners) {
				if (owners.has(groupKey)) {
					// Sharing the exact departure port with sibling edges of the same `(from, kind)` creates clean fan-out trees.
					startCost = Math.max(0, startCost - 6);
				} else {
					startCost += 170;
				}
			}
			if (dstNode.column > srcNode.column && sp.side === "right") startCost = Math.max(0, startCost - 3);
			if (dstNode.column < srcNode.column && sp.side === "left") startCost = Math.max(0, startCost - 3);

			if (startCost < gScore[state]!) {
				gScore[state] = startCost;
				parentState[state] = -1;
				startSideByState.set(state, sp.side);
				heap.push(state, startCost + heuristic(sp.xi, sp.yi));
			}
		}

		let bestGoalState = -1;
		let bestGoalTotal = Number.POSITIVE_INFINITY;
		let bestToSide: SystemMapPortSide = edge.toSide ?? "left";

		while (heap.size > 0) {
			const top = heap.pop()!;
			if (top.f >= bestGoalTotal) break;
			const state = top.state;
			if (closedStamp[state] === searchStamp) continue;
			closedStamp[state] = searchStamp;

			const curG = gScore[state]!;
			const dir = (state & 3) as 0 | 1 | 2 | 3;
			const cell = state >> 2;
			const xi = cell % nx;
			const yi = (cell - xi) / nx;

			// Check if we arrived at a valid destination port with the required arrival direction
			// (only after moving at least one segment!).
			if (parentState[state] !== -1) {
				const targetMatch = targetCostByState.get(state);
				if (targetMatch) {
					const total = curG + targetMatch.extraPenalty;
					if (total < bestGoalTotal) {
						bestGoalTotal = total;
						bestGoalState = state;
						bestToSide = targetMatch.port.side;
					}
					continue;
				}
			}

			// At the initial port state (`parentState === -1`), force the first step to move outward in `dir`!
			const isFirstStep = parentState[state] === -1;

			for (let nd = 0 as 0 | 1 | 2 | 3; nd < 4; nd = (nd + 1) as 0 | 1 | 2 | 3) {
				if (isFirstStep && nd !== dir) continue;
				if (!isFirstStep && nd === OPP_DIR[dir]) continue;

				const nxi = xi + DX[nd]!;
				const nyi = yi + DY[nd]!;
				if (nxi < 0 || nxi >= nx || nyi < 0 || nyi >= ny) continue;

				// Validate segment walkability & compute weighted cost.
				let segStatus = 0;
				let segLen = 0;
				let segZone = -1;
				let segOwners: Set<string> | undefined;

				if (nd === 0 || nd === 1) {
					const minXi = nd === 0 ? xi : nxi;
					const segIdx = yi * (nx - 1) + minXi;
					segStatus = hSegStatus[segIdx]!;
					segLen = Math.abs(xs[nxi]! - xs[xi]!);
					segZone = hSegZoneOwner[segIdx]!;
					segOwners = hSegOwners.get(segIdx);
				} else {
					const minYi = nd === 2 ? yi : nyi;
					const segIdx = minYi * nx + xi;
					segStatus = vSegStatus[segIdx]!;
					segLen = Math.abs(ys[nyi]! - ys[yi]!);
					segZone = vSegZoneOwner[segIdx]!;
					segOwners = vSegOwners.get(segIdx);
				}

				if (segStatus === -1) continue;
				if (segStatus > 0 && segStatus !== srcTag && segStatus !== dstTag) continue;

				// Prevent grazing through a foreign port vertex on src/dst border unless starting/ending there.
				const nextCell = nyi * nx + nxi;
				const nextState = nextCell * 4 + nd;
				if (segStatus === dstTag && !targetCostByState.has(nextState)) {
					// Allow stepping out of dst halo only if approaching the exact target port state.
					const nxPos = xs[nxi]!;
					const nyPos = ys[nyi]!;
					if (isOnRectBorder(nxPos, nyPos, dstNode)) continue;
				}
				if (segStatus === srcTag && !isFirstStep) continue;

				let stepCost = segLen;

				// Prefer open outer/inter-column gutters over internal alleys, and strongly avoid
				// cutting across unrelated third-party zones so cross-column arcs use outer channels!
				if (segZone !== -1) {
					if (segZone !== srcZoneIdx && segZone !== dstZoneIdx) {
						stepCost += 120 + segLen * 3.4;
					} else if (srcZoneIdx !== dstZoneIdx) {
						stepCost += segLen * 0.52;
					}
				}

				if (segOwners) {
					if (segOwners.has(groupKey) && segOwners.size === 1) {
						stepCost *= 0.25; // Bundle sibling branches onto a shared trunk!
					} else if (!segOwners.has(groupKey)) {
						stepCost += 92 + segLen * 0.65; // Separate distinct edge families into parallel gutter lanes!
					}
				}

				if (!isFirstStep && nd !== dir) {
					stepCost += 42; // Crisp 90-degree bend penalty so routes stay minimal-turn.
				}

				const nextG = curG + stepCost;
				if (nextG < gScore[nextState]!) {
					gScore[nextState] = nextG;
					parentState[nextState] = state;
					heap.push(nextState, nextG + heuristic(nxi, nyi));
				}
			}
		}

		if (bestGoalState !== -1) {
			const chainStates: number[] = [];
			let cur = bestGoalState;
			while (cur !== -1) {
				chainStates.push(cur);
				cur = parentState[cur]!;
			}
			chainStates.reverse();

			const startState = chainStates[0]!;
			const fromSide = startSideByState.get(startState) ?? edge.fromSide ?? "right";

			const gridChain: SystemMapPoint[] = chainStates.map((st) => {
				const cell = st >> 2;
				const xi = cell % nx;
				const yi = (cell - xi) / nx;
				return { x: xs[xi]!, y: ys[yi]! };
			});

			// Record segment and port ownership for subsequent routes.
			for (let i = 0; i < chainStates.length - 1; i++) {
				const cA = chainStates[i]! >> 2;
				const cB = chainStates[i + 1]! >> 2;
				const xiA = cA % nx;
				const yiA = (cA - xiA) / nx;
				const xiB = cB % nx;
				const yiB = (cB - xiB) / nx;
				if (yiA === yiB) {
					const sIdx = yiA * (nx - 1) + Math.min(xiA, xiB);
					let set = hSegOwners.get(sIdx);
					if (!set) {
						set = new Set();
						hSegOwners.set(sIdx, set);
					}
					set.add(groupKey);
				} else {
					const sIdx = Math.min(yiA, yiB) * nx + xiA;
					let set = vSegOwners.get(sIdx);
					if (!set) {
						set = new Set();
						vSegOwners.set(sIdx, set);
					}
					set.add(groupKey);
				}
			}
			const firstCell = chainStates[0]! >> 2;
			const lastCell = chainStates[chainStates.length - 1]! >> 2;
			for (const cKey of [firstCell, lastCell]) {
				let set = portVertexOwners.get(cKey);
				if (!set) {
					set = new Set();
					portVertexOwners.set(cKey, set);
				}
				set.add(groupKey);
			}

			rawResults.set(id, {
				fromSide,
				toSide: bestToSide,
				gridChain,
				waypoints: simplifyOrthogonalPoints(gridChain),
				groupKey,
			});
		} else {
			// Safe orthogonal 3-segment fallback if a custom spec forces impossible port constraints.
			const fallback = buildFallbackOrthogonal(srcNode, dstNode);
			rawResults.set(id, {
				fromSide: fallback.fromSide,
				toSide: fallback.toSide,
				gridChain: fallback.points,
				waypoints: simplifyOrthogonalPoints(fallback.points),
				groupKey,
			});
		}
	}

	// 3. Deduplicate shared trunk segments within the same `(from, kind, active)` group so dashed/translucent
	//    strokes render once along shared buses while still turning smoothly at every branch!
	const drawnUnitSegmentsByTierGroup = new Map<string, Set<string>>();

	return indexedEdges.map((item) => {
		const { edge, id, active } = item;
		const raw = rawResults.get(id)!;
		const kindId = edge.kind ?? "data";
		const style: SystemMapEdgeStyle = edgeStyleById.get(kindId) ?? "solid-thin";
		const tierGroupKey = `${raw.groupKey}::${active ? "1" : "0"}`;
		let seenSegs = drawnUnitSegmentsByTierGroup.get(tierGroupKey);
		if (!seenSegs) {
			seenSegs = new Set();
			drawnUnitSegmentsByTierGroup.set(tierGroupKey, seenSegs);
		}

		const renderChains = extractUndrawnSubchains(raw.gridChain, seenSegs, cornerRadius);
		const pathD = renderChains.map((chain) => buildRoundedOrthogonalPath(chain, cornerRadius)).join(" ");

		return {
			id,
			from: edge.from,
			to: edge.to,
			kind: kindId,
			style,
			bidirectional: edge.bidirectional === true,
			fromSide: raw.fromSide,
			toSide: raw.toSide,
			points: raw.waypoints,
			renderChains,
			pathD,
			active,
			dimmed: focusState.hasFocus && !active,
		};
	});
}

function classifyHorizontalSegment(
	x1: number,
	x2: number,
	y: number,
	nodes: readonly SystemMapNodeLayout[],
	labels: readonly SystemMapRect[],
): number {
	for (const lb of labels) {
		if (y > lb.y && y < lb.y + lb.h && x2 > lb.x && x1 < lb.x + lb.w) {
			return -1;
		}
	}
	let ownerTag = 0;
	for (let i = 0; i < nodes.length; i++) {
		const n = nodes[i]!;
		// Strictly inside or along horizontal top/bottom border of the card -> forbidden.
		if (y >= n.y - 0.1 && y <= n.y + n.h + 0.1 && x2 > n.x + 0.1 && x1 < n.x + n.w - 0.1) {
			return -1;
		}
		// Inside the 4.5px clearance halo around the card:
		if (
			y > n.y - OBSTACLE_HALO_PX &&
			y < n.y + n.h + OBSTACLE_HALO_PX &&
			x2 > n.x - OBSTACLE_HALO_PX &&
			x1 < n.x + n.w + OBSTACLE_HALO_PX
		) {
			// Only permitted if perpendicular to left or right card edge within vertical bounds!
			const validLeftStub = y >= n.y + 4 && y <= n.y + n.h - 4 && x2 <= n.x + 0.1;
			const validRightStub = y >= n.y + 4 && y <= n.y + n.h - 4 && x1 >= n.x + n.w - 0.1;
			if (!validLeftStub && !validRightStub) return -1;
			if (ownerTag !== 0 && ownerTag !== i + 1) return -1;
			ownerTag = i + 1;
		}
	}
	return ownerTag;
}

function classifyVerticalSegment(
	x: number,
	y1: number,
	y2: number,
	nodes: readonly SystemMapNodeLayout[],
	labels: readonly SystemMapRect[],
): number {
	for (const lb of labels) {
		if (x > lb.x && x < lb.x + lb.w && y2 > lb.y && y1 < lb.y + lb.h) {
			return -1;
		}
	}
	let ownerTag = 0;
	for (let i = 0; i < nodes.length; i++) {
		const n = nodes[i]!;
		if (x >= n.x - 0.1 && x <= n.x + n.w + 0.1 && y2 > n.y + 0.1 && y1 < n.y + n.h - 0.1) {
			return -1;
		}
		if (
			x > n.x - OBSTACLE_HALO_PX &&
			x < n.x + n.w + OBSTACLE_HALO_PX &&
			y2 > n.y - OBSTACLE_HALO_PX &&
			y1 < n.y + n.h + OBSTACLE_HALO_PX
		) {
			const validTopStub = x >= n.x + 4 && x <= n.x + n.w - 4 && y2 <= n.y + 0.1;
			const validBottomStub = x >= n.x + 4 && x <= n.x + n.w - 4 && y1 >= n.y + n.h - 0.1;
			if (!validTopStub && !validBottomStub) return -1;
			if (ownerTag !== 0 && ownerTag !== i + 1) return -1;
			ownerTag = i + 1;
		}
	}
	return ownerTag;
}

function findContainingZoneIndex(x: number, y: number, zones: readonly SystemMapZoneLayout[]): number {
	for (let i = 0; i < zones.length; i++) {
		const z = zones[i]!;
		if (x > z.x + 1 && x < z.x + z.w - 1 && y > z.y + 1 && y < z.y + z.h - 1) {
			return i;
		}
	}
	return -1;
}

function ridesZoneHorizontalBorder(x1: number, x2: number, y: number, zones: readonly SystemMapZoneLayout[]): boolean {
	for (const z of zones) {
		if (x2 <= z.x - 2 || x1 >= z.x + z.w + 2) continue;
		if (Math.abs(y - z.y) < 5 || Math.abs(y - (z.y + z.h)) < 5) return true;
	}
	return false;
}

function ridesZoneVerticalBorder(x: number, y1: number, y2: number, zones: readonly SystemMapZoneLayout[]): boolean {
	for (const z of zones) {
		if (y2 <= z.y - 2 || y1 >= z.y + z.h + 2) continue;
		if (Math.abs(x - z.x) < 5 || Math.abs(x - (z.x + z.w)) < 5) return true;
	}
	return false;
}

function isOnRectBorder(x: number, y: number, r: SystemMapRect): boolean {
	const onX = Math.abs(x - r.x) < 0.2 || Math.abs(x - (r.x + r.w)) < 0.2;
	const onY = Math.abs(y - r.y) < 0.2 || Math.abs(y - (r.y + r.h)) < 0.2;
	return (onX && y >= r.y - 0.2 && y <= r.y + r.h + 0.2) || (onY && x >= r.x - 0.2 && x <= r.x + r.w + 0.2);
}

function buildFallbackOrthogonal(
	src: SystemMapNodeLayout,
	dst: SystemMapNodeLayout,
): { fromSide: SystemMapPortSide; toSide: SystemMapPortSide; points: SystemMapPoint[] } {
	const sy = roundHalf(src.y + src.h / 2);
	const dy = roundHalf(dst.y + dst.h / 2);
	if (dst.x >= src.x + src.w) {
		const sx = roundHalf(src.x + src.w);
		const dx = roundHalf(dst.x);
		const midX = roundHalf((sx + dx) / 2);
		return {
			fromSide: "right",
			toSide: "left",
			points: [
				{ x: sx, y: sy },
				{ x: midX, y: sy },
				{ x: midX, y: dy },
				{ x: dx, y: dy },
			],
		};
	}
	const sx = roundHalf(src.x);
	const dx = roundHalf(dst.x + dst.w);
	const midX = roundHalf(Math.min(sx, dx) - 18);
	return {
		fromSide: "left",
		toSide: "right",
		points: [
			{ x: sx, y: sy },
			{ x: midX, y: sy },
			{ x: midX, y: dy },
			{ x: dx, y: dy },
		],
	};
}

/** Collapse consecutive collinear points into minimal corner waypoints. */
export function simplifyOrthogonalPoints(points: readonly SystemMapPoint[]): SystemMapPoint[] {
	if (points.length <= 2) return [...points];
	const out: SystemMapPoint[] = [points[0]!];
	for (let i = 1; i < points.length - 1; i++) {
		const prev = out[out.length - 1]!;
		const cur = points[i]!;
		const next = points[i + 1]!;
		if (Math.abs(cur.x - prev.x) < 0.05 && Math.abs(cur.y - prev.y) < 0.05) continue;
		const sameX = Math.abs(prev.x - cur.x) < 0.05 && Math.abs(cur.x - next.x) < 0.05;
		const sameY = Math.abs(prev.y - cur.y) < 0.05 && Math.abs(cur.y - next.y) < 0.05;
		if (!sameX && !sameY) {
			out.push(cur);
		}
	}
	const last = points[points.length - 1]!;
	const tail = out[out.length - 1]!;
	if (Math.abs(last.x - tail.x) >= 0.05 || Math.abs(last.y - tail.y) >= 0.05) {
		out.push(last);
	}
	return out;
}

function extractUndrawnSubchains(
	gridChain: readonly SystemMapPoint[],
	seenSegs: Set<string>,
	cornerRadius: number,
): SystemMapPoint[][] {
	if (gridChain.length < 2) return [];
	const chains: SystemMapPoint[][] = [];
	let current: SystemMapPoint[] | null = null;
	let currentStartIdx = 0;

	const flushChain = (endIdx: number) => {
		if (!current || current.length < 2) {
			current = null;
			return;
		}
		// Prepend a `cornerRadius` tangent lead-in when branching off an already-drawn trunk segment
		// so branches peel off with a smooth quadratic fillet and straight continuations leave zero gap.
		if (currentStartIdx > 0) {
			const prev = gridChain[currentStartIdx - 1]!;
			const junc = gridChain[currentStartIdx]!;
			const dx = junc.x - prev.x;
			const dy = junc.y - prev.y;
			const len = Math.hypot(dx, dy);
			if (len > 0.5) {
				const lead = Math.min(cornerRadius, len);
				current.unshift({
					x: junc.x - (dx / len) * lead,
					y: junc.y - (dy / len) * lead,
				});
			}
		}
		// Mirror lead-out when merging onto an already-drawn trunk segment ahead.
		if (endIdx < gridChain.length - 1) {
			const junc = gridChain[endIdx]!;
			const after = gridChain[endIdx + 1]!;
			const dx = after.x - junc.x;
			const dy = after.y - junc.y;
			const len = Math.hypot(dx, dy);
			if (len > 0.5) {
				const lead = Math.min(cornerRadius, len);
				current.push({
					x: junc.x + (dx / len) * lead,
					y: junc.y + (dy / len) * lead,
				});
			}
		}
		chains.push(simplifyOrthogonalPoints(current));
		current = null;
	};

	for (let i = 0; i < gridChain.length - 1; i++) {
		const a = gridChain[i]!;
		const b = gridChain[i + 1]!;
		const key =
			a.x < b.x || (a.x === b.x && a.y <= b.y) ? `${a.x},${a.y}->${b.x},${b.y}` : `${b.x},${b.y}->${a.x},${a.y}`;
		if (seenSegs.has(key)) {
			flushChain(i);
			continue;
		}
		seenSegs.add(key);
		if (!current) {
			currentStartIdx = i;
			current = [a, b];
		} else {
			current.push(b);
		}
	}
	flushChain(gridChain.length - 1);
	return chains;
}

/** Convert orthogonal waypoints into an SVG path with rounded right-angle quadratic corners. */
export function buildRoundedOrthogonalPath(waypoints: readonly SystemMapPoint[], radius = 7): string {
	const pts = simplifyOrthogonalPoints(waypoints);
	if (pts.length === 0) return "";
	if (pts.length === 1) return `M ${fmt(pts[0]!.x)} ${fmt(pts[0]!.y)}`;
	if (pts.length === 2) {
		return `M ${fmt(pts[0]!.x)} ${fmt(pts[0]!.y)} L ${fmt(pts[1]!.x)} ${fmt(pts[1]!.y)}`;
	}

	const cmds: string[] = [`M ${fmt(pts[0]!.x)} ${fmt(pts[0]!.y)}`];
	for (let i = 1; i < pts.length - 1; i++) {
		const prev = pts[i - 1]!;
		const cur = pts[i]!;
		const next = pts[i + 1]!;

		const dx1 = cur.x - prev.x;
		const dy1 = cur.y - prev.y;
		const len1 = Math.hypot(dx1, dy1);

		const dx2 = next.x - cur.x;
		const dy2 = next.y - cur.y;
		const len2 = Math.hypot(dx2, dy2);

		const r = Math.min(radius, len1 * 0.46, len2 * 0.46);
		if (r < 0.75) {
			cmds.push(`L ${fmt(cur.x)} ${fmt(cur.y)}`);
			continue;
		}

		const inX = cur.x - (dx1 / len1) * r;
		const inY = cur.y - (dy1 / len1) * r;
		const outX = cur.x + (dx2 / len2) * r;
		const outY = cur.y + (dy2 / len2) * r;

		cmds.push(`L ${fmt(inX)} ${fmt(inY)}`);
		cmds.push(`Q ${fmt(cur.x)} ${fmt(cur.y)} ${fmt(outX)} ${fmt(outY)}`);
	}
	const end = pts[pts.length - 1]!;
	cmds.push(`L ${fmt(end.x)} ${fmt(end.y)}`);
	return cmds.join(" ");
}

/** Build an open chevron arrowhead SVG path landing at `tip` along unit vector `(ux, uy)`. */
export function buildChevronArrowPath(tip: SystemMapPoint, prev: SystemMapPoint, size = 4.5): string {
	const dx = tip.x - prev.x;
	const dy = tip.y - prev.y;
	const len = Math.hypot(dx, dy);
	if (len < 0.01) return "";
	const ux = dx / len;
	const uy = dy / len;
	const px = -uy;
	const py = ux;
	const bx = tip.x - ux * size;
	const by = tip.y - uy * size;
	const w = size * 0.78;
	return `M ${fmt(bx + px * w)} ${fmt(by + py * w)} L ${fmt(tip.x)} ${fmt(tip.y)} L ${fmt(bx - px * w)} ${fmt(by - py * w)}`;
}

function roundHalf(n: number): number {
	return Math.round(n * 2) / 2;
}

function fmt(n: number): string {
	const r = Math.round(n * 100) / 100;
	return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/\.?0+$/, "");
}

class MinStateHeap {
	private states: number[] = [];
	private priorities: number[] = [];

	get size(): number {
		return this.states.length;
	}

	clear(): void {
		this.states.length = 0;
		this.priorities.length = 0;
	}

	push(state: number, f: number): void {
		let idx = this.states.length;
		this.states.push(state);
		this.priorities.push(f);
		while (idx > 0) {
			const parent = (idx - 1) >> 1;
			if (this.priorities[parent]! <= f) break;
			this.states[idx] = this.states[parent]!;
			this.priorities[idx] = this.priorities[parent]!;
			idx = parent;
		}
		this.states[idx] = state;
		this.priorities[idx] = f;
	}

	pop(): { state: number; f: number } | undefined {
		const n = this.states.length;
		if (n === 0) return undefined;
		const topState = this.states[0]!;
		const topF = this.priorities[0]!;
		const lastState = this.states.pop()!;
		const lastF = this.priorities.pop()!;
		if (n > 1) {
			let idx = 0;
			const half = (n - 1) >> 1;
			while (idx < half) {
				let best = (idx << 1) + 1;
				const right = best + 1;
				if (right < n - 1 && this.priorities[right]! < this.priorities[best]!) {
					best = right;
				}
				if (lastF <= this.priorities[best]!) break;
				this.states[idx] = this.states[best]!;
				this.priorities[idx] = this.priorities[best]!;
				idx = best;
			}
			this.states[idx] = lastState;
			this.priorities[idx] = lastF;
		}
		return { state: topState, f: topF };
	}
}
