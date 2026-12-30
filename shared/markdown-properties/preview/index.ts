import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseMarkdownFrontmatter } from "../frontmatter.ts";
import { FrontmatterProperties } from "../frontmatter-dom.tsx";

const frontmatter = parseMarkdownFrontmatter("---\ntitle: Gateway rollout\ntags: [deploy, harbour]\n---\n");
if (!frontmatter) throw new Error("Invalid example frontmatter");

export default {
	group: "collaborate",
	summary: "Edit Markdown properties without rewriting the rest of the note.",
	entry: "Web: [`EditableFrontmatterProperties`](frontmatter-properties.tsx). Draft edits: [`applyFrontmatterEdit`](frontmatter-edit.ts).",
	caption: "The title and tags from a YAML header, shown read-only.",
	html: renderToStaticMarkup(createElement(FrontmatterProperties, { frontmatter })),
};
