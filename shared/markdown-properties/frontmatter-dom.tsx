// Shared Obsidian-style frontmatter renderer (both React `<FrontmatterProperties>` for read-only Live preview
// and imperative `buildFrontmatterElement` for `pi.files.markdown`), with property-type icons, bold field names,
// formatted dates, rounded tag pills, and Elanor horizontal lines (no outer box).

import { Checkbox } from "@earendil-works/elanor-react";
import {
	type FrontmatterEntry,
	type FrontmatterFieldKind,
	formatFrontmatterDate,
	type ParsedFrontmatter,
} from "./frontmatter.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

// One set of property marks for React, the type picker and the built-in Files viewer.
// Host action icons do not include a matching set for all eight field types.
const fieldPaths: Record<FrontmatterFieldKind, string> = {
	text: "M3 5V3h10v2M8 3v10M5.5 13h5",
	tags: "M2 8V2h6l6 6-6 6zM5 5h.2",
	list: "M6 4h8M6 8h8M6 12h8M2 4h.3M2 8h.3M2 12h.3",
	date: "M3 3.5h10q1 0 1 1V13q0 1-1 1H3q-1 0-1-1V4.5q0-1 1-1ZM5 2v3M11 2v3M2 7h12",
	datetime: "M14 8a6 6 0 1 1-12 0 6 6 0 1 1 12 0ZM8 4.5V8l2.5 1.5",
	checkbox: "M4 2.5h8q1.5 0 1.5 1.5v8q0 1.5-1.5 1.5H4q-1.5 0-1.5-1.5V4q0-1.5 1.5-1.5ZM5 8l2 2 4-4",
	number: "M2 6h12M2 10h12M7 2l-2 12M11 2 9 14",
	link: "M6.8 9.2a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2L7.7 4.1M9.2 6.8a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1.1-1.1",
};

export function FrontmatterFieldIcon({ kind }: { readonly kind: FrontmatterFieldKind }) {
	return (
		<svg
			aria-hidden="true"
			data-editor-field-mark=""
			viewBox="0 0 16 16"
			width="12"
			height="12"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d={fieldPaths[kind]} />
		</svg>
	);
}

export function renderFrontmatterEntryValue(entry: FrontmatterEntry) {
	if (Array.isArray(entry.value)) {
		if (entry.value.length === 0) return <span data-editor-frontmatter-empty="">—</span>;
		return (
			<span data-editor-frontmatter-pills="">
				{entry.value.map((item, index) => (
					<span data-editor-frontmatter-pill="" key={`${index}-${item}`}>
						{item}
					</span>
				))}
			</span>
		);
	}
	const scalar = String(entry.value);
	if (!scalar) return <span data-editor-frontmatter-empty="">—</span>;
	if (entry.kind === "date" || entry.kind === "datetime") {
		return (
			<span data-editor-frontmatter-date="">
				<span title={scalar}>{formatFrontmatterDate(scalar)}</span>
			</span>
		);
	}
	if (entry.kind === "checkbox") {
		const checked = scalar.toLowerCase() === "true";
		return (
			<Checkbox.Root aria-label={entry.key} checked={checked} data-editor-frontmatter-bool="" disabled>
				<Checkbox.Indicator />
			</Checkbox.Root>
		);
	}
	if (entry.kind === "link") {
		return (
			<a data-editor-frontmatter-link="" href={scalar} rel="noopener noreferrer" target="_blank">
				{scalar}
			</a>
		);
	}
	return scalar;
}

export function FrontmatterProperties({ frontmatter }: { readonly frontmatter: ParsedFrontmatter }) {
	if (frontmatter.entries.length === 0) return null;

	return (
		<div data-editor-frontmatter={frontmatter.format}>
			<dl data-editor-frontmatter-fields="">
				{frontmatter.entries.map((entry, index) => (
					<div data-editor-frontmatter-row="" key={`${index}-${entry.key}`}>
						<dt data-editor-frontmatter-key="">
							<span data-editor-frontmatter-icon="">
								<FrontmatterFieldIcon kind={entry.kind} />
							</span>
							<span data-editor-frontmatter-label="">{entry.key}</span>
						</dt>
						<dd data-editor-frontmatter-value="">{renderFrontmatterEntryValue(entry)}</dd>
					</div>
				))}
			</dl>
		</div>
	);
}

// ── Imperative DOM builder for `pi.files.markdown` (`Show as: Markdown`) ──

function createTypeIconDom(doc: Document, kind: FrontmatterFieldKind): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("data-editor-field-mark", "");
	svg.setAttribute("width", "12");
	svg.setAttribute("height", "12");
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "1.5");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("aria-hidden", "true");

	const path = doc.createElementNS(SVG_NS, "path");
	path.setAttribute("d", fieldPaths[kind]);
	svg.appendChild(path);
	return svg;
}

export function buildFrontmatterDomElement(doc: Document, frontmatter: ParsedFrontmatter): HTMLElement {
	const fmRoot = doc.createElement("div");
	fmRoot.setAttribute("data-editor-frontmatter", frontmatter.format);
	const dl = doc.createElement("dl");
	dl.setAttribute("data-editor-frontmatter-fields", "");

	for (const entry of frontmatter.entries) {
		const row = doc.createElement("div");
		row.setAttribute("data-editor-frontmatter-row", "");

		const dt = doc.createElement("dt");
		dt.setAttribute("data-editor-frontmatter-key", "");
		const iconWrap = doc.createElement("span");
		iconWrap.setAttribute("data-editor-frontmatter-icon", "");
		iconWrap.appendChild(createTypeIconDom(doc, entry.kind));
		const labelSpan = doc.createElement("span");
		labelSpan.setAttribute("data-editor-frontmatter-label", "");
		labelSpan.textContent = entry.key;
		dt.append(iconWrap, labelSpan);

		const dd = doc.createElement("dd");
		dd.setAttribute("data-editor-frontmatter-value", "");

		if (Array.isArray(entry.value)) {
			if (entry.value.length === 0) {
				dd.textContent = "—";
			} else {
				const pills = doc.createElement("span");
				pills.setAttribute("data-editor-frontmatter-pills", "");
				for (const item of entry.value) {
					const pill = doc.createElement("span");
					pill.setAttribute("data-editor-frontmatter-pill", "");
					pill.textContent = item;
					pills.appendChild(pill);
				}
				dd.appendChild(pills);
			}
		} else {
			const scalar = String(entry.value);
			if (!scalar) {
				dd.textContent = "—";
			} else if (entry.kind === "date" || entry.kind === "datetime") {
				const dateWrap = doc.createElement("span");
				dateWrap.setAttribute("data-editor-frontmatter-date", "");
				const txt = doc.createElement("span");
				txt.textContent = formatFrontmatterDate(scalar);
				dateWrap.append(txt);
				dd.appendChild(dateWrap);
			} else if (entry.kind === "checkbox") {
				const cb = doc.createElement("input");
				cb.type = "checkbox";
				cb.checked = scalar.toLowerCase() === "true";
				cb.disabled = true;
				cb.setAttribute("data-editor-frontmatter-bool", "");
				dd.appendChild(cb);
			} else if (entry.kind === "link") {
				const a = doc.createElement("a");
				a.setAttribute("data-editor-frontmatter-link", "");
				a.href = scalar;
				a.target = "_blank";
				a.rel = "noopener noreferrer";
				a.textContent = scalar;
				dd.appendChild(a);
			} else {
				dd.textContent = scalar;
			}
		}

		row.append(dt, dd);
		dl.appendChild(row);
	}

	fmRoot.appendChild(dl);
	return fmRoot;
}
