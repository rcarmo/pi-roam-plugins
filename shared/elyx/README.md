# Elyx design blueprints

Use `shared/elyx/` to prototype and review Pi Roam session panes and workspace Thing views with exact Elanor semantic tokens, Pi Roam's `Niphra Sans` UI typography and host control geometry before changing plugin code.

## Structure

- [`elyx.json`](elyx.json): standalone Elyx project root configured with the shared backdrop token.
- [`tokens/colors.elyx`](tokens/colors.elyx) and [`tokens/colors-dark.elyx`](tokens/colors-dark.elyx): light and `@context(appearance=dark)` OKLCH semantic tokens from `@earendil-works/design-tokens` (`dist/pi/tokens.css`).
- [`tokens/typography.elyx`](tokens/typography.elyx): Pi Roam's runtime font tokens — `font-ui` (`"Niphra Sans"`, matching `src/web/page.css`'s `--semantic-font-family-ui` override for all UI controls, buttons, tabs, inputs and app headings), `font-code` (`"Niphra Mono"` for paths, identifiers and tabular readings) and `font-prose` (`"Niphra Serif"`, reserved for prose reading surfaces).
- [`tokens/lengths.elyx`](tokens/lengths.elyx): Elanor border radii (`3px` controls, `6px` cards/popovers, `12px` frames), compact control heights (`26px`), spacing steps and canonical `640px` wide / `390px` narrow pane widths.
- [`components/controls.elyx`](components/controls.elyx): reusable Elanor and Pi Roam building blocks (`hostSideTabStrip`, `sendAction`, `refreshAction`, `refreshBusyAction`, `settingsAction`, `primaryButton`, `secondaryButton`, `tertiaryButton`, `targetPicker`, `segmentedTwo`, `segmentedThree`, `searchField`, `filePickerBar`, `statusBadge`, `errorLine`, `zoomStrip`, `overviewMinimap`, `editorFooter`). `filePickerBar` groups the path typeahead input and `Open` button together as a single unit for file-backed panes only; Thing and session-state editors omit it.
- [`blueprints/pane-ux-overview.elyx`](blueprints/pane-ux-overview.elyx): canonical wide and `390px` narrow blueprints in light and dark appearances across **Dashboard / Tracker / Monitor**, **File-Backed vs Thing/Session Editors**, and **Spatial / Canvas** side panes plus a standalone **Workspace Thing** main view using `TitleRow`.
- `icons/*.svg`: 20×20 vector glyphs repackaged from Google Material Symbols via `@earendil-works/elanor-icons-react` (Apache-2.0).

## Author and validate a blueprint

Import the token and control files from the `shared/elyx/` project root, instantiate the controls you need, and apply `@with-context(appearance=dark)` on top-level dark frames:

```elyx
import "tokens/colors.elyx" as palette
import "tokens/lengths.elyx" as dims
import "components/controls.elyx" as ui

@with-context(appearance=dark)
panePreview = frame {
  left: 80px,
  top: 80px,
  width: dims.lengths.pane-narrow,
  corner-radius: dims.lengths.radius-large,
  overflow: .clip,
  fill: palette.colors.canvas,
  border: {color: palette.colors.border-secondary, width: 1px},
  layout: {stack: {direction: .column}},
  children: [tabBar],

  tabBar = frame : ui.hostSideTabStrip {
    width: 100%
  }
}
```

Validate all `.elyx` files with `@elyx-design/cli`:

```sh
elyx diagnostics shared/elyx
elyx render shared/elyx/blueprints/pane-ux-overview.elyx --scale=2 --max-size=1600 -o /tmp/pane-ux.png
```

In a Pi Roam session with the Elyx plugin enabled (`~/.local/share/pi-plugins/elyx`), open the live board beside the conversation with `elyx__tools__open` and inspect individual artboards with `elyx__tools__render`.

## Limitations

Elyx blueprints validate visual hierarchy, semantic colour contrast, label fit and `390px` narrow wrapping. They do not replace Chromium component tests for keyboard traversal, live focus retention across theme switches, or server/worker permission checks.
