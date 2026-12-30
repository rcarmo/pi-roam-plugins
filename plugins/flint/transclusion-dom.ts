// Minimal, safe Markdown-to-DOM renderer for transcluded note slices in
// Live Preview (#349). It builds DOM nodes directly (never innerHTML), so
// transcluded content cannot inject markup. It covers the constructs that
// matter inside an embed — headings, paragraphs, lists/tasks, quotes and
// callouts, code fences, tables, wikilinks, tags, highlights, math and
// nested embeds (depth-capped, cycle-checked by the caller). Anything it
// does not model renders as plain text, exactly as written.

import { type CalloutStyle, calloutStyle } from "./obsidian-model.ts";
import { isImageTarget } from "./obsidian-syntax.ts";
import { renderMath } from "./render-engines.ts";

export interface TransclusionHandlers {
	readonly onWikilink?: (target: string, modKey: boolean) => void;
	readonly onTag?: (tag: string) => void;
	/** Render a nested embed into `host`; the caller enforces depth/cycles. */
	readonly renderEmbed?: (host: HTMLElement, target: string) => void;
	readonly customCallouts?: Readonly<Record<string, CalloutStyle>>;
}

function renderInline(parent: HTMLElement, text: string, handlers: TransclusionHandlers): void {
	const doc = parent.ownerDocument;
	// Tokenise the inline constructs Flint models; everything else is text.
	const pattern =
		/(!)?\[\[([^\][|]+)(?:\|([^\]]*))?\]\]|\[([^\]]+)\]\(([^)\s]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|==([^=\n]+)==|\*([^*\n]+)\*|_([^_\n]+)_|\$([^$\n]+)\$|#([A-Za-z_][\w/-]*)/g;
	let last = 0;
	for (const match of text.matchAll(pattern)) {
		if (match.index > last) parent.append(text.slice(last, match.index));
		last = match.index + match[0].length;
		const [
			whole,
			bang,
			wikiTarget,
			wikiAlias,
			linkText,
			linkUrl,
			code,
			strong,
			strong2,
			strike,
			highlight,
			em,
			em2,
			math,
			tag,
		] = match;
		if (wikiTarget !== undefined) {
			if (bang && !isImageTarget(wikiTarget.trim())) {
				const host = doc.createElement("span");
				host.className = "cm-md-embed cm-md-embed-nested";
				parent.append(host);
				handlers.renderEmbed?.(host, wikiTarget.trim());
				continue;
			}
			const a = doc.createElement("a");
			a.className = "cm-md-link cm-md-wikilink";
			a.href = "#";
			a.textContent = wikiAlias?.trim() || wikiTarget.split("#")[0]!.split("/").at(-1) || wikiTarget;
			a.title = wikiTarget;
			a.addEventListener("click", (event) => {
				event.preventDefault();
				event.stopPropagation();
				handlers.onWikilink?.(wikiTarget.trim(), event.metaKey || event.ctrlKey);
			});
			parent.append(a);
			continue;
		}
		if (linkText !== undefined && linkUrl !== undefined) {
			const a = doc.createElement("a");
			a.className = "cm-md-link";
			a.textContent = linkText;
			if (/^https?:\/\//i.test(linkUrl)) {
				a.href = linkUrl;
				a.target = "_blank";
				a.rel = "noopener noreferrer";
			} else {
				a.href = "#";
				a.addEventListener("click", (event) => {
					event.preventDefault();
					event.stopPropagation();
					handlers.onWikilink?.(linkUrl, event.metaKey || event.ctrlKey);
				});
			}
			parent.append(a);
			continue;
		}
		if (code !== undefined) {
			const el = doc.createElement("code");
			el.className = "cm-md-inline-code";
			el.textContent = code;
			parent.append(el);
			continue;
		}
		if (math !== undefined) {
			const el = doc.createElement("span");
			el.className = "cm-md-math";
			renderMath(el, math, false);
			parent.append(el);
			continue;
		}
		if (tag !== undefined && !whole.startsWith("# ")) {
			const el = doc.createElement("span");
			el.className = "cm-md-tag";
			el.textContent = `#${tag}`;
			el.addEventListener("click", (event) => {
				event.preventDefault();
				event.stopPropagation();
				handlers.onTag?.(tag);
			});
			parent.append(el);
			continue;
		}
		const inner = strong ?? strong2 ?? strike ?? highlight ?? em ?? em2;
		if (inner !== undefined) {
			const el = doc.createElement(
				strong !== undefined || strong2 !== undefined
					? "strong"
					: strike !== undefined
						? "s"
						: highlight !== undefined
							? "mark"
							: "em",
			);
			if (highlight !== undefined) el.className = "cm-md-highlight";
			renderInline(el, inner, handlers);
			parent.append(el);
			continue;
		}
		parent.append(whole);
	}
	if (last < text.length) parent.append(text.slice(last));
}

/** Render a transcluded Markdown slice into `host`, replacing its children. */
export function renderTransclusion(host: HTMLElement, markdown: string, handlers: TransclusionHandlers): void {
	const doc = host.ownerDocument;
	const lines = markdown.split("\n");
	const out: HTMLElement[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i]!;
		if (!line.trim()) {
			i++;
			continue;
		}
		const fence = /^\s{0,3}(`{3,}|~{3,})\s*(\S*)/.exec(line);
		if (fence) {
			const marker = fence[1]![0]!;
			const body: string[] = [];
			i++;
			while (i < lines.length && !new RegExp(`^\\s{0,3}${marker === "`" ? "`{3,}" : "~{3,}"}`).test(lines[i]!)) {
				body.push(lines[i]!);
				i++;
			}
			i++; // closing fence
			const pre = doc.createElement("pre");
			pre.className = "cm-md-embed-code";
			pre.textContent = body.join("\n");
			out.push(pre);
			continue;
		}
		const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
		if (heading) {
			const el = doc.createElement(`h${heading[1]!.length}`);
			el.className = "cm-md-embed-heading";
			renderInline(el, heading[2]!, handlers);
			out.push(el);
			i++;
			continue;
		}
		if (/^\s*>\s?/.test(line)) {
			const quoteLines: string[] = [];
			while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
				quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ""));
				i++;
			}
			const callout = /^\[!([A-Za-z0-9_-]+)\]([+-])?(?:\s+(.*))?$/.exec(quoteLines[0] ?? "");
			const block = doc.createElement("blockquote");
			if (callout) {
				const style = calloutStyle(callout[1]!, handlers.customCallouts ?? {});
				block.className = `cm-md-callout cm-md-callout-hue-${style.hue} cm-md-embed-callout`;
				const title = doc.createElement("div");
				title.className = "cm-md-callout-title-text";
				title.textContent = callout[3]?.trim() || callout[1]!.charAt(0).toUpperCase() + callout[1]!.slice(1);
				block.append(title);
				if (callout[2] !== "-") {
					const body = doc.createElement("div");
					renderTransclusion(body, quoteLines.slice(1).join("\n"), handlers);
					block.append(body);
				}
			} else {
				block.className = "cm-md-embed-quote";
				renderTransclusion(block, quoteLines.join("\n"), handlers);
			}
			out.push(block);
			continue;
		}
		if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
			const ordered = /^\s*\d+[.)]\s+/.test(line);
			const list = doc.createElement(ordered ? "ol" : "ul");
			list.className = "cm-md-embed-list";
			while (i < lines.length && /^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i]!)) {
				const item = doc.createElement("li");
				let text = lines[i]!.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "");
				const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
				if (task) {
					const box = doc.createElement("input");
					box.type = "checkbox";
					box.checked = task[1] !== " ";
					box.disabled = true;
					box.className = "cm-md-checkbox";
					item.append(box);
					text = task[2]!;
				}
				renderInline(item, text, handlers);
				list.append(item);
				i++;
			}
			out.push(list);
			continue;
		}
		if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]!)) {
			const table = doc.createElement("table");
			table.className = "cm-md-embed-table";
			const cellsOf = (row: string) =>
				row
					.trim()
					.replace(/^\||\|$/g, "")
					.split("|")
					.map((cell) => cell.trim());
			const head = doc.createElement("tr");
			for (const cell of cellsOf(line)) {
				const th = doc.createElement("th");
				renderInline(th, cell, handlers);
				head.append(th);
			}
			table.append(head);
			i += 2;
			while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) {
				const tr = doc.createElement("tr");
				for (const cell of cellsOf(lines[i]!)) {
					const td = doc.createElement("td");
					renderInline(td, cell, handlers);
					tr.append(td);
				}
				table.append(tr);
				i++;
			}
			out.push(table);
			continue;
		}
		if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
			out.push(doc.createElement("hr"));
			i++;
			continue;
		}
		// Paragraph: gather until a blank line or a block construct.
		const paragraph: string[] = [line];
		i++;
		while (
			i < lines.length &&
			lines[i]!.trim() &&
			!/^\s{0,3}(?:#{1,6}\s|>|`{3,}|~{3,}|(?:[-*+]|\d+[.)])\s)/.test(lines[i]!)
		) {
			paragraph.push(lines[i]!);
			i++;
		}
		const p = doc.createElement("p");
		p.className = "cm-md-embed-paragraph";
		renderInline(p, paragraph.join(" "), handlers);
		out.push(p);
	}
	host.replaceChildren(...out);
}
