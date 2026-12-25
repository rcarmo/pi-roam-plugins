# Sparkline

PowerToys uses the chart for system meters and Proxmox for node history. The caller owns access checks, sampling, retention and labels. The chart makes no requests.

1. Import `sparklinePath` from `shared/sparkline/path.ts`. Pass an array of numbers or `null` for gaps, width, height and optional bounds. Use the same `min` and `max` for comparable panels. For irregular samples, supply matching ascending `times` and the expected `step` in the same units. Intervals above 1.5 steps break the line.
2. In the web facet, import `Sparkline` from `shared/sparkline/sparkline.tsx`. Pass the same `width` and `height` and the returned `strokePath`. PowerToys also supplies an optional `areaPath` and `secondaryDashedPath`.
3. Set `--meter-stroke`, `--meter-fill` (for areas) and `--sparkline-height` on the parent. Use `--sparkline-stroke-width` to increase the trace weight on a larger card. Give the graph a text equivalent beside it. The SVG is decorative.

Use the `tone` prop to apply the System meters palette (`cpu`, `ram`, `storage`, `io`, `gpu`, `neutral`). Theme tokens resolve in the active theme. Use `MeterSwatch` beside the text label to show the same colour without relying on the thin trace alone. Only use `severity` when a metric defines warning or critical thresholds.
