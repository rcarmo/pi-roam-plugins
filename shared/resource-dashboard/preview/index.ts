export default {
	group: "inspect",
	summary:
		"Search, page and collapse resource cards, share a single reference, show freshness and schedule refreshes.",
	entry: "Web: [`DashboardAction`](dashboard-action.tsx), [`ResourceSection` and `ResourceCard`](resource-section.tsx), [`Freshness`](freshness.tsx), [`RefreshMinutesField`](refresh-field.tsx), [`useDashboardRefresh`](refresh.web.ts), [`useDashboardSend`](resource-send.tsx). Pure: [`refreshInterval`](refresh.ts).",
	caption: "Filter or collapse this section without changing the others.",
	html: `
		<details open><summary>Nodes · <output>2 of 2</output></summary>
		<input type="search" aria-label="Filter nodes" placeholder="Filter nodes" autocomplete="off">
		<div class="demo-line"><b>Harbour</b><span>Online · 8 cores</span></div>
		<div class="demo-line"><b>Workshop</b><span>Offline</span></div></details>`,
};
