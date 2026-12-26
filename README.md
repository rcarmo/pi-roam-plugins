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

## Available plugins

The [catalogue](https://rcarmo.github.io/pi-roam-plugins/) lists current versions. It puts the latest change to any file in each plugin’s directory first, including code, tests and documentation. If several plugins change together, the most recent version change breaks the tie.

| Icon | Plugin | ID | What you can do |
|---|---|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/drawio.svg" /><img src="assets/icons/light/drawio.svg" width="32" height="32" alt="" /></picture> | [Draw.io](plugins/drawio/) | `rcarmo.drawio` | Edit Draw.io diagrams in Files and inspect their structure from Code Mode. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/dream.svg" /><img src="assets/icons/light/dream.svg" width="32" height="32" alt="" /></picture> | [Dream](plugins/dream/) | `rcarmo.dream` | Search indexed notes and review passages with revision citations. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/editor.svg" /><img src="assets/icons/light/editor.svg" width="32" height="32" alt="" /></picture> | [Editor](plugins/editor/) | `rcarmo.editor` | Edit local and remote files with syntax highlighting, Markdown preview and optional Vim bindings. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/github.svg" /><img src="assets/icons/light/github.svg" width="32" height="32" alt="" /></picture> | [GitHub Tracker](plugins/github/) | `rcarmo.github` | Track recent issues, pull requests and 30 days of repository activity. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/goals.svg" /><img src="assets/icons/light/goals.svg" width="32" height="32" alt="" /></picture> | [Goals](plugins/goals/) | `rcarmo.goals` | Set an objective and limit the time, tokens and turns the agent can spend on it. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/notify.svg" /><img src="assets/icons/light/notify.svg" width="32" height="32" alt="" /></picture> | [Notify](plugins/notify/) | `rcarmo.notify` | Send session alerts through Pushover, Web Push or webhooks. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/office.svg" /><img src="assets/icons/light/office.svg" width="32" height="32" alt="" /></picture> | [Office](plugins/office/) | `rcarmo.office` | Read documents, spreadsheets, slides and delimited data, and generate files from Code Mode. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/plan.svg" /><img src="assets/icons/light/plan.svg" width="32" height="32" alt="" /></picture> | [Plan](plugins/plan/) | `rcarmo.plan` | Edit a shared session checklist and send the saved plan to the agent. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/portainer.svg" /><img src="assets/icons/light/portainer.svg" width="32" height="32" alt="" /></picture> | [Portainer](plugins/portainer/) | `rcarmo.portainer` | Inspect Docker hosts, stacks, containers and disk usage. Share a resource reference or host totals. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/powertoys.svg" /><img src="assets/icons/light/powertoys.svg" width="32" height="32" alt="" /></picture> | [PowerToys](plugins/powertoys/) | `rcarmo.powertoys` | Preview links and images, monitor system resources and inspect session timing. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/proxmox.svg" /><img src="assets/icons/light/proxmox.svg" width="32" height="32" alt="" /></picture> | [Proxmox](plugins/proxmox/) | `rcarmo.proxmox` | Inspect Proxmox VE nodes, guests and storage. Share a resource reference or cluster totals. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/sample.svg" /><img src="assets/icons/light/sample.svg" width="32" height="32" alt="" /></picture> | [Sample counter](plugins/sample/) | `rcarmo.sample` | Try a shared counter and see how a plugin implements a Thing. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/scheduler.svg" /><img src="assets/icons/light/scheduler.svg" width="32" height="32" alt="" /></picture> | [Scheduler](plugins/scheduler/) | `rcarmo.scheduler` | Schedule one-off or recurring agent prompts and shell scripts. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/subscriptions.svg" /><img src="assets/icons/light/subscriptions.svg" width="32" height="32" alt="" /></picture> | [Subscriptions](plugins/subscriptions/) | `rcarmo.subscriptions` | Check provider quotas, spending pace and prepaid credit. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/systemmap.svg" /><img src="assets/icons/light/systemmap.svg" width="32" height="32" alt="" /></picture> | [System Map](plugins/systemmap/) | `rcarmo.systemmap` | Trace connections on shared maps with live cursors and highlights. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/telemetry.svg" /><img src="assets/icons/light/telemetry.svg" width="32" height="32" alt="" /></picture> | [Telemetry](plugins/telemetry/) | `rcarmo.telemetry` | Export usage metrics to Carbon or VictoriaMetrics and query remote data. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/themes.svg" /><img src="assets/icons/light/themes.svg" width="32" height="32" alt="" /></picture> | [Themes](plugins/themes/) | `rcarmo.themes` | Choose colours for the interface, syntax highlighting and terminal. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/usage.svg" /><img src="assets/icons/light/usage.svg" width="32" height="32" alt="" /></picture> | [Usage](plugins/usage/) | `rcarmo.usage` | Review 30 days of token use, cost and prompt caching. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/viewer.svg" /><img src="assets/icons/light/viewer.svg" width="32" height="32" alt="" /></picture> | [Viewer](plugins/viewer/) | `rcarmo.viewer` | Preview CAD models, SVG diagrams and HTML scenes in Files. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/webterm.svg" /><img src="assets/icons/light/webterm.svg" width="32" height="32" alt="" /></picture> | [Webterm](plugins/webterm/) | `rcarmo.webterm` | Use persistent terminals with scrollback search, inline graphics and prompt navigation. |

## Development

Check the [pane and collaboration matrix](PANE-CAPABILITIES.md) for agent tools, sharing limits and exceptions. See the [UX design patterns](https://rcarmo.github.io/pi-roam-plugins/design/) and [component previews](https://rcarmo.github.io/pi-roam-plugins/components/). The [contributor guide](shared/README.md) covers host controls and how to publish a shared component. Follow the [development checklist](AGENTS.md#session-panes-and-collaboration) when adding a pane.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check && bun run test
bun run build:site
```

Planned plugins are tracked in [GitHub Issues](https://github.com/rcarmo/pi-roam-plugins/issues). Visual and icon conventions are documented in [`DESIGN.md`](DESIGN.md) and [`AGENTS.md`](AGENTS.md).
