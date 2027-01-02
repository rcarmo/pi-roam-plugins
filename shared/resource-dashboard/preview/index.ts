import { CloseIcon } from "@earendil-works/elanor-icons-react/close";
import { ExpandMoreIcon } from "@earendil-works/elanor-icons-react/expand-more";
import { IconButton, Search } from "@earendil-works/elanor-react";
import { createElement as h } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import s from "../resource-dashboard.module.css";

const collapse = render(
	h(
		IconButton,
		{ "aria-label": "Collapse nodes", "aria-expanded": true, "aria-controls": "node-cards" },
		h(ExpandMoreIcon),
	),
);
const search = render(
	h(Search, {
		id: "node-filter",
		placeholder: "Filter nodes…",
		"aria-label": "Filter nodes",
		autoComplete: "off",
		endAdornment: h(IconButton, { hidden: true, "aria-label": "Clear node search" }, h(CloseIcon)),
	}),
);

export default {
	group: "inspect",
	summary:
		"Search, page and collapse resource cards, share a single reference, show freshness and schedule refreshes.",
	entry: "Web: [`DashboardAction`](dashboard-action.tsx), [`RefreshAction`](refresh-action.tsx), [`ResourceSection`, `ResourceCard`](resource-section.tsx), [`Freshness`](freshness.tsx), [`RefreshMinutesField`](refresh-field.tsx), [`useDashboardRefresh`](refresh.web.ts), [`useDashboardSend`](resource-send.tsx), [`useDashboardLayout`](view-layout.web.ts). Pure: [layout schema and pins](view-layout.ts), [refresh interval](refresh.ts), [byte readings](byte-readings.ts).",
	caption: "Filter the nodes by name or status. Collapse and reopen the section to keep your filter.",
	html: `<div class="${s.filterRow}">
		${collapse}
		<strong class="${s.heading}">Nodes <output>3 of 3</output></strong>
		<div class="${s.searchSlot}" data-search>${search}</div></div>
		<div id="node-cards"><ul class="${s.cards}">
		<li class="${s.card}"><div class="demo-row"><strong>Harbour</strong><small>Online</small></div>8 cores · CPU 41% · RAM 18 / 32 GiB</li>
		<li class="${s.card}"><div class="demo-row"><strong>Quay</strong><small>Online</small></div>4 cores · CPU 16% · RAM 6 / 16 GiB</li>
		<li class="${s.card}"><div class="demo-row"><strong>Workshop</strong><small>Offline</small></div></li>
		</ul><small hidden>No matching nodes.</small></div>`,
};
