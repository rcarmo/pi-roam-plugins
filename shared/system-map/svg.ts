import {
	buildChevronArrowPath,
	estimateTextWidth,
	layoutSystemMap,
	type SystemMapEdgeLayout,
	type SystemMapLayout,
	type SystemMapNodeLayout,
	type SystemMapRect,
} from "./layout.ts";
import type { SystemMapChartSpec, SystemMapEdgeStyle, SystemMapFocus, SystemMapSpec } from "./schema.ts";

export type SystemMapThemeMode = "dark" | "light" | "auto";

export interface RenderSystemMapSvgOptions {
	readonly focus?: SystemMapFocus | null;
	readonly theme?: SystemMapThemeMode;
	readonly includeBackground?: boolean;
	readonly includeChrome?: boolean;
	readonly idPrefix?: string;
}

const DARK_VARS = `
	--sm-bg: #161616;
	--sm-dot: #292929;
	--sm-chrome-bg: #1c1c1c;
	--sm-chrome-border: #303030;
	--sm-zone-bg: rgba(27, 27, 27, 0.72);
	--sm-zone-border: #2d2d2d;
	--sm-card-bg: #222222;
	--sm-card-active-bg: #262626;
	--sm-card-border: #333333;
	--sm-card-selected-border: #b8b8b8;
	--sm-text-strong: #f2f2f2;
	--sm-text-body: #b0b0b0;
	--sm-text-muted: #787878;
	--sm-text-note: #d8d8d8;
	--sm-edge-strong: #ededed;
	--sm-edge-thin: #9e9e9e;
	--sm-edge-signal: #cfcfcf;
	--sm-edge-request: #d4d4d4;
	--sm-edge-dim: #3d3d3d;
	--sm-chart-line: #7a7a7a;
	--sm-chart-line-active: #9e9e9e;
	--sm-chart-base: #353535;
	--sm-warn: #d8a23b;
	--sm-warn-border: rgba(216, 162, 59, 0.52);
	--sm-offline: #b4554f;
`;

const LIGHT_VARS = `
	--sm-bg: #f6f6f4;
	--sm-dot: #dedede;
	--sm-chrome-bg: #ffffff;
	--sm-chrome-border: #d8d8d4;
	--sm-zone-bg: rgba(255, 255, 255, 0.76);
	--sm-zone-border: #dcdcd7;
	--sm-card-bg: #ffffff;
	--sm-card-active-bg: #ffffff;
	--sm-card-border: #dcdcd6;
	--sm-card-selected-border: #1f2328;
	--sm-text-strong: #17191c;
	--sm-text-body: #4b5158;
	--sm-text-muted: #767d86;
	--sm-text-note: #23272d;
	--sm-edge-strong: #1b1f24;
	--sm-edge-thin: #68707a;
	--sm-edge-signal: #323840;
	--sm-edge-request: #323840;
	--sm-edge-dim: #cfd3d8;
	--sm-chart-line: #7b838d;
	--sm-chart-line-active: #3d444d;
	--sm-chart-base: #e2e4e8;
	--sm-warn: #b57614;
	--sm-warn-border: rgba(181, 118, 20, 0.55);
	--sm-offline: #b4443e;
`;

function buildThemeCss(prefix: string, theme: SystemMapThemeMode): string {
	const rootSel = `#${prefix}`;
	const themeBlock =
		theme === "dark"
			? `${rootSel} { color-scheme: dark; ${DARK_VARS} }`
			: theme === "light"
				? `${rootSel} { color-scheme: light; ${LIGHT_VARS} }`
				: `${rootSel} { color-scheme: light dark; ${LIGHT_VARS} }
@media (prefers-color-scheme: dark) { ${rootSel} { ${DARK_VARS} } }`;

	return `${themeBlock}
${rootSel} {
	font-family: var(--semantic-font-family-ui, "Niphra Sans", "Helvetica Neue", Arial, sans-serif);
	user-select: none;
}
${rootSel} .sm-zone {
	fill: var(--sm-zone-bg);
	stroke: var(--sm-zone-border);
	stroke-width: 1;
}
${rootSel} .sm-zone-offline {
	stroke-dasharray: 4 4;
}
${rootSel} .sm-zone-title {
	fill: var(--sm-text-strong);
	font-size: 13px;
	font-weight: 600;
}
${rootSel} .sm-zone-meta {
	fill: var(--sm-text-muted);
	font-size: 11.5px;
	font-weight: 450;
}
${rootSel} .sm-sec-label {
	fill: var(--sm-text-muted);
	font-size: 11px;
	font-weight: 450;
}
${rootSel} .sm-card-group {
	transition: opacity 140ms ease;
}
${rootSel} .sm-dim {
	opacity: 0.36;
}
${rootSel} .sm-zone-dim {
	opacity: 0.55;
}
${rootSel} .sm-card {
	fill: var(--sm-card-bg);
	stroke: var(--sm-card-border);
	stroke-width: 1;
}
${rootSel} .sm-card-active {
	fill: var(--sm-card-active-bg);
}
${rootSel} .sm-card-selected {
	fill: var(--sm-card-active-bg);
	stroke: var(--sm-card-selected-border);
	stroke-width: 1.35;
}
${rootSel} .sm-card-warn {
	stroke: var(--sm-warn-border);
	stroke-width: 1.15;
}
${rootSel} .sm-card-title {
	fill: var(--sm-text-strong);
	font-size: 12.5px;
	font-weight: 600;
}
${rootSel} .sm-card-sub {
	fill: var(--sm-text-body);
	font-size: 11px;
	font-weight: 430;
}
${rootSel} .sm-card-note {
	fill: var(--sm-text-note);
	font-size: 10.5px;
	font-weight: 500;
}
${rootSel} .sm-edge {
	fill: none;
	stroke-linecap: round;
	stroke-linejoin: round;
}
${rootSel} .sm-edge-solid-strong {
	stroke: var(--sm-edge-strong);
	stroke-width: 1.95;
}
${rootSel} .sm-edge-solid-thin {
	stroke: var(--sm-edge-thin);
	stroke-width: 1.15;
}
${rootSel} .sm-edge-dashed {
	stroke: var(--sm-edge-signal);
	stroke-width: 1.45;
	stroke-dasharray: 5.5 3.8;
}
${rootSel} .sm-edge-dotted {
	stroke: var(--sm-edge-request);
	stroke-width: 1.5;
	stroke-dasharray: 1.5 3.2;
}
${rootSel} .sm-edge-dim {
	stroke: var(--sm-edge-dim);
	opacity: 0.58;
}
${rootSel} .sm-arrow-solid-strong {
	fill: none;
	stroke: var(--sm-edge-strong);
	stroke-width: 1.65;
	stroke-linecap: round;
	stroke-linejoin: round;
}
${rootSel} .sm-arrow-solid-thin {
	fill: none;
	stroke: var(--sm-edge-thin);
	stroke-width: 1.15;
	stroke-linecap: round;
	stroke-linejoin: round;
}
${rootSel} .sm-arrow-dashed {
	fill: none;
	stroke: var(--sm-edge-signal);
	stroke-width: 1.35;
	stroke-linecap: round;
	stroke-linejoin: round;
}
${rootSel} .sm-arrow-dotted {
	fill: none;
	stroke: var(--sm-edge-request);
	stroke-width: 1.35;
	stroke-linecap: round;
	stroke-linejoin: round;
}
${rootSel} .sm-arrow-dim {
	stroke: var(--sm-edge-dim);
	opacity: 0.58;
}`;
}

/** Render a `SystemMapSpec` directly into a standalone, theme-aware `<svg>` document string. */
export function renderSystemMapSvg(spec: SystemMapSpec, options: RenderSystemMapSvgOptions = {}): string {
	const layout = layoutSystemMap(spec, { focus: options.focus });
	return renderSystemMapLayoutSvg(layout, options);
}

/** Render a precomputed `SystemMapLayout` into a standalone `<svg>` document string. */
export function renderSystemMapLayoutSvg(layout: SystemMapLayout, options: RenderSystemMapSvgOptions = {}): string {
	const theme = options.theme ?? "auto";
	const includeBackground = options.includeBackground ?? true;
	const includeChrome = options.includeChrome ?? false;
	const prefix = sanitizeSvgId(options.idPrefix ?? "sm-root");
	const dotPatternId = `${prefix}-dots`;

	const headerOffset = includeChrome && (layout.headline || layout.loops.length > 0) ? 84 : 0;
	const footerOffset = includeChrome ? 46 : 0;
	const svgW = layout.width;
	const svgH = layout.height + headerOffset + footerOffset;

	const parts: string[] = [];
	parts.push(
		`<svg id="${prefix}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="${escAttr(layout.headline ?? "System Map")}">`,
	);
	parts.push(`<defs>`);
	parts.push(`<style>${buildThemeCss(prefix, theme)}</style>`);
	if (includeBackground) {
		parts.push(
			`<pattern id="${dotPatternId}" width="18" height="18" patternUnits="userSpaceOnUse"><circle cx="9" cy="9" r="0.9" fill="var(--sm-dot)" /></pattern>`,
		);
	}
	parts.push(`</defs>`);

	if (includeBackground) {
		parts.push(`<rect x="0" y="0" width="${svgW}" height="${svgH}" fill="var(--sm-bg)" />`);
		parts.push(
			`<rect x="0" y="${headerOffset}" width="${svgW}" height="${svgH - headerOffset}" fill="url(#${dotPatternId})" />`,
		);
	}

	if (headerOffset > 0) {
		parts.push(renderStaticHeaderSvg(layout, svgW));
	}

	parts.push(`<g transform="translate(0, ${headerOffset})">`);

	// 1. Zones & section headings
	for (const zone of layout.zones) {
		const zoneClasses = ["sm-zone"];
		if (zone.status === "offline") zoneClasses.push("sm-zone-offline");
		if (zone.dimmed) zoneClasses.push("sm-zone-dim");
		parts.push(`<g data-zone-id="${escAttr(zone.id)}">`);
		parts.push(
			`<rect class="${zoneClasses.join(" ")}" x="${zone.x}" y="${zone.y}" width="${zone.w}" height="${zone.h}" rx="12" />`,
		);
		const titleClass = zone.dimmed ? "sm-zone-title sm-dim" : "sm-zone-title";
		parts.push(`<text class="${titleClass}" x="${zone.x + 15}" y="${zone.y + 25}">${escXml(zone.title)}</text>`);
		if (zone.meta) {
			parts.push(
				`<text class="sm-zone-meta" x="${zone.x + zone.w - 15}" y="${zone.y + 25}" text-anchor="end">${escXml(zone.meta)}</text>`,
			);
		}
		for (const sec of zone.sections) {
			if (sec.label) {
				const secClass = zone.dimmed ? "sm-sec-label sm-dim" : "sm-sec-label";
				parts.push(`<text class="${secClass}" x="${sec.labelX}" y="${sec.labelY}">${escXml(sec.label)}</text>`);
			}
		}
		parts.push(`</g>`);
	}

	// 2. Dimmed background connectors first, then active foreground connectors
	const dimmedEdges = layout.edges.filter((e) => e.dimmed);
	const activeEdges = layout.edges.filter((e) => !e.dimmed);
	parts.push(`<g data-layer="edges-dim">`);
	for (const edge of dimmedEdges) {
		parts.push(renderEdgeSvg(edge));
	}
	parts.push(`</g>`);

	// 3. Node cards
	parts.push(`<g data-layer="nodes">`);
	for (const node of layout.nodes) {
		parts.push(renderNodeSvg(node));
	}
	parts.push(`</g>`);

	// 4. Active foreground connectors above dimmed chrome so focal paths read cleanly
	parts.push(`<g data-layer="edges-active">`);
	for (const edge of activeEdges) {
		parts.push(renderEdgeSvg(edge));
	}
	parts.push(`</g>`);

	parts.push(`</g>`);

	if (footerOffset > 0) {
		parts.push(renderStaticLegendSvg(layout, svgW, svgH - 38));
	}

	parts.push(`</svg>`);
	return parts.join("\n");
}

function renderNodeSvg(node: SystemMapNodeLayout): string {
	const groupClasses = ["sm-card-group"];
	// Preserve subtle warning outline visibility even when another loop is focused.
	const cardClasses = ["sm-card"];
	if (node.selected) {
		cardClasses.push("sm-card-selected");
	} else if (node.active) {
		cardClasses.push("sm-card-active");
	}
	if (node.status === "warning" && !node.selected) {
		cardClasses.push("sm-card-warn");
	}
	if (node.dimmed) {
		groupClasses.push("sm-dim");
	}

	const parts: string[] = [];
	parts.push(`<g class="${groupClasses.join(" ")}" data-node-id="${escAttr(node.id)}">`);
	parts.push(
		`<rect class="${cardClasses.join(" ")}" x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="8" />`,
	);

	// Prefix glyph
	const gx = node.x + 16;
	const gy = node.y + 18.5;
	parts.push(renderNodeGlyphSvg(node, gx, gy));

	// Wrapped title
	let textY = node.y + 22.5;
	const titleX = node.x + 26;
	for (let i = 0; i < node.titleLines.length; i++) {
		parts.push(`<text class="sm-card-title" x="${titleX}" y="${textY}">${escXml(node.titleLines[i]!)}</text>`);
		if (i < node.titleLines.length - 1) textY += 16;
	}

	// Wrapped subtitle
	if (node.subtitleLines.length > 0) {
		textY += 16.5;
		for (let i = 0; i < node.subtitleLines.length; i++) {
			parts.push(
				`<text class="sm-card-sub" x="${node.x + 12}" y="${textY}">${escXml(node.subtitleLines[i]!)}</text>`,
			);
			if (i < node.subtitleLines.length - 1) textY += 14.5;
		}
	}

	// Wrapped action/callout note
	if (node.noteLines.length > 0) {
		textY += 17;
		for (let i = 0; i < node.noteLines.length; i++) {
			parts.push(`<text class="sm-card-note" x="${node.x + 12}" y="${textY}">${escXml(node.noteLines[i]!)}</text>`);
			if (i < node.noteLines.length - 1) textY += 14;
		}
	}

	// Inline chart
	if (node.chart && node.chartRect) {
		parts.push(renderChartSvg(node.chart, node.chartRect, node.active && !node.dimmed, node.status));
	}

	parts.push(`</g>`);
	return parts.join("");
}

function renderNodeGlyphSvg(node: SystemMapNodeLayout, cx: number, cy: number): string {
	const color =
		node.status === "warning"
			? "var(--sm-warn)"
			: node.status === "offline" || node.kind === "stopped"
				? "var(--sm-offline)"
				: node.selected || (node.active && !node.dimmed)
					? "var(--sm-text-strong)"
					: "var(--sm-text-muted)";

	switch (node.kind) {
		case "endpoint":
			return `<circle cx="${cx}" cy="${cy}" r="3.1" fill="none" stroke="${color}" stroke-width="1.3" />`;
		case "store":
			return `<rect x="${cx - 3.6}" y="${cy - 3.6}" width="7.2" height="7.2" rx="1.5" fill="none" stroke="${color}" stroke-width="1.25" />`;
		case "stopped":
			return `<rect x="${cx - 3.2}" y="${cy - 3.2}" width="6.4" height="6.4" rx="1.1" fill="${color}" />`;
		default:
			return `<circle cx="${cx}" cy="${cy}" r="3.2" fill="${color}" />`;
	}
}

function renderChartSvg(chart: SystemMapChartSpec, rect: SystemMapRect, active: boolean, status: string): string {
	const stroke =
		status === "warning" ? "var(--sm-warn)" : active ? "var(--sm-chart-line-active)" : "var(--sm-chart-line)";
	const baseY = fmt(rect.y + rect.h - 1);
	const x1 = fmt(rect.x);
	const x2 = fmt(rect.x + rect.w);

	if (chart.type === "threshold") {
		const ratio = Math.max(0.15, Math.min(0.85, chart.level ?? 0.45));
		const lineY = fmt(rect.y + rect.h * (1 - ratio));
		return [
			`<line x1="${x1}" y1="${lineY}" x2="${x2}" y2="${lineY}" stroke="${stroke}" stroke-width="1" stroke-dasharray="2.5 3" opacity="0.7" />`,
			`<line x1="${x1}" y1="${baseY}" x2="${x2}" y2="${baseY}" stroke="var(--sm-chart-base)" stroke-width="1" />`,
		].join("");
	}

	const vals = chart.values;
	if (!vals?.length) return "";
	if (vals.length === 1 && chart.type === "sparkline")
		return `<circle cx="${fmt(rect.x + rect.w - 2)}" cy="${fmt(rect.y + rect.h / 2)}" r="2" fill="${stroke}"><title>${fmt(vals[0]!)}</title></circle>`;
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	for (const v of vals) {
		if (v < min) min = v;
		if (v > max) max = v;
	}
	const span = max - min > 1e-6 ? max - min : 1;

	if (chart.type === "bars") {
		const n = vals.length;
		const gap = Math.min(2.5, (rect.w / n) * 0.25);
		const bw = (rect.w - gap * (n - 1)) / n;
		const bars: string[] = [];
		for (let i = 0; i < n; i++) {
			const norm = Math.max(0.08, (vals[i]! - min) / span);
			const bh = Math.max(2, norm * (rect.h - 4));
			const bx = rect.x + i * (bw + gap);
			const by = rect.y + rect.h - 2 - bh;
			bars.push(
				`<rect x="${fmt(bx)}" y="${fmt(by)}" width="${fmt(bw)}" height="${fmt(bh)}" rx="1" fill="${stroke}" opacity="0.78" />`,
			);
		}
		bars.push(
			`<line x1="${x1}" y1="${baseY}" x2="${x2}" y2="${baseY}" stroke="var(--sm-chart-base)" stroke-width="1" />`,
		);
		return bars.join("");
	}

	// Default: sparkline
	const plotTop = rect.y + 2;
	const plotH = Math.max(8, rect.h - 5);
	const pts: string[] = [];
	for (let i = 0; i < vals.length; i++) {
		const px = rect.x + (i / (vals.length - 1)) * rect.w;
		const norm = (vals[i]! - min) / span;
		const py = plotTop + (1 - norm) * plotH;
		pts.push(`${fmt(px)},${fmt(py)}`);
	}

	const out: string[] = [];
	if (chart.level !== undefined) {
		const lvlNorm = Math.max(0, Math.min(1, (chart.level - min) / span));
		const ly = fmt(plotTop + (1 - lvlNorm) * plotH);
		out.push(
			`<line x1="${x1}" y1="${ly}" x2="${x2}" y2="${ly}" stroke="var(--sm-chart-base)" stroke-width="1" stroke-dasharray="2.5 3" />`,
		);
	}
	out.push(
		`<line x1="${x1}" y1="${baseY}" x2="${x2}" y2="${baseY}" stroke="var(--sm-chart-base)" stroke-width="1" />`,
	);
	out.push(
		`<polyline points="${pts.join(" ")}" fill="none" stroke="${stroke}" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />`,
	);
	return out.join("");
}

function renderEdgeSvg(edge: SystemMapEdgeLayout): string {
	const strokeClasses = ["sm-edge", `sm-edge-${edge.style}`];
	const arrowClasses = [`sm-arrow-${edge.style}`];
	if (edge.dimmed) {
		strokeClasses.push("sm-edge-dim");
		arrowClasses.push("sm-arrow-dim");
	}

	const parts: string[] = [`<g data-edge-id="${escAttr(edge.id)}">`];
	if (edge.pathD) {
		parts.push(`<path class="${strokeClasses.join(" ")}" d="${edge.pathD}" />`);
	}
	if (edge.points.length >= 2) {
		const tip = edge.points[edge.points.length - 1]!;
		const prev = edge.points[edge.points.length - 2]!;
		const arrowD = buildChevronArrowPath(tip, prev, 4.6);
		if (arrowD) {
			parts.push(`<path class="${arrowClasses.join(" ")}" d="${arrowD}" />`);
		}
		if (edge.bidirectional) {
			const startTip = edge.points[0]!;
			const startNext = edge.points[1]!;
			const backD = buildChevronArrowPath(startTip, startNext, 4.6);
			if (backD) {
				parts.push(`<path class="${arrowClasses.join(" ")}" d="${backD}" />`);
			}
		}
	}
	parts.push(`</g>`);
	return parts.join("");
}

function renderStaticHeaderSvg(layout: SystemMapLayout, width: number): string {
	const parts: string[] = [];
	parts.push(`<rect x="0" y="0" width="${width}" height="80" fill="var(--sm-bg)" />`);
	parts.push(`<line x1="0" y1="80" x2="${width}" y2="80" stroke="var(--sm-zone-border)" stroke-width="1" />`);

	let cursorX = 32;
	if (layout.headline) {
		parts.push(
			`<text x="${cursorX}" y="30" fill="var(--sm-text-strong)" font-size="20" font-weight="600">${escXml(layout.headline)}</text>`,
		);
		cursorX += layout.headline.length * 10.8 + 26;
	}
	if (layout.alert) {
		const dotColor =
			layout.alert.status === "offline"
				? "var(--sm-offline)"
				: layout.alert.status === "active"
					? "var(--sm-text-strong)"
					: "var(--sm-warn)";
		parts.push(`<circle cx="${cursorX}" cy="24.5" r="3.2" fill="${dotColor}" />`);
		parts.push(
			`<text x="${cursorX + 10}" y="29" fill="var(--sm-text-strong)" font-size="13.5" font-weight="500">${escXml(layout.alert.text)}</text>`,
		);
	}
	if (layout.loops.length > 0) {
		parts.push(
			`<text x="32" y="50" fill="var(--sm-text-muted)" font-size="11" font-weight="500">${escXml(layout.loopPrompt)}</text>`,
		);
		let lx = 38;
		for (const loop of layout.loops) {
			const isSelected = layout.focus?.loop === loop.id;
			const fill = isSelected ? "var(--sm-text-strong)" : "var(--sm-text-body)";
			const weight = isSelected ? "600" : "450";
			parts.push(
				`<text x="${lx}" y="68" fill="${fill}" font-size="12" font-weight="${weight}">${escXml(loop.label)}</text>`,
			);
			lx += loop.label.length * 6.9 + 18;
			if (lx > width - 60) break;
		}
	}
	return parts.join("");
}

function renderStaticLegendSvg(layout: SystemMapLayout, width: number, y: number): string {
	const itemWidths = layout.edgeKinds.map((k) => Math.ceil(22 + estimateTextWidth(k.label, 11.5) + 16));
	const pillW = Math.max(
		120,
		itemWidths.reduce((a, b) => a + b, 10),
	);
	const pillX = Math.max(16, width - pillW - 28);
	const parts: string[] = [];
	parts.push(
		`<rect x="${pillX}" y="${y}" width="${pillW}" height="30" rx="8" fill="var(--sm-chrome-bg)" stroke="var(--sm-chrome-border)" stroke-width="1" />`,
	);
	let cx = pillX + 12;
	const midY = y + 15;
	for (let i = 0; i < layout.edgeKinds.length; i++) {
		const kind = layout.edgeKinds[i]!;
		parts.push(renderLegendSampleSvg(kind.style, cx, midY));
		parts.push(
			`<text x="${cx + 21}" y="${midY + 4}" fill="var(--sm-text-body)" font-size="11.5" font-weight="500">${escXml(kind.label)}</text>`,
		);
		cx += itemWidths[i]!;
	}
	return parts.join("");
}

function renderLegendSampleSvg(style: SystemMapEdgeStyle, x: number, y: number): string {
	return `<line class="sm-edge sm-edge-${style}" x1="${x}" y1="${y}" x2="${x + 15}" y2="${y}" />`;
}

function sanitizeSvgId(raw: string): string {
	return raw.replace(/[^a-zA-Z0-9_-]/g, "-") || "sm-root";
}

function escXml(str: string): string {
	return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function escAttr(str: string): string {
	return escXml(str).replace(/'/g, "&#39;");
}

function fmt(n: number): string {
	const r = Math.round(n * 100) / 100;
	return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/\.?0+$/, "");
}
