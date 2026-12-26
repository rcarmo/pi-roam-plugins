export default {
	group: "choose",
	summary: "Search two grouped lists and move one or more items between them.",
	entry: "Web: [`TransferPicker`](transfer-picker.tsx).",
	caption: "Move repositories in either direction. Only this example changes.",
	html: `
		<div class="transfer"><fieldset><legend>Available</legend><label><input type="checkbox" checked> Atlas</label><label><input type="checkbox"> Beacon</label></fieldset>
		<div><button>Add →</button><button disabled>← Remove</button></div>
		<fieldset><legend>Tracked</legend><label><input type="checkbox"> Charts</label></fieldset></div>
		<output>1 tracked</output>`,
};
