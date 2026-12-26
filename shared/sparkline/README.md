# Sparkline

PowerToys uses the chart for system meters, Proxmox for node history and GitHub Tracker for daily repository activity. The caller owns access checks, sampling, retention and labels. The chart makes no requests.

1. Import `sparklinePath` from `shared/sparkline/path.ts`. Pass an array of numbers or `null` for gaps, width, height and optional bounds. Use the same `min` and `max` for comparable panels. For irregular samples, supply matching ascending `times` and the expected `step` in the same units. Intervals above 1.5 steps break the line.
2. In the web facet, import `Sparkline` from `shared/sparkline/sparkline.tsx`. Pass the same `width` and `height` and the returned `strokePath`. PowerToys also supplies an optional `areaPath` and `secondaryDashedPath`.
3. Pass `tone` to use the System meters palette (`cpu`, `ram`, `storage`, `io`, `gpu`, `neutral`). The chart sets its own stroke and fill from the active theme. For a custom palette, omit `tone` and set `--meter-stroke` and, for areas, `--meter-fill` on the parent. Use `severity` only for metrics with warning or critical thresholds.
4. Set `--sparkline-height` on the parent to change the default height of 14 px. Give the graph a text equivalent beside it. The SVG is decorative.

## Inspect individual samples

Proxmox and GitHub Tracker wrap the chart in `SparklineInspector` from `shared/sparkline/inspector.tsx`. Pass matching `times`, `values`, `min`, `max` and `height` for the plotted series. Give it a translated `label` and `summary`. The `describe(index)` callback supplies `valueText` for screen readers and `tooltip` for the Elanor popup, including units and an explicit missing value where needed.

Hover or tap to inspect the nearest sample, or focus the chart and use the arrow keys, Home and End. Escape dismisses the tooltip. The inspector handles the crosshair and focus ring. The caller owns formatting and data access.
