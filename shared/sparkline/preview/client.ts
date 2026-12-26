export default function mount(history: HTMLElement) {
	const slider = history.querySelector("input")!;
	const series = JSON.parse(slider.dataset.series!) as (number | null)[];
	slider.oninput = () => {
		const index = slider.valueAsNumber;
		const reading = series[index];
		const label = `12:${String(index).padStart(2, "0")} · ${reading == null ? "No sample" : `${reading}%`}`;
		history.querySelector("output")!.value = label;
		slider.setAttribute("aria-valuetext", label);
		for (const attr of ["x1", "x2"])
			history.querySelector("line")!.setAttribute(attr, String((index * 300) / (series.length - 1)));
	};
}
