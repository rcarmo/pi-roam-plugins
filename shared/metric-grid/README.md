# Metric grid

Portainer and Proxmox use `MetricGrid` and `MetricCell` for short, read-only dashboard measurements. A definition list keeps each label with its reading and optional detail. The grid wraps to fit the pane and breaks long text without truncating it.

Import both components from `../../shared/metric-grid/metric-grid.tsx` in a catalog plugin's web facet. Put `MetricCell` children directly inside `MetricGrid`. Pass rendered `label`, `value` and optional `detail` content, and use the grid's optional `data` prop for `data-*` hooks.

Translate labels and format values in the caller. Keep loading, missing readings, zeroes, units, timeframes, permissions and refresh actions in the plugin. If a reading includes a state dot, hide the dot from assistive technology and show the state as text.

When staging a plugin in isolation, retain the catalog's `plugins/` and `shared/` layout so Pi Roam can bundle the shared component and its CSS module.

For a compact presentation, set `--metric-grid-label-font-size` and `--metric-grid-value-font-size` on the containing pane. If omitted, the grid uses the host’s secondary and primary sizes.
