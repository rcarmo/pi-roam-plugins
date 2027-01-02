// Graph-only extraction leaves editor and link-rewrite source ranges unchanged.
import { posix } from "node:path";
import { pathBelow } from "@earendil-works/pi-roam/v1";
import { parser } from "@lezer/markdown";
import { parseMarkdownFrontmatter } from "../../shared/markdown-properties/frontmatter.ts";
import {
	GRAPH_EDGES_MAX,
	GRAPH_LABEL_MAX,
	GRAPH_NODES_MAX,
	GRAPH_PATH_MAX,
	GRAPH_WIRE_MAX,
	type GraphEdge,
	type GraphNode,
	type GraphProjection,
	type GraphQueryInput,
} from "./graph-contract.ts";
import { compileGraphQuery } from "./graph-query.ts";
import { iterateWikilinks } from "./obsidian-syntax.ts";
import type { IndexedNote, VaultIndex } from "./vault-index.ts";

const MD = /\.(?:md|markdown|mdx|mdown|mkd)$/i;
const ATTACHMENT = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp|pdf|flac|m4a|mp3|ogg|wav|webm|mp4|mov|m4v|ogv)$/i;
export const graphAttachment = (path: string) => ATTACHMENT.test(path);
export const graphNote = (path: string) => MD.test(path);
export const graphVisibleName = (name: string) =>
	!!name && !name.startsWith(".") && name !== "node_modules" && !/[\\/\0]/u.test(name);
const REFS_MAX = 2048;
const TOTAL_REFS_MAX = 400_000;
// biome-ignore lint/suspicious/noControlCharactersInRegex: refuse control characters in graph paths.
const FLAGS = /[\x00-\x1f\x7f]/u;
const cleanLabel = (text: string) =>
	text
		// biome-ignore lint/suspicious/noControlCharactersInRegex: strip control characters in labels.
		.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, " ")
		.slice(0, GRAPH_LABEL_MAX)
		.toWellFormed()
		.trim() || "?";
const pathOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const stem = (name: string) => name.replace(MD, "");
const relative = (root: string, path: string) => pathBelow(root, path)?.join("/") ?? "";
const safePath = (path: string) =>
	!!path &&
	path.length <= GRAPH_PATH_MAX &&
	!FLAGS.test(path) &&
	!path.includes("\\") &&
	path.split("/").every(graphVisibleName);

interface Ref {
	readonly target: string;
	readonly embed: boolean;
	readonly wiki: boolean;
}
interface Extracted {
	readonly refs: readonly Ref[];
	readonly tags: readonly string[];
	readonly partial: boolean;
}
const memo = new WeakMap<IndexedNote, Extracted>();

function escaped(text: string, offset: number) {
	let at = offset;
	while (at > 0 && text[at - 1] === "\\") at--;
	return (offset - at) % 2 !== 0;
}

function target(raw: string, wiki: boolean) {
	let name = raw.trim();
	if (name.startsWith("<") && name.endsWith(">")) name = name.slice(1, -1);
	name = name.split(wiki ? "#" : /[#?]/u, 1)[0] ?? "";
	if (!name || /^(?:\/\/|[a-z][a-z\d+.-]*:)/iu.test(name)) return;
	if (!wiki) {
		try {
			name = decodeURIComponent(name.replace(/\\([!-/:-@[-`{-~])/gu, "$1"));
		} catch {
			return;
		}
	}
	if (
		!name ||
		name.length > GRAPH_PATH_MAX ||
		FLAGS.test(name) ||
		name.includes("\\") ||
		/^(?:\/\/|[a-z][a-z\d+.-]*:)/iu.test(name)
	)
		return;
	return name;
}

export function extractGraphText(text: string): Extracted {
	const refs: Ref[] = [];
	const tags = new Set<string>();
	let partial = false;
	const add = (raw: string, wiki: boolean, embed: boolean) => {
		const name = target(raw, wiki);
		if (!name) return;
		if (refs.length + tags.size >= REFS_MAX) {
			partial = true;
			return;
		}
		refs.push({ target: name, wiki, embed });
	};
	const addTag = (raw: string) => {
		const tag = raw.replace(/^#|\/+$/gu, "").toLowerCase();
		if (
			!tag ||
			tag.length > GRAPH_LABEL_MAX ||
			!/^[\p{L}\p{M}\p{N}_/-]+$/u.test(tag) ||
			!/[\p{L}\p{M}_-]/u.test(tag) ||
			tags.has(tag)
		)
			return;
		if (refs.length + tags.size >= REFS_MAX) {
			partial = true;
			return;
		}
		tags.add(tag);
	};
	const wiki = (body: string) => {
		for (const link of iterateWikilinks(body)) {
			if (refs.length + tags.size >= REFS_MAX) {
				partial = true;
				break;
			}
			if (escaped(body, link.from)) continue;
			add(link.note, true, link.embed);
		}
	};
	const metadata = parseMarkdownFrontmatter(text);
	if (metadata)
		for (const { key, value } of metadata.entries) {
			for (const entry of typeof value === "string" ? [value] : value) {
				if (/^tags?$/iu.test(key)) for (const tag of entry.split(",")) addTag(tag.trim());
				wiki(entry);
			}
		}
	const body = metadata?.body ?? text;
	const masked: { from: number; to: number }[] = [];
	const urls: { from: number; to: number; embed: boolean; reference?: string }[] = [];
	const definitions: { from: number; to: number; label: string; value: string }[] = [];
	const referenceKey = (label: string) => label.slice(1, -1).trim().replace(/\s+/gu, " ").toLowerCase();
	const tree = parser.parse(body);
	tree.iterate({
		enter(node) {
			if (
				["InlineCode", "CodeBlock", "FencedCode", "Comment", "CommentBlock", "HTMLBlock", "HTMLTag"].includes(
					node.name,
				)
			) {
				masked.push({ from: node.from, to: node.to });
				return false;
			}
			if (node.name === "LinkReference") {
				const label = node.node.getChild("LinkLabel"),
					url = node.node.getChild("URL");
				if (label && url && definitions.length < REFS_MAX)
					definitions.push({
						from: node.from,
						to: node.to,
						label: referenceKey(body.slice(label.from, label.to)),
						value: body.slice(url.from, url.to),
					});
				return false;
			}
			if (node.name === "Link" || node.name === "Image") {
				const url = node.node.getChild("URL");
				const label = node.node.getChild("LinkLabel");
				const embed = node.name === "Image";
				if (urls.length >= REFS_MAX) {
					partial = true;
					return false;
				}
				if (url) urls.push({ from: url.from, to: url.to, embed });
				else {
					const raw = body.slice(node.from, node.to);
					if (!raw.startsWith("![[") && body[node.from - 1] !== "[" && !escaped(body, node.from)) {
						const explicit = label && referenceKey(body.slice(label.from, label.to));
						const start = embed ? 1 : 0,
							end = raw.indexOf("]") + 1;
						if (end > start)
							urls.push({
								from: node.from,
								to: node.to,
								embed,
								reference: explicit || referenceKey(raw.slice(start, end)),
							});
					}
				}
			}
		},
	});
	// Code is masked first so a literal %% cannot start a comment outside code.
	let scrubbed = "";
	let consumed = 0;
	for (const span of masked) {
		scrubbed +=
			body.slice(consumed, span.from) +
			body.slice(span.from, span.to).replace(/[^\r\n]/gu, (ch) => " ".repeat(ch.length));
		consumed = span.to;
	}
	scrubbed += body.slice(consumed);
	const commentSpans: { from: number; to: number }[] = [];
	let open = -1;
	let output = "";
	consumed = 0;
	for (const match of scrubbed.matchAll(/%%/gu)) {
		const from = match.index;
		if (escaped(scrubbed, from)) continue;
		if (open === -1) {
			open = from;
			continue;
		}
		commentSpans.push({ from: open, to: from + 2 });
		output += scrubbed.slice(consumed, open) + scrubbed.slice(open, from + 2).replace(/[^\r\n]/g, " ");
		consumed = from + 2;
		open = -1;
	}
	if (open !== -1) {
		commentSpans.push({ from: open, to: scrubbed.length });
		output += scrubbed.slice(consumed, open) + scrubbed.slice(open).replace(/[^\r\n]/g, " ");
	} else output += scrubbed.slice(consumed);
	const lookup = new Map<string, string>();
	let comment = 0;
	for (const definition of definitions) {
		while (commentSpans[comment] && commentSpans[comment]!.to <= definition.from) comment++;
		if ((!commentSpans[comment] || commentSpans[comment]!.from >= definition.to) && !lookup.has(definition.label))
			lookup.set(definition.label, definition.value);
	}
	comment = 0;
	for (const url of urls) {
		while (commentSpans[comment] && commentSpans[comment]!.to <= url.from) comment++;
		if (!commentSpans[comment] || commentSpans[comment]!.from >= url.to) {
			const value = url.reference === undefined ? output.slice(url.from, url.to) : lookup.get(url.reference);
			if (value !== undefined) add(value, false, url.embed);
		}
	}

	// Do not interpret tags inside a wiki link or Markdown destination.
	wiki(output);
	const tagBody = output.replace(/!?\[\[[^\]\r\n]*\]\]|\]\([^\r\n]*?\)/gu, (part) => " ".repeat(part.length));
	for (const match of tagBody.matchAll(/(^|[\s(])#([\p{L}\p{M}\p{N}_/-]+)/gu)) addTag(match[2]!);
	return { refs, tags: [...tags].sort(pathOrder), partial };
}

interface GraphIndex {
	readonly nodes: Map<string, GraphNode>;
	readonly edges: GraphEdge[];
	readonly notes: Map<string, { entry: IndexedNote; tags: readonly string[] }>;
	readonly incoming: Map<string, Set<string>>;
	readonly outgoing: Map<string, Set<string>>;
	readonly partial: GraphProjection["partial"];
}

type Candidates = Map<string, Set<string>>;
const put = (index: Candidates, key: string, value: string) => {
	const known = index.get(key);
	if (known) known.add(value);
	else index.set(key, new Set([value]));
};
const unique = (paths?: Set<string>) =>
	paths?.size === 1 ? paths.values().next().value : paths?.size ? false : undefined;

/** Compute once per committed generation, from cached files only. Never probes targets. */
export function buildVaultGraph(index: VaultIndex, attachments: readonly string[]): GraphIndex {
	const nodes = new Map<string, GraphNode>();
	const edges: GraphEdge[] = [];
	const notes: GraphIndex["notes"] = new Map();
	const incoming = new Map<string, Set<string>>();
	const outgoing = new Map<string, Set<string>>();
	const partial = new Set<GraphProjection["partial"][number]>(index.truncated ? ["index"] : []);
	const files = new Map<string, string>();
	const names: Candidates = new Map();
	const aliases: Candidates = new Map();
	const stems: Candidates = new Map();
	const assetNames: Candidates = new Map();
	const addNode = (node: GraphNode) => {
		if (nodes.has(node.id)) return true;
		if (nodes.size >= GRAPH_NODES_MAX) {
			partial.add("nodes");
			return false;
		}
		nodes.set(node.id, node);
		return true;
	};
	let references = 0;
	for (const note of index.entries().sort((a, b) => pathOrder(a.path, b.path))) {
		const path = relative(index.root, note.path);
		if (!safePath(path)) {
			partial.add("index");
			continue;
		}
		const id = `note:${path}`;
		if (
			!addNode({
				id,
				kind: "note",
				label: cleanLabel(stem(posix.basename(path))),
				path,
				modified: Number.isFinite(note.mtimeMs) ? note.mtimeMs : null,
			})
		)
			continue;
		files.set(path, id);
		put(stems, stem(path).toLowerCase(), id);
		put(names, stem(posix.basename(path)).toLowerCase(), id);
		for (const alias of note.aliases.slice(0, GRAPH_LABEL_MAX)) put(aliases, alias.toLowerCase(), id);
		if (references >= TOTAL_REFS_MAX) {
			partial.add("references");
			continue;
		}
		let extraction = memo.get(note);
		if (!extraction) {
			extraction = extractGraphText(note.content);
			memo.set(note, extraction);
		}
		references += extraction.refs.length + extraction.tags.length;
		if (extraction.partial) partial.add("references");
		notes.set(id, { entry: note, tags: extraction.tags });
	}
	for (const full of [...attachments].sort(pathOrder)) {
		const path = relative(index.root, full);
		if (!safePath(path)) {
			partial.add("index");
			continue;
		}
		const id = `attachment:${path}`;
		files.set(path, id);
		put(assetNames, posix.basename(path).toLowerCase(), id);
	}
	const byPath = (path: string) =>
		files.get(path) ?? (!MD.test(path) ? unique(stems.get(path.toLowerCase())) : undefined);
	const resolve = (source: string, ref: Ref): { id?: string | false; missing?: string } => {
		const value = ref.target;
		const qualified = value.includes("/");
		if (ref.wiki && !qualified && !ATTACHMENT.test(value)) {
			const key = stem(value).toLowerCase();
			return { id: unique(names.get(key) ?? aliases.get(key)), ...(safePath(value) ? { missing: value } : {}) };
		}
		let path: string | undefined;
		if (ref.wiki && !ATTACHMENT.test(value) && !value.startsWith("./") && !value.startsWith("../")) {
			path = value.replace(/^\//u, "");
			if (!safePath(path)) return {};
			return { id: byPath(path), missing: path };
		}
		if (value.startsWith("/")) path = relative(index.root, value);
		else {
			path = posix.normalize(posix.join(posix.dirname(source), value));
			if (!safePath(path)) return {};
		}
		if (!safePath(path)) return {};
		const direct = byPath(path);
		if (direct !== undefined) return { id: direct, missing: path };
		if (ATTACHMENT.test(value)) {
			const vault = value.replace(/^\//u, "");
			return {
				id:
					(safePath(vault) ? files.get(vault) : undefined) ??
					(!qualified ? unique(assetNames.get(value.toLowerCase())) : undefined),
				missing: path,
			};
		}
		return { missing: path };
	};
	for (const [from, note] of notes) {
		const source = nodes.get(from)!.path!;
		const pairs = new Map<string, { count: number; embed: boolean }>();
		const link = (node: GraphNode, embed: boolean) => {
			if (node.id === from || !addNode(node)) return;
			const old = pairs.get(node.id);
			if (old) {
				old.count++;
				old.embed ||= embed;
			} else pairs.set(node.id, { count: 1, embed });
		};
		for (const ref of memo.get(note.entry)!.refs) {
			const { id, missing } = resolve(source, ref);
			if (typeof id === "string") {
				const known = nodes.get(id);
				if (known) link(known, ref.embed);
				else if (id.startsWith("attachment:")) {
					const path = id.slice("attachment:".length);
					link(
						{ id, kind: "attachment", path, label: cleanLabel(posix.basename(path)), modified: null },
						ref.embed,
					);
				}
			} else if (missing && safePath(missing)) {
				const kind = id === false ? "ambiguous" : "missing";
				link({ id: `${kind}:${missing}`, kind, label: cleanLabel(missing), path: null, modified: null }, ref.embed);
			}
		}
		for (const tag of note.tags)
			link({ id: `tag:${tag}`, kind: "tag", label: cleanLabel(`#${tag}`), path: null, modified: null }, false);
		for (const [to, stats] of [...pairs].sort(([a], [b]) => pathOrder(a, b))) {
			if (edges.length >= GRAPH_EDGES_MAX) {
				partial.add("edges");
				break;
			}
			edges.push({ from, to, ...stats });
			put(incoming, to, from);
			put(outgoing, from, to);
		}
		if (edges.length >= GRAPH_EDGES_MAX) {
			if (notes.size > outgoing.size) partial.add("edges");
			break;
		}
	}
	// Linked assets enter first; unlinked attachments also participate in the Orphans filter.
	for (const [path, id] of files) {
		if (!id.startsWith("attachment:") || nodes.has(id)) continue;
		if (!addNode({ id, kind: "attachment", path, label: cleanLabel(posix.basename(path)), modified: null })) break;
	}
	return { nodes, edges, notes, incoming, outgoing, partial: [...partial] };
}

export function projectVaultGraph(
	graph: GraphIndex,
	revision: number,
	input: GraphQueryInput,
	watching = true,
): GraphProjection {
	const query = input.query.trim() ? compileGraphQuery(input.query) : null;
	const exclude = input.exclude.trim() ? compileGraphQuery(input.exclude) : null;
	const predicate =
		query || exclude
			? (row: Parameters<NonNullable<typeof query>>[0]) => (!query || query(row)) && (!exclude || !exclude(row))
			: null;
	const groupTests = input.groups.map((query) => (query.trim() ? compileGraphQuery(query) : null));
	const groupIds = groupTests.map(() => [] as string[]);
	const matches: string[] | null = predicate ? [] : null;
	const nodes: GraphNode[] = [];
	const edges: GraphEdge[] = [];
	const known = new Set<string>();
	const partial = new Set(graph.partial);
	let bytes = 1024;
	const admit = (value: unknown) => {
		const next = Buffer.byteLength(JSON.stringify(value)) + 1;
		if (bytes + next > GRAPH_WIRE_MAX) {
			partial.add("response");
			return false;
		}
		bytes += next;
		return true;
	};
	for (const node of graph.nodes.values()) {
		if (!admit(node)) break;
		nodes.push(node);
		known.add(node.id);
		if (!predicate && !groupTests.some(Boolean)) continue;
		const note = graph.notes.get(node.id);
		const row = {
			file: (node.path?.split("/").at(-1) ?? node.label).toLowerCase(),
			path: (node.path ?? node.label).toLowerCase(),
			tags: note?.tags ?? (node.kind === "tag" ? [node.id.slice(4)] : []),
			content: note?.entry.content.toLowerCase() ?? "",
		};
		if (matches && predicate?.(row) && admit(node.id)) matches.push(node.id);
		const group = groupTests.findIndex((test) => test?.(row));
		if (group >= 0 && admit(node.id)) groupIds[group]!.push(node.id);
	}
	for (const edge of graph.edges) {
		if (!known.has(edge.from) || !known.has(edge.to)) continue;
		if (!admit(edge)) break;
		edges.push(edge);
	}
	return { revision, watching, nodes, edges, matches, groups: groupIds, partial: [...partial] };
}

export function graphNeighbours(graph: GraphIndex, path: string, limit: number) {
	const id = `note:${path}`;
	if (!graph.nodes.has(id)) return;
	const paths = (ids?: Set<string>) =>
		[...(ids ?? [])]
			.flatMap((id) => {
				const node = graph.nodes.get(id);
				return node?.kind === "note" && node.path ? [node.path] : [];
			})
			.sort(pathOrder);
	const incoming = paths(graph.incoming.get(id));
	const outgoing = paths(graph.outgoing.get(id));
	return {
		path,
		incoming: incoming.slice(0, limit),
		outgoing: outgoing.slice(0, limit),
		truncated: graph.partial.length > 0 || incoming.length > limit || outgoing.length > limit,
	};
}
