export default {
	group: "integrate",
	summary: "Check added and removed subtrees before rescanning the page.",
	entry: "Web: [`changesSubtree`](changes.ts).",
	caption: "Only adding or removing the watched subtree calls for an update.",
	html: `
		<div class="demo-row"><button>Toggle pane</button><button>Toggle badge</button></div>
		<div class="demo-line"><span data-tabs>Pane tabs</span><span>Badge</span></div><output>Watching for pane tabs</output>`,
};
