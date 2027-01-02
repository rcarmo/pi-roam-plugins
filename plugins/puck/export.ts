import { cardShell, childSlot, layerBox, layoutCss, layoutOf } from "./layout.ts";
import { type Artboard, artboard, type Design, findNode, type Node, type Patch, resolvePaint } from "./model.ts";
import { svgImageSource } from "./svg.ts";

const escapeHtml = (text: string) =>
	text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const css = (value: string | number | undefined, name: string, unit = "") =>
	value === undefined || value === "" ? "" : `${name}:${value}${unit};`;

export const MAX_HTML = 384 * 1024;

/** An offline, non-interactive visual export. Its controls are HTML equivalents of the Pi-native canvas widgets. */
export function renderHtml(design: Design, boardId?: string, nodeId?: string): string {
	if (nodeId && !boardId) throw new Error("An artboard is required when you specify a layer.");
	function node(n: Node, flow = false): string {
		const p = n.props;
		if (p.hidden) return "";
		const ui = n.type === "Button" || n.type === "Input" || n.type === "Switch" || n.type === "Checkbox";
		const color = resolvePaint(design, p.ink);
		const fill = resolvePaint(design, p.fill);
		const border = resolvePaint(design, p.border);
		const layout = layoutOf(p);
		const paint =
			css(p.opacity, "opacity") +
			css(fill || (n.type === "Rectangle" || n.type === "Ellipse" ? "#4682b4" : undefined), "background") +
			css(color, "color") +
			css(n.type === "Ellipse" ? "50%" : p.radius !== undefined ? `${p.radius}px` : undefined, "border-radius") +
			(border ? `border:${p.borderWidth ?? 1}px solid ${border};` : "") +
			css(p.fontSize, "font-size", "px") +
			css(p.bold ? "700" : undefined, "font-weight") +
			css(p.shadow ? "0 2px 6px #0004" : undefined, "box-shadow");
		const label = escapeHtml(p.text ?? p.name);
		const details = escapeHtml(p.detail ?? "");
		const children = p.children?.map((child) => node(child, layout !== "free")).join("");
		let inside = label;
		if (children !== undefined) {
			const slot = `<div data-puck-slot="${escapeHtml(p.id)}" style="${escapeHtml(layoutCss(childSlot(p)))}">${children}</div>`;
			inside = n.type === "Card" ? `<div style="${escapeHtml(layoutCss(cardShell) + paint)}">${slot}</div>` : slot;
		} else if (n.type === "Rectangle" || n.type === "Ellipse") inside = "";
		else if (n.type === "Divider") inside = "<hr>";
		else if (n.type === "Heading") inside = `<strong>${label}</strong>`;
		else if (n.type === "Svg" && p.svg)
			inside = `<img alt="${escapeHtml(p.name)}" src="${escapeHtml(svgImageSource(p.svg))}">`;
		else if (n.type === "Button") inside = `<span class="control ${p.hierarchy ?? "secondary"}">${label}</span>`;
		else if (n.type === "Input") inside = `<span>${label}</span><span class="control">${details}</span>`;
		else if (n.type === "Switch" || n.type === "Checkbox")
			inside = `<span>${p.checked ? "&#x2611;" : "&#x2610;"} ${label}</span>`;
		else if (n.type === "MetricGrid") inside = `<dl><dt>${label}</dt><dd>${details}</dd></dl>`;
		else if (n.type === "TargetPicker") inside = `<span class="control">${label} &#x25be;</span>`;
		else if (n.type === "ZoomStrip") inside = "<span class=control>− &nbsp; 100% &nbsp; + &nbsp; Fit</span>";
		else if (n.type === "Sparkline") {
			const samples = (p.values ?? "3,5,4,8").split(",").map(Number);
			const max = Math.max(...samples),
				min = Math.min(...samples);
			const points = samples
				.map((v, i) => `${(i * 100) / (samples.length - 1)},${95 - (90 * (v - min)) / (max - min || 1)}`)
				.join(" ");
			inside = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${points}" fill="none" stroke="currentColor" vector-effect="non-scaling-stroke"/></svg>`;
		}
		const base = layoutCss(layerBox(p, flow)) + (n.type === "Card" ? "" : paint);
		return `<div data-puck-node="${escapeHtml(p.id)}"${ui ? " class=ui" : ""} style="${escapeHtml(base)}">${inside}</div>`;
	}
	const boards = boardId ? [artboard(design, boardId)] : design.artboards;
	const scene = (b: Artboard) => {
		const selected = nodeId ? findNode(b, nodeId).node : undefined;
		const { width, height } = selected?.props ?? b;
		const content = selected
			? node({ ...selected, props: { ...selected.props, x: 0, y: 0 } })
			: b.data.content.map((item) => node(item)).join("");
		return `<section><h2>${escapeHtml(selected?.props.name ?? b.name)}</h2><div data-puck-artboard="${escapeHtml(b.id)}" class="art" style="width:${width}px;height:${height}px;${css(resolvePaint(design, b.background), "background")}">${content}</div></section>`;
	};
	const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escapeHtml(design.name || "Design")}</title><style>:root{color-scheme:light dark;font-family:system-ui,sans-serif;background:Canvas;color:CanvasText}body{margin:1rem}main{display:flex;align-items:start;gap:2rem;width:max-content}.art{position:relative;overflow:hidden;outline:1px solid GrayText;background:Canvas;isolation:isolate}img,svg{display:block;width:100%;height:100%;object-fit:contain}h2{font-size:0.875rem;font-weight:600}.ui{font-size:0.875rem}.control{display:flex;align-items:center;min-height:1em;padding:.35em .6em;border:1px solid GrayText;border-radius:.4em}.primary{background:Highlight;color:HighlightText}dd{margin:0}</style><main>${boards.map(scene).join("")}</main></html>\n`;
	if (new TextEncoder().encode(html).length > MAX_HTML)
		throw new Error("Visual export exceeds 384 KiB. Export an artboard or layer instead.");
	return html;
}

export function snapshotEntries(design: Design, boardId?: string, nodeId?: string, includePrivate = false) {
	if (nodeId && !boardId) throw new Error("Pass an artboard ID with the layer ID.");
	const entries: {
		board: string;
		node?: string;
		parent?: string;
		type: string;
		name: string;
		index: number;
		x: number;
		y: number;
		width: number;
		height: number;
		background?: string;
		properties?: Patch;
	}[] = [];
	function visit(b: string, n: Node, at: number, parent?: string) {
		const { id, name, x, y, width, height, svg, children, ...fields } = n.props;
		entries.push({
			board: b,
			node: id,
			...(parent ? { parent } : {}),
			type: n.type,
			name,
			index: at,
			x,
			y,
			width,
			height,
			properties: includePrivate && svg !== undefined ? { ...fields, svg } : fields,
		});
		for (const [index, child] of (children ?? []).entries()) visit(b, child, index, id);
	}
	if (boardId) artboard(design, boardId);
	for (const [index, b] of design.artboards.entries()) {
		if (boardId && b.id !== boardId) continue;
		if (nodeId) {
			const result = findNode(b, nodeId);
			visit(b.id, result.node, result.position, result.parent?.props.id);
		} else {
			const { x, y, width, height } = b;
			entries.push({
				board: b.id,
				type: "Artboard",
				name: b.name,
				index,
				x,
				y,
				width,
				height,
				background: b.background,
			});
			for (const [index, item] of b.data.content.entries()) visit(b.id, item, index);
		}
	}
	return entries;
}
