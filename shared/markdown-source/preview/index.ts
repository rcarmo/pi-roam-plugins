export default {
	group: "collaborate",
	summary: "Edit a local draft with undo, save shortcuts and Markdown syntax colours.",
	entry: "Web: [`CodeMirrorSource`](code-mirror-source.tsx), [`markdownSource`](markdown-source.ts).",
	caption: "Source view keeps Markdown punctuation visible. Compare it with Compact Markdown.",
	html: `
		<div class="draft"><strong>## Release notes</strong><br><br><span>- [x]</span> Tag the build<br><span>- [-]</span> Check the <b>**preview**</b><br><span>- [ ]</span> Publish</div>`,
};
