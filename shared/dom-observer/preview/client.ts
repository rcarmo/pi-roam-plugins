import { changesSubtree } from "../changes.ts";
export default function mount(observed: HTMLElement) {
	const strip = observed.querySelector<HTMLElement>(".demo-line")!;
	const nodes = [...strip.children];
	const observer = new MutationObserver((records) => {
		observed.querySelector("output")!.value = records.some((record) => changesSubtree(record, "[data-tabs]"))
			? "Pane tabs changed · update"
			: "Unrelated change · skip";
	});
	observer.observe(strip, { childList: true });
	observed.querySelectorAll("button").forEach((button, i) => {
		button.onclick = () => {
			const node = nodes[i]!;
			if (node.isConnected) node.remove();
			else if (i === 0) strip.prepend(node);
			else strip.append(node);
		};
	});
}
