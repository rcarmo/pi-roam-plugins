export default {
	group: "choose",
	summary: "Choose a view target or option in a compact dropdown. The plugin owns access, selection, and fallback.",
	entry: "Web: [`TargetPicker`](target-picker.tsx).",
	caption: "Switch hosts to change the reading for this view.",
	html: `
		<label class="demo-row">Docker host <select><option>Harbour</option><option>Workshop</option></select></label>
		<div class="demo-line"><b>Running containers</b><output>7 of 8</output></div>`,
};
