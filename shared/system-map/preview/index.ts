import { renderSystemMapSvg } from "../svg.ts";

const map = renderSystemMapSvg(
	{
		headline: "Browser requests go to the gateway. The gateway reads the cache.",
		columnWidth: 220,
		columnGap: 44,
		zones: [
			{ id: "client", title: "Client", column: 0, nodes: [{ id: "browser", title: "Browser", kind: "process" }] },
			{
				id: "service",
				title: "Service",
				column: 1,
				nodes: [
					{ id: "gateway", title: "Gateway", kind: "endpoint" },
					{ id: "cache", title: "Cache", kind: "store" },
				],
			},
		],
		edges: [
			{ from: "browser", to: "gateway" },
			{ from: "gateway", to: "cache" },
		],
	},
	{ idPrefix: "sample-topology", theme: "auto" },
);

export default {
	group: "inspect",
	summary: "Trace connections between services. Select a node to see its neighbours or follow a named path.",
	entry: "Web: [`SystemMap`](system-map.tsx). Pure SVG: [`renderSystemMapSvg`](svg.ts). Layout: [`layoutSystemMap`](layout.ts). Schemas: [`schema.ts`](schema.ts).",
	caption: "The shared SVG renderer draws the route from the browser through the gateway to the cache.",
	html: `<div class="map-viewport" tabindex="0" role="region" aria-label="Example map, scroll horizontally on narrow screens">${map}</div>`,
};
