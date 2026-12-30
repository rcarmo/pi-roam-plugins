// Source ranges for the YAML subset that View can edit. No YAML objects are reserialized.

export interface SourceLine {
	readonly text: string;
	readonly ending: string;
}

export function splitFrontmatterLines(markdown: string): SourceLine[] {
	return (markdown.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []).map((line) => {
		const ending = /(?:\r\n|\r|\n)$/.exec(line)?.[0] ?? "";
		return { text: line.slice(0, line.length - ending.length), ending };
	});
}

export function frontmatterFence(lines: readonly SourceLine[]) {
	const first = lines[0]?.text ?? "";
	const marker = /^(---|\+\+\+)(?:[ \t]+#.*)?[ \t]*$/.exec(first.trimStart())?.[1];
	if (!marker) {
		return /^%(?:YAML|TAG)\b/.test(first.trimStart())
			? { format: "yaml" as const, closeLine: -1, simple: false }
			: null;
	}
	const format = marker === "+++" ? "toml" : "yaml";
	const simpleOpen = first.trimEnd() === marker;
	for (let i = 1; i < lines.length; i++) {
		const end = /^(---|\.\.\.|\+\+\+)(?:[ \t]+#.*)?[ \t]*$/.exec(lines[i]!.text)?.[1];
		if (end === marker || (format === "yaml" && end === "...")) {
			return { format, closeLine: i, simple: simpleOpen && lines[i]!.text.trimEnd() === end } as const;
		}
	}
	return { format, closeLine: -1, simple: simpleOpen } as const;
}

export const DECIMAL = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
export const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const ISO_DATETIME =
	/^(\d{4})-(\d{2})-(\d{2})([Tt]| +)(\d{2}):(\d{2})(:\d{2}(?:\.\d+)?)?( ?(?:[Zz]|[+-]\d{2}:?\d{2}))?$/;

const YAML_BOOLEAN = /^(?:true|True|TRUE|false|False|FALSE)$/;

export function isYamlBoolean(value: string): boolean {
	return YAML_BOOLEAN.test(value);
}

// Include YAML 1.1 and 1.2 implicit types. Unhandled forms can be displayed but cannot
// be passed to a text control as though the author had written a string.
export function hasImplicitYamlType(value: string): boolean {
	return (
		isYamlBoolean(value) ||
		/^(?:null|Null|NULL|~|y|Y|n|N|yes|Yes|YES|no|No|NO|on|On|ON|off|Off|OFF|[-+]?\.(?:inf|Inf|INF|nan|NaN|NAN))$/.test(
			value,
		) ||
		DECIMAL.test(value) ||
		/^[-+]?(?:0[xob][\da-f_]+|[\d_]+(?::\d+)+(?:\.[\d_]*)?|[\d_]*\d[\d_]*[_.][\d_]*(?:[eE][-+]?\d+)?)$/i.test(
			value,
		) ||
		/^\d{4}-\d{1,2}-\d{1,2}(?:[Tt \t].*)?$/.test(value)
	);
}

export function isValidFrontmatterKey(key: string): boolean {
	return /^[A-Za-z0-9_.-]+$/.test(key) && !hasImplicitYamlType(key) && !["-", "---", "..."].includes(key);
}

export interface YamlScalar {
	readonly value: string;
	readonly quote: '"' | "'" | undefined;
	readonly start: number;
	readonly end: number;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: YAML controls and line breaks must not appear literally.
const unsafeSource = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029\uFEFF\uFFFE\uFFFF]/u;

function scalar(raw: string, from: number, flow = false): YamlScalar | null {
	const lead = /^[ \t]*/.exec(raw)![0].length;
	const start = from + lead;
	const body = raw.slice(lead);
	if (unsafeSource.test(body)) return null;
	const quote = body[0];
	if (!body || body.startsWith("#")) return { start, end: start, quote: undefined, value: "" };
	if (quote === '"' || quote === "'") {
		const token = (quote === '"' ? /^"(?:[^"\\]|\\.)*"/ : /^'(?:[^']|'')*'/).exec(body)?.[0];
		if (!token || !/^(?:[ \t]+#.*)?[ \t]*$/.test(body.slice(token.length))) return null;
		try {
			const value: string = quote === '"' ? JSON.parse(token) : token.slice(1, -1).replaceAll("''", "'");
			return { start, end: start + token.length, quote, value };
		} catch {
			return null; // YAML-only escapes and invalid escapes are left to Edit mode.
		}
	}
	const text = body.replace(/[ \t]+#.*$/, "").replace(/[ \t]+$/, "");
	if (
		/^[!&*[\]{},|>@`%]/.test(text) ||
		/^[-?:](?:[ \t]|$)/.test(text) ||
		/:(?:[ \t]|$)/.test(text) ||
		(flow && /[[\]{},]/.test(text))
	)
		return null;
	return { start, end: start + text.length, quote: undefined, value: text };
}

interface FlowSequence {
	readonly style: "inline-list";
	readonly items: readonly YamlScalar[];
	readonly commas: readonly number[];
	readonly open: number;
	readonly close: number;
}

function flowSequence(line: string, open: number): FlowSequence | null {
	const items: YamlScalar[] = [];
	const commas: number[] = [];
	let from = open + 1;
	let atStart = true;
	let quote: string | undefined;
	for (let i = from; i < line.length; i++) {
		const ch = line[i]!;
		if (quote) {
			if (quote === '"' && ch === "\\") i++;
			else if (quote === "'" && ch === "'" && line[i + 1] === "'") i++;
			else if (ch === quote) quote = undefined;
			continue;
		}
		if (atStart && (ch === '"' || ch === "'")) quote = ch;
		if (ch !== " " && ch !== "\t") atStart = false;
		if (ch !== "," && ch !== "]") continue;
		const raw = line.slice(from, i);
		if (!/^[ \t]*$/.test(raw)) {
			const item = scalar(raw, from, true);
			if (!item || item.start === item.end || !/^[ \t]*$/.test(raw.slice(item.end - from))) return null;
			items.push(item);
		} else if (ch === ",") {
			return null;
		}
		if (ch === "]") {
			if (!/^(?:[ \t]+#.*)?[ \t]*$/.test(line.slice(i + 1))) return null;
			return { style: "inline-list", items, commas, open, close: i };
		}
		commas.push(i);
		from = i + 1;
		atStart = true;
	}
	return null;
}

interface BlockItem extends YamlScalar {
	readonly line: number;
}

interface BlockSequence {
	readonly style: "block-list";
	readonly items: readonly BlockItem[];
	readonly indent: string;
	readonly header: YamlScalar;
}

interface PlainProperty {
	readonly style: "scalar";
	readonly token: YamlScalar;
}

export type YamlProperty = { readonly key: string; readonly startLine: number; readonly endLine: number } & (
	| PlainProperty
	| FlowSequence
	| BlockSequence
);

export function parseYamlProperties(lines: readonly SourceLine[], closeLine: number): YamlProperty[] | null {
	const entries: YamlProperty[] = [];
	const seen = new Set<string>();
	for (let i = 1; i < closeLine; i++) {
		const line = lines[i]!.text;
		if (unsafeSource.test(line)) return null;
		if (/^[ \t]*(?:#.*)?$/.test(line)) continue;
		const match = /^([A-Za-z0-9_.-]+)[ \t]*:(?=[ \t]|$)/.exec(line);
		const key = match?.[1];
		if (!match || !key || !isValidFrontmatterKey(key) || seen.has(key)) return null;
		seen.add(key);
		const from = match[0].length;
		const raw = line.slice(from);
		if (/^[ \t]*\[/.test(raw)) {
			const flow = flowSequence(line, from + raw.indexOf("["));
			if (!flow) return null;
			entries.push({ key, startLine: i, endLine: i + 1, ...flow });
			continue;
		}
		const token = scalar(raw, from);
		if (!token) return null;
		if (token.start === token.end) {
			const items: BlockItem[] = [];
			let indent: string | undefined;
			for (let j = i + 1; j < closeLine; j++) {
				const candidate = lines[j]!.text;
				if (/^[ \t]*(?:#.*)?$/.test(candidate)) {
					if (unsafeSource.test(candidate)) return null;
					continue;
				}
				const bullet = /^( *)-(?=[ \t]|$)/.exec(candidate);
				if (!bullet) break;
				indent ??= bullet[1]!;
				if (indent !== bullet[1]) return null;
				const item = scalar(candidate.slice(bullet[0].length), bullet[0].length);
				if (!item) return null;
				items.push({ ...item, line: j });
			}
			const last = items.at(-1);
			if (last) {
				entries.push({
					key,
					startLine: i,
					endLine: last.line + 1,
					style: "block-list",
					items,
					indent: indent!,
					header: token,
				});
				i = last.line;
				continue;
			}
		}
		entries.push({ key, startLine: i, endLine: i + 1, style: "scalar", token });
	}
	return entries;
}
