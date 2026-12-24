// Shared Obsidian-style frontmatter renderer (both React `<FrontmatterProperties>` for `rcarmo.editor` View
// and imperative `buildFrontmatterElement` for `pi.files.markdown`), with property-type icons, bold field names,
// formatted dates, rounded tag pills, and Elanor horizontal lines (no outer box).

import {
	type FrontmatterEntry,
	type FrontmatterFieldKind,
	formatFrontmatterDate,
	type ParsedFrontmatter,
} from "./frontmatter.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

function FieldTypeIcon({ kind }: { readonly kind: FrontmatterFieldKind }) {
	switch (kind) {
		case "tags":
			return (
				<svg
					aria-hidden="true"
					fill="none"
					height="14"
					stroke="currentColor"
					strokeLinecap="round"
					strokeLinejoin="round"
					strokeWidth="1.6"
					viewBox="0 0 16 16"
					width="14"
				>
					<path d="M2.5 8.6V3.5a1 1 0 0 1 1-1h5.1a1 1 0 0 1 .7.3l4.2 4.2a1 1 0 0 1 0 1.4l-4.6 4.6a1 1 0 0 1-1.4 0L3.3 8.8a1 1 0 0 1-.8-.2Z" />
					<circle cx="5.5" cy="5.5" fill="currentColor" r="1" stroke="none" />
				</svg>
			);
		case "list":
			return (
				<svg
					aria-hidden="true"
					fill="none"
					height="14"
					stroke="currentColor"
					strokeLinecap="round"
					strokeWidth="1.6"
					viewBox="0 0 16 16"
					width="14"
				>
					<path d="M5.5 4h8M5.5 8h8M5.5 12h8" />
					<circle cx="2.75" cy="4" fill="currentColor" r="1" stroke="none" />
					<circle cx="2.75" cy="8" fill="currentColor" r="1" stroke="none" />
					<circle cx="2.75" cy="12" fill="currentColor" r="1" stroke="none" />
				</svg>
			);
		case "date":
			return (
				<svg
					aria-hidden="true"
					fill="none"
					height="14"
					stroke="currentColor"
					strokeLinecap="round"
					strokeLinejoin="round"
					strokeWidth="1.5"
					viewBox="0 0 16 16"
					width="14"
				>
					<circle cx="8" cy="8" r="6" />
					<path d="M8 4.75V8l2.25 1.5" />
				</svg>
			);
		case "checkbox":
			return (
				<svg
					aria-hidden="true"
					fill="none"
					height="14"
					stroke="currentColor"
					strokeLinecap="round"
					strokeLinejoin="round"
					strokeWidth="1.5"
					viewBox="0 0 16 16"
					width="14"
				>
					<rect height="11" rx="2" width="11" x="2.5" y="2.5" />
					<path d="m5.25 8.1 1.9 1.9 3.6-3.8" />
				</svg>
			);
		case "number":
			return (
				<svg
					aria-hidden="true"
					fill="none"
					height="14"
					stroke="currentColor"
					strokeLinecap="round"
					strokeWidth="1.5"
					viewBox="0 0 16 16"
					width="14"
				>
					<path d="M3 6h10M3 10h10M6.5 2.5l-1 11M10.5 2.5l-1 11" />
				</svg>
			);
		case "link":
			return (
				<svg
					aria-hidden="true"
					fill="none"
					height="14"
					stroke="currentColor"
					strokeLinecap="round"
					strokeLinejoin="round"
					strokeWidth="1.5"
					viewBox="0 0 16 16"
					width="14"
				>
					<path d="M6.8 9.2a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2L7.7 4.1" />
					<path d="M9.2 6.8a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1.1-1.1" />
				</svg>
			);
		default:
			return (
				<svg
					aria-hidden="true"
					fill="none"
					height="14"
					stroke="currentColor"
					strokeLinecap="round"
					strokeWidth="1.6"
					viewBox="0 0 16 16"
					width="14"
				>
					<path d="M2.5 4h11M2.5 8h8M2.5 12h9.5" />
				</svg>
			);
	}
}

function CalendarIcon() {
	return (
		<svg
			aria-hidden="true"
			fill="none"
			height="13"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth="1.4"
			viewBox="0 0 16 16"
			width="13"
		>
			<rect height="10.5" rx="1.8" width="11.5" x="2.25" y="3.25" />
			<path d="M5.25 2v2.25M10.75 2v2.25M2.25 6.5h11.5" />
		</svg>
	);
}

function renderEntryValueReact(entry: FrontmatterEntry) {
	if (Array.isArray(entry.value)) {
		if (entry.value.length === 0) return <span data-editor-frontmatter-empty="">—</span>;
		return (
			<span data-editor-frontmatter-pills="">
				{entry.value.map((item) => (
					<span data-editor-frontmatter-pill="" key={item}>
						{item}
					</span>
				))}
			</span>
		);
	}
	const scalar = String(entry.value);
	if (!scalar) return <span data-editor-frontmatter-empty="">—</span>;
	if (entry.kind === "date") {
		return (
			<span data-editor-frontmatter-date="">
				<span>{formatFrontmatterDate(scalar)}</span>
				<span data-editor-frontmatter-calendar="">
					<CalendarIcon />
				</span>
			</span>
		);
	}
	if (entry.kind === "checkbox") {
		const checked = scalar.toLowerCase() === "true";
		return (
			<input
				aria-label={entry.key}
				checked={checked}
				data-editor-frontmatter-bool=""
				disabled
				readOnly
				type="checkbox"
			/>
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
				{frontmatter.entries.map((entry) => (
					<div data-editor-frontmatter-row="" key={entry.key}>
						<dt data-editor-frontmatter-key="">
							<span data-editor-frontmatter-icon="">
								<FieldTypeIcon kind={entry.kind} />
							</span>
							<span data-editor-frontmatter-label="">{entry.key}</span>
						</dt>
						<dd data-editor-frontmatter-value="">{renderEntryValueReact(entry)}</dd>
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
	svg.setAttribute("width", "14");
	svg.setAttribute("height", "14");
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "1.55");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("aria-hidden", "true");

	const addPath = (d: string) => {
		const p = doc.createElementNS(SVG_NS, "path");
		p.setAttribute("d", d);
		svg.appendChild(p);
	};
	const addDot = (cx: string, cy: string, r = "1") => {
		const c = doc.createElementNS(SVG_NS, "circle");
		c.setAttribute("cx", cx);
		c.setAttribute("cy", cy);
		c.setAttribute("r", r);
		c.setAttribute("fill", "currentColor");
		c.setAttribute("stroke", "none");
		svg.appendChild(c);
	};

	switch (kind) {
		case "tags":
			addPath(
				"M2.5 8.6V3.5a1 1 0 0 1 1-1h5.1a1 1 0 0 1 .7.3l4.2 4.2a1 1 0 0 1 0 1.4l-4.6 4.6a1 1 0 0 1-1.4 0L3.3 8.8a1 1 0 0 1-.8-.2Z",
			);
			addDot("5.5", "5.5");
			break;
		case "list":
			addPath("M5.5 4h8M5.5 8h8M5.5 12h8");
			addDot("2.75", "4");
			addDot("2.75", "8");
			addDot("2.75", "12");
			break;
		case "date": {
			const c = doc.createElementNS(SVG_NS, "circle");
			c.setAttribute("cx", "8");
			c.setAttribute("cy", "8");
			c.setAttribute("r", "6");
			svg.appendChild(c);
			addPath("M8 4.75V8l2.25 1.5");
			break;
		}
		case "checkbox": {
			const r = doc.createElementNS(SVG_NS, "rect");
			r.setAttribute("x", "2.5");
			r.setAttribute("y", "2.5");
			r.setAttribute("width", "11");
			r.setAttribute("height", "11");
			r.setAttribute("rx", "2");
			svg.appendChild(r);
			addPath("m5.25 8.1 1.9 1.9 3.6-3.8");
			break;
		}
		case "number":
			addPath("M3 6h10M3 10h10M6.5 2.5l-1 11M10.5 2.5l-1 11");
			break;
		case "link":
			addPath("M6.8 9.2a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2L7.7 4.1");
			addPath("M9.2 6.8a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1.1-1.1");
			break;
		default:
			addPath("M2.5 4h11M2.5 8h8M2.5 12h9.5");
			break;
	}
	return svg;
}

function createCalendarIconDom(doc: Document): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("width", "13");
	svg.setAttribute("height", "13");
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "1.4");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("aria-hidden", "true");
	const r = doc.createElementNS(SVG_NS, "rect");
	r.setAttribute("x", "2.25");
	r.setAttribute("y", "3.25");
	r.setAttribute("width", "11.5");
	r.setAttribute("height", "10.5");
	r.setAttribute("rx", "1.8");
	svg.appendChild(r);
	const p = doc.createElementNS(SVG_NS, "path");
	p.setAttribute("d", "M5.25 2v2.25M10.75 2v2.25M2.25 6.5h11.5");
	svg.appendChild(p);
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
			} else if (entry.kind === "date") {
				const dateWrap = doc.createElement("span");
				dateWrap.setAttribute("data-editor-frontmatter-date", "");
				const txt = doc.createElement("span");
				txt.textContent = formatFrontmatterDate(scalar);
				const cal = doc.createElement("span");
				cal.setAttribute("data-editor-frontmatter-calendar", "");
				cal.appendChild(createCalendarIconDom(doc));
				dateWrap.append(txt, cal);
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
