// Adapted from rcarmo/piclaw@95f16013cdc39c86ba20a7af0ed96a3c189eaa7c,
// runtime/extensions/viewers/editor/markdown/{live-preview,heading,list,blockquote,checkbox,hr,link,code-block,emphasis}.ts
// via plugins/editor; MIT, copyright 2026 Rui Carmo; see LICENSE.
//
// PiClaw-style cursor-aware Markdown Live Preview engine for CodeMirror 6, adapted for Pi Roam's
// strict Shadow-DOM CSP (`adoptedStyleSheets` classes only — zero inline `style` attributes, zero `innerHTML`).
//
// Features:
// - The host surface replaces frontmatter with a properties panel outside the editable body.
// - Headings (`ATXHeading1`–`6`): collapsible section fold chevron + proportional scale, revealing `#` on active line.
// - Inline formatting (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `[text](url)`): hides markers off-line.
// - Lists & interactive task checkboxes (`- [ ]` / `- [x]`): hanging indent classes + clickable transaction toggle.
// - Blockquotes & Obsidian/GitHub callouts (`> [!note]`, `[!tip]`, `[!important]`, `[!warning]`, `[!caution]`).
// - Horizontal rules (`---`, `***`, `___`) and fenced code blocks with language badge + 1-click Copy.

import { syntaxTree } from "@codemirror/language";
import { type Extension, Facet, type Range, RangeSet, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { parseMarkdownFrontmatter } from "../../shared/markdown-properties/frontmatter.ts";
import type { FlintAsset, FlintProseFont } from "./contract.ts";
import { classifyLivePreviewLinkHref } from "./markdown-links.ts";
import { type CalloutStyle, calloutStyle } from "./obsidian-model.ts";
import {
	isImageTarget,
	parseBlockId,
	parseComments,
	parseFootnoteRefs,
	parseHighlights,
	parseImageAltSize,
	parseInlineMath,
	parseTags,
	parseWikilinks,
	type Wikilink,
	withImageSize,
} from "./obsidian-syntax.ts";
import { renderDiagram, renderMath, svgBlobUrl } from "./render-engines.ts";
import { renderTransclusion } from "./transclusion-dom.ts";

export interface DecorationEntry {
	readonly from: number;
	readonly to: number;
	readonly decoration: Decoration;
}

export const setLivePreviewFrozen = StateEffect.define<boolean>();
export const forceLivePreviewRebuild = StateEffect.define<void>();

export const livePreviewFrozenField = StateField.define<boolean>({
	create: () => false,
	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(setLivePreviewFrozen)) return effect.value;
		}
		return value;
	},
});

const SVG_NS = "http://www.w3.org/2000/svg";
const LIVE_PREVIEW_DEBOUNCE_MS = 180;
const LIVE_PREVIEW_FREEZE_TAIL_MS = 90;
const LIVE_PREVIEW_MARGIN_CHARS = 4000;

function makeSvgChevron(collapsed: boolean, size = 14): SVGSVGElement {
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("width", String(size));
	svg.setAttribute("height", String(size));
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "2");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("aria-hidden", "true");
	const poly = document.createElementNS(SVG_NS, "polyline");
	poly.setAttribute("points", collapsed ? "9 18 15 12 9 6" : "6 9 12 15 18 9");
	svg.appendChild(poly);
	return svg;
}

const CALLOUT_OCTICON_PATHS: Readonly<Record<string, string>> = {
	info: "M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z",
	tip: "M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z",
	important:
		"M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z",
	warning:
		"M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z",
	danger:
		"M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z",
	check: "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0Zm3.78 5.22a.75.75 0 0 0-1.06-1.06L6.75 8.13 5.28 6.66a.75.75 0 1 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0l4.5-4.5Z",
	success:
		"M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0Zm3.78 5.22a.75.75 0 0 0-1.06-1.06L6.75 8.13 5.28 6.66a.75.75 0 1 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0l4.5-4.5Z",
	question:
		"M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM6.5 5.5a1.5 1.5 0 1 1 2.34 1.16c-.53.32-.84.53-.84 1.34a.75.75 0 0 1-1.5 0c0-1.4.66-2.02 1.34-2.44.31-.2.66-.42.66-.56a.5.5 0 1 0-1 0 .75.75 0 0 1-1.5 0Zm1.5 7.75a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z",
	bug: "M7 1.25A.75.75 0 0 1 8 2.5v.5h1.5a.75.75 0 0 1 0 1.5H9.75a4.5 4.5 0 0 1 2.72 2.25h.78a.75.75 0 0 1 0 1.5h-.36c.07.42.11.84.11 1.25s-.04.83-.11 1.25h.36a.75.75 0 0 1 0 1.5h-.78A4.5 4.5 0 0 1 8 15.5a4.5 4.5 0 0 1-4.47-3.75h-.78a.75.75 0 0 1 0-1.5h.36C3.04 9.83 3 9.41 3 9s.04-.83.11-1.25H2.75a.75.75 0 0 1 0-1.5h.78A4.5 4.5 0 0 1 6.25 4H5.5a.75.75 0 0 1 0-1.5H7v-.5A.75.75 0 0 1 7 1.25Z",
	example:
		"M2 2.5A.5.5 0 0 1 2.5 2h11a.5.5 0 0 1 .5.5v11a.5.5 0 0 1-.5.5h-11a.5.5 0 0 1-.5-.5Zm2.5 1a.75.75 0 0 0 0 1.5h7a.75.75 0 0 0 0-1.5Zm0 3.5a.75.75 0 0 0 0 1.5h7a.75.75 0 0 0 0-1.5Zm0 3.5a.75.75 0 0 0 0 1.5h4a.75.75 0 0 0 0-1.5Z",
	quote: "M2.5 3A1.5 1.5 0 0 1 4 4.5v3A1.5 1.5 0 0 1 2.5 9H2v1.5a.75.75 0 0 1-1.5 0V9A3 3 0 0 1 3.5 6h.5V4.5H2.5a.75.75 0 0 1 0-1.5Zm7 0A1.5 1.5 0 0 1 11 4.5v3A1.5 1.5 0 0 1 9.5 9H9v1.5a.75.75 0 0 1-1.5 0V9a3 3 0 0 1 3-3h.5V4.5H9.5a.75.75 0 0 1 0-1.5Z",
	abstract:
		"M3.5 1.5h9A1.5 1.5 0 0 1 14 3v10a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 13V3a1.5 1.5 0 0 1 1.5-1.5Zm1 3a.75.75 0 0 0 0 1.5h7a.75.75 0 0 0 0-1.5Zm0 3.5a.75.75 0 0 0 0 1.5h7a.75.75 0 0 0 0-1.5Zm0 3.5a.75.75 0 0 0 0 1.5h4a.75.75 0 0 0 0-1.5Z",
	failure:
		"M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0Zm2.78 5.22a.75.75 0 0 0-1.06 0L8 6.94 6.28 5.22a.75.75 0 1 0-1.06 1.06L6.94 8 5.22 9.72a.75.75 0 1 0 1.06 1.06L8 9.06l1.72 1.72a.75.75 0 1 0 1.06-1.06L9.06 8l1.72-1.72a.75.75 0 0 0 0-1.06Z",
};

function makeCalloutOcticon(kind: string): SVGSVGElement {
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("width", "15");
	svg.setAttribute("height", "15");
	svg.setAttribute("fill", "currentColor");
	svg.setAttribute("aria-hidden", "true");
	const path = document.createElementNS(SVG_NS, "path");
	path.setAttribute("d", CALLOUT_OCTICON_PATHS[kind] ?? CALLOUT_OCTICON_PATHS.info!);
	svg.appendChild(path);
	return svg;
}

export function cursorInRange(view: EditorView, from: number, to: number): boolean {
	for (const range of view.state.selection.ranges) {
		if (range.head >= from && range.head <= to) return true;
		const selFrom = Math.min(range.anchor, range.head);
		const selTo = Math.max(range.anchor, range.head);
		if (selFrom <= to && selTo >= from) return true;
	}
	return false;
}

function splitRangeByDocumentLines(doc: Text, from: number, to: number): Array<{ from: number; to: number }> {
	const docLen = Math.max(0, doc.length);
	let cur = Math.max(0, Math.min(from, docLen));
	const end = Math.max(0, Math.min(to, docLen));
	const out: Array<{ from: number; to: number }> = [];
	while (cur < end) {
		const line = doc.lineAt(cur);
		const segTo = Math.min(end, line.to);
		if (segTo > cur) out.push({ from: cur, to: segTo });
		if (line.to >= end) break;
		cur = line.to + 1;
	}
	return out;
}

function pushSafeReplace(
	entries: DecorationEntry[],
	doc: Text,
	from: number,
	to: number,
	spec: Parameters<typeof Decoration.replace>[0] = {},
): void {
	let first = true;
	for (const seg of splitRangeByDocumentLines(doc, from, to)) {
		entries.push({
			from: seg.from,
			to: seg.to,
			decoration: Decoration.replace(first ? spec : {}),
		});
		first = false;
	}
}

// ── Widgets ─────────────────────────────────────────────────────

class HeadingFoldWidget extends WidgetType {
	readonly headingFrom: number;
	readonly collapsed: boolean;
	readonly collapsedSet: Set<number>;

	constructor(headingFrom: number, collapsed: boolean, collapsedSet: Set<number>) {
		super();
		this.headingFrom = headingFrom;
		this.collapsed = collapsed;
		this.collapsedSet = collapsedSet;
	}

	override toDOM(view: EditorView): HTMLElement {
		const btn = document.createElement("span");
		btn.className = "cm-md-heading-fold";
		btn.setAttribute("role", "button");
		btn.setAttribute("tabindex", "0");
		btn.setAttribute("aria-label", this.collapsed ? "Expand section" : "Collapse section");
		btn.appendChild(makeSvgChevron(this.collapsed));

		const toggle = () => {
			if (this.collapsedSet.has(this.headingFrom)) this.collapsedSet.delete(this.headingFrom);
			else this.collapsedSet.add(this.headingFrom);
			view.dispatch({ effects: forceLivePreviewRebuild.of() });
		};
		btn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		btn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			toggle();
		});
		btn.addEventListener("keydown", (e) => {
			if (e.key !== "Enter" && e.key !== " ") return;
			e.preventDefault();
			e.stopPropagation();
			toggle();
		});
		return btn;
	}

	override eq(other: HeadingFoldWidget): boolean {
		return this.headingFrom === other.headingFrom && this.collapsed === other.collapsed;
	}

	override ignoreEvent(): boolean {
		return false;
	}
}

class HorizontalRuleWidget extends WidgetType {
	override toDOM(): HTMLElement {
		const hr = document.createElement("hr");
		hr.className = "cm-md-hr";
		return hr;
	}
	override eq(): boolean {
		return true;
	}
	override ignoreEvent(): boolean {
		return false;
	}
}

class CheckboxWidget extends WidgetType {
	readonly checked: boolean;
	readonly pos: number;

	constructor(checked: boolean, pos: number) {
		super();
		this.checked = checked;
		this.pos = pos;
	}

	override toDOM(view: EditorView): HTMLElement {
		const input = document.createElement("input");
		input.type = "checkbox";
		input.checked = this.checked;
		input.className = "cm-md-checkbox";
		input.setAttribute("data-flint-md-checkbox", "");
		input.addEventListener("mousedown", (e) => {
			e.preventDefault();
			if (view.state.readOnly) return;
			const nextText = this.checked ? "[ ]" : "[x]";
			view.dispatch({
				changes: { from: this.pos, to: this.pos + 3, insert: nextText },
				effects: forceLivePreviewRebuild.of(),
			});
		});
		return input;
	}

	override eq(other: CheckboxWidget): boolean {
		return this.checked === other.checked && this.pos === other.pos;
	}

	override ignoreEvent(): boolean {
		return false;
	}
}

class BulletWidget extends WidgetType {
	override toDOM(): HTMLElement {
		const el = document.createElement("span");
		el.className = "cm-md-bullet";
		el.textContent = "•";
		return el;
	}
	override eq(): boolean {
		return true;
	}
	override ignoreEvent(): boolean {
		return false;
	}
}

class OrderedMarkerWidget extends WidgetType {
	readonly marker: string;

	constructor(marker: string) {
		super();
		this.marker = marker;
	}
	override toDOM(): HTMLElement {
		const el = document.createElement("span");
		el.className = "cm-md-list-number";
		el.textContent = this.marker;
		return el;
	}
	override eq(other: OrderedMarkerWidget): boolean {
		return this.marker === other.marker;
	}
	override ignoreEvent(): boolean {
		return false;
	}
}

export type LoadImage = (url: string) => Promise<FlintAsset | null>;
const imageLoader = Facet.define<LoadImage, LoadImage | undefined>({ combine: (values) => values[0] });

export interface FlintImageEditRequest {
	readonly from: number;
	readonly to: number;
	readonly source: string;
	readonly url: string;
	readonly alt: string;
}

export interface FlintLivePreviewHandlers {
	readonly onWikilink?: (link: Wikilink, modKey: boolean) => void;
	readonly onTag?: (tag: string) => void;
	readonly onImageEdit?: (request: FlintImageEditRequest) => void;
	/**
	 * Load a transclusion slice for `![[note#heading]]` / `![[note#^block]]`.
	 * `chain` holds the resolved paths already being transcluded, for cycle
	 * protection; the loader returns null (or a notice) for cycles/missing.
	 */
	readonly loadEmbed?: (
		link: Wikilink,
		chain: readonly string[],
	) => Promise<{ title: string; markdown: string; path: string } | null>;
	/** Footnote definition text for hover popovers, by footnote id. */
	readonly footnoteText?: (id: string) => string | null;
	/** Jump between a footnote reference and its definition. */
	readonly onFootnote?: (id: string, fromDefinition: boolean) => void;
	/** Custom callout styles from preferences (#352). */
	readonly customCallouts?: Readonly<Record<string, CalloutStyle>>;
}

const handlersFacet = Facet.define<FlintLivePreviewHandlers, FlintLivePreviewHandlers>({
	combine: (values) => values[0] ?? {},
});

function releaseImage(dom: HTMLElement) {
	const image = dom.querySelector("img");
	if (image) {
		image.onload = null;
		URL.revokeObjectURL(image.src);
	}
}

// Only the pane's workspace reader may supply an image. Never put a Markdown URL in src.
class ImageWidget extends WidgetType {
	readonly alt: string;
	readonly url: string;
	readonly title: string;
	readonly load: LoadImage;
	readonly from: number;
	readonly to: number;
	readonly source: string;
	constructor(alt: string, url: string, title: string, load: LoadImage, from = -1, to = -1, source = "") {
		super();
		this.alt = alt;
		this.url = url;
		this.title = title;
		this.load = load;
		this.from = from;
		this.to = to;
		this.source = source;
	}
	override eq(other: ImageWidget) {
		return (
			this.url === other.url &&
			this.alt === other.alt &&
			this.title === other.title &&
			this.load === other.load &&
			this.from === other.from &&
			this.to === other.to &&
			this.source === other.source
		);
	}
	override toDOM(view: EditorView) {
		const wrap = view.dom.ownerDocument.createElement("span");
		wrap.className = "cm-md-image";
		wrap.textContent = this.alt || this.url;
		wrap.title = this.title || this.url;
		const { width, height } = parseImageAltSize(this.alt);
		void this.load(this.url)
			.then((asset) => {
				if (!asset || !view.dom.contains(wrap)) return;
				const image = wrap.ownerDocument.createElement("img");
				image.alt = parseImageAltSize(this.alt).alt;
				if (width) image.setAttribute("width", String(width));
				if (height) image.setAttribute("height", String(height));
				image.src = URL.createObjectURL(
					new Blob([Uint8Array.from(atob(asset.base64), (c) => c.charCodeAt(0))], { type: asset.mime }),
				);
				image.onload = () => view.requestMeasure();
				wrap.dataset.flintResolvedImage = asset.path;
				const frame = wrap.ownerDocument.createElement("span");
				frame.className = "cm-md-image-frame";
				frame.appendChild(image);
				if (!view.state.readOnly && this.from >= 0) {
					const handle = wrap.ownerDocument.createElement("span");
					handle.className = "cm-md-image-resize";
					handle.title = "Drag to resize";
					handle.addEventListener("pointerdown", (event) => {
						event.preventDefault();
						event.stopPropagation();
						const startX = event.clientX;
						const startWidth = image.getBoundingClientRect().width;
						const move = (e: PointerEvent) => {
							const next = Math.max(24, Math.round(startWidth + e.clientX - startX));
							image.setAttribute("width", String(next));
							view.requestMeasure();
						};
						const up = (e: PointerEvent) => {
							window.removeEventListener("pointermove", move);
							window.removeEventListener("pointerup", up);
							const next = Math.max(24, Math.round(startWidth + e.clientX - startX));
							const current = view.state.doc.sliceString(this.from, this.to);
							if (current === this.source) {
								view.dispatch({
									changes: { from: this.from, to: this.to, insert: withImageSize(this.source, next) },
									effects: forceLivePreviewRebuild.of(),
								});
							}
						};
						window.addEventListener("pointermove", move);
						window.addEventListener("pointerup", up);
					});
					frame.appendChild(handle);
					const crop = wrap.ownerDocument.createElement("button");
					crop.type = "button";
					crop.className = "cm-md-image-crop";
					crop.textContent = "Crop";
					crop.addEventListener("mousedown", (e) => {
						e.preventDefault();
						e.stopPropagation();
					});
					crop.addEventListener("click", (e) => {
						e.preventDefault();
						e.stopPropagation();
						view.state.facet(handlersFacet).onImageEdit?.({
							from: this.from,
							to: this.to,
							source: this.source,
							url: this.url,
							alt: this.alt,
						});
					});
					frame.appendChild(crop);
				}
				wrap.replaceChildren(frame);
				if (this.title) wrap.append(this.title);
			})
			.catch(() => {
				/* Keep the alt text on a refused or missing image. */
			});
		return wrap;
	}
	override destroy(dom: HTMLElement) {
		releaseImage(dom);
	}
}

class WikilinkWidget extends WidgetType {
	readonly link: Wikilink;
	constructor(link: Wikilink) {
		super();
		this.link = link;
	}
	override eq(other: WikilinkWidget) {
		return this.link.target === other.link.target && this.link.display === other.link.display;
	}
	override toDOM(view: EditorView) {
		const a = document.createElement("a");
		a.className = "cm-md-link cm-md-wikilink";
		a.textContent = this.link.display;
		a.title = this.link.target;
		a.href = "#";
		a.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		a.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			view.state.facet(handlersFacet).onWikilink?.(this.link, e.metaKey || e.ctrlKey);
		});
		return a;
	}
	override ignoreEvent() {
		return false;
	}
}

class EmbedWidget extends WidgetType {
	readonly link: Wikilink;
	readonly chain: readonly string[];
	constructor(link: Wikilink, chain: readonly string[] = []) {
		super();
		this.link = link;
		this.chain = chain;
	}
	override eq(other: EmbedWidget) {
		return this.link.target === other.link.target && this.chain.join("\0") === other.chain.join("\0");
	}
	override toDOM(view: EditorView) {
		const wrap = document.createElement("span");
		wrap.className = "cm-md-embed";
		const title = document.createElement("span");
		title.className = "cm-md-embed-title";
		title.textContent = this.link.display;
		title.title = "Open embedded note";
		wrap.appendChild(title);
		const body = document.createElement("span");
		body.className = "cm-md-embed-body";
		wrap.appendChild(body);
		const handlers = view.state.facet(handlersFacet);
		const load = handlers.loadEmbed;
		if (load) {
			void load(this.link, this.chain)
				.then((embed) => {
					if (!view.dom.contains(wrap)) return;
					if (!embed) {
						body.textContent = "Embedded note not found.";
						body.classList.add("cm-md-embed-missing");
						view.requestMeasure();
						return;
					}
					title.textContent = embed.title;
					renderTransclusion(body, embed.markdown, {
						onWikilink: (target, modKey) =>
							handlers.onWikilink?.(
								{
									from: 0,
									to: 0,
									embed: false,
									target,
									note: target.split("#")[0]!,
									heading: target.split("#")[1]?.replace(/^\^/, ""),
									blockId: target.includes("#^") ? target.split("#^")[1]! : undefined,
									alias: undefined,
									width: undefined,
									height: undefined,
									display: target,
								},
								modKey,
							),
						onTag: handlers.onTag,
						customCallouts: handlers.customCallouts,
						renderEmbed: (host, target) => {
							const nested: Wikilink = {
								from: 0,
								to: 0,
								embed: true,
								target,
								note: target.split("#")[0]!,
								heading: target.split("#")[1]?.replace(/^\^/, ""),
								blockId: target.includes("#^") ? target.split("#^")[1]! : undefined,
								alias: undefined,
								width: undefined,
								height: undefined,
								display: target,
							};
							const widget = new EmbedWidget(nested, [...this.chain, embed.path]);
							host.replaceChildren(widget.toDOM(view));
						},
					});
					view.requestMeasure();
				})
				.catch(() => {});
		}
		title.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		title.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			view.state.facet(handlersFacet).onWikilink?.(this.link, e.metaKey || e.ctrlKey);
		});
		return wrap;
	}
	override ignoreEvent() {
		return false;
	}
}

class MathWidget extends WidgetType {
	readonly tex: string;
	readonly display: boolean;
	constructor(tex: string, display: boolean) {
		super();
		this.tex = tex;
		this.display = display;
	}
	override eq(other: MathWidget) {
		return this.tex === other.tex && this.display === other.display;
	}
	override toDOM() {
		const el = document.createElement("span");
		el.className = this.display ? "cm-md-math cm-md-math-display" : "cm-md-math";
		el.title = this.tex;
		renderMath(el, this.tex, this.display);
		return el;
	}
}

class DiagramWidget extends WidgetType {
	readonly source: string;
	constructor(source: string) {
		super();
		this.source = source;
	}
	override eq(other: DiagramWidget) {
		return this.source === other.source;
	}
	override toDOM(view: EditorView) {
		const wrap = document.createElement("span");
		wrap.className = "cm-md-diagram";
		const svg = renderDiagram(this.source);
		if (svg) {
			const img = document.createElement("img");
			img.className = "cm-md-diagram-img";
			img.alt = "Mermaid diagram";
			img.onload = () => view.requestMeasure();
			img.src = svgBlobUrl(svg);
			wrap.append(img);
		} else {
			const error = document.createElement("span");
			error.className = "cm-md-diagram-error";
			error.textContent =
				"Mermaid diagram could not be rendered. Move the cursor into the fence to edit its source.";
			wrap.append(error);
		}
		return wrap;
	}
	override destroy(dom: HTMLElement) {
		releaseImage(dom);
	}
	override ignoreEvent() {
		return false;
	}
}

class FootnoteWidget extends WidgetType {
	readonly id: string;
	readonly text: string | null;
	readonly definition: boolean;
	constructor(id: string, text: string | null, definition = false) {
		super();
		this.id = id;
		this.text = text;
		this.definition = definition;
	}
	override eq(other: FootnoteWidget) {
		return this.id === other.id && this.text === other.text && this.definition === other.definition;
	}
	override toDOM(view: EditorView) {
		const el = document.createElement("sup");
		el.className = this.definition ? "cm-md-footnote-def" : "cm-md-footnote-ref";
		el.textContent = this.definition ? `${this.id}:` : this.id;
		if (this.text) el.title = this.text;
		let popover: HTMLElement | null = null;
		el.addEventListener("mouseenter", () => {
			if (!this.text) return;
			popover = document.createElement("span");
			popover.className = "cm-md-footnote-popover";
			popover.textContent = this.text;
			el.appendChild(popover);
		});
		el.addEventListener("mouseleave", () => {
			popover?.remove();
			popover = null;
		});
		el.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		el.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			view.state.facet(handlersFacet).onFootnote?.(this.id, this.definition);
		});
		return el;
	}
	override ignoreEvent() {
		return false;
	}
}

class LinkWidget extends WidgetType {
	readonly text: string;
	readonly rawUrl: string;
	readonly title: string;

	constructor(text: string, rawUrl: string, title: string) {
		super();
		this.text = text;
		this.rawUrl = rawUrl;
		this.title = title;
	}

	override toDOM(): HTMLElement {
		const a = document.createElement("a");
		a.className = "cm-md-link cm-md-link-widget";
		a.textContent = this.text || this.rawUrl;
		const classified = classifyLivePreviewLinkHref(this.rawUrl);
		if (classified?.kind === "external") {
			a.href = classified.href;
			a.target = "_blank";
			a.rel = "noopener noreferrer";
		} else if (classified?.kind === "local") {
			a.href = classified.raw;
			a.dataset.editorLocalHref = classified.raw;
		} else {
			a.href = "#";
			a.classList.add("cm-md-link-invalid");
		}
		a.title = this.title || this.rawUrl;
		a.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		a.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (classified?.kind === "external") {
				window.open(classified.href, "_blank", "noopener,noreferrer");
			} else if (classified?.kind === "local") {
				a.dispatchEvent(
					new CustomEvent("rcarmo-flint-link", {
						detail: { rawUrl: classified.raw, modKey: e.metaKey || e.ctrlKey },
						bubbles: true,
						composed: true,
					}),
				);
			}
		});
		return a;
	}

	override eq(other: LinkWidget): boolean {
		return this.text === other.text && this.rawUrl === other.rawUrl && this.title === other.title;
	}

	override ignoreEvent(): boolean {
		return false;
	}
}

class CodeBlockHeaderWidget extends WidgetType {
	readonly language: string;
	readonly code: string;

	constructor(language: string, code: string) {
		super();
		this.language = language;
		this.code = code;
	}

	override toDOM(): HTMLElement {
		const header = document.createElement("span");
		header.className = "cm-md-code-block-header";

		const lang = document.createElement("span");
		lang.className = "cm-md-code-block-lang";
		lang.textContent = this.language || "text";
		header.appendChild(lang);

		const copyBtn = document.createElement("button");
		copyBtn.type = "button";
		copyBtn.className = "cm-md-code-copy-btn";
		copyBtn.textContent = "Copy";
		copyBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		copyBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			void navigator.clipboard?.writeText(this.code).then(() => {
				copyBtn.textContent = "Copied";
				setTimeout(() => {
					copyBtn.textContent = "Copy";
				}, 1200);
			});
		});
		header.appendChild(copyBtn);
		return header;
	}

	override eq(other: CodeBlockHeaderWidget): boolean {
		return this.language === other.language && this.code === other.code;
	}

	override ignoreEvent(): boolean {
		return false;
	}
}

class CalloutTitleWidget extends WidgetType {
	readonly kind: string;
	readonly title: string;
	readonly collapsed: boolean;
	readonly markerPos: number;

	constructor(kind: string, title: string, collapsed: boolean, markerPos: number) {
		super();
		this.kind = kind;
		this.title = title;
		this.collapsed = collapsed;
		this.markerPos = markerPos;
	}

	override toDOM(view: EditorView): HTMLElement {
		const wrap = document.createElement("span");
		wrap.className = "cm-md-callout-title";

		const fold = document.createElement("span");
		fold.className = "cm-md-callout-fold-icon";
		fold.setAttribute("role", "button");
		fold.setAttribute("tabindex", "0");
		fold.appendChild(makeSvgChevron(this.collapsed, 13));
		const toggle = () => {
			if (view.state.readOnly || this.markerPos < 0) return;
			const cur = view.state.doc.sliceString(this.markerPos, this.markerPos + 1);
			if (cur === "+" || cur === "-") {
				view.dispatch({
					changes: { from: this.markerPos, to: this.markerPos + 1, insert: cur === "-" ? "+" : "-" },
				});
			} else {
				view.dispatch({ changes: { from: this.markerPos, to: this.markerPos, insert: "-" } });
			}
		};
		fold.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		fold.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			toggle();
		});
		wrap.appendChild(fold);

		const icon = document.createElement("span");
		icon.className = "cm-md-callout-icon";
		icon.appendChild(makeCalloutOcticon(this.kind));
		wrap.appendChild(icon);

		if (this.title) {
			const label = document.createElement("span");
			label.className = "cm-md-callout-title-label";
			label.textContent = this.title;
			wrap.appendChild(label);
		}
		return wrap;
	}

	override eq(other: CalloutTitleWidget): boolean {
		return (
			this.kind === other.kind &&
			this.title === other.title &&
			this.collapsed === other.collapsed &&
			this.markerPos === other.markerPos
		);
	}

	override ignoreEvent(): boolean {
		return false;
	}
}

// ── Node Decorators ─────────────────────────────────────────────

const HEADING_LEVELS: Readonly<Record<string, number>> = {
	ATXHeading1: 1,
	SetextHeading1: 1,
	ATXHeading2: 2,
	SetextHeading2: 2,
	ATXHeading3: 3,
	ATXHeading4: 4,
	ATXHeading5: 5,
	ATXHeading6: 6,
};

function findSectionEndPos(doc: Text, headingLineNo: number, headingLevel: number): number {
	for (let ln = headingLineNo + 1; ln <= doc.lines; ln += 1) {
		const m = doc.line(ln).text.match(/^\s{0,3}(#{1,6})\s+/);
		if (m && m[1]!.length <= headingLevel) {
			return doc.line(ln).from;
		}
	}
	return doc.length;
}

function decorateHeading(node: SyntaxNode, view: EditorView, collapsedHeadings: Set<number>): DecorationEntry[] {
	const level = HEADING_LEVELS[node.type.name];
	if (!level) return [];
	const doc = view.state.doc;
	const headingLine = doc.lineAt(node.from);
	const cursorOnLine = cursorInRange(view, headingLine.from, headingLine.to);
	const collapsed = collapsedHeadings.has(node.from);
	const entries: DecorationEntry[] = [];

	const firstChild = node.firstChild;
	if (!cursorOnLine && firstChild && firstChild.type.name === "HeaderMark") {
		let hideEnd = firstChild.to;
		if (doc.sliceString(hideEnd, Math.min(hideEnd + 1, node.to)) === " ") hideEnd += 1;
		entries.push({
			from: firstChild.from,
			to: hideEnd,
			decoration: Decoration.replace({
				widget: new HeadingFoldWidget(node.from, collapsed, collapsedHeadings),
			}),
		});
	}

	const startLn = headingLine.number;
	const endLn = doc.lineAt(Math.max(node.from, node.to - 1)).number;
	for (let ln = startLn; ln <= endLn; ln += 1) {
		const lineObj = doc.line(ln);
		const cls = collapsed
			? `cm-md-h-line cm-md-h${level}-line cm-md-h-collapsed`
			: `cm-md-h-line cm-md-h${level}-line`;
		entries.push({ from: lineObj.from, to: lineObj.from, decoration: Decoration.line({ class: cls }) });
	}

	if (collapsed && headingLine.number < doc.lines) {
		const contentFrom = doc.line(headingLine.number + 1).from;
		const contentTo = findSectionEndPos(doc, headingLine.number, level);
		if (contentFrom < contentTo) {
			const collapseEndLn = doc.lineAt(Math.max(contentFrom, contentTo - 1)).number;
			for (let ln = headingLine.number + 1; ln <= collapseEndLn; ln += 1) {
				const l = doc.line(ln);
				entries.push({
					from: l.from,
					to: l.from,
					decoration: Decoration.line({ class: "cm-md-heading-collapsed-line" }),
				});
			}
		}
	}

	return entries;
}

function decorateDelimitedInline(node: SyntaxNode, markName: string, contentClass: string): DecorationEntry[] {
	const marks: SyntaxNode[] = [];
	for (let child = node.firstChild; child; child = child.nextSibling) {
		if (child.type.name === markName) marks.push(child);
	}
	if (marks.length < 2) return [];
	const openMark = marks[0]!;
	const closeMark = marks[marks.length - 1]!;
	const entries: DecorationEntry[] = [
		{ from: openMark.from, to: openMark.to, decoration: Decoration.replace({}) },
		{ from: closeMark.from, to: closeMark.to, decoration: Decoration.replace({}) },
	];
	if (openMark.to < closeMark.from) {
		entries.push({
			from: openMark.to,
			to: closeMark.from,
			decoration: Decoration.mark({ class: contentClass }),
		});
	}
	return entries;
}

function decorateInlineCode(node: SyntaxNode, view: EditorView): DecorationEntry[] {
	const marks: SyntaxNode[] = [];
	for (let child = node.firstChild; child; child = child.nextSibling) {
		if (child.type.name === "CodeMark") marks.push(child);
	}
	if (marks.length < 2) return [];
	const openMark = marks[0]!;
	const closeMark = marks[marks.length - 1]!;
	const entries: DecorationEntry[] = [];
	if (!cursorInRange(view, node.from, node.to)) {
		entries.push({ from: openMark.from, to: openMark.to, decoration: Decoration.replace({}) });
		entries.push({ from: closeMark.from, to: closeMark.to, decoration: Decoration.replace({}) });
	}
	if (openMark.to < closeMark.from) {
		entries.push({
			from: openMark.to,
			to: closeMark.from,
			decoration: Decoration.mark({ class: "cm-md-inline-code" }),
		});
	}
	return entries;
}

function decorateLink(node: SyntaxNode, view: EditorView): DecorationEntry[] {
	const marks: SyntaxNode[] = [];
	let urlNode: SyntaxNode | null = null;
	let titleNode: SyntaxNode | null = null;
	for (let child = node.firstChild; child; child = child.nextSibling) {
		if (child.type.name === "LinkMark") marks.push(child);
		else if (child.type.name === "URL") urlNode = child;
		else if (child.type.name === "LinkTitle") titleNode = child;
	}
	if (marks.length < 2 || !urlNode) return [];
	const doc = view.state.doc;
	const text = doc.sliceString(marks[0]!.to, marks[1]!.from);
	const rawUrl = doc.sliceString(urlNode.from, urlNode.to);
	const image = node.name === "Image" ? view.state.facet(imageLoader) : undefined;
	if (node.name === "Image" && !image) return [];
	const rawTitle = titleNode ? doc.sliceString(titleNode.from, titleNode.to).replace(/^['"]|['"]$/g, "") : "";
	const source = doc.sliceString(node.from, node.to);
	if (source.startsWith("[[") || source.startsWith("![[")) return [];
	const entries: DecorationEntry[] = [];
	pushSafeReplace(entries, doc, node.from, node.to, {
		widget: image
			? new ImageWidget(text, rawUrl, rawTitle, image, node.from, node.to, source)
			: new LinkWidget(text, rawUrl, rawTitle),
	});
	return entries;
}

function listNestingDepth(node: SyntaxNode): number {
	let depth = 0;
	let p = node.parent;
	while (p) {
		if (p.type.name === "BulletList" || p.type.name === "OrderedList") depth += 1;
		p = p.parent;
	}
	return Math.min(5, Math.max(0, depth - 1));
}

function firstNestedListPos(node: SyntaxNode): number | null {
	for (let child = node.firstChild; child; child = child.nextSibling) {
		if ((child.type.name === "BulletList" || child.type.name === "OrderedList") && child.from > node.from) {
			return child.from;
		}
		const sub = firstNestedListPos(child);
		if (sub !== null) return sub;
	}
	return null;
}

function decorateListItem(node: SyntaxNode, view: EditorView): DecorationEntry[] {
	const doc = view.state.doc;
	const depth = listNestingDepth(node);
	let isTask = false;
	for (let c = node.firstChild; c; c = c.nextSibling) {
		if (c.type.name === "Task" || c.type.name === "TaskMarker") isTask = true;
	}

	const firstLine = doc.lineAt(node.from);
	const nestedStart = firstNestedListPos(node);
	const contentTo = nestedStart !== null ? doc.lineAt(nestedStart).from : node.to;
	const endLineNo = doc.lineAt(Math.max(firstLine.from, Math.min(doc.length, contentTo) - 1)).number;
	const cursorLineNo = doc.lineAt(view.state.selection.main.head).number;
	const cursorOwnLines = cursorLineNo >= firstLine.number && cursorLineNo <= endLineNo;

	const entries: DecorationEntry[] = [];
	let hangClass = "";

	for (let child = node.firstChild; child; child = child.nextSibling) {
		if (child.type.name !== "ListMark") continue;
		const markerText = doc.sliceString(child.from, child.to).trim();
		const lineStart = doc.lineAt(child.from).from;
		if (!cursorOwnLines && lineStart < child.from) {
			entries.push({ from: lineStart, to: child.from, decoration: Decoration.replace({}) });
		}
		let markerEnd = child.to;
		if (markerEnd < doc.length && doc.sliceString(markerEnd, markerEnd + 1) === " ") markerEnd += 1;

		if (!cursorOwnLines) {
			if (markerText === "-" || markerText === "*" || markerText === "+") {
				hangClass = isTask ? "cm-md-list-hang-task" : "cm-md-list-hang-bullet";
				if (isTask) {
					entries.push({ from: child.from, to: markerEnd, decoration: Decoration.replace({}) });
				} else {
					entries.push({
						from: child.from,
						to: markerEnd,
						decoration: Decoration.replace({ widget: new BulletWidget() }),
					});
				}
			} else if (/^\d+\.$/.test(markerText)) {
				hangClass = "cm-md-list-hang-ordered";
				entries.push({
					from: child.from,
					to: markerEnd,
					decoration: Decoration.replace({ widget: new OrderedMarkerWidget(markerText) }),
				});
			}
		}
		break;
	}

	for (let ln = firstLine.number; ln <= endLineNo; ln += 1) {
		const lineObj = doc.line(ln);
		const cont = ln > firstLine.number;
		let cls = `cm-md-list-item-line cm-md-list-depth-${depth}`;
		if (cont) cls += " cm-md-list-item-continuation";
		else if (hangClass) cls += ` ${hangClass}`;
		if (isTask) cls += " cm-md-list-item-task";
		entries.push({ from: lineObj.from, to: lineObj.from, decoration: Decoration.line({ class: cls }) });
	}

	return entries;
}

function decorateTask(node: SyntaxNode, view: EditorView): DecorationEntry[] {
	const doc = view.state.doc;
	const line = doc.lineAt(node.from);
	if (cursorInRange(view, line.from, line.to)) return [];
	const entries: DecorationEntry[] = [];
	for (let child = node.firstChild; child; child = child.nextSibling) {
		if (child.type.name === "TaskMarker") {
			const text = doc.sliceString(child.from, child.to);
			const checked = text.includes("x") || text.includes("X");
			const markerEnd = doc.sliceString(child.to, child.to + 1) === " " ? child.to + 1 : child.to;
			entries.push({
				from: child.from,
				to: markerEnd,
				decoration: Decoration.replace({ widget: new CheckboxWidget(checked, child.from) }),
			});
			if (checked && child.to < line.to) {
				entries.push({
					from: child.to,
					to: line.to,
					decoration: Decoration.mark({ class: "cm-md-task-checked-text" }),
				});
			}
			break;
		}
	}
	return entries;
}

const CALLOUT_KIND_MAP: Readonly<Record<string, "info" | "tip" | "important" | "warning" | "danger">> = {
	note: "info",
	info: "info",
	abstract: "info",
	summary: "info",
	tldr: "info",
	quote: "info",
	cite: "info",
	tip: "tip",
	hint: "tip",
	success: "tip",
	check: "tip",
	done: "tip",
	important: "important",
	example: "important",
	warning: "warning",
	caution: "warning",
	question: "warning",
	help: "warning",
	faq: "warning",
	danger: "danger",
	error: "danger",
	bug: "danger",
	fail: "danger",
	failure: "danger",
};

function collectQuoteMarks(node: SyntaxNode): SyntaxNode[] {
	const marks: SyntaxNode[] = [];
	const cur = node.cursor();
	if (!cur.firstChild()) return marks;
	const walk = () => {
		do {
			if (cur.type.name === "QuoteMark") marks.push(cur.node);
			if (cur.firstChild()) {
				walk();
				cur.parent();
			}
		} while (cur.nextSibling());
	};
	walk();
	return marks;
}

function decorateBlockquote(node: SyntaxNode, view: EditorView): DecorationEntry[] {
	const doc = view.state.doc;
	const firstLine = doc.lineAt(node.from);
	const lastLineNo = doc.lineAt(Math.max(node.from, node.to - 1)).number;
	const cursorLineNo = doc.lineAt(view.state.selection.main.head).number;
	if (cursorLineNo >= firstLine.number && cursorLineNo <= lastLineNo) return [];

	const entries: DecorationEntry[] = [];
	const quoteMarks = collectQuoteMarks(node);
	const calloutMatch = firstLine.text.match(/^\s*>\s*\[!([A-Za-z0-9_-]+)\]([+-])?(?:\s+(.*))?$/);

	if (calloutMatch) {
		const rawType = calloutMatch[1]!.toLowerCase();
		const kind = CALLOUT_KIND_MAP[rawType] ?? "info";
		const style = calloutStyle(rawType, view.state.facet(handlersFacet).customCallouts ?? {});
		const marker = calloutMatch[2] ?? "";
		const collapsed = marker === "-";
		const customTitle = (calloutMatch[3] ?? "").trim();
		const defaultTitle = rawType.charAt(0).toUpperCase() + rawType.slice(1);

		for (let ln = firstLine.number; ln <= lastLineNo; ln += 1) {
			const l = doc.line(ln);
			let cls = `cm-md-callout cm-md-callout-${kind} cm-md-callout-hue-${style.hue}`;
			if (ln === firstLine.number) cls += " cm-md-callout-line-first";
			if (ln === lastLineNo) cls += " cm-md-callout-line-last";
			if (collapsed && ln > firstLine.number) cls += " cm-md-callout-collapsed-line";
			entries.push({ from: l.from, to: l.from, decoration: Decoration.line({ class: cls }) });
		}

		for (const mark of quoteMarks) {
			if (collapsed && mark.from > firstLine.to) continue;
			let end = mark.to;
			if (end < doc.length && doc.sliceString(end, end + 1) === " ") end += 1;
			entries.push({ from: mark.from, to: end, decoration: Decoration.replace({}) });
		}

		const bStart = firstLine.from + firstLine.text.indexOf("[!");
		const bEnd = firstLine.from + firstLine.text.indexOf("]") + 1;
		if (bStart >= firstLine.from && bEnd > bStart) {
			let replaceEnd = bEnd;
			const after = doc.sliceString(replaceEnd, replaceEnd + 1);
			if (after === "+" || after === "-") replaceEnd += 1;
			if (doc.sliceString(replaceEnd, replaceEnd + 1) === " ") replaceEnd += 1;
			if (customTitle) {
				entries.push({
					from: bStart,
					to: replaceEnd,
					decoration: Decoration.replace({ widget: new CalloutTitleWidget(style.icon, "", collapsed, bEnd) }),
				});
				if (replaceEnd < firstLine.to) {
					entries.push({
						from: replaceEnd,
						to: firstLine.to,
						decoration: Decoration.mark({ class: "cm-md-callout-title-text" }),
					});
				}
			} else {
				entries.push({
					from: bStart,
					to: firstLine.to,
					decoration: Decoration.replace({
						widget: new CalloutTitleWidget(style.icon, defaultTitle, collapsed, bEnd),
					}),
				});
			}
		}
		return entries;
	}

	for (let ln = firstLine.number; ln <= lastLineNo; ln += 1) {
		const l = doc.line(ln);
		entries.push({
			from: l.from,
			to: l.from,
			decoration: Decoration.line({ class: "cm-md-blockquote-line" }),
		});
	}
	for (const mark of quoteMarks) {
		let end = mark.to;
		if (end < doc.length && doc.sliceString(end, end + 1) === " ") end += 1;
		entries.push({ from: mark.from, to: end, decoration: Decoration.replace({}) });
	}
	return entries;
}

// View plugins may not replace line breaks or provide block decorations.
// Keep the widget on the first line and hide continuation lines like folded callouts.
function previewBlock(doc: Text, first: number, last: number, widget: WidgetType): DecorationEntry[] {
	const line = doc.line(first);
	const entries: DecorationEntry[] = [{ from: line.from, to: line.to, decoration: Decoration.replace({ widget }) }];
	for (let n = first + 1; n <= last; n++) {
		const { from } = doc.line(n);
		entries.push({ from, to: from, decoration: Decoration.line({ class: "cm-md-block-source-hidden" }) });
	}
	return entries;
}

function decorateFencedCode(node: SyntaxNode, view: EditorView): DecorationEntry[] {
	const doc = view.state.doc;
	const startLine = doc.lineAt(node.from);
	const endLine = doc.lineAt(Math.max(node.from, Math.min(doc.length, node.to) - 1));
	const cursorLineNo = doc.lineAt(view.state.selection.main.head).number;
	const cursorInside = cursorLineNo >= startLine.number && cursorLineNo <= endLine.number;

	const entries: DecorationEntry[] = [];
	if (cursorInside || endLine.number <= startLine.number) {
		for (let ln = startLine.number; ln <= endLine.number; ln += 1) {
			const l = doc.line(ln);
			entries.push({ from: l.from, to: l.from, decoration: Decoration.line({ class: "cm-md-code-raw-line" }) });
		}
		return entries;
	}

	let lang = "";
	for (let c = node.firstChild; c; c = c.nextSibling) {
		if (c.type.name === "CodeInfo") {
			lang = doc.sliceString(c.from, c.to).trim();
			break;
		}
	}
	const bodyFrom = startLine.number + 1 <= endLine.number - 1 ? doc.line(startLine.number + 1).from : startLine.to;
	const bodyTo = startLine.number + 1 <= endLine.number - 1 ? doc.line(endLine.number - 1).to : startLine.to;
	const codeBody = bodyTo > bodyFrom ? doc.sliceString(bodyFrom, bodyTo) : "";

	// Mermaid and math fences render as diagrams/formulae; moving the cursor
	// into the fence reveals the source (handled by the cursorInside branch).
	const fenceLang = lang.toLowerCase();
	if (fenceLang === "mermaid" || fenceLang === "math") {
		return previewBlock(
			doc,
			startLine.number,
			endLine.number,
			fenceLang === "mermaid" ? new DiagramWidget(codeBody) : new MathWidget(codeBody.trim(), true),
		);
	}

	entries.push({
		from: startLine.from,
		to: startLine.from,
		decoration: Decoration.line({ class: "cm-md-code-fence-open" }),
	});
	entries.push({
		from: startLine.from,
		to: startLine.to,
		decoration: Decoration.replace({ widget: new CodeBlockHeaderWidget(lang, codeBody) }),
	});

	for (let ln = startLine.number + 1; ln < endLine.number; ln += 1) {
		const l = doc.line(ln);
		const cls = ln === endLine.number - 1 ? "cm-md-code-line cm-md-code-line-last" : "cm-md-code-line";
		entries.push({ from: l.from, to: l.from, decoration: Decoration.line({ class: cls }) });
	}

	const closeFenceText = endLine.text.trim();
	if (/^(`{3,}|~{3,})$/.test(closeFenceText)) {
		entries.push({
			from: endLine.from,
			to: endLine.from,
			decoration: Decoration.line({ class: "cm-md-code-fence-close" }),
		});
		if (endLine.from < endLine.to) {
			entries.push({ from: endLine.from, to: endLine.to, decoration: Decoration.replace({}) });
		}
	} else {
		entries.push({ from: endLine.from, to: endLine.from, decoration: Decoration.line({ class: "cm-md-code-line" }) });
	}

	return entries;
}

// ── Mid-typing emphasis on active line ──────────────────────────

const MID_DELIMS = [
	{ delim: "**", cls: "cm-md-strong" },
	{ delim: "__", cls: "cm-md-strong" },
	{ delim: "~~", cls: "cm-md-strike" },
	{ delim: "*", cls: "cm-md-em" },
	{ delim: "_", cls: "cm-md-em" },
] as const;

function addMidTypingEmphasis(entries: DecorationEntry[], view: EditorView, fmEndPos: number): void {
	if (!view.hasFocus) return;
	const head = view.state.selection.main.head;
	if (head <= fmEndPos) return;
	const line = view.state.doc.lineAt(head);
	const text = line.text;
	const local = head - line.from;
	const consumed = new Uint8Array(text.length);

	const findFree = (needle: string, start: number): number => {
		let idx = text.indexOf(needle, start);
		while (idx >= 0) {
			let ok = true;
			for (let k = 0; k < needle.length; k += 1) {
				if (consumed[idx + k]) ok = false;
			}
			if (ok) return idx;
			idx = text.indexOf(needle, idx + 1);
		}
		return -1;
	};

	for (const { delim, cls } of MID_DELIMS) {
		const dLen = delim.length;
		let pos = 0;
		while (pos < text.length) {
			const open = findFree(delim, pos);
			if (open < 0) break;
			const close = findFree(delim, open + dLen);
			if (close < 0) break;
			for (let k = open; k < close + dLen; k += 1) consumed[k] = 1;
			if (open + dLen < close && local >= open && local <= close + dLen) {
				entries.push({
					from: line.from + open + dLen,
					to: line.from + close,
					decoration: Decoration.mark({ class: cls }),
				});
			}
			pos = close + dLen;
		}
	}
}

// ── Pointer Freeze & ViewPlugin ─────────────────────────────────

class PointerFreezePlugin {
	private readonly view: EditorView;
	private pointerDown = false;
	private timer: ReturnType<typeof setTimeout> | null = null;

	private readonly onDown = (e: PointerEvent) => {
		if (e.button !== 0) return;
		if (!(e.target instanceof Node) || !this.view.contentDOM.contains(e.target)) return;
		this.pointerDown = true;
		if (this.timer !== null) clearTimeout(this.timer);
		if (!this.view.state.field(livePreviewFrozenField, false)) {
			this.view.dispatch({ effects: setLivePreviewFrozen.of(true) });
		}
	};

	private readonly onUp = () => {
		if (!this.pointerDown) return;
		this.pointerDown = false;
		if (this.timer !== null) clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.timer = null;
			if (!this.view.state.field(livePreviewFrozenField, false)) return;
			try {
				this.view.dispatch({ effects: setLivePreviewFrozen.of(false) });
			} catch {
				// View already disposed.
			}
		}, LIVE_PREVIEW_FREEZE_TAIL_MS);
	};

	constructor(view: EditorView) {
		this.view = view;
		view.dom.addEventListener("pointerdown", this.onDown, true);
		window.addEventListener("pointerup", this.onUp);
		window.addEventListener("pointercancel", this.onUp);
	}

	destroy(): void {
		this.view.dom.removeEventListener("pointerdown", this.onDown, true);
		window.removeEventListener("pointerup", this.onUp);
		window.removeEventListener("pointercancel", this.onUp);
		if (this.timer !== null) clearTimeout(this.timer);
	}
}

const livePreviewPointerFreeze = ViewPlugin.fromClass(PointerFreezePlugin);

function selectionSignature(view: EditorView): string {
	const doc = view.state.doc;
	return view.state.selection.ranges
		.map((r) => {
			const a = doc.lineAt(Math.max(0, Math.min(r.anchor, doc.length))).from;
			const h = doc.lineAt(Math.max(0, Math.min(r.head, doc.length))).from;
			return `${a}:${h}`;
		})
		.join("|");
}

class MarkdownLivePreviewPlugin {
	decorations: DecorationSet;
	private view: EditorView;
	private selSig: string;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private destroyed = false;
	private readonly collapsedHeadings = new Set<number>();

	constructor(view: EditorView) {
		this.view = view;
		this.selSig = selectionSignature(view);
		this.decorations = this.build(view);
	}

	update(update: ViewUpdate): void {
		this.view = update.view;
		const nextSig = selectionSignature(update.view);
		const sigChanged = nextSig !== this.selSig;
		this.selSig = nextSig;

		const frozen = update.state.field(livePreviewFrozenField, false);
		const freezeReleased =
			!frozen && update.transactions.some((tr) => tr.effects.some((ef) => ef.is(setLivePreviewFrozen)));
		const forced =
			(!update.docChanged && syntaxTree(update.state) !== syntaxTree(update.startState)) ||
			update.state.facet(imageLoader) !== update.startState.facet(imageLoader) ||
			update.transactions.some((tr) => tr.effects.some((ef) => ef.is(forceLivePreviewRebuild)));

		if (!update.docChanged && !update.viewportChanged && !forced && !freezeReleased && (!sigChanged || frozen)) {
			return;
		}

		if (update.docChanged && !forced) {
			this.decorations = this.decorations.map(update.changes);
			if (this.timer !== null) clearTimeout(this.timer);
			this.timer = setTimeout(() => {
				this.timer = null;
				if (this.destroyed) return;
				try {
					this.view.dispatch({ effects: forceLivePreviewRebuild.of() });
				} catch {
					// Ignore disposed view.
				}
			}, LIVE_PREVIEW_DEBOUNCE_MS);
			return;
		}

		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		this.decorations = this.build(update.view);
	}

	destroy(): void {
		this.destroyed = true;
		if (this.timer !== null) clearTimeout(this.timer);
	}

	private build(view: EditorView): DecorationSet {
		const doc = view.state.doc;
		if (doc.length === 0) return Decoration.none;

		// Frontmatter has its own renderer.
		const headSlice = doc.sliceString(0, Math.min(doc.length, 65536));
		const parsedFm = parseMarkdownFrontmatter(headSlice);
		const fmEndPos = parsedFm && parsedFm.endLine <= doc.lines ? doc.line(parsedFm.endLine).to : -1;

		const visible = view.visibleRanges.length > 0 ? view.visibleRanges : [{ from: 0, to: doc.length }];
		const entries: DecorationEntry[] = [];
		const collapsedHeadings = this.collapsedHeadings;

		for (const range of visible) {
			const from = doc.lineAt(Math.max(0, range.from - LIVE_PREVIEW_MARGIN_CHARS)).from;
			const to = doc.lineAt(Math.min(doc.length, range.to + LIVE_PREVIEW_MARGIN_CHARS)).to;

			syntaxTree(view.state).iterate({
				from,
				to,
				enter(nodeRef) {
					if (nodeRef.name === "Table") return false;
					if (nodeRef.to <= fmEndPos) return false;
					if (nodeRef.from <= fmEndPos) return;

					const name = nodeRef.type.name;
					const node = nodeRef.node;

					if (name in HEADING_LEVELS) {
						entries.push(...decorateHeading(node, view, collapsedHeadings));
						return;
					}
					if (name === "FencedCode") {
						entries.push(...decorateFencedCode(node, view));
						return false;
					}
					if (name === "Blockquote") {
						entries.push(...decorateBlockquote(node, view));
						return;
					}
					if (name === "ListItem") {
						entries.push(...decorateListItem(node, view));
						return;
					}
					if (name === "Task") {
						entries.push(...decorateTask(node, view));
						return false;
					}
					if (name === "InlineCode") {
						entries.push(...decorateInlineCode(node, view));
						return false;
					}

					// Line-gated inline/leaf nodes
					const lineFrom = doc.lineAt(node.from).from;
					const lineTo = doc.lineAt(Math.max(node.from, Math.min(doc.length, node.to))).to;
					if (cursorInRange(view, lineFrom, lineTo)) return;

					if (name === "StrongEmphasis") {
						entries.push(...decorateDelimitedInline(node, "EmphasisMark", "cm-md-strong"));
					} else if (name === "Emphasis") {
						entries.push(...decorateDelimitedInline(node, "EmphasisMark", "cm-md-em"));
					} else if (name === "Strikethrough") {
						entries.push(...decorateDelimitedInline(node, "StrikethroughMark", "cm-md-strike"));
					} else if (name === "Link" || name === "Image") {
						if (doc.sliceString(node.from, Math.min(doc.length, node.from + 2)) === "[!") return false;
						entries.push(...decorateLink(node, view));
						return false;
					} else if (name === "HorizontalRule") {
						const l = doc.lineAt(node.from);
						entries.push({
							from: l.from,
							to: l.to,
							decoration: Decoration.replace({ widget: new HorizontalRuleWidget() }),
						});
						return false;
					}
				},
			});
		}

		// Code ranges from the syntax tree: the Obsidian pass must not decorate
		// constructs inside fenced/indented code or inline code spans, wherever
		// the visible window starts.
		const codeRanges: Array<[number, number]> = [];
		for (const range of visible) {
			const from = doc.lineAt(Math.max(0, range.from - LIVE_PREVIEW_MARGIN_CHARS)).from;
			const to = doc.lineAt(Math.min(doc.length, range.to + LIVE_PREVIEW_MARGIN_CHARS)).to;
			syntaxTree(view.state).iterate({
				from,
				to,
				enter(nodeRef) {
					if (nodeRef.name === "FencedCode" || nodeRef.name === "CodeBlock" || nodeRef.name === "InlineCode") {
						codeRanges.push([nodeRef.from, nodeRef.to]);
						return false;
					}
				},
			});
		}

		// Block math ($$…$$): rendered as a display formula, source revealed
		// when the cursor enters the block. Scanned from after the frontmatter
		// so a block starting above the visible window is still recognised.
		const coveredMathLines = new Set<number>();
		{
			const lastVisible = Math.max(
				...visible.map((range) => doc.lineAt(Math.min(doc.length, range.to + LIVE_PREVIEW_MARGIN_CHARS)).number),
			);
			let fenceMarker: string | null = null;
			let mathStart = -1;
			let mathLines: string[] = [];
			const fmLine = fmEndPos < 0 ? 1 : doc.lineAt(fmEndPos).number + 1;
			for (let ln = fmLine; ln <= Math.min(doc.lines, lastVisible); ln += 1) {
				const line = doc.line(ln);
				const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line.text);
				if (fenceMatch && mathStart < 0) {
					const marker = fenceMatch[1]![0]!;
					fenceMarker = fenceMarker === null ? marker : fenceMarker === marker ? null : fenceMarker;
					continue;
				}
				if (fenceMarker) continue;
				const trimmed = line.text.trim();
				if (mathStart < 0) {
					const single = /^\$\$(.+)\$\$$/.exec(trimmed);
					if (single) {
						if (!cursorInRange(view, line.from, line.to)) {
							coveredMathLines.add(ln);
							entries.push(...previewBlock(doc, ln, ln, new MathWidget(single[1]!.trim(), true)));
						}
						continue;
					}
					if (trimmed === "$$" || /^\$\$\S/.test(trimmed)) {
						mathStart = ln;
						mathLines = [trimmed.replace(/^\$\$/, "")];
					}
					continue;
				}
				if (trimmed === "$$" || /\S\$\$$/.test(trimmed)) {
					mathLines.push(trimmed.replace(/\$\$$/, ""));
					const startLine = doc.line(mathStart);
					if (!cursorInRange(view, startLine.from, line.to)) {
						for (let covered = mathStart; covered <= ln; covered += 1) coveredMathLines.add(covered);
						entries.push(...previewBlock(doc, mathStart, ln, new MathWidget(mathLines.join("\n").trim(), true)));
					}
					mathStart = -1;
					mathLines = [];
				} else {
					mathLines.push(line.text);
				}
			}
		}

		// Obsidian constructs Lezer does not model. Line-based, visible ranges
		// only, skipped on the cursor line and inside fenced code / frontmatter.
		for (const range of visible) {
			const firstLine = doc.lineAt(Math.max(0, range.from - LIVE_PREVIEW_MARGIN_CHARS)).number;
			const lastLine = doc.lineAt(Math.min(doc.length, range.to + LIVE_PREVIEW_MARGIN_CHARS)).number;
			let fence: string | null = null;
			// Establish fence state from the top only when the window is near it;
			// otherwise a stray fence line inside the window still toggles locally.
			for (let ln = firstLine; ln <= lastLine; ln += 1) {
				const line = doc.line(ln);
				if (line.to <= fmEndPos) continue;
				const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line.text);
				if (fenceMatch) {
					const marker = fenceMatch[1]![0]!;
					fence = fence === null ? marker : fence === marker ? null : fence;
					continue;
				}
				if (fence) continue;
				if (coveredMathLines.has(ln)) continue;
				if (codeRanges.some(([a, b]) => a <= line.from && b >= line.to)) continue;
				if (cursorInRange(view, line.from, line.to)) continue;
				const text = line.text;
				const taken: Array<[number, number]> = codeRanges.filter(([a, b]) => a < line.to && b > line.from);
				const claim = (from: number, to: number) => {
					if (taken.some(([a, b]) => from < b && to > a)) return false;
					taken.push([from, to]);
					return true;
				};
				for (const link of parseWikilinks(text, line.from)) {
					if (!claim(link.from, link.to)) continue;
					if (link.embed && isImageTarget(link.note)) {
						const load = view.state.facet(imageLoader);
						if (!load) continue;
						const alt = link.width ? `|${link.width}${link.height ? `x${link.height}` : ""}` : "";
						entries.push({
							from: link.from,
							to: link.to,
							decoration: Decoration.replace({
								widget: new ImageWidget(
									alt,
									link.note,
									"",
									load,
									link.from,
									link.to,
									text.slice(link.from - line.from, link.to - line.from),
								),
							}),
						});
					} else if (link.embed) {
						entries.push({
							from: link.from,
							to: link.to,
							decoration: Decoration.replace({ widget: new EmbedWidget(link) }),
						});
					} else {
						entries.push({
							from: link.from,
							to: link.to,
							decoration: Decoration.replace({ widget: new WikilinkWidget(link) }),
						});
					}
				}
				for (const span of parseComments(text, line.from)) {
					if (claim(span.from, span.to))
						entries.push({ from: span.from, to: span.to, decoration: Decoration.replace({}) });
				}
				for (const span of parseHighlights(text, line.from)) {
					if (!claim(span.from, span.to)) continue;
					entries.push({ from: span.from, to: span.innerFrom, decoration: Decoration.replace({}) });
					entries.push({ from: span.innerTo, to: span.to, decoration: Decoration.replace({}) });
					entries.push({
						from: span.innerFrom,
						to: span.innerTo,
						decoration: Decoration.mark({ class: "cm-md-highlight" }),
					});
				}
				for (const span of parseInlineMath(text, line.from)) {
					if (!claim(span.from, span.to)) continue;
					entries.push({
						from: span.from,
						to: span.to,
						decoration: Decoration.replace({ widget: new MathWidget(span.text, false) }),
					});
				}
				for (const ref of parseFootnoteRefs(text, line.from)) {
					if (!claim(ref.from, ref.to)) continue;
					const handlers = view.state.facet(handlersFacet);
					entries.push({
						from: ref.from,
						to: ref.to,
						decoration: Decoration.replace({
							widget: new FootnoteWidget(
								ref.id,
								ref.definition ? null : (handlers.footnoteText?.(ref.id) ?? null),
								ref.definition,
							),
						}),
					});
				}
				for (const tag of parseTags(text, line.from)) {
					if (!claim(tag.from, tag.to)) continue;
					entries.push({
						from: tag.from,
						to: tag.to,
						decoration: Decoration.mark({ class: "cm-md-tag", attributes: { "data-flint-tag": tag.tag } }),
					});
				}
				const blockId = parseBlockId(text, line.from);
				if (blockId && claim(blockId.from, blockId.to)) {
					entries.push({ from: blockId.from, to: blockId.to, decoration: Decoration.replace({}) });
				}
			}
		}

		addMidTypingEmphasis(entries, view, fmEndPos);

		const ranges: Range<Decoration>[] = [];
		for (const entry of entries) {
			if (entry.from > entry.to) continue;
			if (entry.from === entry.to) {
				ranges.push(entry.decoration.range(entry.from));
			} else {
				ranges.push(entry.decoration.range(entry.from, entry.to));
			}
		}
		return ranges.length === 0 ? Decoration.none : RangeSet.of(ranges, true);
	}
}

export const markdownLivePreviewPlugin = ViewPlugin.fromClass(MarkdownLivePreviewPlugin, {
	decorations: (v) => v.decorations,
});

/**
 * Shadow-DOM theme for Markdown Live Preview mode, using pure Elanor `--semantic-*` tokens
 * and honoring the user's `sans` / `serif` prose typeface preference.
 */
export function markdownLivePreviewTheme(proseFont: FlintProseFont): Extension {
	const proseFamily =
		proseFont === "serif"
			? 'var(--primitive-font-family-serif, "Niphra Serif", Georgia, serif)'
			: 'var(--primitive-font-family-sans-serif, "Niphra Sans", "Helvetica Neue", Arial, sans-serif)';

	return EditorView.theme({
		"&:not(.cm-focused) .cm-activeLine": { backgroundColor: "transparent" },
		"& .cm-scroller": {
			fontFamily: proseFamily,
			lineHeight: "1.6",
		},
		"& .cm-content": {
			fontFamily: "inherit",
			padding: "10px 16px 28px",
			maxWidth: "72ch",
		},
		// Hide line-number gutter in Live Preview (just like PiClaw & Obsidian; raw mode restores it)
		"& .cm-gutters": {
			display: "none",
		},
		// Headings: source blank lines own block spacing; keep paddingBlock/marginBlock 0 so CM6 caret never drifts!
		".cm-md-h-line": {
			paddingBlock: "0",
			marginBlock: "0",
			color: "var(--semantic-color-text-primary)",
		},
		".cm-md-h1-line": { fontSize: "1.5em", fontWeight: "700", lineHeight: "1.25", letterSpacing: "-0.015em" },
		".cm-md-h2-line": { fontSize: "1.3em", fontWeight: "650", lineHeight: "1.28", letterSpacing: "-0.01em" },
		".cm-md-h3-line": { fontSize: "1.15em", fontWeight: "630", lineHeight: "1.32", letterSpacing: "-0.005em" },
		".cm-md-h4-line": { fontSize: "1.05em", fontWeight: "620", lineHeight: "1.36" },
		".cm-md-h5-line": { fontSize: "1em", fontWeight: "600", lineHeight: "1.4" },
		".cm-md-h6-line": {
			fontSize: "0.95em",
			fontWeight: "600",
			lineHeight: "1.4",
			color: "var(--semantic-color-text-secondary)",
		},
		".cm-md-h-line span": {
			fontSize: "inherit",
			lineHeight: "inherit",
		},
		".cm-md-heading-fold": {
			display: "inline-flex",
			alignItems: "center",
			justifyContent: "center",
			width: "16px",
			height: "16px",
			marginRight: "5px",
			borderRadius: "var(--semantic-dimension-radius-small)",
			color: "var(--semantic-color-text-secondary)",
			cursor: "pointer",
			verticalAlign: "middle",
		},
		".cm-md-heading-fold:hover": {
			color: "var(--semantic-color-text-primary)",
			backgroundColor: "var(--semantic-color-background-fill-ghost-neutral-hover)",
		},
		".cm-md-heading-collapsed-line": {
			display: "none",
		},
		// Inline formatting
		".cm-md-em": { fontStyle: "italic" },
		".cm-md-strong": { fontWeight: "700" },
		".cm-md-strike": { textDecoration: "line-through", color: "var(--semantic-color-text-secondary)" },
		".cm-md-inline-code": {
			fontFamily: "var(--semantic-typography-code-primary-font-family, monospace)",
			fontSize: "1em",
			backgroundColor: "var(--semantic-color-background-fill-secondary)",
			color: "var(--semantic-color-text-code)",
			padding: "1px 5px",
			borderRadius: "var(--semantic-dimension-radius-small)",
		},
		".cm-md-image": {
			display: "inline-flex",
			flexDirection: "column",
			maxWidth: "100%",
			color: "var(--semantic-color-text-secondary)",
		},
		".cm-md-image img": { maxWidth: "100%", maxHeight: "50vh", objectFit: "contain" },
		// Links
		".cm-md-link": {
			color: "var(--semantic-color-text-link)",
			textDecoration: "underline",
			textUnderlineOffset: "2px",
			cursor: "pointer",
		},
		".cm-md-link-invalid": {
			color: "var(--semantic-color-text-secondary)",
			textDecorationStyle: "dotted",
			cursor: "not-allowed",
		},
		// Horizontal rule
		".cm-md-hr": {
			border: "0",
			borderTop: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			margin: "8px 0",
			display: "block",
		},
		// Lists & task checkboxes (pure CSS classes — zero inline style attributes!)
		".cm-md-bullet": {
			display: "inline-block",
			width: "16px",
			textAlign: "center",
			marginRight: "6px",
			color: "var(--semantic-color-text-secondary)",
			fontWeight: "700",
		},
		".cm-md-list-number": {
			display: "inline-block",
			minWidth: "1.6em",
			textAlign: "right",
			marginRight: "6px",
			color: "var(--semantic-color-text-secondary)",
			fontWeight: "600",
			fontVariantNumeric: "tabular-nums",
		},
		".cm-md-checkbox": {
			cursor: "pointer",
			width: "15px",
			height: "15px",
			verticalAlign: "middle",
			margin: "0 7px 0 2px",
			accentColor: "var(--semantic-color-border-information)",
		},
		".cm-md-task-checked-text": {
			color: "var(--semantic-color-text-secondary)",
			textDecoration: "line-through",
		},
		".cm-md-list-depth-0": { "--cm-list-base": "0px" },
		".cm-md-list-depth-1": { "--cm-list-base": "22px" },
		".cm-md-list-depth-2": { "--cm-list-base": "44px" },
		".cm-md-list-depth-3": { "--cm-list-base": "66px" },
		".cm-md-list-depth-4": { "--cm-list-base": "88px" },
		".cm-md-list-depth-5": { "--cm-list-base": "110px" },
		".cm-md-list-item-line": {
			paddingLeft: "var(--cm-list-base, 0px)",
		},
		".cm-md-list-hang-bullet": {
			paddingLeft: "calc(var(--cm-list-base, 0px) + 22px)",
			textIndent: "-22px",
		},
		".cm-md-list-hang-task": {
			paddingLeft: "calc(var(--cm-list-base, 0px) + 24px)",
			textIndent: "-24px",
		},
		".cm-md-list-hang-ordered": {
			paddingLeft: "calc(var(--cm-list-base, 0px) + 2.1em)",
			textIndent: "-2.1em",
		},
		".cm-md-list-hang-bullet .cm-md-bullet, .cm-md-list-hang-ordered .cm-md-list-number": {
			textIndent: "0",
		},
		".cm-md-list-item-continuation": {
			paddingLeft: "calc(var(--cm-list-base, 0px) + 22px)",
		},
		// Blockquotes & Callouts
		".cm-md-blockquote-line": {
			boxShadow: "inset 3px 0 0 var(--semantic-color-border-primary)",
			paddingLeft: "12px",
			color: "var(--semantic-color-text-secondary)",
		},
		".cm-md-callout": {
			paddingInline: "12px",
			boxShadow: "inset 3px 0 0 var(--cm-callout-accent, var(--semantic-color-border-information))",
			backgroundColor:
				"color-mix(in oklch, var(--cm-callout-accent, var(--semantic-color-border-information)) 10%, transparent)",
		},
		".cm-md-callout-info": { "--cm-callout-accent": "var(--semantic-color-border-information)" },
		".cm-md-callout-tip": { "--cm-callout-accent": "var(--semantic-color-border-positive)" },
		".cm-md-callout-important": { "--cm-callout-accent": "var(--semantic-color-text-code-type)" },
		".cm-md-callout-warning": { "--cm-callout-accent": "var(--semantic-color-border-warning)" },
		".cm-md-callout-danger": { "--cm-callout-accent": "var(--semantic-color-border-negative)" },
		".cm-md-callout-hue-0": { "--cm-callout-accent": "hsl(0 65% 45%)" },
		".cm-md-callout-hue-1": { "--cm-callout-accent": "hsl(30 65% 45%)" },
		".cm-md-callout-hue-2": { "--cm-callout-accent": "hsl(60 65% 45%)" },
		".cm-md-callout-hue-3": { "--cm-callout-accent": "hsl(90 65% 45%)" },
		".cm-md-callout-hue-4": { "--cm-callout-accent": "hsl(120 65% 45%)" },
		".cm-md-callout-hue-5": { "--cm-callout-accent": "hsl(150 65% 45%)" },
		".cm-md-callout-hue-6": { "--cm-callout-accent": "hsl(180 65% 45%)" },
		".cm-md-callout-hue-7": { "--cm-callout-accent": "hsl(210 65% 45%)" },
		".cm-md-callout-hue-8": { "--cm-callout-accent": "hsl(240 65% 45%)" },
		".cm-md-callout-hue-9": { "--cm-callout-accent": "hsl(270 65% 45%)" },
		".cm-md-callout-hue-10": { "--cm-callout-accent": "hsl(300 65% 45%)" },
		".cm-md-callout-hue-11": { "--cm-callout-accent": "hsl(330 65% 45%)" },
		".cm-md-callout-line-first": { paddingTop: "6px", borderRadius: "0 6px 0 0" },
		".cm-md-callout-line-last": { paddingBottom: "6px", borderRadius: "0 0 6px 0" },
		".cm-md-callout-collapsed-line, .cm-md-block-source-hidden": { display: "none" },
		".cm-md-callout-title": {
			display: "inline-flex",
			alignItems: "center",
			gap: "6px",
			fontWeight: "650",
			marginRight: "6px",
			color: "var(--cm-callout-accent, var(--semantic-color-text-primary))",
		},
		".cm-md-callout-title-text": {
			fontWeight: "650",
			color: "var(--cm-callout-accent, var(--semantic-color-text-primary))",
		},
		".cm-md-callout-fold-icon, .cm-md-callout-icon": {
			display: "inline-flex",
			alignItems: "center",
			justifyContent: "center",
			cursor: "pointer",
		},
		// Fenced code blocks (exact `1em` monospace matching Source & Edit!)
		".cm-md-code-raw-line": {
			fontFamily: "var(--semantic-typography-code-primary-font-family, monospace)",
			fontSize: "1em",
		},
		".cm-md-code-fence-open": {
			backgroundColor: "var(--semantic-color-background-fill-secondary)",
			borderTop: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			borderLeft: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			borderRight: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			borderRadius: "6px 6px 0 0",
			padding: "3px 10px",
		},
		".cm-md-code-block-header": {
			display: "inline-flex",
			alignItems: "center",
			justifyContent: "space-between",
			width: "100%",
			fontFamily: "var(--semantic-font-family-ui)",
		},
		".cm-md-code-block-lang": {
			fontSize: "0.78em",
			color: "var(--semantic-color-text-secondary)",
		},
		".cm-md-code-copy-btn": {
			appearance: "none",
			border: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			borderRadius: "var(--semantic-dimension-radius-small)",
			background: "transparent",
			color: "var(--semantic-color-text-secondary)",
			fontSize: "0.75em",
			padding: "1px 6px",
			cursor: "pointer",
		},
		".cm-md-code-copy-btn:hover": {
			color: "var(--semantic-color-text-primary)",
			backgroundColor: "var(--semantic-color-background-fill-ghost-neutral-hover)",
		},
		".cm-md-code-line": {
			backgroundColor: "var(--semantic-color-background-fill-secondary)",
			color: "var(--semantic-color-text-code)",
			fontFamily: "var(--semantic-typography-code-primary-font-family, monospace)",
			fontSize: "1em",
			lineHeight: "1.5",
			borderLeft: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			borderRight: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			paddingInline: "12px",
		},
		".cm-md-highlight": {
			backgroundColor: "color-mix(in oklch, var(--semantic-color-border-warning) 35%, transparent)",
			borderRadius: "2px",
			padding: "0 1px",
		},
		".cm-md-tag": {
			color: "var(--semantic-color-text-link)",
			backgroundColor: "color-mix(in oklch, var(--semantic-color-border-information) 14%, transparent)",
			borderRadius: "999px",
			padding: "0 6px",
			cursor: "pointer",
		},
		".cm-md-footnote-ref": {
			position: "relative",
			color: "var(--semantic-color-text-link)",
			fontSize: "0.78em",
			verticalAlign: "super",
			cursor: "pointer",
		},
		".cm-md-math": {
			fontFamily: "var(--semantic-typography-code-primary-font-family, monospace)",
			fontStyle: "italic",
			color: "var(--semantic-color-text-code-type)",
		},
		".cm-md-math-display": { display: "block", textAlign: "center", padding: "6px 0" },
		".cm-md-wikilink": { textDecorationStyle: "dotted" },
		".cm-md-embed": {
			display: "block",
			borderLeft: "3px solid var(--semantic-color-border-information)",
			backgroundColor: "var(--semantic-color-background-fill-secondary)",
			borderRadius: "0 6px 6px 0",
			padding: "6px 12px",
			margin: "4px 0",
			cursor: "pointer",
		},
		".cm-md-embed-title": { display: "block", fontWeight: "650", color: "var(--semantic-color-text-link)" },
		".cm-md-embed-body": {
			display: "block",
			color: "var(--semantic-color-text-secondary)",
		},
		".cm-md-embed-missing": { fontStyle: "italic" },
		".cm-md-embed-heading": { margin: "0.4em 0 0.2em", fontSize: "1.05em" },
		".cm-md-embed-paragraph": { margin: "0.3em 0" },
		".cm-md-embed-list": { margin: "0.3em 0", paddingLeft: "1.4em" },
		".cm-md-embed-code": {
			margin: "0.3em 0",
			padding: "6px 10px",
			borderRadius: "6px",
			backgroundColor: "var(--semantic-color-background-fill-tertiary)",
			overflowX: "auto",
			fontSize: "0.9em",
		},
		".cm-md-embed-table": { borderCollapse: "collapse", margin: "0.3em 0" },
		".cm-md-embed-table th, .cm-md-embed-table td": {
			border: "1px solid var(--semantic-color-border-primary)",
			padding: "2px 8px",
		},
		".cm-md-diagram": { display: "block", textAlign: "center", padding: "6px 0" },
		".cm-md-diagram-img": { maxWidth: "100%" },
		".cm-md-diagram-error": { color: "var(--semantic-color-text-danger)", fontStyle: "italic" },
		".cm-md-footnote-def": {
			color: "var(--semantic-color-text-link)",
			fontWeight: "650",
			cursor: "pointer",
		},
		".cm-md-footnote-popover": {
			position: "absolute",
			zIndex: "20",
			maxWidth: "320px",
			padding: "8px 10px",
			borderRadius: "8px",
			border: "1px solid var(--semantic-color-border-primary)",
			backgroundColor: "var(--semantic-color-background-fill-primary)",
			color: "var(--semantic-color-text-primary)",
			fontSize: "0.9em",
			whiteSpace: "pre-wrap",
			boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
		},
		".cm-md-image-frame": { position: "relative", display: "inline-block", maxWidth: "100%" },
		".cm-md-image-resize": {
			position: "absolute",
			right: "-4px",
			bottom: "-4px",
			width: "14px",
			height: "14px",
			borderRadius: "3px",
			backgroundColor: "var(--semantic-color-border-information)",
			cursor: "nwse-resize",
			opacity: "0",
		},
		".cm-md-image-frame:hover .cm-md-image-resize": { opacity: "1" },
		".cm-md-image-crop": {
			position: "absolute",
			top: "6px",
			right: "6px",
			appearance: "none",
			border: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			borderRadius: "var(--semantic-dimension-radius-small)",
			background: "var(--semantic-color-background-fill-secondary)",
			color: "var(--semantic-color-text-primary)",
			fontSize: "0.75em",
			padding: "2px 8px",
			cursor: "pointer",
			opacity: "0",
		},
		".cm-md-image-frame:hover .cm-md-image-crop": { opacity: "1" },
		".cm-md-code-fence-close": {
			backgroundColor: "var(--semantic-color-background-fill-secondary)",
			borderLeft: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			borderRight: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			borderBottom: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
			borderRadius: "0 0 6px 6px",
			height: "5px",
			fontSize: "0",
			lineHeight: "0",
			overflow: "hidden",
		},
	});
}

export function createMarkdownLivePreviewExtension(
	proseFont: FlintProseFont,
	load: LoadImage,
	handlers: FlintLivePreviewHandlers = {},
	readableLine = true,
): Extension {
	return [
		imageLoader.of(load),
		handlersFacet.of(handlers),
		readableLine ? [] : EditorView.theme({ "& .cm-content": { maxWidth: "none" } }),
		livePreviewFrozenField,
		livePreviewPointerFreeze,
		EditorView.domEventHandlers({
			click(event, view) {
				const target =
					event.target instanceof Element ? event.target.closest<HTMLElement>("[data-flint-tag]") : null;
				const tag = target?.dataset.flintTag;
				if (!tag) return false;
				event.preventDefault();
				view.state.facet(handlersFacet).onTag?.(tag);
				return true;
			},
		}),
		markdownLivePreviewPlugin,
		markdownLivePreviewTheme(proseFont),
	];
}
