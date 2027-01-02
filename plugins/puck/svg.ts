import { SaxesParser } from "saxes";

export const MAX_SVG = 48 * 1024;
const namespace = "http://www.w3.org/2000/svg";
const elements = new Set(
	"svg g defs title desc rect circle ellipse line polyline polygon path text tspan linearGradient radialGradient stop clipPath mask".split(
		" ",
	),
);
const labels = new Set(["id", "role", "aria-label"]);
const geometry = new Set(
	"x y x1 y1 x2 y2 cx cy r rx ry fx fy fr width height viewBox points offset opacity fill-opacity stroke-opacity stroke-width stroke-miterlimit stroke-dasharray stroke-dashoffset stop-opacity font-size letter-spacing dx dy".split(
		" ",
	),
);
const transforms = new Set(["transform", "gradientTransform"]);
const paints = new Set(["fill", "stroke", "stop-color", "color"]);
const enums = new Set(
	"preserveAspectRatio vector-effect fill-rule clip-rule stroke-linecap stroke-linejoin gradientUnits spreadMethod clipPathUnits maskUnits maskContentUnits text-anchor dominant-baseline font-weight font-style".split(
		" ",
	),
);
const cssNumber = /^[+\d.eE,%\s-]+$/;
const ident = /^[\w .,-]+$/;

/** Validate an inert SVG subset. Preserve the exact input of an accepted image. */
export function safeSvg(source: string): string {
	if (new TextEncoder().encode(source).length > MAX_SVG || source.includes("\0") || !source.isWellFormed())
		throw new Error("SVG exceeds 48 KiB or contains a NUL.");
	let depth = 0,
		count = 0,
		root = false;
	const parser = new SaxesParser({ xmlns: true });
	const bad = (message: string): never => {
		throw new Error(`SVG refused: ${message}`);
	};
	parser.on("error", (error) => bad(error.message.slice(0, 180)));
	parser.on("doctype", () => bad("document types are not supported"));
	parser.on("processinginstruction", () => bad("processing instructions are not supported"));
	parser.on("opentag", (tag) => {
		if (++count > 300 || ++depth > 20) bad("too many elements or nested groups");
		if (depth === 1) {
			if (root || tag.local !== "svg") bad("expected an SVG root");
			root = true;
		}
		if (tag.uri !== namespace || tag.prefix || !elements.has(tag.local)) bad(`unsupported element ${tag.name}`);
		const attrs = Object.values(tag.attributes);
		if (attrs.length > 40) bad("too many attributes");
		for (const { name, uri, value } of attrs) {
			if (name === "xmlns" && depth === 1 && value === namespace) continue;
			if (uri || value.length > (name === "d" || name === "points" ? 8_000 : 500))
				bad(`unsupported attribute ${name}`);
			const v = value.trim();
			const known =
				(labels.has(name) && ident.test(v)) ||
				(geometry.has(name) && cssNumber.test(v)) ||
				(transforms.has(name) &&
					/^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([+\d.eE,\s-]+\)\s*)+$/.test(v)) ||
				(paints.has(name) &&
					/^(?:#[\da-f]{3,8}|[a-z]+|(?:rgb|rgba|hsl|hsla)\([\d.,%+\s-]+\)|url\(#[\w-]+\))$/i.test(v)) ||
				(enums.has(name) && ident.test(v)) ||
				(name === "d" && /^[MmZzLlHhVvCcSsQqTtAa+\d.eE,\s-]+$/.test(v)) ||
				((name === "clip-path" || name === "mask") && /^url\(#[\w-]+\)$/.test(v));
			if (!known) bad(`unsupported attribute or value ${name}`);
			if (
				(geometry.has(name) || transforms.has(name) || name === "d") &&
				(v.match(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/g) ?? []).some((n) => Math.abs(Number(n)) > 1e5)
			)
				bad("coordinate outside the supported range");
		}
	});
	parser.on("closetag", () => {
		depth--;
	});
	parser.write(source).close();
	if (!root) bad("no SVG root found");
	return source;
}

/** Use only as the source of an img, never as inline markup or a navigation target. */
export const svgImageSource = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
