// Pure workspace Markdown link & image resolution helpers for `rcarmo.editor`.
// Resolves relative workspace targets (`./SPEC.md`, `../src/app.ts#L42`), `#heading` anchors,
// and relative image paths (`./assets/arch.svg`) while rejecting dangerous schemes and `..` escapes.

export type ResolvedMarkdownLink =
	| {
			readonly kind: "external";
			readonly href: string;
	  }
	| {
			readonly kind: "anchor";
			readonly fragment: string;
	  }
	| {
			readonly kind: "workspace";
			readonly path: string;
			readonly line?: number;
			readonly anchor?: string;
	  };

export const EDITOR_IMAGE_SENTINEL_PREFIX = "/__rcarmo_editor_img__";

const EXTERNAL_SCHEME_RE = /^(?:https?:|mailto:|tel:)/i;
const FORBIDDEN_SCHEME_RE = /^(?:javascript|vbscript|data|file|blob):/i;

function hasSchemeBeforeDelimiter(raw: string): boolean {
	const firstDelim = raw.search(/[/?#]/);
	const head = firstDelim < 0 ? raw : raw.slice(0, firstDelim);
	return head.includes(":");
}

function parseLineOrAnchorFragment(rawFrag: string | undefined): {
	readonly line?: number;
	readonly anchor?: string;
} {
	if (!rawFrag) return {};
	let decoded = rawFrag;
	try {
		decoded = decodeURIComponent(rawFrag);
	} catch {
		decoded = rawFrag;
	}
	const trimmed = decoded.trim();
	if (!trimmed) return {};
	const lineMatch = /^L(\d+)(?:-L?\d+)?$/i.exec(trimmed);
	if (lineMatch?.[1]) {
		const n = Number.parseInt(lineMatch[1], 10);
		if (Number.isInteger(n) && n >= 1) {
			return { line: n };
		}
	}
	return { anchor: trimmed };
}

export function resolveRelativePathAgainstFile(currentFilePath: string, rawRelPath: string): string | null {
	const cleanTarget = rawRelPath.trim().replaceAll("\\", "/");
	if (!cleanTarget || cleanTarget.includes("\0") || cleanTarget.startsWith("//")) {
		return null;
	}
	const cleanCurrent = currentFilePath.trim().replaceAll("\\", "/");
	const isAbsCurrent = cleanCurrent.startsWith("/");

	if (cleanTarget.startsWith("/")) {
		const absParts: string[] = [];
		for (const seg of cleanTarget.split("/")) {
			if (!seg || seg === ".") continue;
			if (seg === "..") {
				if (absParts.length === 0) return null;
				absParts.pop();
			} else {
				absParts.push(seg);
			}
		}
		return `/${absParts.join("/")}`;
	}

	const baseParts = cleanCurrent.split("/").filter(Boolean);
	// Drop the file name so resolution starts in `currentFilePath`'s parent directory.
	if (baseParts.length > 0) {
		baseParts.pop();
	}

	for (const seg of cleanTarget.split("/")) {
		if (!seg || seg === ".") continue;
		if (seg === "..") {
			if (baseParts.length === 0) return null;
			baseParts.pop();
		} else {
			baseParts.push(seg);
		}
	}

	if (isAbsCurrent) {
		return baseParts.length === 0 ? "/" : `/${baseParts.join("/")}`;
	}
	return baseParts.length === 0 ? "." : baseParts.join("/");
}

export function parseMarkdownLinkTarget(currentFilePath: string, rawHref: string): ResolvedMarkdownLink | null {
	const trimmed = rawHref.trim();
	if (!trimmed || trimmed.startsWith("//") || FORBIDDEN_SCHEME_RE.test(trimmed)) {
		return null;
	}
	if (EXTERNAL_SCHEME_RE.test(trimmed)) {
		return { kind: "external", href: trimmed };
	}
	if (hasSchemeBeforeDelimiter(trimmed)) {
		return null;
	}
	if (trimmed.startsWith("#")) {
		const rawFrag = trimmed.slice(1);
		let decoded = rawFrag;
		try {
			decoded = decodeURIComponent(rawFrag);
		} catch {
			decoded = rawFrag;
		}
		const clean = decoded.trim();
		return clean ? { kind: "anchor", fragment: clean } : null;
	}

	const hashIdx = trimmed.indexOf("#");
	const withoutHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
	const rawFrag = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : undefined;
	const queryIdx = withoutHash.indexOf("?");
	const rawPathPart = (queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash).trim();
	if (!rawPathPart) {
		const frag = parseLineOrAnchorFragment(rawFrag);
		if (frag.anchor) return { kind: "anchor", fragment: frag.anchor };
		return null;
	}

	let decodedPath = rawPathPart;
	try {
		decodedPath = decodeURIComponent(rawPathPart);
	} catch {
		decodedPath = rawPathPart;
	}

	const resolved = resolveRelativePathAgainstFile(currentFilePath, decodedPath);
	if (!resolved) return null;
	const { line, anchor } = parseLineOrAnchorFragment(rawFrag);
	return {
		kind: "workspace",
		path: resolved,
		...(line !== undefined ? { line } : {}),
		...(anchor !== undefined ? { anchor } : {}),
	};
}

export function resolveRelativeMarkdownImagePath(currentFilePath: string, rawSrc: string): string | null {
	const trimmed = rawSrc.trim();
	if (
		!trimmed ||
		trimmed.startsWith("#") ||
		trimmed.startsWith("//") ||
		EXTERNAL_SCHEME_RE.test(trimmed) ||
		FORBIDDEN_SCHEME_RE.test(trimmed) ||
		hasSchemeBeforeDelimiter(trimmed)
	) {
		return null;
	}
	const cleanPart = (trimmed.split("#")[0]?.split("?")[0] ?? "").trim();
	if (!cleanPart) return null;
	let decoded = cleanPart;
	try {
		decoded = decodeURIComponent(cleanPart);
	} catch {
		decoded = cleanPart;
	}
	const resolved = resolveRelativePathAgainstFile(currentFilePath, decoded);
	if (!resolved || inferMarkdownImageMime(resolved) === null) return null;
	return resolved;
}

export function inferMarkdownImageMime(filePath: string): string | null {
	const clean = filePath.replace(/\/+$/, "").toLowerCase();
	const dot = clean.lastIndexOf(".");
	if (dot < 0) return null;
	switch (clean.slice(dot + 1)) {
		case "svg":
			return "image/svg+xml";
		case "png":
			return "image/png";
		case "jpg":
		case "jpeg":
			return "image/jpeg";
		case "gif":
			return "image/gif";
		case "webp":
			return "image/webp";
		case "avif":
			return "image/avif";
		case "bmp":
			return "image/bmp";
		case "ico":
			return "image/x-icon";
		default:
			return null;
	}
}

export function encodeSentinelImagePath(resolvedPath: string): string {
	const clean = resolvedPath.startsWith("/") ? resolvedPath : `/${resolvedPath}`;
	return `${EDITOR_IMAGE_SENTINEL_PREFIX}${clean}`;
}

export function decodeSentinelImagePath(src: string): string | null {
	if (!src.startsWith(`${EDITOR_IMAGE_SENTINEL_PREFIX}/`)) return null;
	const raw = src.slice(EDITOR_IMAGE_SENTINEL_PREFIX.length);
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

export function slugifyMarkdownHeading(text: string): string {
	return text
		.toLowerCase()
		.trim()
		.replace(/[^\p{L}\p{N}\s_-]/gu, "")
		.replace(/\s+/g, "-");
}

export function findHeadingElementByAnchor(container: ParentNode, fragment: string): HTMLElement | null {
	const clean = fragment.trim();
	if (!clean) return null;
	for (const el of container.querySelectorAll<HTMLElement>("[id]")) {
		if (el.id === clean) return el;
	}
	const wantSlug = slugifyMarkdownHeading(clean);
	if (!wantSlug) return null;
	for (const heading of container.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) {
		if (slugifyMarkdownHeading(heading.textContent ?? "") === wantSlug) {
			return heading;
		}
	}
	return null;
}

export function classifyLivePreviewLinkHref(
	rawUrl: string,
): { readonly kind: "external"; readonly href: string } | { readonly kind: "local"; readonly raw: string } | null {
	const v = rawUrl.trim();
	if (!v || v.startsWith("//") || FORBIDDEN_SCHEME_RE.test(v)) return null;
	if (EXTERNAL_SCHEME_RE.test(v)) return { kind: "external", href: v };
	if (hasSchemeBeforeDelimiter(v)) return null;
	return { kind: "local", raw: v };
}
