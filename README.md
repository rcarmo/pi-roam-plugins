# <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/brand.svg" /><img src="assets/icons/light/brand.svg" width="36" height="36" align="top" alt="" /></picture> pi-roam-plugins

Community and operator plugins for **Pi Roam** (`@earendil-works/pi-roam`). Every plugin ships with `"default": "off"`, so adding this repository once populates **Settings → This Pi → Plugins → Yours** as an opt-in catalogue where individual capabilities can be switched on or off live without restarting the server.

Browse the full catalogue and planned roadmap at **[rcarmo.github.io/pi-roam-plugins](https://rcarmo.github.io/pi-roam-plugins/)**.

## Install

From the **Plugins** view in Pi Roam (**Add plugin**), enter `git:github.com/rcarmo/pi-roam-plugins`, or install from the CLI:

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.themes rcarmo.powertoys rcarmo.subscriptions
```

For declarative configuration in `pi.json`:

```json
{
  "plugins": {
    "sources": ["git:github.com/rcarmo/pi-roam-plugins"],
    "on": ["rcarmo.themes", "rcarmo.powertoys", "rcarmo.subscriptions"]
  }
}
```

## Available Plugins

| Icon | Plugin | ID | Version | Description |
|---|---|---|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/plan.svg" /><img src="assets/icons/light/plan.svg" width="32" height="32" alt="Plan" /></picture> | [`plan`](plugins/plan/) | `rcarmo.plan` | `0.1.1` | Session Plan checklist side-pane, 3-state `read`/`write`/`edit`/`patch`/`update` tools, and prefix-preserving context snapshots. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/usage.svg" /><img src="assets/icons/light/usage.svg" width="32" height="32" alt="Usage" /></picture> | [`usage`](plugins/usage/) | `rcarmo.usage` | `0.1.0` | Local 30-day token and cost ledger, prompt-cache re-bill diagnostics, and Usage charts pane with provider luminance scales. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/github.svg" /><img src="assets/icons/light/github.svg" width="32" height="32" alt="GitHub Tracker" /></picture> | [`github`](plugins/github/) | `rcarmo.github` | `0.1.0` | Open issues and PRs updated in the last 24 hours, with 30 days of repository activity. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/subscriptions.svg" /><img src="assets/icons/light/subscriptions.svg" width="32" height="32" alt="Subscriptions" /></picture> | [`subscriptions`](plugins/subscriptions/) | `rcarmo.subscriptions` | `0.1.2` | Provider subscription window, pacing, and prepaid credit meters with a sidebar dock, footer gauge, and session split pane. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/telemetry.svg" /><img src="assets/icons/light/telemetry.svg" width="32" height="32" alt="Telemetry" /></picture> | [`telemetry`](plugins/telemetry/) | `rcarmo.telemetry` | `0.3.0` | Remote Carbon TCP exporter and multi-instance VictoriaMetrics/Graphite query backend for `rcarmo.usage` (30-day WAL spool). |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/office.svg" /><img src="assets/icons/light/office.svg" width="32" height="32" alt="Office" /></picture> | [`office`](plugins/office/) | `rcarmo.office` | `0.1.2` | Client-side DOCX, XLSX, ODS, PPTX, and sortable CSV/TSV file viewers alongside structured Office read and generation tools. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/themes.svg" /><img src="assets/icons/light/themes.svg" width="32" height="32" alt="Themes" /></picture> | [`themes`](plugins/themes/) | `rcarmo.themes` | `0.1.3` | Fifty-six UI, syntax, and terminal colour palettes with custom Default accent tinting. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/powertoys.svg" /><img src="assets/icons/light/powertoys.svg" width="32" height="32" alt="PowerToys" /></picture> | [`powertoys`](plugins/powertoys/) | `rcarmo.powertoys` | `0.3.0` | Opt-in UX enhancements: session Timing waterfall pane, resizable compose box, solo Invite-chip hiding, and live contextual browser titles. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/viewer.svg" /><img src="assets/icons/light/viewer.svg" width="32" height="32" alt="Viewer" /></picture> | [`viewer`](plugins/viewer/) | `rcarmo.viewer` | `0.1.0` | 3D STEP/IGES/STL and glTF CAD viewport, vector SVG stage, capability-confined Three.js HTML scenes, and live-reloading preview pane. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/webterm.svg" /><img src="assets/icons/light/webterm.svg" width="32" height="32" alt="Webterm" /></picture> | [`webterm`](plugins/webterm/) | `rcarmo.webterm` | `0.1.0` | Persistent Ghostty WASM terminal pane with inline Kitty graphics, regex scrollback search, OSC 133 prompt jumps, and HTML/VT capture export. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/systemmap.svg" /><img src="assets/icons/light/systemmap.svg" width="32" height="32" alt="System Map" /></picture> | [`systemmap`](plugins/systemmap/) | `rcarmo.systemmap` | `0.1.4` | Trace connections on shared system maps with live cursors, highlights and agent tools. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/sample.svg" /><img src="assets/icons/light/sample.svg" width="32" height="32" alt="Sample counter" /></picture> | [`sample`](plugins/sample/) | `rcarmo.sample` | `0.1.5` | Starter reference plugin demonstrating a Pi Roam thing kind, live server state, React view, and automated tests. |

## Development

Check the [pane and collaboration matrix](PANE-CAPABILITIES.md) for agent tools, sharing limits and exceptions. The [component index](shared/README.md) lists host controls, shared source and adoption guides. Follow the [development checklist](AGENTS.md#session-panes-and-collaboration) when adding a pane.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check && bun run test
bun run build:site
```

Planned plugins are tracked in [GitHub Issues](https://github.com/rcarmo/pi-roam-plugins/issues). Visual and icon conventions are documented in [`DESIGN.md`](DESIGN.md) and [`AGENTS.md`](AGENTS.md).
