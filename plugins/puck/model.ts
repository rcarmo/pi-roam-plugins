import { MAX_SVG, safeSvg } from "./svg.ts";

export const FORMAT = "pi.roam.puck";
export const EXTENSION = ".puck.json";
export const MAX_BYTES = 192 * 1024;
export const MAX_BOARDS = 12;
export const MAX_NODES = 320;
export const MAX_DEPTH = 10;
export const MAX_OPS = 32;
export const COORD = 20_000;
export const MIN_EXTENT = 12;
export const MAX_EXTENT = 4_096;
export const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UNUSABLE_IDS = new Set(["constructor", "prototype", "puck-root"]);
export const validId = (id: string) => ID.test(id) && !UNUSABLE_IDS.has(id);
export const isDesignPath = (path: string) => path.toLowerCase().endsWith(EXTENSION) && !path.includes("\0");
export const BLOCKS = [
	"Frame",
	"Stack",
	"Grid",
	"Card",
	"Heading",
	"Text",
	"Rectangle",
	"Ellipse",
	"Divider",
	"Svg",
	"Button",
	"Input",
	"Switch",
	"Checkbox",
	"Sparkline",
	"MetricGrid",
	"TargetPicker",
	"ZoomStrip",
] as const;
export type Block = (typeof BLOCKS)[number];
export const LAYOUTS = ["free", "row", "column", "grid"] as const;
export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export const ALIGN = ["start", "center", "end", "stretch"] as const;
export const HIERARCHIES = ["primary", "secondary", "tertiary"] as const;
export const DENSITIES = ["default", "compact"] as const;
export const GROUPS = ["Layout", "Content", "Elanor", "Shared"] as const;
export type PaletteGroup = (typeof GROUPS)[number];
export const SPEC = {
	Frame: ["Layout", 240, 150],
	Stack: ["Layout", 240, 150],
	Grid: ["Layout", 240, 150],
	Card: ["Elanor", 240, 150],
	Heading: ["Content", 208, 38],
	Text: ["Content", 208, 52],
	Rectangle: ["Content", 96, 72],
	Ellipse: ["Content", 96, 72],
	Divider: ["Content", 180, 12],
	Svg: ["Content", 140, 96],
	Button: ["Elanor", 138, 36],
	Input: ["Elanor", 180, 64],
	Switch: ["Elanor", 150, 36],
	Checkbox: ["Elanor", 150, 36],
	Sparkline: ["Shared", 220, 55],
	MetricGrid: ["Shared", 220, 75],
	TargetPicker: ["Shared", 180, 38],
	ZoomStrip: ["Shared", 204, 38],
} as const satisfies Record<Block, readonly [PaletteGroup, number, number]>;
export const isContainer = (type: Block) => type === "Frame" || type === "Stack" || type === "Grid" || type === "Card";

export type Box = { x: number; y: number; width: number; height: number };
export type VisualProps = Box & {
	name: string;
	text?: string;
	detail?: string;
	fill?: string;
	ink?: string;
	border?: string;
	borderWidth?: number;
	radius?: number;
	opacity?: number;
	shadow?: boolean;
	fontSize?: number;
	bold?: boolean;
	layout?: (typeof LAYOUTS)[number];
	align?: (typeof ALIGN)[number];
	columns?: number;
	gap?: number;
	padding?: number;
	hierarchy?: (typeof HIERARCHIES)[number];
	density?: (typeof DENSITIES)[number];
	tone?: (typeof TONES)[number];
	checked?: boolean;
	hidden?: boolean;
	locked?: boolean;
	wrap?: boolean;
	svg?: string;
	values?: string;
};
export interface Node {
	type: Block;
	props: VisualProps & { id: string; children?: Node[] };
}
export interface Artboard extends Box {
	id: string;
	name: string;
	background?: string;
	data: { root: { props: Record<string, never> }; content: Node[] };
}
export interface Design {
	format: typeof FORMAT;
	version: 1;
	name: string;
	note: string;
	tokens: { name: string; color: string }[];
	artboards: Artboard[];
}
export type Pick = { board: string; node?: string };
export type Patch = Partial<VisualProps>;
export type BoardPatch = Partial<Box & PickFields>;
type PickFields = { name: string; background: string };
export type Operation =
	| { op: "document"; name?: string; note?: string }
	| { op: "token"; name: string; color?: string }
	| { op: "new_board"; id: string; patch?: BoardPatch }
	| { op: "set_board"; board: string; patch: BoardPatch }
	| { op: "duplicate_board"; board: string; id: string }
	| { op: "remove_board"; board: string }
	| { op: "reorder_board"; board: string; index: number }
	| { op: "add"; board: string; parent?: string; index?: number; id: string; block: Block; patch?: Patch }
	| { op: "set"; board: string; node: string; patch: Patch }
	| { op: "remove"; board: string; node: string }
	| { op: "duplicate"; board: string; node: string; id: string }
	| {
			op: "move";
			board: string;
			node: string;
			toBoard: string;
			parent?: string;
			index?: number;
			x?: number;
			y?: number;
	  };

const color = /^#[a-f\d]{6}(?:[a-f\d]{2})?$/i;
const fail = (why: string): never => {
	throw new Error(`Invalid Puck design: ${why}`);
};
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const range = (v: unknown, min: number, max: number) =>
	typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const string = (v: unknown, max: number) =>
	typeof v === "string" && v.length <= max && v.isWellFormed() && !v.includes("\0");
const enumeration = (items: readonly string[], v: unknown) => typeof v === "string" && items.includes(v);
const colorRef = (v: unknown) =>
	typeof v === "string" && (v === "" || color.test(v) || (v[0] === "$" && validId(v.slice(1))));
const allowed = (r: Record<string, unknown>, keys: readonly string[]) =>
	Object.keys(r).every((key) => keys.includes(key));
const fields: Record<keyof VisualProps, (v: unknown) => boolean> = {
	name: (v) => string(v, 120),
	text: (v) => string(v, 2_000),
	detail: (v) => string(v, 180),
	x: (v) => range(v, -COORD, COORD),
	y: (v) => range(v, -COORD, COORD),
	width: (v) => range(v, MIN_EXTENT, MAX_EXTENT),
	height: (v) => range(v, MIN_EXTENT, MAX_EXTENT),
	fill: colorRef,
	ink: colorRef,
	border: colorRef,
	borderWidth: (v) => range(v, 0, 24),
	radius: (v) => range(v, 0, 128),
	opacity: (v) => range(v, 0, 1),
	fontSize: (v) => range(v, 8, 96),
	columns: (v) => range(v, 1, 12) && Number.isInteger(v),
	gap: (v) => range(v, 0, 96),
	padding: (v) => range(v, 0, 96),
	layout: (v) => enumeration(LAYOUTS, v),
	align: (v) => enumeration(ALIGN, v),
	hierarchy: (v) => enumeration(HIERARCHIES, v),
	density: (v) => enumeration(DENSITIES, v),
	tone: (v) => enumeration(TONES, v),
	shadow: (v) => typeof v === "boolean",
	bold: (v) => typeof v === "boolean",
	checked: (v) => typeof v === "boolean",
	hidden: (v) => typeof v === "boolean",
	locked: (v) => typeof v === "boolean",
	wrap: (v) => typeof v === "boolean",
	svg: (v) => string(v, MAX_SVG),
	values: (v) =>
		string(v, 640) &&
		typeof v === "string" &&
		/^-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?){1,79}$/.test(v) &&
		v.split(",").every((n) => range(Number(n), -1e6, 1e6)),
};
const baseFields = ["name", "x", "y", "width", "height"] as const;
const boardFields = [...baseFields, "background"];
const propKeys = Object.keys(fields);
const validatedSvg = new Map<string, true>();
function validateArtwork(svg: string) {
	if (validatedSvg.has(svg)) return;
	safeSvg(svg);
	validatedSvg.set(svg, true);
	if (validatedSvg.size > 16) validatedSvg.delete(validatedSvg.keys().next().value ?? "");
}
function validateColors(p: Record<string, unknown>, names: Set<string>) {
	for (const key of ["background", "fill", "ink", "border"]) {
		const value = p[key];
		if (typeof value === "string" && value.startsWith("$") && !names.has(value.slice(1))) fail("unknown paint token");
	}
}
export function validate(data: unknown): Design {
	if (
		!record(data) ||
		!allowed(data, ["format", "version", "name", "note", "tokens", "artboards"]) ||
		data.format !== FORMAT ||
		data.version !== 1 ||
		!string(data.name, 120) ||
		!string(data.note, 2_000)
	)
		return fail("unsupported file format or document fields");
	if (
		!Array.isArray(data.tokens) ||
		data.tokens.length > 36 ||
		!Array.isArray(data.artboards) ||
		data.artboards.length > MAX_BOARDS ||
		!data.artboards.length
	)
		return fail(`expected 1–${MAX_BOARDS} artboards and at most 36 colour tokens`);
	const tokens = new Set<string>();
	for (const token of data.tokens) {
		if (
			!record(token) ||
			!allowed(token, ["name", "color"]) ||
			typeof token.name !== "string" ||
			!validId(token.name) ||
			tokens.has(token.name) ||
			typeof token.color !== "string" ||
			!color.test(token.color)
		)
			fail("invalid or duplicate colour token");
		else tokens.add(token.name);
	}
	const ids = new Set<string>();
	const acceptId = (id: unknown) => {
		if (typeof id !== "string" || !validId(id) || ids.has(id))
			return fail("invalid or duplicate artboard or layer ID");
		ids.add(id);
	};
	let layers = 0;
	function walk(content: unknown, level: number) {
		if (!Array.isArray(content) || (level > MAX_DEPTH && content.length !== 0) || content.length > MAX_NODES)
			return fail("layer depth or count exceeded");
		for (const node of content) {
			if (++layers > MAX_NODES) fail("layer count exceeded");
			if (
				!record(node) ||
				!allowed(node, ["type", "props"]) ||
				!enumeration(BLOCKS, node.type) ||
				!record(node.props)
			)
				return fail("unknown layer type or props");
			const p = node.props;
			acceptId(p.id);
			if (!allowed(p, ["id", "children", ...propKeys]) || !baseFields.every((key) => fields[key](p[key])))
				fail("invalid required layer properties");
			for (const key of propKeys as (keyof VisualProps)[])
				if (Object.hasOwn(p, key) && !fields[key](p[key])) fail(`invalid layer property ${key}`);
			if (isContainer(node.type as Block)) walk(p.children, level + 1);
			else if (Object.hasOwn(p, "children")) fail("this layer cannot contain children");
			if (Object.hasOwn(p, "svg")) {
				if (node.type !== "Svg" || typeof p.svg !== "string") return fail("only SVG artwork accepts SVG text");
				validateArtwork(p.svg);
			} else if (node.type === "Svg") fail("SVG artwork needs approved SVG text");
			validateColors(p, tokens);
		}
	}
	for (const board of data.artboards) {
		if (
			!record(board) ||
			!allowed(board, [...boardFields, "id", "data"]) ||
			!baseFields.every((key) => fields[key](board[key])) ||
			(Object.hasOwn(board, "background") && !colorRef(board.background))
		)
			return fail("invalid artboard properties");
		acceptId(board.id);
		validateColors(board, tokens);
		const d = board.data;
		if (
			!record(d) ||
			!allowed(d, ["root", "content"]) ||
			!record(d.root) ||
			!allowed(d.root, ["props"]) ||
			!record(d.root.props) ||
			Object.keys(d.root.props).length
		)
			return fail("unknown Puck root fields");
		walk(d.content, 1);
	}
	return data as unknown as Design;
}
export function decode(text: string): Design {
	if (new TextEncoder().encode(text).length > MAX_BYTES) return fail(`file exceeds ${MAX_BYTES / 1024} KiB`);
	return validate(JSON.parse(text.replace(/^\uFEFF/, "")));
}
export function encode(design: Design) {
	const bytes = new TextEncoder();
	const text = `${JSON.stringify(design, null, "\t")}\n`;
	if (bytes.encode(text).length <= MAX_BYTES) return text;
	const compact = JSON.stringify(design);
	if (bytes.encode(compact).length > MAX_BYTES) return fail(`document exceeds ${MAX_BYTES / 1024} KiB`);
	return compact;
}
export function emptyDesign(name: string): Design {
	return {
		format: FORMAT,
		version: 1,
		name: name.slice(0, 120),
		note: "",
		tokens: [],
		artboards: [newArtboard("board-1", 0)],
	};
}
function newArtboard(id: string, previous: number): Artboard {
	return {
		id,
		name: `Artboard ${previous + 1}`,
		x: previous * 404,
		y: 0,
		width: 360,
		height: 480,
		data: { root: { props: {} }, content: [] },
	};
}
const textDefault = new Set<Block>([
	"Heading",
	"Text",
	"Button",
	"Input",
	"Switch",
	"Checkbox",
	"MetricGrid",
	"TargetPicker",
]);
function newNode(type: Block, id: string, patch: Patch | undefined): Node {
	const [, width, height] = SPEC[type];
	const props: Node["props"] = { id, name: type, x: 16, y: 16, width, height };
	if (textDefault.has(type)) props.text = type === "Heading" ? "Heading" : type === "Text" ? "Add your text" : type;
	if (isContainer(type)) {
		props.children = [];
		props.layout = type === "Grid" ? "grid" : type === "Stack" ? "column" : "free";
		props.gap = 8;
		props.padding = 8;
	}
	if (type === "Sparkline") props.values = "4, 9, 6, 14, 11, 16, 13";
	if (type === "MetricGrid") props.detail = "128";
	return { type, props: { ...props, ...patch } };
}
export function artboard(design: Design, id: string): Artboard {
	return design.artboards.find((item) => item.id === id) ?? fail("artboard not found");
}
export function lookup(
	nodes: Node[],
	id: string,
	parent?: Node,
): { node: Node; list: Node[]; position: number; parent?: Node } | undefined {
	for (const [position, node] of nodes.entries()) {
		if (node.props.id === id) return { node, list: nodes, position, ...(parent ? { parent } : {}) };
		const child = node.props.children && lookup(node.props.children, id, node);
		if (child) return child;
	}
}
export const findNode = (board: Artboard, id: string) =>
	lookup(board.data.content, id) ?? fail("layer not found on this artboard");
function isLocked(board: Artboard, id: string, includeSelf = true): boolean {
	let found = findNode(board, id);
	if (includeSelf && found.node.props.locked) return true;
	while (found.parent) {
		if (found.parent.props.locked) return true;
		found = findNode(board, found.parent.props.id);
	}
	return false;
}
function listIn(board: Artboard, parent: string | undefined) {
	if (!parent) return board.data.content;
	const { node } = findNode(board, parent);
	if (isLocked(board, parent)) fail("target layer is locked");
	return node.props.children ?? fail("target does not accept children");
}
const place = (list: Node[], node: Node, index?: number) =>
	list.splice(Math.max(0, Math.min(list.length, index ?? list.length)), 0, node);
function duplicate(node: Node, root: string, next: () => string): Node {
	const copy = { ...node, props: { ...node.props, id: root } };
	if (node.props.children) copy.props.children = node.props.children.map((child) => duplicate(child, next(), next));
	return copy;
}
function updater(patch: object, keys: readonly string[]) {
	if (!record(patch) || !allowed(patch, keys)) fail("unknown patch fields");
	return patch;
}
/** Shared local/wire field guard; it does not edit a document or bypass validation. */
export function patchLayer(node: Node, patch: Patch): void {
	Object.assign(node.props, updater(patch, propKeys));
}
export function apply(design: Design, operations: Operation[]): Design {
	if (!Array.isArray(operations) || operations.length === 0 || operations.length > MAX_OPS)
		return fail(`expected 1–${MAX_OPS} operations`);
	const next = structuredClone(design);
	for (const op of operations) {
		switch (op.op) {
			case "document":
				if (op.name !== undefined) next.name = op.name;
				if (op.note !== undefined) next.note = op.note;
				break;
			case "token": {
				const at = next.tokens.findIndex((t) => t.name === op.name);
				if (op.color === undefined) {
					if (at >= 0) next.tokens.splice(at, 1);
				} else if (at >= 0) next.tokens[at]!.color = op.color;
				else next.tokens.push({ name: op.name, color: op.color });
				break;
			}
			case "new_board": {
				const right = Math.max(...next.artboards.map((b) => b.x + b.width));
				next.artboards.push({
					...newArtboard(op.id, next.artboards.length),
					x: Math.min(COORD, right + 44),
					...updater(op.patch ?? {}, boardFields),
				});
				break;
			}
			case "set_board":
				Object.assign(artboard(next, op.board), updater(op.patch, boardFields));
				break;
			case "remove_board":
				next.artboards.splice(next.artboards.indexOf(artboard(next, op.board)), 1);
				break;
			case "reorder_board": {
				if (!Number.isInteger(op.index) || op.index < 0 || op.index >= next.artboards.length)
					fail("invalid artboard order");
				const board = artboard(next, op.board);
				next.artboards.splice(next.artboards.indexOf(board), 1);
				next.artboards.splice(op.index, 0, board);
				break;
			}
			case "duplicate_board": {
				const board = artboard(next, op.board);
				let i = 0;
				const id = () => `${op.id.slice(0, 55)}-${++i}`;
				next.artboards.push({
					...board,
					id: op.id,
					name: `${board.name.slice(0, 114)} copy`,
					x: board.x + board.width + 40,
					data: { ...board.data, content: board.data.content.map((node) => duplicate(node, id(), id)) },
				});
				break;
			}
			case "add": {
				if (!enumeration(BLOCKS, op.block)) fail("unknown layer type");
				updater(op.patch ?? {}, propKeys);
				place(listIn(artboard(next, op.board), op.parent), newNode(op.block, op.id, op.patch), op.index);
				break;
			}
			case "set":
			case "remove":
			case "duplicate":
			case "move": {
				const sourceBoard = artboard(next, op.board);
				const { node, list, position } = findNode(sourceBoard, op.node);
				if (isLocked(sourceBoard, op.node, false)) fail("parent layer is locked");
				if (node.props.locked && (op.op !== "set" || Object.keys(op.patch).some((key) => key !== "locked")))
					fail("layer is locked");
				if (op.op === "set") patchLayer(node, op.patch);
				if (op.op === "remove") list.splice(position, 1);
				if (op.op === "duplicate") {
					let i = 0;
					const copy = duplicate(node, op.id, () => `${op.id.slice(0, 55)}-${++i}`);
					copy.props.x += 12;
					copy.props.y += 12;
					list.splice(position + 1, 0, copy);
				}
				if (op.op === "move") {
					if (op.parent && (op.parent === op.node || lookup(node.props.children ?? [], op.parent)))
						fail("cannot move a layer into its children");
					const target = listIn(artboard(next, op.toBoard), op.parent);
					list.splice(position, 1);
					if (op.x !== undefined) node.props.x = op.x;
					if (op.y !== undefined) node.props.y = op.y;
					place(target, node, op.index);
				}
				break;
			}
			default:
				fail("unknown operation");
		}
	}
	validate(next);
	encode(next);
	return next;
}
export const resolvePaint = (design: { tokens: Design["tokens"] }, value?: string) =>
	value?.startsWith("$") ? design.tokens.find((token) => `$${token.name}` === value)?.color : value || undefined;
