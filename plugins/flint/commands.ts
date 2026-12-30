// Obsidian-style writing commands for Flint: formatting toggles with
// Obsidian's shortcuts, a slash insert menu, wikilink/tag/callout
// completion, smart paste and bracket auto-pairing. All commands edit the
// raw Markdown source; nothing is reserialised.

import {
	acceptCompletion,
	autocompletion,
	type Completion,
	type CompletionContext,
	type CompletionResult,
	closeBrackets,
	closeBracketsKeymap,
	completionKeymap,
	pickedCompletion,
	snippetCompletion,
} from "@codemirror/autocomplete";
import { deleteMarkupBackward, markdownKeymap, pasteURLAsLink } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type Extension, Prec } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { CALLOUT_TYPES, parseTags } from "./obsidian-syntax.ts";

type Command = (view: EditorView) => boolean;

/** Wrap/unwrap the selection (or word at cursor) in a delimiter pair. */
export function toggleWrap(open: string, close = open): Command {
	return (view) => {
		const { state } = view;
		if (state.readOnly) return false;
		const changes = state.changeByRange((range) => {
			let { from, to } = range;
			if (from === to) {
				const word = state.wordAt(from);
				if (word) {
					from = word.from;
					to = word.to;
				}
			}
			const before = state.doc.sliceString(Math.max(0, from - open.length), from);
			const after = state.doc.sliceString(to, to + close.length);
			const longerRun =
				(open.length === 1 &&
					(state.doc.sliceString(Math.max(0, from - 2), from) === open + open ||
						state.doc.sliceString(to, to + 2) === close + close)) ||
				false;
			const inner = state.doc.sliceString(from, to);
			if (!longerRun && before === open && after === close) {
				return {
					changes: [
						{ from: from - open.length, to: from },
						{ from: to, to: to + close.length },
					],
					range: EditorSelection.range(from - open.length, to - open.length),
				};
			}
			if (inner.startsWith(open) && inner.endsWith(close) && inner.length >= open.length + close.length) {
				return {
					changes: { from, to, insert: inner.slice(open.length, inner.length - close.length) },
					range: EditorSelection.range(from, to - open.length - close.length),
				};
			}
			return {
				changes: [
					{ from, insert: open },
					{ from: to, insert: close },
				],
				range: EditorSelection.range(from + open.length, to + open.length),
			};
		});
		view.dispatch(changes, { scrollIntoView: true, userEvent: "input" });
		return true;
	};
}

/** Prefix/suffix each selected line, toggling off when already present. */
export function toggleLinePrefix(prefix: string): Command {
	return (view) => {
		const { state } = view;
		if (state.readOnly) return false;
		const range = state.selection.main;
		const first = state.doc.lineAt(range.from).number;
		const last = state.doc.lineAt(range.to).number;
		const lines = [];
		for (let n = first; n <= last; n++) lines.push(state.doc.line(n));
		const numbered = prefix === "1. ";
		const allPrefixed = lines.every((line) => (numbered ? /^\d+\. /.test(line.text) : line.text.startsWith(prefix)));
		view.dispatch({
			changes: lines.map((line, index) =>
				allPrefixed
					? { from: line.from, to: line.from + (numbered ? /^\d+\. /.exec(line.text)![0].length : prefix.length) }
					: { from: line.from, insert: numbered ? `${index + 1}. ` : prefix },
			),
			userEvent: "input",
		});
		return true;
	};
}

export function setHeading(level: number): Command {
	return (view) => {
		const { state } = view;
		if (state.readOnly) return false;
		const line = state.doc.lineAt(state.selection.main.head);
		const match = /^(#{1,6})\s+/.exec(line.text);
		const current = match ? match[1]!.length : 0;
		const target = current === level ? 0 : level;
		view.dispatch({
			changes: {
				from: line.from,
				to: line.from + (match ? match[0].length : 0),
				insert: target ? `${"#".repeat(target)} ` : "",
			},
			userEvent: "input",
		});
		return true;
	};
}

export function toggleTask(view: EditorView): boolean {
	const { state } = view;
	if (state.readOnly) return false;
	const line = state.doc.lineAt(state.selection.main.head);
	const task = /^(\s*[-*+] )\[([ xX])\] /.exec(line.text);
	if (task) {
		const at = line.from + task[1]!.length + 1;
		view.dispatch({
			changes: { from: at, to: at + 1, insert: task[2] === " " ? "x" : " " },
			userEvent: "input",
		});
		return true;
	}
	const bullet = /^(\s*)[-*+] /.exec(line.text);
	if (bullet) {
		const at = line.from + bullet[0].length;
		view.dispatch({ changes: { from: at, insert: "[ ] " }, userEvent: "input" });
		return true;
	}
	view.dispatch({ changes: { from: line.from, insert: "- [ ] " }, userEvent: "input" });
	return true;
}

export function insertLink(wikilinks: boolean): Command {
	return (view) => {
		const { state } = view;
		if (state.readOnly) return false;
		const range = state.selection.main;
		const selected = state.doc.sliceString(range.from, range.to);
		if (wikilinks) {
			const insert = selected ? `[[${selected}]]` : "[[]]";
			view.dispatch({
				changes: { from: range.from, to: range.to, insert },
				selection: { anchor: range.from + 2 + selected.length },
				userEvent: "input",
			});
		} else {
			const insert = selected ? `[${selected}]()` : "[]()";
			view.dispatch({
				changes: { from: range.from, to: range.to, insert },
				selection: { anchor: range.from + insert.length - 1 },
				userEvent: "input",
			});
		}
		return true;
	};
}

export function insertTable(view: EditorView): boolean {
	if (view.state.readOnly) return false;
	const head = view.state.selection.main.head;
	const line = view.state.doc.lineAt(head);
	const at = line.to;
	const table = "\n\n| Header | Header |\n| --- | --- |\n| Cell | Cell |\n";
	view.dispatch({
		changes: { from: at, insert: table },
		selection: { anchor: at + 4 },
		userEvent: "input",
	});
	return true;
}

export function insertCallout(view: EditorView): boolean {
	if (view.state.readOnly) return false;
	const head = view.state.selection.main.head;
	const line = view.state.doc.lineAt(head);
	const at = line.to;
	view.dispatch({
		changes: { from: at, insert: "\n\n> [!note]\n> " },
		selection: { anchor: at + 12 },
		userEvent: "input",
	});
	return true;
}

export function insertCodeBlock(view: EditorView): boolean {
	if (view.state.readOnly) return false;
	const head = view.state.selection.main.head;
	const line = view.state.doc.lineAt(head);
	const selected = view.state.doc.sliceString(view.state.selection.main.from, view.state.selection.main.to);
	const at = selected ? view.state.selection.main.from : line.to;
	const insert = selected ? `\`\`\`\n${selected}\n\`\`\`` : "\n\n```\n\n```\n";
	view.dispatch({
		changes: selected
			? { from: view.state.selection.main.from, to: view.state.selection.main.to, insert }
			: { from: at, insert },
		selection: { anchor: at + (selected ? 4 : 5) },
		userEvent: "input",
	});
	return true;
}

export function insertHorizontalRule(view: EditorView): boolean {
	if (view.state.readOnly) return false;
	const line = view.state.doc.lineAt(view.state.selection.main.head);
	view.dispatch({
		changes: { from: line.to, insert: "\n\n---\n\n" },
		selection: { anchor: line.to + 7 },
		userEvent: "input",
	});
	return true;
}

export function insertFootnote(view: EditorView): boolean {
	const { state } = view;
	if (state.readOnly) return false;
	const existing = new Set([...state.doc.toString().matchAll(/\[\^([^\]]+)\]:/g)].map((m) => m[1]));
	let n = 1;
	while (existing.has(String(n))) n++;
	const head = state.selection.main.head;
	const docEnd = state.doc.length;
	const needsBreak = docEnd > 0 && !state.doc.sliceString(docEnd - 1).endsWith("\n");
	view.dispatch({
		changes: [
			{ from: head, insert: `[^${n}]` },
			{ from: docEnd, insert: `${needsBreak ? "\n" : ""}\n[^${n}]: ` },
		],
		selection: { anchor: docEnd + (needsBreak ? 1 : 0) + String(n).length * 2 + 9 },
		userEvent: "input",
	});
	return true;
}

export interface FlintCompletionSources {
	/** Note names/paths for `[[…]]` completion. */
	readonly notes?: (embed: boolean) => readonly string[];
	readonly headings?: (note: string) => readonly string[];
	readonly files?: (image: boolean) => readonly string[];
	/** Tag names (without #) for `#…` completion. */
	readonly tags?: () => readonly string[];
}

const TAB_STOP = "$" + "{}";

const SLASH_ITEMS: Completion[] = [
	snippetCompletion("# " + TAB_STOP, { label: "/heading 1", detail: "Heading", type: "keyword" }),
	snippetCompletion("## " + TAB_STOP, { label: "/heading 2", detail: "Heading", type: "keyword" }),
	snippetCompletion("### " + TAB_STOP, { label: "/heading 3", detail: "Heading", type: "keyword" }),
	snippetCompletion("- [ ] " + TAB_STOP, { label: "/task", detail: "Task list item", type: "keyword" }),
	snippetCompletion("- " + TAB_STOP, { label: "/bullet list", detail: "Bullet list item", type: "keyword" }),
	snippetCompletion("1. " + TAB_STOP, { label: "/numbered list", detail: "Numbered list item", type: "keyword" }),
	snippetCompletion("> [!note]\n> " + TAB_STOP, { label: "/callout", detail: "Callout block", type: "keyword" }),
	snippetCompletion("```" + TAB_STOP + "\n\n```", {
		label: "/code block",
		detail: "Fenced code block",
		type: "keyword",
	}),
	snippetCompletion("| Header | Header |\n| --- | --- |\n| " + TAB_STOP + " | Cell |", {
		label: "/table",
		detail: "Markdown table",
		type: "keyword",
	}),
	snippetCompletion("---\n" + TAB_STOP, { label: "/divider", detail: "Horizontal rule", type: "keyword" }),
	snippetCompletion("[[" + TAB_STOP + "]]", { label: "/link", detail: "Wikilink", type: "keyword" }),
	snippetCompletion("![[" + TAB_STOP + "]]", { label: "/embed", detail: "Embed note or image", type: "keyword" }),
	snippetCompletion("$$" + TAB_STOP + "$$", { label: "/math block", detail: "Display math", type: "keyword" }),
	snippetCompletion("> " + TAB_STOP, { label: "/quote", detail: "Blockquote", type: "keyword" }),
];

/** Keep a paired closer exactly once, including a partially typed `]]`. */
function completeTarget(label: string, closer: string, insert = label): Completion {
	return {
		label,
		type: "file",
		apply(view, completion, from, to) {
			const after = view.state.sliceDoc(to, to + closer.length);
			const count = after === closer ? closer.length : after.startsWith(closer[0]!) ? 1 : 0;
			view.dispatch({
				changes: { from, to: to + count, insert: insert + closer },
				selection: { anchor: from + insert.length + closer.length },
				annotations: pickedCompletion.of(completion),
				userEvent: "input.complete",
				scrollIntoView: true,
			});
		},
	};
}

export function flintCompletionSource(sources: FlintCompletionSources) {
	return (context: CompletionContext): CompletionResult | null => {
		const { state, pos } = context;
		if (state.readOnly) return null;
		for (
			let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(
				pos,
				-1,
			);
			node;
			node = node.parent
		) {
			if (
				/^(?:FencedCode|CodeBlock|InlineCode|CodeText|Comment|CommentBlock|HTMLBlock|FrontMatter)$/.test(node.name)
			)
				return null;
		}
		const line = state.doc.lineAt(pos);
		const before = line.text.slice(0, pos - line.from);
		const wiki = /(!?)\[\[([^\][|#]*)(?:#([^\][|#]*))?$/.exec(before);
		if (wiki) {
			const [, embed, note, fragment] = wiki;
			const options = fragment !== undefined ? sources.headings?.(note!) : sources.notes?.(!!embed);
			return options?.length
				? {
						from: pos - (fragment ?? note!).length,
						options: options.map((name) => completeTarget(name, "]]")),
						validFor: /^[^\][|#]*$/,
					}
				: null;
		}
		const destination = /(!?)\[[^\]]*\]\(([^()#]*)$/.exec(before);
		if (destination && !/^(?:[a-z]+:|\/)/i.test(destination[2]!)) {
			const files = sources.files?.(!!destination[1]);
			return files?.length
				? {
						from: pos - destination[2]!.length,
						options: files.map((path) =>
							completeTarget(
								path,
								")",
								path
									.split("/")
									.map((part) => encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29"))
									.join("/"),
							),
						),
						validFor: /^[^()#]*$/,
					}
				: null;
		}
		const callout = />\s*\[!([A-Za-z]*)$/.exec(before);
		if (callout)
			return {
				from: pos - callout[1]!.length,
				options: CALLOUT_TYPES.map((type) => completeTarget(type, "]")),
				validFor: /^[A-Za-z]*$/,
			};
		// At the start of a line a bare # normally starts a heading, not a tag.
		const tag = /(?:^|\s|(?<!\])\()#([A-Za-z_][\w/-]*)?$/.exec(before);
		if (tag && sources.tags && (tag[1] || context.explicit || before.trim() !== "#")) {
			const names = sources.tags();
			return names.length
				? {
						from: pos - (tag[1]?.length ?? 0),
						options: names.map((label) => ({ label, type: "keyword" })),
						validFor: /^[\w/-]*$/,
					}
				: null;
		}
		const slash = /(?:^|\s)(\/[\w ]*)$/.exec(before);
		if (slash && (context.explicit || slash[1]!.length > 1 || before.trim() === "/"))
			return { from: pos - slash[1]!.length, options: SLASH_ITEMS, validFor: /^\/[\w ]*$/ };
		return null;
	};
}

export interface FlintCommandOptions {
	readonly wikilinks: boolean;
	readonly sources: FlintCompletionSources;
	readonly onInsertImage?: () => void;
}

/** Obsidian-flavoured keymap + completion + smart paste + auto-pairing. */
export function flintWritingExtension(options: FlintCommandOptions): Extension {
	return [
		closeBrackets(),
		keymap.of(closeBracketsKeymap),
		Prec.highest(keymap.of([...completionKeymap, { key: "Tab", run: acceptCompletion }])),
		autocompletion({
			override: [flintCompletionSource(options.sources)],
			activateOnTyping: true,
			defaultKeymap: false,
			interactionDelay: 0,
			icons: false,
		}),
		Prec.high(
			keymap.of([
				{ key: "Mod-b", run: toggleWrap("**") },
				{ key: "Mod-i", run: toggleWrap("*") },
				{ key: "Mod-Shift-x", run: toggleWrap("~~") },
				{ key: "Mod-Shift-h", run: toggleWrap("==") },
				{ key: "Mod-e", run: toggleWrap("`") },
				{ key: "Mod-k", run: insertLink(options.wikilinks) },
				{ key: "Mod-Shift-k", run: insertLink(false) },
				{ key: "Mod-1", run: setHeading(1) },
				{ key: "Mod-2", run: setHeading(2) },
				{ key: "Mod-3", run: setHeading(3) },
				{ key: "Mod-4", run: setHeading(4) },
				{ key: "Mod-5", run: setHeading(5) },
				{ key: "Mod-6", run: setHeading(6) },
				{ key: "Mod-Shift-8", run: toggleLinePrefix("- ") },
				{ key: "Mod-Shift-7", run: toggleLinePrefix("1. ") },
				{ key: "Mod-Shift-9", run: toggleLinePrefix("> ") },
				{ key: "Mod-Enter", run: toggleTask },
				{ key: "Mod-Shift-t", run: insertTable },
				{
					key: "Mod-Shift-i",
					run: () => {
						options.onInsertImage?.();
						return true;
					},
				},
				{ key: "Backspace", run: deleteMarkupBackward },
			]),
		),
		keymap.of(markdownKeymap),
		pasteURLAsLink,
	];
}

export function collectTags(state: EditorState | string): string[] {
	const text = typeof state === "string" ? state : state.doc.toString();
	const tags = new Set<string>();
	let fence: string | undefined;
	for (const line of text.split("\n")) {
		const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (marker) {
			if (!fence) fence = marker;
			else if (marker.startsWith(fence)) fence = undefined;
			continue;
		}
		if (!fence) for (const { tag } of parseTags(line.replace(/`[^`]*`/g, " "))) tags.add(tag);
	}
	return [...tags].sort();
}
