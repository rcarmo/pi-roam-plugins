// Graph-only extraction leaves editor and link-rewrite source ranges unchanged.
import { posix } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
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
import { compileGraphFilters } from "./graph-query.ts";
import { iterateWikilinks } from "./obsidian-syntax.ts";
import type { IndexedNote, VaultIndex } from "./vault-index.ts";

const MD = /\.(?:md|markdown|mdx|mdown|mkd)$/i;
const ATTACHMENT = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp|pdf|flac|m4a|mp3|ogg|wav|webm|mp4|mov|m4v|ogv|mkv|3gp)$/i;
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

interface Span {
	from: number;
	to: number;
}
function maskSpans(text: string, spans: readonly Span[]) {
	let at = 0;
	const parts: string[] = [];
	for (const { from, to } of [...spans].sort((a, b) => a.from - b.from || b.to - a.to)) {
		if (to <= at) continue;
		const start = Math.max(from, at);
		parts.push(text.slice(at, start), text.slice(start, to).replace(/[^\r\n]/g, " "));
		at = to;
	}
	parts.push(text.slice(at));
	return parts.join("");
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
	const wiki = (body: string, spans?: Span[]) => {
		for (const link of iterateWikilinks(body)) {
			if (refs.length + tags.size >= REFS_MAX) {
				partial = true;
				break;
			}
			spans?.push({ from: link.from, to: link.to });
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
	const masked: Span[] = [];
	const destinations: Span[] = [];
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
				destinations.push({ from: node.from, to: node.to });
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
			if (node.name === "URL") destinations.push({ from: node.from, to: node.to });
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
	// Code and destination text cannot open an Obsidian comment.
	const scrubbed = maskSpans(body, [...masked, ...destinations]);
	const commentSpans: Span[] = [];
	let open = -1;
	for (const match of scrubbed.matchAll(/%%/gu)) {
		const from = match.index;
		if (escaped(scrubbed, from)) continue;
		if (open === -1) {
			open = from;
			continue;
		}
		commentSpans.push({ from: open, to: from + 2 });
		open = -1;
	}
	if (open !== -1) commentSpans.push({ from: open, to: scrubbed.length });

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
			const value = url.reference === undefined ? body.slice(url.from, url.to) : lookup.get(url.reference);
			if (value !== undefined) add(value, false, url.embed);
		}
	}

	const output = maskSpans(scrubbed, commentSpans);
	const wikiSpans: Span[] = [];
	wiki(output, wikiSpans);
	const tagBody = maskSpans(output, wikiSpans);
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
function* buildChunks(index: VaultIndex, attachments: readonly string[]): Generator<void, GraphIndex> {
	let work = 0;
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
	const pathsByCase: Candidates = new Map();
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
		if (++work % 32 === 0) yield;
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
		put(pathsByCase, path.toLowerCase(), id);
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
		if (++work % 256 === 0) yield;
		const path = relative(index.root, full);
		if (!safePath(path)) {
			partial.add("index");
			continue;
		}
		const id = `attachment:${path}`;
		files.set(path, id);
		put(pathsByCase, path.toLowerCase(), id);
		put(assetNames, posix.basename(path).toLowerCase(), id);
	}
	const byPath = (path: string) =>
		files.get(path) ??
		unique(pathsByCase.get(path.toLowerCase())) ??
		(!MD.test(path) ? unique(stems.get(path.toLowerCase())) : undefined);
	const resolve = (source: string, ref: Ref): { id?: string | false; missing?: string } => {
		const value = ref.target;
		const named = ATTACHMENT.test(value);
		if (value.startsWith("/")) {
			// A full machine path can only resolve within this vault. Never publish it as a missing label.
			const absolute = relative(index.root, value);
			const vault = value.slice(1);
			return {
				id:
					(safePath(absolute) ? byPath(absolute) : undefined) ??
					(ref.wiki && safePath(vault) ? byPath(vault) : undefined),
			};
		}
		const qualified = value.includes("/");
		if (ref.wiki && !qualified && !named) {
			const key = stem(value).toLowerCase();
			return { id: unique(names.get(key) ?? aliases.get(key)), ...(safePath(value) ? { missing: value } : {}) };
		}
		if (ref.wiki && qualified && !named && !value.startsWith("./") && !value.startsWith("../")) {
			if (!safePath(value)) return {};
			return { id: byPath(value), missing: value };
		}
		const local = posix.normalize(posix.join(posix.dirname(source), value));
		if (!safePath(local)) return {};
		const direct = byPath(local);
		if (direct !== undefined) return { id: direct, missing: local };
		const vault = safePath(value) && (qualified || named) ? byPath(value) : undefined;
		return {
			id: vault ?? (named && !qualified ? unique(assetNames.get(value.toLowerCase())) : undefined),
			missing: qualified && safePath(value) ? value : local,
		};
	};
	for (const [from, note] of notes) {
		if (++work % 64 === 0) yield;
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
				link(
					{
						id: `${kind}:${stem(missing).toLowerCase()}`,
						kind,
						label: cleanLabel(missing),
						path: null,
						modified: null,
					},
					ref.embed,
				);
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
		if (++work % 256 === 0) yield;
		if (!id.startsWith("attachment:") || nodes.has(id)) continue;
		if (!addNode({ id, kind: "attachment", path, label: cleanLabel(posix.basename(path)), modified: null })) break;
	}
	return { nodes, edges, notes, incoming, outgoing, partial: [...partial] };
}

function* projectChunks(
	graph: GraphIndex,
	revision: number,
	input: GraphQueryInput,
	watching = true,
): Generator<void, GraphProjection> {
	let work = 0;
	const { query, exclude, groups: groupTests } = compileGraphFilters(input.query, input.exclude, input.groups);
	const groupIds = groupTests.map(() => [] as string[]);
	const matches: string[] | null = query ? [] : null;
	const excluded: string[] = [];
	const needsRow = !!query || !!exclude || groupTests.some(Boolean);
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
		if (++work % 64 === 0) yield;
		if (!admit(node)) break;
		if (needsRow) {
			const note = graph.notes.get(node.id);
			let lower: string | undefined;
			const row = {
				file: (node.path?.split("/").at(-1) ?? node.label).toLowerCase(),
				path: (node.path ?? node.label).toLowerCase(),
				tags: note?.tags ?? (node.kind === "tag" ? [node.id.slice(4)] : []),
				get content() {
					lower ??= note?.entry.content.toLowerCase() ?? "";
					return lower;
				},
			};
			if (exclude?.(row)) {
				if (!admit(node.id)) break;
				excluded.push(node.id);
			} else {
				if (matches && query?.(row) && admit(node.id)) matches.push(node.id);
				const group = groupTests.findIndex((test) => test?.(row));
				if (group >= 0 && admit(node.id)) groupIds[group]!.push(node.id);
			}
		}
		nodes.push(node);
		known.add(node.id);
	}

	for (const edge of graph.edges) {
		if (++work % 512 === 0) yield;
		if (!known.has(edge.from) || !known.has(edge.to)) continue;
		if (!admit(edge)) break;
		edges.push(edge);
	}
	return { revision, watching, nodes, edges, matches, excluded, groups: groupIds, partial: [...partial] };
}

function drain<T>(steps: Generator<void, T>) {
	let next = steps.next();
	while (!next.done) next = steps.next();
	return next.value;
}
async function cooperate<T>(steps: Generator<void, T>, check: () => void) {
	try {
		check();
		for (let next = steps.next(); ; next = steps.next()) {
			if (next.done) {
				check();
				return next.value;
			}
			await tick();
			check();
		}
	} catch (error) {
		steps.return(undefined as T);
		throw error;
	}
}
export const buildVaultGraph = (index: VaultIndex, attachments: readonly string[]) =>
	drain(buildChunks(index, attachments));
export const projectVaultGraph = (graph: GraphIndex, revision: number, input: GraphQueryInput, watching = true) =>
	drain(projectChunks(graph, revision, input, watching));
export const buildVaultGraphAsync = (index: VaultIndex, attachments: readonly string[], check: () => void) =>
	cooperate(buildChunks(index, attachments), check);
export const projectVaultGraphAsync = (
	graph: GraphIndex,
	revision: number,
	input: GraphQueryInput,
	watching: boolean,
	check: () => void,
) => cooperate(projectChunks(graph, revision, input, watching), check);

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
