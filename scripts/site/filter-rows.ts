export function filterRows(root: HTMLElement, selector: string) {
	const field = root.querySelector("input")!;
	const rows = root.querySelectorAll<HTMLElement>(selector);
	function update() {
		let count = 0;
		for (const row of rows) {
			row.hidden = !row.textContent.toLowerCase().includes(field.value.trim().toLowerCase());
			if (!row.hidden) count++;
		}
		root.querySelector("output")!.value =
			selector === "button" ? `${count} ${count === 1 ? "match" : "matches"}` : `${count} of ${rows.length}`;
	}
	field.oninput = update;
	for (const button of root.querySelectorAll("button"))
		button.onclick = () => {
			field.value = button.textContent;
			update();
			field.focus();
		};
}
