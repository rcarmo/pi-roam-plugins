import { sparklinePath } from "../path.ts";

const cpu = [18, 30, 25, 45, 70, 52, null, 36, 44, 32, 57, 48, 41];
export default {
	group: "inspect",
	summary: "Draw compact histories with gaps and a fixed or dynamic scale.",
	entry: "Pure: [`sparklinePath`](path.ts). Web: [`Sparkline`](sparkline.tsx), [`SparklineInspector`](inspector.tsx).",
	caption: "Inspect one-minute samples. The gap is a missing reading, not zero.",
	html: `
		<div class="demo-row"><b>CPU · 0–100%</b><output>12:12 · 41%</output></div>
		<svg class="history" viewBox="0 0 300 60" role="img" aria-label="CPU rises from 18% to a peak of 70%, with no sample at 12:06, and ends at 41%.">
		<path d="${sparklinePath(cpu, 300, 60, { min: 0, max: 100 })}" fill="none" stroke="currentColor" stroke-width="2"/>
		<line x1="300" x2="300" y1="0" y2="60" stroke="currentColor" stroke-dasharray="3 3"/></svg>
		<input type="range" aria-label="CPU sample time" data-series='${JSON.stringify(cpu)}' min="0" max="12" value="12" aria-valuetext="12:12 · 41%">`,
};
