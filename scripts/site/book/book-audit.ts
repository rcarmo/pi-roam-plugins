import type { PDFDict as Dictionary } from "pdf-lib";

/** Full-book gates. Browser evaluator deliberately has no module-scope dependencies. */
export function inspectBook() {
	const errors: string[] = [],
		warnings: string[] = [];
	const pages = [...document.querySelectorAll<HTMLElement>(".pagedjs_page")];
	const anchors: Record<string, number> = {};
	const fonts = [...document.fonts].map((f) => ({ family: f.family, status: f.status }));
	if (!pages.length) errors.push("Pagination produced no pages");
	if (fonts.some((f) => f.status !== "loaded")) errors.push("Fonts not loaded");
	const visible = (e: Element) => {
		const s = getComputedStyle(e),
			r = e.getBoundingClientRect();
		return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
	};
	const outside = (a: DOMRect, b: DOMRect, t = 1.5) =>
		a.left < b.left - t || a.top < b.top - t || a.right > b.right + t || a.bottom > b.bottom + t;
	let diagramMinimumPt: number | null = null;
	const pageDetails = pages.map((page, i) => {
		const number = i + 1,
			bounds = page.getBoundingClientRect();
		const content = page.querySelector<HTMLElement>(".pagedjs_page_content");
		if (!content) {
			errors.push(`Page ${number}: no content box`);
			return { page: number, density: 0 };
		}
		const area = content.getBoundingClientRect();
		for (const e of page.querySelectorAll<HTMLElement>("[id]")) if (!anchors[e.id]) anchors[e.id] = number;
		let bottom = area.top,
			hasContent = false;
		for (const e of content.querySelectorAll<HTMLElement>("*")) {
			if (!visible(e) || e.closest("defs,style,script,title,desc")) continue;
			const r = e.getBoundingClientRect();
			const directText = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
			if (directText || e.matches("svg,img,figure,.fig")) {
				hasContent = true;
				bottom = Math.max(bottom, r.bottom);
				if (outside(r, bounds))
					errors.push(`Page ${number}: outside page: ${e.tagName} ${e.id || e.textContent?.trim().slice(0, 60)}`);
				if (outside(r, area)) errors.push(`Page ${number}: outside content: ${e.tagName} ${e.id || ""}`);
			}
			if (directText && !(e instanceof SVGElement)) {
				const pt = parseFloat(getComputedStyle(e).fontSize) * 0.75;
				// Floor matches the reference manuals' smallest body-page print text (6.0 pt footer mark, 6.2 pt Sources lines).
				if (pt < 5.95) errors.push(`Page ${number}: text ${pt.toFixed(2)}pt: ${e.textContent?.slice(0, 60)}`);
				const range = document.createRange();
				range.selectNodeContents(e);
				for (const box of range.getClientRects())
					if (box.width && outside(box, area)) {
						errors.push(`Page ${number}: clipped text: ${e.textContent?.slice(0, 60)}`);
						break;
					}
			}
		}
		for (const svg of content.querySelectorAll<SVGSVGElement>("svg")) {
			const sr = svg.getBoundingClientRect();
			// Measure text runs, not both a parent text and its child tspans.
			const labels = [...svg.querySelectorAll<SVGGraphicsElement>("text,tspan")].filter(
				(e) => !e.querySelector("tspan") && e.textContent?.trim() && visible(e),
			);
			const rects = labels.map((e) => e.getBoundingClientRect());
			labels.forEach((e, j) => {
				const c = e.getScreenCTM();
				const scale = c ? Math.min(Math.hypot(c.a, c.b), Math.hypot(c.c, c.d)) : 0;
				const pt = parseFloat(getComputedStyle(e).fontSize) * scale * 0.75;
				diagramMinimumPt = Math.min(diagramMinimumPt ?? Infinity, pt);
				if (pt < 6.95) errors.push(`Page ${number}: diagram text ${pt.toFixed(2)}pt: ${e.textContent}`);
				if (outside(rects[j], sr, 0.75)) errors.push(`Page ${number}: SVG label outside viewBox: ${e.textContent}`);
				for (let k = 0; k < j; k++) {
					const a = rects[j],
						b = rects[k];
					// SVG font boxes include unused ascender/descender space. Flag material
					// intersections, not adjacent baseline boxes touching by a pixel.
					const w = Math.min(a.right, b.right) - Math.max(a.left, b.left),
						h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
					if (w > 2 && h > 2 && w * h > 0.2 * Math.min(a.width * a.height, b.width * b.height))
						errors.push(`Page ${number}: overlapping SVG labels: ${labels[k].textContent} / ${e.textContent}`);
				}
			});
		}
		// Real shaped bounds, not estimates: text must stay inside its own box.
		for (const g of content.querySelectorAll<SVGGElement>(
			"svg g[data-kind=node], svg g[data-kind=cell], svg g[data-kind=byte], svg g[data-kind=segment]",
		)) {
			const frame = g.querySelector(":scope > rect");
			if (!frame) continue;
			const fr = frame.getBoundingClientRect();
			for (const t of g.querySelectorAll<SVGTextElement>(":scope > text:not([data-legend])")) {
				const tr = t.getBoundingClientRect();
				if (tr.left < fr.left - 0.5 || tr.right > fr.right + 0.5)
					errors.push(`Page ${number}: diagram text overflows its box: ${t.textContent}`);
			}
		}
		// A figure must sit inside a section so running heads and Sources lines stay truthful.
		for (const f of content.querySelectorAll(".fig"))
			if (!f.closest("section.sec")) errors.push(`Page ${number}: figure outside a section: ${f.id}`);
		const density = Math.min(1, Math.max(0, (bottom - area.top) / area.height));
		if (!hasContent) warnings.push(`Page ${number}: blank (check intentional parity page)`);
		else if (density < 0.45 && !content.querySelector(".cover,.part"))
			warnings.push(`Page ${number}: sparse content (${Math.round(density * 100)}%)`);
		return {
			page: number,
			density: Math.round(density * 1000) / 1000,
			kind: content.querySelector(".cover") ? "cover" : content.querySelector(".part") ? "part" : "body",
		};
	});
	const missingTargets: string[] = [];
	for (const a of document.querySelectorAll<HTMLAnchorElement>('.pagedjs_pages a[href^="#"]')) {
		let id: string;
		try {
			id = decodeURIComponent(a.hash.slice(1));
		} catch {
			missingTargets.push(a.hash);
			continue;
		}
		if (!anchors[id]) missingTargets.push(id);
		if (
			(a.classList.contains("page-ref") || a.classList.contains("xref")) &&
			!getComputedStyle(a, "::after").content.match(/\d/)
		)
			errors.push(`Unresolved page reference: ${id}`);
	}
	if (missingTargets.length) errors.push(`Missing paged targets: ${[...new Set(missingTargets)].join(", ")}`);
	return {
		errors: [...new Set(errors)],
		warnings,
		pages: pageDetails,
		anchorPages: anchors,
		fonts,
		diagramMinimumPt: diagramMinimumPt as number | null,
		missingTargets,
	};
}

/** Add a simple physical-page outline only when Chromium/Paged supplied none.
 * Editing the original document (not copying pages) preserves link annotations/tags.
 */
export async function finishPDF(
	bytes: Uint8Array,
	entries: { id: string; title: string }[],
	anchors: Record<string, number>,
	metadata: { title: string; author: string; subtitle: string },
	expectedPages: number,
) {
	const { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber } = await import("pdf-lib");
	const pdf = await PDFDocument.load(bytes);
	if (pdf.getPageCount() !== expectedPages)
		throw new Error(`PDF pages ${pdf.getPageCount()} != paged DOM ${expectedPages}`);
	pdf.setTitle(metadata.title);
	pdf.setAuthor(metadata.author);
	pdf.setSubject(metadata.subtitle);
	const name = PDFName.of;
	const pages = pdf.getPages();
	for (const [index, page] of pages.entries()) {
		for (const { width, height } of [page.getMediaBox(), page.getTrimBox()]) {
			if (width !== 612 || height !== 792)
				throw new Error(`PDF page ${index + 1} is not US Letter: ${width}×${height}`);
		}
	}
	if (
		pdf.getTitle() !== metadata.title ||
		pdf.getAuthor() !== metadata.author ||
		pdf.getSubject() !== metadata.subtitle
	) {
		throw new Error("PDF metadata does not match the book manifest");
	}
	const existing = pdf.catalog.lookupMaybe(name("Outlines"), PDFDict);
	const hasOutline = !!existing?.get?.(PDFName.of("First"));
	if (!hasOutline) {
		const ctx = pdf.context,
			root = ctx.obj({ Type: "Outlines" }),
			rootRef = ctx.register(root);
		const items = entries.map((entry) => {
			const physical = anchors[entry.id];
			if (!physical || !pdf.getPages()[physical - 1]) throw new Error(`No outline page: ${entry.id}`);
			const dict = ctx.obj({
				Title: PDFHexString.fromText(entry.title),
				Parent: rootRef,
				Dest: [pdf.getPages()[physical - 1].ref, PDFName.of("XYZ"), null, null, null],
			});
			return { dict, ref: ctx.register(dict) };
		});
		items.forEach((item, i) => {
			if (i) item.dict.set(PDFName.of("Prev"), items[i - 1].ref);
			if (i + 1 < items.length) item.dict.set(PDFName.of("Next"), items[i + 1].ref);
		});
		if (items.length) {
			root.set(PDFName.of("First"), items[0].ref);
			root.set(PDFName.of("Last"), items.at(-1)!.ref);
			root.set(PDFName.of("Count"), PDFNumber.of(items.length));
		}
		pdf.catalog.set(PDFName.of("Outlines"), rootRef);
	}
	// Chromium writes explicit bookmark destinations and named annotation destinations.
	const pageRefs = new Set(pages.map((p) => p.ref.toString()));
	const destinations = pdf.catalog.lookupMaybe(name("Dests"), PDFDict);
	function checkDestination(value: unknown, context: string) {
		const destination = value instanceof PDFName ? destinations?.lookup(value) : value;
		if (!(destination instanceof PDFArray) || !pageRefs.has(destination.get(0)?.toString())) {
			throw new Error(`Invalid PDF destination: ${context}`);
		}
	}
	const get = (dict: Dictionary, key: string) => dict.lookupMaybe(name(key), PDFDict);
	const outline = get(pdf.catalog, "Outlines");
	const head = outline && get(outline, "First");
	if (!head) throw new Error("PDF has no bookmarks");
	const seen = new Set<Dictionary>();
	function checkOutline(item: Dictionary | undefined) {
		while (item) {
			if (seen.has(item)) throw new Error("PDF bookmark tree has a cycle");
			seen.add(item);
			checkDestination(item.lookup(name("Dest")), `bookmark ${item.get(name("Title"))}`);
			checkOutline(get(item, "First"));
			item = get(item, "Next");
		}
	}
	checkOutline(head);
	for (const [index, page] of pages.entries()) {
		const annots = page.node.Annots();
		for (let i = 0; annots && i < annots.size(); i++) {
			const annot = annots.lookup(i, PDFDict);
			const dest = annot.lookup(name("Dest"));
			if (dest) checkDestination(dest, `page ${index + 1} annotation`);
			const action = get(annot, "A");
			if (action?.get(name("S")) === name("GoTo"))
				checkDestination(action.lookup(name("D")), `page ${index + 1} GoTo action`);
		}
	}
	const tagged = !!get(pdf.catalog, "StructTreeRoot")?.get(name("K"));
	if (!tagged) throw new Error("Requested tagged PDF has no populated StructTreeRoot");
	return { bytes: await pdf.save(), outline: hasOutline ? "existing" : "generated", tagged };
}
