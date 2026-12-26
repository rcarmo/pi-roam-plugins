export default function mount(review: HTMLElement) {
	const open = review.querySelector("button")!;
	const panel = review.querySelector<HTMLElement>("#review-sample")!;
	const note = panel.querySelector("textarea")!;
	function dismiss() {
		panel.hidden = true;
		open.setAttribute("aria-expanded", "false");
		note.value = "";
		open.focus();
	}
	open.onclick = () => {
		if (!panel.hidden) return dismiss();
		panel.hidden = false;
		open.setAttribute("aria-expanded", "true");
		note.focus();
	};
	panel.querySelector("button")!.onclick = dismiss;
	review.onkeydown = (e) => {
		if (e.key === "Escape" && !panel.hidden) dismiss();
	};
}
