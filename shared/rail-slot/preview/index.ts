export default {
	group: "integrate",
	summary: "Mount ordered, independently owned slots above the Coding rail footer.",
	entry: "Web: [`useRailSlots`](rail-slot.ts).",
	caption: "Show or hide each slot. The rail footer stays last.",
	html: `
		<div class="demo-row"><label><input type="checkbox" checked> Subscriptions</label><label><input type="checkbox" checked> PowerToys</label></div>
		<div class="demo-line"><span>Weekly quota</span><b>64% left</b></div><div class="demo-line"><span>CPU</span><b>41%</b></div><div class="demo-line"><b>Settings</b><small>Rail footer</small></div>`,
};
