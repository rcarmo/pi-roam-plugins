// Bounded, literal subset of Obsidian Search. Parse before touching the index.
export interface GraphSearchRow {
	readonly file: string;
	readonly path: string;
	readonly tags: readonly string[];
	readonly content: string;
}

type Field = "file" | "path" | "tag" | "content";
type Test = (row: GraphSearchRow) => boolean;
export const GRAPH_QUERY_MAX = 512;
export const GRAPH_GROUP_MAX = 8;
export class GraphQueryError extends Error {}

export function compileGraphQuery(source: string): Test {
	const fail = (): never => {
		throw new GraphQueryError("Unsupported or incomplete graph search.");
	};
	if (source.length > GRAPH_QUERY_MAX) fail();
	type Token = { readonly kind: "word" | "phrase" | "field" | "or" | "(" | ")" | "-"; readonly value: string };
	const tokens: Token[] = [];
	let at = 0;
	while (at < source.length) {
		const ch = source[at]!;
		if (/\s/u.test(ch)) {
			at++;
			continue;
		}
		if (tokens.length >= 64) fail();
		if (ch === "(" || ch === ")" || ch === "-") {
			tokens.push({ kind: ch, value: ch });
			at++;
			continue;
		}
		if (ch === '"') {
			let value = "";
			at++;
			while (at < source.length && source[at] !== '"') {
				if (source[at] === "\\" && (source[at + 1] === '"' || source[at + 1] === "\\")) at++;
				value += source[at++]!;
			}
			if (source[at++] !== '"' || !value) fail();
			tokens.push({ kind: "phrase", value });
			continue;
		}
		const start = at;
		while (at < source.length && !/[\s():"]/u.test(source[at]!)) at++;
		if (at === start) fail();
		const value = source.slice(start, at);
		if (source[at] === ":") {
			if (!["file", "path", "tag", "content"].includes(value)) fail();
			tokens.push({ kind: "field", value });
			at++;
		} else {
			if (value.startsWith("/") || /[[\]{}]/u.test(value)) fail();
			tokens.push({ kind: value === "OR" ? "or" : "word", value });
		}
	}
	let cursor = 0;
	const peek = () => tokens[cursor]?.kind;
	const operand = (depth: number, field?: Field): Test => {
		if (depth > 8) return fail();
		const token = tokens[cursor++];
		if (token?.kind === "-") {
			const test = operand(depth + 1, field);
			return (row) => !test(row);
		}
		if (token?.kind === "field" && field === undefined) return operand(depth + 1, token.value as Field);
		if (token?.kind === "(") {
			const test = either(depth + 1, field);
			if (tokens[cursor++]?.kind !== ")") fail();
			return test;
		}
		if (token?.kind !== "word" && token?.kind !== "phrase") return fail();
		const needle = token.value.toLowerCase();
		switch (field) {
			case "file":
				return (row) => row.file.includes(needle);
			case "path":
				return (row) => row.path.includes(needle);
			case "content":
				return (row) => row.content.includes(needle);
			case "tag": {
				const tag = needle.replace(/^#/, "");
				if (!tag) fail();
				return (row) => row.tags.some((value) => value === tag || value.startsWith(`${tag}/`));
			}
			default:
				return (row) =>
					row.content.includes(needle) ||
					row.path.includes(needle) ||
					row.tags.some((tag) => tag.includes(needle));
		}
	};
	const all = (depth: number, field?: Field): Test => {
		const tests = [operand(depth, field)];
		while (peek() !== undefined && peek() !== ")" && peek() !== "or") tests.push(operand(depth, field));
		return (row) => tests.every((test) => test(row));
	};
	const either = (depth: number, field?: Field): Test => {
		const tests = [all(depth, field)];
		while (peek() === "or") {
			cursor++;
			tests.push(all(depth, field));
		}
		return (row) => tests.some((test) => test(row));
	};
	if (!tokens.length) return () => true;
	const test = either(0);
	if (cursor !== tokens.length) fail();
	return test;
}
