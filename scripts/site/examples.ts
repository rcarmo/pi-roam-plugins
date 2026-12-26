const filter = document.querySelector<HTMLInputElement>("#component-filter")!;
const sections = [...document.querySelectorAll<HTMLElement>("[data-group]")];
const entries = [...document.querySelectorAll<HTMLElement>("[data-component]")].map((row) => ({
	row,
	text: `${row.id} ${row.querySelector(".component-copy")!.textContent}`.toLowerCase(),
}));
function search() {
	const terms = filter.value.toLowerCase().trim().split(/\s+/);
	let count = 0;
	for (const { row, text } of entries) {
		row.hidden = !terms.every((term) => text.includes(term));
		if (!row.hidden) count++;
	}
	for (const section of sections) {
		section.hidden = !section.querySelector("[data-component]:not([hidden])");
		document.querySelector<HTMLAnchorElement>(`a[href="#${section.id}"]`)!.hidden = section.hidden;
	}
	document.querySelector("#match-count")!.textContent = count ? `${count} of ${entries.length}` : "No matches";
}
filter.oninput = search;
document.querySelector<HTMLButtonElement>("#reset-filter")!.onclick = () => {
	filter.value = "";
	search();
	filter.focus();
};
filter.closest<HTMLElement>(".example-filter")!.hidden = false;
search();
window.addEventListener("hashchange", () => {
	const row = document.getElementById(location.hash.slice(1));
	if (row?.hidden) {
		filter.value = "";
		search();
		row.scrollIntoView();
	}
});
