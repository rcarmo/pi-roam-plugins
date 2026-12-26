import { filterRows } from "../../../scripts/site/filter-rows.ts";
export default function mount(root: HTMLElement) {
	filterRows(root, ".demo-line");
}
