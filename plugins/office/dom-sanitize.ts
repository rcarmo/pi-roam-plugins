// Defense-in-depth DOM and CSS sanitization for untrusted Office documents rendered in the browser.
// Strips executable tags, inline event handlers, external tracking URLs, and unsafe link schemes.

const FORBIDDEN_TAG_NAMES = new Set([
	"script",
	"iframe",
	"frame",
	"frameset",
	"object",
	"embed",
	"applet",
	"form",
	"input",
	"button",
	"select",
	"textarea",
	"meta",
	"base",
	"link",
	"style",
]);

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp|avif);base64,[a-z0-9+/=\s]+$/i;

/** Returns a safe hyperlink target (`https:`, `http:`, `mailto:`, or `#anchor`), or `undefined` if unsafe. */
export function sanitizeSafeHref(rawHref: string | null | undefined): string | undefined {
	if (!rawHref) return undefined;
	const trimmed = rawHref.trim();
	if (!trimmed) return undefined;
	if (trimmed.startsWith("#")) {
		return trimmed;
	}
	try {
		const parsed = new URL(trimmed, "https://office.invalid");
		if (parsed.origin === "https://office.invalid" && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
			return undefined;
		}
		if (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:") {
			return trimmed;
		}
	} catch {
		return undefined;
	}
	return undefined;
}

/** Returns a safe image source (`data:image/...` raster data URI or `blob:`), blocking external beacons and SVG scripts. */
export function sanitizeSafeImageSrc(rawSrc: string | null | undefined): string | undefined {
	if (!rawSrc) return undefined;
	const trimmed = rawSrc.trim();
	if (trimmed.startsWith("blob:")) return trimmed;
	if (SAFE_DATA_IMAGE_RE.test(trimmed)) return trimmed;
	return undefined;
}

/** Sanitizes CSS text extracted from `docx-preview` before adopting it into an isolated ShadowRoot `CSSStyleSheet`. */
export function sanitizeCssForShadowSheet(rawCss: string): string {
	if (!rawCss) return "";
	return rawCss
		.replace(/@import\b[^;]*;?/gi, "")
		.replace(/expression\s*\([^)]*\)/gi, "none")
		.replace(/javascript\s*:/gi, "")
		.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (_match, _quote: string, rawUrl: string) => {
			const candidate = rawUrl.trim();
			if (SAFE_DATA_IMAGE_RE.test(candidate) || candidate.startsWith("blob:")) {
				return `url("${candidate.replaceAll('"', "")}")`;
			}
			return "none";
		});
}

function sanitizeInlineStyleValue(cssText: string): string {
	return cssText
		.replace(/expression\s*\([^)]*\)/gi, "")
		.replace(/javascript\s*:/gi, "")
		.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (_match, _quote: string, rawUrl: string) => {
			const candidate = rawUrl.trim();
			if (SAFE_DATA_IMAGE_RE.test(candidate) || candidate.startsWith("blob:")) {
				return `url("${candidate.replaceAll('"', "")}")`;
			}
			return "none";
		});
}

/**
 * Scrubs an HTML subtree produced by `docx-preview` in-place before attaching it to an isolated ShadowRoot:
 * - Removes `<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<link>`, `<meta>`, `<style>`, etc.
 * - Removes all `on*` event handlers and `srcdoc` / `formaction` attributes.
 * - Restricts `<a href>` to `http:`, `https:`, `mailto:`, and `#` with `rel="noopener noreferrer"`.
 * - Restricts `<img src>` / SVG `href` to `blob:` and raster `data:image/*` URLs.
 * - Converts raw `style="..."` attributes to CSSOM declarations so `style-src 'self'` never trips on attributes.
 */
export function sanitizeRenderedSubtree(root: ParentNode): void {
	const elements = Array.from(root.querySelectorAll("*"));
	for (const el of elements) {
		const tag = (el.localName || el.nodeName).toLowerCase();
		if (FORBIDDEN_TAG_NAMES.has(tag)) {
			el.remove();
			continue;
		}

		for (const attr of Array.from(el.attributes)) {
			const attrName = attr.name.toLowerCase();
			if (attrName.startsWith("on") || attrName === "srcdoc" || attrName === "formaction") {
				el.removeAttribute(attr.name);
				continue;
			}
			if (attrName === "href" || attrName === "xlink:href") {
				if (tag === "a") {
					const safeHref = sanitizeSafeHref(attr.value);
					if (!safeHref) {
						el.removeAttribute(attr.name);
					} else {
						el.setAttribute("href", safeHref);
						if (!safeHref.startsWith("#")) {
							el.setAttribute("target", "_blank");
							el.setAttribute("rel", "noopener noreferrer");
						}
					}
				} else {
					const safeImg = sanitizeSafeImageSrc(attr.value);
					if (!safeImg) el.removeAttribute(attr.name);
					else el.setAttribute(attr.name, safeImg);
				}
				continue;
			}
			if (attrName === "src") {
				const safeSrc = sanitizeSafeImageSrc(attr.value);
				if (!safeSrc) el.removeAttribute(attr.name);
				else el.setAttribute("src", safeSrc);
				continue;
			}
			if (attrName === "style") {
				const rawStyle = attr.value;
				el.removeAttribute("style");
				if ("style" in el && el instanceof HTMLElement) {
					const clean = sanitizeInlineStyleValue(rawStyle);
					for (const decl of clean.split(";")) {
						const colon = decl.indexOf(":");
						if (colon <= 0) continue;
						const prop = decl.slice(0, colon).trim();
						const val = decl.slice(colon + 1).trim();
						if (prop && val) {
							el.style.setProperty(prop, val);
						}
					}
				}
			}
		}
	}
}
