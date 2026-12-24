import { inflateRawSync } from "node:zlib";
import { SaxesParser } from "saxes";
import { type DiagramInspection, MAX_DIAGRAM_BYTES, MAX_DIAGRAM_PAGES, MAX_XML_CHARS } from "./contract.ts";

const MAX_TAGS = 100_000;
const MAX_DEPTH = 64;
const MAX_DETAILS = 250;
const MAX_COORD = 1e9;
const utf8 = new TextDecoder("utf-8", { fatal: true });

type Element = { name: string; attrs: Record<string, string>; children: Element[]; text: string[] };
type Budget = { chars: number; tags: number; details: number };
type Page = DiagramInspection["pages"][number];
type Cell = Page["nodes"][number];

export function decodeBytes(bytes: Uint8Array): string {
	if (bytes.length > MAX_DIAGRAM_BYTES) throw new Error("Diagram exceeds the 2 MiB file limit.");
	return utf8.decode(bytes);
}

function unsafeValue(value: string): boolean {
	// Mirrors common XML/HTML entity spellings in label strings. The iframe is still the isolation boundary.
	const plain = value
		.replace(/&#(x[0-9a-f]{1,6}|[0-9]{1,7});?/gi, (_, code: string) => {
			const n = code[0]?.toLowerCase() === "x" ? Number.parseInt(code.slice(1), 16) : Number(code);
			return n <= 0x7f ? String.fromCharCode(n) : " ";
		})
		.replace(/&(?:colon|Tab|NewLine);/g, (entity) => (entity === "&colon;" ? ":" : ""));
	return (
		/(?:^|[\s='";,(])(?:javascript|vbscript)\s*:|(?:^|[\s='";,(])data\s*:\s*text\/html[;,]/i.test(
			plain.replace(/[\t\r\n]/g, ""),
		) || /<\s*(?:script|iframe|object|embed)\b|<[a-z][^<>]*\s+on[a-z]+\s*=/i.test(plain)
	);
}

function parse(input: string, budget: Budget): Element {
	budget.chars -= input.length;
	if (budget.chars < 0) throw new Error("Expanded diagram exceeds the XML size limit.");
	const parser = new SaxesParser({ xmlns: true });
	const stack: Element[] = [];
	let root: Element | undefined;
	let svg = false;
	parser.on("doctype", () => {
		throw new Error("XML document types and entities are not supported.");
	});
	parser.on("processinginstruction", () => {
		throw new Error("XML processing instructions are not supported.");
	});
	parser.on("opentag", (tag) => {
		if (--budget.tags < 0 || stack.length >= MAX_DEPTH) throw new Error("Diagram exceeds XML tag or depth limits.");
		if (stack.length === 0) svg = tag.local === "svg";
		// <object> is also the usual unnamespaced Draw.io custom-data cell wrapper.
		if (
			/^(?:script|iframe|embed)$/i.test(tag.local) ||
			(tag.local.toLowerCase() === "object" && (svg || stack.at(-1)?.name !== "root"))
		) {
			throw new Error(`Unsupported active content: <${tag.name}>.`);
		}
		if (!svg && tag.uri !== "") throw new Error(`Unsupported XML namespace on <${tag.name}>.`);
		const attrs: Record<string, string> = Object.create(null);
		for (const attr of Object.values(tag.attributes)) {
			if (
				/^on[a-z]+$/i.test(attr.local) ||
				(!(svg && stack.length === 0 && attr.name === "content") && unsafeValue(attr.value))
			) {
				throw new Error(`Unsupported active content in ${attr.name}.`);
			}
			attrs[attr.name] = attr.value;
		}
		const node: Element = { name: tag.local, attrs, children: [], text: [] };
		const parent = stack.at(-1);
		if (parent) parent.children.push(node);
		else root = node;
		stack.push(node);
	});
	const text = (value: string) => stack.at(-1)?.text.push(value);
	parser.on("text", text);
	parser.on("cdata", text);
	parser.on("closetag", () => stack.pop());
	parser.write(input).close();
	if (!root) throw new Error("Missing XML root element.");
	return root;
}

function unpack(text: string, budget: Budget): string {
	const encoded = text.replace(/\s/g, "");
	if (!/^[\w+/]+={0,2}$/.test(encoded) || encoded.includes("_") || encoded.length % 4 === 1) {
		throw new Error("Expected a base64-encoded diagram page.");
	}
	try {
		const raw = inflateRawSync(Buffer.from(encoded, "base64"), { maxOutputLength: Math.max(1, budget.chars) });
		return decodeURIComponent(utf8.decode(raw));
	} catch {
		throw new Error("Cannot inflate or decode diagram page within the XML size limit.");
	}
}

function geometryOf(node: Element): Cell["geometry"] {
	let geometry: Cell["geometry"];
	const pending = node.children.filter((child) => child.name === "mxGeometry");
	for (let i = 0; i < pending.length; i++) {
		const part = pending[i]!;
		pending.push(...part.children);
		const values: NonNullable<Cell["geometry"]> = {};
		for (const key of ["x", "y", "width", "height"] as const) {
			const raw = part.attrs[key];
			if (raw === undefined) continue;
			const n = Number(raw);
			if (
				!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ||
				!Number.isFinite(n) ||
				Math.abs(n) > MAX_COORD ||
				((key === "width" || key === "height") && n < 0)
			)
				throw new Error(`Invalid geometry ${key} on ${node.attrs.id ?? "cell"}.`);
			values[key] = n;
		}
		if (part.name === "mxGeometry") geometry = values;
	}
	return geometry;
}

function onlyChild(node: Element, name: string): Element {
	if (node.children.length !== 1 || node.children[0]?.name !== name || node.text.join("").trim()) {
		throw new Error(`Expected one <${name}> inside <${node.name}>.`);
	}
	return node.children[0];
}

function readPage(
	model: Element,
	name: string,
	id: string | undefined,
	encoding: Page["encoding"],
	budget: Budget,
): Page {
	const graph = onlyChild(model, "root");
	const cells = new Map<string, { cell: Cell; vertex: boolean; edge: boolean }>();
	for (const item of graph.children) {
		const wrapped = item.name !== "mxCell";
		const node = wrapped ? onlyChild(item, "mxCell") : item;
		const id = wrapped ? (item.attrs.id ?? node.attrs.id) : node.attrs.id;
		if (!id || id.length > 512 || cells.has(id))
			throw new Error(`Missing, oversized or duplicate cell id in ${name}.`);
		const { parent, source, target } = node.attrs;
		const label = (item.attrs.label ?? node.attrs.value)?.slice(0, 2048);
		const geometry = geometryOf(node);
		cells.set(id, {
			cell: {
				id,
				...(parent !== undefined && { parent }),
				...(source !== undefined && { source }),
				...(target !== undefined && { target }),
				...(label !== undefined && { label }),
				...(geometry && { geometry }),
			},
			vertex: node.attrs.vertex === "1",
			edge: node.attrs.edge === "1",
		});
	}
	const roots = [...cells.values()].filter(({ cell }) => cell.parent === undefined);
	const root = roots[0];
	if (
		roots.length !== 1 ||
		!root ||
		root.vertex ||
		root.edge ||
		![...cells.values()].some(({ cell, vertex, edge }) => cell.parent === root.cell.id && !vertex && !edge)
	) {
		throw new Error(`Page ${name} requires one root cell and at least one layer.`);
	}
	const seen = new Set([root.cell.id]);
	const nodes: Cell[] = [];
	const edges: Cell[] = [];
	let nodeCount = 0;
	let edgeCount = 0;
	for (const { cell, vertex, edge } of cells.values()) {
		if (vertex && edge) throw new Error(`Cell ${cell.id} is both a vertex and an edge.`);
		for (const [type, ref] of [
			["source", cell.source],
			["target", cell.target],
		] as const) {
			if (ref !== undefined && (!edge || !cells.has(ref)))
				throw new Error(`Invalid ${type} reference on ${cell.id}.`);
		}
		const chain = new Set<string>();
		let at = cell.id;
		while (!seen.has(at)) {
			if (chain.has(at)) throw new Error(`Parent cycle at cell ${at}.`);
			chain.add(at);
			const next = cells.get(at)?.cell.parent;
			if (next === undefined || !cells.has(next)) throw new Error(`Missing parent reference on ${at}.`);
			at = next;
		}
		for (const id of chain) seen.add(id);
		if (vertex) {
			nodeCount++;
			if (budget.details > 0) {
				nodes.push(cell);
				budget.details--;
			}
		}
		if (edge) {
			edgeCount++;
			if (budget.details > 0) {
				edges.push(cell);
				budget.details--;
			}
		}
	}
	return { ...(id !== undefined && { id }), name, encoding, cells: cells.size, nodeCount, edgeCount, nodes, edges };
}

/** Validate every page and return the diagram XML (without the SVG preview) plus a capped inspection. */
export function parseDiagram(content: string): { xml: string; inspection: DiagramInspection } {
	if (Buffer.byteLength(content) > MAX_DIAGRAM_BYTES) throw new Error("Diagram exceeds the 2 MiB file limit.");
	const budget = { chars: MAX_XML_CHARS, tags: MAX_TAGS, details: MAX_DETAILS };
	let xml = content.replace(/^\uFEFF/, "").trim();
	// SVG previews contain namespaced SVG/HTML. Active nodes are checked but never rendered by the parent.
	let root = parse(xml, budget);
	const embedded = root.name === "svg";
	if (embedded) {
		const payload = root.attrs.content?.trim();
		if (!payload) throw new Error("SVG does not contain a Draw.io diagram.");
		try {
			xml = (payload.startsWith("%3C") || payload.startsWith("%3c") ? decodeURIComponent(payload) : payload).trim();
		} catch {
			throw new Error("Invalid URI-encoded SVG diagram content.");
		}
		root = parse(xml, budget);
	}
	const pages: Page[] = [];
	if (root.name === "mxGraphModel") {
		pages.push(readPage(root, "Page 1", undefined, "xml", budget));
	} else if (root.name === "mxfile") {
		if (root.children.length < 1 || root.children.length > MAX_DIAGRAM_PAGES || root.text.join("").trim()) {
			throw new Error(`mxfile must contain between 1 and ${MAX_DIAGRAM_PAGES} diagram pages.`);
		}
		const ids = new Set<string>();
		for (const page of root.children) {
			if (page.name !== "diagram") throw new Error("mxfile may contain only <diagram> pages.");
			const { id } = page.attrs;
			if (id !== undefined && (id.length > 512 || ids.has(id))) throw new Error("Oversized or duplicate page id.");
			if (id !== undefined) ids.add(id);
			const name = (page.attrs.name || `Page ${pages.length + 1}`).slice(0, 512);
			const compressed = page.children.length === 0;
			const text = page.text.join("").trim();
			const literal = compressed && text.startsWith("<");
			const model = compressed
				? parse(literal ? text : unpack(text, budget), budget)
				: onlyChild(page, "mxGraphModel");
			if (model.name !== "mxGraphModel") throw new Error(`Missing mxGraphModel on ${name}.`);
			pages.push(readPage(model, name, id, compressed && !literal ? "deflate" : "xml", budget));
		}
	} else {
		throw new Error("Expected mxfile, mxGraphModel or an SVG with diagram content.");
	}
	return {
		xml,
		inspection: {
			format: embedded ? "svg" : root.name,
			pages,
			truncated: pages.some((p) => p.nodeCount + p.edgeCount > p.nodes.length + p.edges.length),
		},
	};
}
