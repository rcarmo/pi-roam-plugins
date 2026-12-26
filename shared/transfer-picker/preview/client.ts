export default function mount(transfer: HTMLElement) {
	const lists = transfer.querySelectorAll("fieldset");
	const actions = transfer.querySelectorAll("button");
	function availability() {
		actions.forEach((action, i) => {
			action.disabled = !lists[i]!.querySelector(":checked");
		});
		transfer.querySelector("output")!.value = `${lists[1]!.querySelectorAll("label").length} tracked`;
	}
	transfer.onchange = availability;
	actions.forEach((action, i) => {
		action.onclick = () => {
			for (const input of lists[i]!.querySelectorAll<HTMLInputElement>(":checked")) {
				input.checked = false;
				lists[1 - i]!.append(input.closest("label")!);
				input.focus();
			}
			availability();
		};
	});
}
