export default function mount(picker: HTMLElement) {
	const host = picker.querySelector("select")!;
	host.onchange = () => {
		picker.querySelector("output")!.value = host.selectedIndex ? "3 of 3" : "7 of 8";
	};
}
