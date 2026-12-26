export default {
	group: "choose",
	summary: "A path input with fuzzy matches, highlights, keyboard completion, and direct file or folder opens.",
	entry: "Web: [`WorkspacePathFinder`](path-typeahead.tsx). Server: [`WorkspaceSearchPool`](file-search.ts). Wire schemas: [`schema.ts`](schema.ts).",
	caption: "Type part of a path. Choose a match to complete the field.",
	html: `
		<label>Workspace path<input type="search" value="map" autocomplete="off" spellcheck="false"></label>
		<div class="path-list"><button>docs/map.md</button><button>src/map.ts</button><button hidden>src/index.ts</button></div>
		<output>2 matches</output>`,
};
