export default function mount(rail: HTMLElement) {
	rail.querySelectorAll("input").forEach((input, i) => {
		input.onchange = () => {
			rail.querySelectorAll<HTMLElement>(".demo-line")[i]!.hidden = !input.checked;
		};
	});
}
