// Reading inherits the page's Markdown engines, KaTeX stylesheet and fonts.
// CodeMirror widgets live in a shadow root outside that React tree. Chord
// requires static imports, so use the local renderers directly in Live preview.
import katex from "katex";
import { render as renderMermaid } from "pele";

/** Native MathML needs no webfonts. Leave untrusted or invalid TeX as source. */
export function renderMath(host: HTMLElement, tex: string, display: boolean): void {
	const markup = mathML(tex, display);
	if (markup) insertSanitisedHtml(host, markup);
	else host.textContent = tex;
}

function mathML(tex: string, display: boolean): string | null {
	let reachesOutside = false;
	try {
		const markup = katex.renderToString(tex, {
			displayMode: display,
			output: "mathml",
			throwOnError: true,
			trust: () => {
				reachesOutside = true;
				return false;
			},
			strict: "ignore",
			maxSize: 20,
			maxExpand: 1000,
		});
		return reachesOutside ? null : markup;
	} catch {
		return null; // Parse error: caller keeps the TeX source visible.
	}
}

// Keep the same bound as the page's diagram engine across widget remounts.
const diagrams = new Map<string, string | null>();
const MAX_DIAGRAMS = 256;

/** Draw a Mermaid fence for an isolated SVG image, never inline SVG. */
export function renderDiagram(source: string): string | null {
	const cached = diagrams.get(source);
	if (cached !== undefined) {
		diagrams.delete(source);
		diagrams.set(source, cached);
		return cached;
	}
	let svg: string | null;
	try {
		svg = renderMermaid(source, {
			fontSize: 14,
			images: false,
			linkSchemes: ["http", "https", "mailto"],
		}).svg;
	} catch {
		svg = null;
	}
	if (diagrams.size >= MAX_DIAGRAMS) diagrams.delete(diagrams.keys().next().value!);
	diagrams.set(source, svg);
	return svg;
}

const FORBIDDEN_TAGS = new Set(["script", "iframe", "object", "embed", "link", "meta", "base", "form", "style"]);

/**
 * Insert renderer HTML (KaTeX MathML) into `host` after stripping anything
 * executable: forbidden tags, event-handler attributes and non-http(s)
 * hrefs. Renderer output is already trust-disabled; this is defence in depth
 * for the editor's shadow DOM.
 */
function insertSanitisedHtml(host: HTMLElement, html: string): void {
	const doc = new DOMParser().parseFromString(html, "text/html");
	const walk = (node: Node) => {
		for (const child of [...node.childNodes]) {
			if (child instanceof Element) {
				if (FORBIDDEN_TAGS.has(child.tagName.toLowerCase())) {
					child.remove();
					continue;
				}
				for (const attr of [...child.attributes]) {
					const name = attr.name.toLowerCase();
					if (name.startsWith("on") || name === "style") child.removeAttribute(attr.name);
					else if ((name === "href" || name === "xlink:href") && !/^(?:https?:|#)/i.test(attr.value)) {
						child.removeAttribute(attr.name);
					}
				}
			}
			walk(child);
		}
	};
	walk(doc.body);
	host.replaceChildren(...[...doc.body.childNodes].map((node) => host.ownerDocument.importNode(node, true)));
}

/** SVG markup as a blob URL for an `<img>` — scripts cannot run in image context. */
export function svgBlobUrl(svg: string): string {
	return URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
}
