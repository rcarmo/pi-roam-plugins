export default {
	group: "inspect",
	summary: "Present labelled dashboard readings and optional detail in a responsive definition list.",
	entry: "Web: [`MetricGrid` and `MetricCell`](metric-grid.tsx).",
	caption: "Each reading keeps its label and unit as the pane narrows.",
	html: `
		<dl class="demo-metrics"><div><dt>Nodes online</dt><dd>2 / 3</dd></div><div><dt>Memory</dt><dd>18 GiB<small>of 32 GiB</small></dd></div><div><dt>CPU</dt><dd>41%</dd></div></dl>`,
};
