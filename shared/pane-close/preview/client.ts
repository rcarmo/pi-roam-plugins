import { closableSidePaneIds } from "../pane-close.ts";
export default function mount(tabs: HTMLElement) {
	const target = tabs.querySelector("select")!;
	const views = Array.from(target.options, (option) => ({
		pane: `side:editor/${option.value}` as Parameters<typeof closableSidePaneIds>[0][number]["pane"],
		closable: true,
	}));
	target.onchange = () => {
		const matches = closableSidePaneIds(views, "editor", ([file]) => file === target.value);
		const safe = matches.filter((id) => id !== "side:editor/draft.md");
		tabs.querySelector("output")!.value = safe.length
			? `Would close ${target.value} only`
			: "Keep draft.md open · unsaved changes";
	};
}
