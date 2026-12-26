import { readFileSync } from "node:fs";
import { join } from "node:path";
import { marked, type Tokens } from "marked";
import type { Gallery } from "./components.ts";

const source = "https://github.com/rcarmo/pi-roam-plugins/blob/main/";
const shared = join(import.meta.dir, "../../shared");
const index = readFileSync(join(shared, "README.md"), "utf8");
// Keep source references usable from Pages, including links inside table cells.
function markdown(text: string, path: string, localExamples = false) {
	const tokens = marked.lexer(text);
	marked.walkTokens(tokens, (token) => {
		if (token.type !== "link") return;
		const url = new URL(token.href, source + path).href;
		if (localExamples && url.startsWith(`${source}shared/`)) {
			const key = url.slice(`${source}shared/`.length).split("/")[0]!;
			if (key && url === `${source}shared/${key}/README.md`) {
				token.href = `../components/#${key}`;
				return;
			}
		}
		token.href = url;
	});
	return marked.parser(tokens);
}
const tables = marked.lexer(index).filter((token): token is Tokens.Table => token.type === "table");

const controls = tables.find((table) => table.header[0]?.text === "Task")!;
const nav = (links: string[]) => `<nav class="topic-nav" aria-label="On this page">${links.join("")}</nav>`;

export function designPage(design: string, gallery: Gallery) {
	const [intro, ...sections] = design.split(/^## /m);
	const [first, patterns, theme, catalogue, ...reference] = sections;
	for (const [i, title] of [
		"Reusable components",
		"UX design paradigms",
		"Plugin controls and themes",
		"Catalogue design system",
	].entries()) {
		if (sections[i]?.split("\n")[0] !== title) throw new Error(`Missing or misplaced DESIGN.md section: ${title}`);
	}
	const section = (id: string, part: string) =>
		markdown(`## ${part}`, "DESIGN.md", true).replace("<h2>", `<h2 id="${id}">`);
	const heading = markdown(intro!, "DESIGN.md").replace("<p>", '<p class="hero-lead">');
	return `<header class="hero col-prose">${heading}
	${nav(['<a href="#components">Reusable components</a>', '<a href="#patterns">UX design paradigms</a>', '<a href="#plugin-controls-and-themes">Controls and themes</a>', '<a href="#catalogue">Catalogue design system</a>'])}</header>
	<article class="prose design-guide">
	${section("components", first!)}
	<p><a class="guide-link" href="../components/">Explore all ${gallery.entries.length} component previews →</a></p>
	${section("patterns", patterns!)}
	${section("plugin-controls-and-themes", theme!)}
	<details class="manual"><summary>Host controls by task</summary>${markdown(controls.raw, "shared/README.md", true)}</details>
	${section("catalogue", catalogue!)}
	<figure><img class="sheet-preview" src="../assets/icons/contact-sheet.svg" loading="lazy" alt="Pi Mosaic &amp; Wire icon sheet"/><figcaption><a href="../assets/icons/contact-sheet.svg">Open the adaptive icon sheet</a> · <a href="${source}DESIGN.md">Full specification</a></figcaption></figure>
	${reference
		.map((part) => {
			const [label, ...body] = part.trim().split("\n");
			return `<details class="manual"><summary>${marked.parseInline(label!)}</summary>${markdown(body.join("\n").replace(/\n---\s*$/, ""), "DESIGN.md")}</details>`;
		})
		.join("")}
	</article>`;
}

function entry(item: Gallery["entries"][number]) {
	const { name, path, title, summary, intro, entry, users, html, caption } = item;
	const examples = users
		.map(
			({ slug, title }) =>
				`<a href="../plugins/${encodeURIComponent(slug)}/">${title.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</a>`,
		)
		.join(", ");
	return `<section class="example-row" id="${name}" data-component aria-labelledby="heading-${name}">
	<div class="component-copy"><h3 id="heading-${name}"><a href="#${name}">${marked.parseInline(title)}</a></h3>
	${markdown(summary, path)}${examples ? `<div class="consumers"><b>Used by</b> ${examples}</div>` : ""}
	<details><summary>How to use it</summary>${markdown(intro, path)}${markdown(entry, path)}<a href="${source}shared/${name}/preview/index.ts">Preview source ↗</a></details>
	<a class="guide-link" href="${source}${path}">Adoption guide ↗</a></div>
	<figure class="specimen" data-example="${name}" data-clarity-mask="true"><div class="demo">${html}</div><figcaption><strong>${item.interactive ? "Try it" : "Example"}</strong> · ${marked.parseInline(caption)}</figcaption></figure>
	</section>`;
}

export function componentPage(title: string, script: string, { groups }: Gallery) {
	return `<div class="col-wide gallery" id="top">
	<header class="hero"><h1>${title}</h1>
	<p class="hero-lead">Check the <a href="../design/#plugin-controls-and-themes">host controls</a> first. These standalone examples use fictional data and never connect to a workspace.</p></header>
	<div class="example-filter" hidden><label for="component-filter">Find a component</label><input id="component-filter" type="search" placeholder="Name, task or plugin" autocomplete="off"><output id="match-count" for="component-filter"></output><button type="button" id="reset-filter">Clear</button></div>
	${nav(groups.map((group) => `<a href="#${group.id}">${group.title}</a>`))}
	${groups.map((group) => `<section id="${group.id}" data-group><h2>${group.title}</h2>${group.items.map(entry).join("")}</section>`).join("")}
	<nav class="guide-end" aria-label="More design guidance"><a href="../design/#patterns">UX design paradigms</a><a href="../design/#catalogue">Catalogue design system</a><a href="index.json">Component index (JSON)</a><a href="#top">Back to top ↑</a></nav>
	</div><script src="../assets/${script}" defer></script>`;
}
