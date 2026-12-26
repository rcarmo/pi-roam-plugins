export default {
	group: "integrate",
	summary: "Match closable side tabs or a local Thing in one area and spare unsaved files.",
	entry: "[`closableSidePaneIds` and `closableThingPaneId`](pane-close.ts), [local Thing hook](use-session-thing-tab.ts), [draft protection](protection.ts). Contract: [`thingCloseContract`](thing-close.ts). Worker: [`thingCloseWorker`](thing-close.worker.ts).",
	caption: "Match a tab by route. An unsaved draft stays open.",
	html: `
		<label>Requested file<select><option>notes.md</option><option>draft.md</option></select></label>
		<div class="demo-line"><span>notes.md</span><span>Saved</span></div><div class="demo-line"><span>draft.md</span><span>Unsaved</span></div>
		<output>Would close notes.md only</output>`,
};
