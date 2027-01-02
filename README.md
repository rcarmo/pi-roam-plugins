# <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/brand.svg" /><img src="assets/icons/light/brand.svg" width="36" height="36" align="top" alt="" /></picture> pi-roam-plugins

Community and operator plugins for **Pi Roam** (`@earendil-works/pi-roam`). Every plugin ships with `"default": "off"`.

They appear under **Settings → This Pi → Plugins → Yours**. Switch on the ones you want; the change applies live, without restarting the server.

Browse the catalogue and roadmap at **[rcarmo.github.io/pi-roam-plugins](https://rcarmo.github.io/pi-roam-plugins/)**.

## Choose a plugin by task

- To organise work, use [Plan](plugins/plan/) for a shared session checklist, [Kanban](plugins/kanban/) to move cards across a Markdown board, or [Goals](plugins/goals/) to let an agent work towards an objective within limits you set.
- To open a file, use [Editor](plugins/editor/) for code and Markdown, [Viewer](plugins/viewer/) for 3D models and SVG previews, [Draw.io](plugins/drawio/) to edit a diagram, or [Office](plugins/office/) to review a document or spreadsheet.
- To design layouts, use [Puck](plugins/puck/) for multiple artboards with native UI components and SVG artwork.
- To check spend, use [Usage](plugins/usage/) for past token use and estimated cost, [Subscriptions](plugins/subscriptions/) for the allowance your provider reports, or [Telemetry](plugins/telemetry/) to compare several Pis through an external metrics service.
- To start or follow up on work, use [Scheduler](plugins/scheduler/) for work at a set time, [Webhooks](plugins/webhooks/) for work started by an incoming request, or [Notify](plugins/notify/) for alerts when a session fails. You can also turn on alerts for completed turns.

## Install

From the **Plugins** view in Pi Roam (**Add plugin**), enter `git:github.com/rcarmo/pi-roam-plugins`, or install from the CLI and enable one plugin to try it:

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.plan
```

Replace `rcarmo.plan` with the ID of any plugin in the table below.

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

The [catalogue](https://rcarmo.github.io/pi-roam-plugins/) lists current versions. It orders plugins by the latest commit to each plugin’s directory (code, tests or documentation). Ties go to the plugin whose manifest `version` line changed most recently. Without Git history, it uses the catalogue dates.

| Icon | Plugin | ID | What you can do |
|---|---|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/puck.svg" /><img src="assets/icons/light/puck.svg" width="32" height="32" alt="" /></picture> | [Puck](plugins/puck/) | `rcarmo.puck` | Build and edit local design artboards with native components and SVG artwork. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/daisy.svg" /><img src="assets/icons/light/daisy.svg" width="32" height="32" alt="" /></picture> | [Daisy](plugins/daisy/) | `rcarmo.daisy` | Scan storage use on every connected machine, drawn as a sunburst. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/drawio.svg" /><img src="assets/icons/light/drawio.svg" width="32" height="32" alt="" /></picture> | [Draw.io](plugins/drawio/) | `rcarmo.drawio` | Edit Draw.io diagrams in Files and inspect their structure from Code Mode so that agents can modify them. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/astgrep.svg" /><img src="assets/icons/light/astgrep.svg" width="32" height="32" alt="" /></picture> | [ast-grep code search](plugins/astgrep/) | `rcarmo.astgrep` | Search, scan and rewrite code by syntax tree with ast-grep on the session machine. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/crm.svg" /><img src="assets/icons/light/crm.svg" width="32" height="32" alt="" /></picture> | [CRM](plugins/crm/) | `rcarmo.crm` | Track contacts, organisations and pipelines in a workspace-scoped archive of original email. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/dream.svg" /><img src="assets/icons/light/dream.svg" width="32" height="32" alt="" /></picture> | [Dream](plugins/dream/) | `rcarmo.dream` | Search indexed notes and review passages with revision citations. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/editor.svg" /><img src="assets/icons/light/editor.svg" width="32" height="32" alt="" /></picture> | [Editor](plugins/editor/) | `rcarmo.editor` | Edit local and remote files with syntax highlighting, Markdown preview and optional Vim bindings, as it should be. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/flint.svg" /><img src="assets/icons/light/flint.svg" width="32" height="32" alt="" /></picture> | [Flint](plugins/flint/) | `rcarmo.flint` | Write Markdown vault notes with Obsidian-style live preview, properties, wikilinks, tables, image editing, backlinks and autosave. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/gitea.svg" /><img src="assets/icons/light/gitea.svg" width="32" height="32" alt="" /></picture> | [Gitea Tracker](plugins/gitea/) | `rcarmo.gitea` | Track recent issues, pull requests and daily activity on a self-hosted Gitea instance. Create, fork or edit repositories with confirmation. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/github.svg" /><img src="assets/icons/light/github.svg" width="32" height="32" alt="" /></picture> | [GitHub Tracker](plugins/github/) | `rcarmo.github` | Track recent issues, pull requests and 30 days of repository activity. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/goals.svg" /><img src="assets/icons/light/goals.svg" width="32" height="32" alt="" /></picture> | [Goals](plugins/goals/) | `rcarmo.goals` | Set an objective and limit the time, tokens and turns the agent can spend on it. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/images.svg" /><img src="assets/icons/light/images.svg" width="32" height="32" alt="" /></picture> | [Images](plugins/images/) | `rcarmo.images` | Inspect, edit and convert workspace images offline from Code Mode. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/kanban.svg" /><img src="assets/icons/light/kanban.svg" width="32" height="32" alt="" /></picture> | [Kanban](plugins/kanban/) | `rcarmo.kanban` | Open `.kanban.md` boards, edit cards and move work between lanes while saving directly to Markdown. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/mindmap.svg" /><img src="assets/icons/light/mindmap.svg" width="32" height="32" alt="" /></picture> | [Mindmap](plugins/mindmap/) | `rcarmo.mindmap` | Open `.mindmap.yaml` and `.mindmap.yml` files to edit node trees, cross-references and layouts, and export SVG or PNG. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/steward.svg" /><img src="assets/icons/light/steward.svg" width="32" height="32" alt="" /></picture> | [Steward](plugins/steward/) | `rcarmo.steward` | Restrict subagents from picking specific models by wrapping an upstream provider and exposing only a whitelist of its models, with optional Auto routing. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/notify.svg" /><img src="assets/icons/light/notify.svg" width="32" height="32" alt="" /></picture> | [Notify](plugins/notify/) | `rcarmo.notify` | Send session alerts through Pushover, Web Push or webhooks. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/office.svg" /><img src="assets/icons/light/office.svg" width="32" height="32" alt="" /></picture> | [Office](plugins/office/) | `rcarmo.office` | Read documents, spreadsheets, slides and delimited data, and generate files from Code Mode. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/plan.svg" /><img src="assets/icons/light/plan.svg" width="32" height="32" alt="" /></picture> | [Plan](plugins/plan/) | `rcarmo.plan` | Edit a shared session checklist and send the saved plan to the agent. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/decisions.svg" /><img src="assets/icons/light/decisions.svg" width="32" height="32" alt="" /></picture> | [Decision requests](plugins/decisions/) | `rcarmo.decisions` | Ask a person for a decision in chat and Inbox. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/portainer.svg" /><img src="assets/icons/light/portainer.svg" width="32" height="32" alt="" /></picture> | [Portainer](plugins/portainer/) | `rcarmo.portainer` | Inspect Docker hosts, stacks, containers and disk usage. Share a resource reference or host totals. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/powertoys.svg" /><img src="assets/icons/light/powertoys.svg" width="32" height="32" alt="" /></picture> | [PowerToys](plugins/powertoys/) | `rcarmo.powertoys` | Preview links and images in chat, dictate drafts, check Pi server resources, or find slow steps in a session. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/hydra.svg" /><img src="assets/icons/light/hydra.svg" width="32" height="32" alt="" /></picture> | [Hydra](plugins/hydra/) | `rcarmo.hydra` | Add a trusted Linux host to the machine picker for Files, terminals and agent work. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/proxmox.svg" /><img src="assets/icons/light/proxmox.svg" width="32" height="32" alt="" /></picture> | [Proxmox](plugins/proxmox/) | `rcarmo.proxmox` | Inspect Proxmox VE nodes, guests and storage. Share a resource reference or cluster totals. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/restic.svg" /><img src="assets/icons/light/restic.svg" width="32" height="32" alt="" /></picture> | [Restic](plugins/restic/) | `rcarmo.restic` | Browse and compare Restic snapshots, run manual or scheduled backups, check integrity, and review pruning or selected-path restores. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/scheduler.svg" /><img src="assets/icons/light/scheduler.svg" width="32" height="32" alt="" /></picture> | [Scheduler](plugins/scheduler/) | `rcarmo.scheduler` | Schedule one-off or recurring agent prompts and shell scripts. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/subscriptions.svg" /><img src="assets/icons/light/subscriptions.svg" width="32" height="32" alt="" /></picture> | [Subscriptions](plugins/subscriptions/) | `rcarmo.subscriptions` | Check provider quotas, spending pace and prepaid credit. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/syncthing.svg" /><img src="assets/icons/light/syncthing.svg" width="32" height="32" alt="" /></picture> | [Syncthing](plugins/syncthing/) | `rcarmo.syncthing` | Pair devices, share local folders and keep earlier versions of files. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/systemmap.svg" /><img src="assets/icons/light/systemmap.svg" width="32" height="32" alt="" /></picture> | [System Map](plugins/systemmap/) | `rcarmo.systemmap` | Trace connections on shared maps with live cursors and highlights. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/telemetry.svg" /><img src="assets/icons/light/telemetry.svg" width="32" height="32" alt="" /></picture> | [Telemetry](plugins/telemetry/) | `rcarmo.telemetry` | Export usage metrics to Carbon or VictoriaMetrics and query remote data. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/themes.svg" /><img src="assets/icons/light/themes.svg" width="32" height="32" alt="" /></picture> | [Themes](plugins/themes/) | `rcarmo.themes` | Choose colours for the interface, syntax highlighting and terminal. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/turnstile.svg" /><img src="assets/icons/light/turnstile.svg" width="32" height="32" alt="" /></picture> | [Turnstile](plugins/turnstile/) | `rcarmo.turnstile` | Sign in to existing Pi Roam accounts with passkeys or authenticator codes. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/usage.svg" /><img src="assets/icons/light/usage.svg" width="32" height="32" alt="" /></picture> | [Usage](plugins/usage/) | `rcarmo.usage` | Review 30 days of token use, cost and prompt caching. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/viewer.svg" /><img src="assets/icons/light/viewer.svg" width="32" height="32" alt="" /></picture> | [Viewer](plugins/viewer/) | `rcarmo.viewer` | Preview CAD models, SVG diagrams and HTML scenes in Files. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/webhooks.svg" /><img src="assets/icons/light/webhooks.svg" width="32" height="32" alt="" /></picture> | [Webhooks](plugins/webhooks/) | `rcarmo.webhooks` | Give a session token-protected incoming URLs, with optional sandboxed scripts and bookmarklets. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/webterm.svg" /><img src="assets/icons/light/webterm.svg" width="32" height="32" alt="" /></picture> | [Webterm](plugins/webterm/) | `rcarmo.webterm` | Ghostty-based persistent terminals with scrollback search, inline graphics and prompt navigation. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icons/dark/sample.svg" /><img src="assets/icons/light/sample.svg" width="32" height="32" alt="" /></picture> | [Sample counter](plugins/sample/) | `rcarmo.sample` | Try a shared counter and see how a plugin implements a Thing. |

## Development

The [pane and collaboration matrix](PANE-CAPABILITIES.md) lists agent tools, sharing limits and exceptions. See the [UX design patterns](https://rcarmo.github.io/pi-roam-plugins/design/) and [component previews](https://rcarmo.github.io/pi-roam-plugins/components/). The [component index](shared/README.md) covers host controls and how to publish a shared component. Follow the [development checklist](AGENTS.md#session-panes-and-collaboration) when adding a pane.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check && bun run test
bun run build:site
```

Planned plugins are tracked in [GitHub Issues](https://github.com/rcarmo/pi-roam-plugins/issues). Visual and icon conventions are documented in [`DESIGN.md`](DESIGN.md) and [`AGENTS.md`](AGENTS.md).
