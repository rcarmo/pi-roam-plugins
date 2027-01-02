# Changelog

## [0.3.1] - 2027-01-02

- Select a saved folder theme directly from the gallery. See what is inherited and copy a built-in or ancestor palette without changing the current selection.
- Preview JSON or VS Code theme imports from a local file or paste. Create an inactive theme from the gallery, or replace the editor draft after confirmation.
- Keep Save beside activation and open export JSON and contrast pairs only when needed.

## [0.3.0] - 2027-01-01

- Session agents get full access to theme Things under the same role rules as people: `rcarmo__themes__theme__list`, `__read`, `__make` (from a built-in or a full state, forced inactive), `__save` (revision-fenced), `__set_active` (home-checked), `__export` and `__import`, plus `rcarmo__themes__catalog__read` for one built-in palette's full colour values. Personal preferences stay the person's.
- Import self-contained VS Code colour themes as a draft in the editor or an inactive Thing in Code Mode.

## [0.2.1] - 2026-12-30

- Apply any of the 56 starting templates to an existing theme draft. Applying a template leaves activation unchanged and requires confirmation if the draft has unsaved edits.
- Choose **Reload saved theme** to discard unsaved edits after confirmation. Applying a matching template reports that there is nothing to save.
- Move the folder activation controls to the top of the theme editor.
- Keep settled folder colours while checking for updates, and refresh the cache from live saved colours during a draft preview. Save a tint before switching to Default so an untinted Default does not appear between palettes.

## [0.2.0] - 2026-12-30

- Add editable theme Things (`rcarmo.themes.theme`): duplicate any built-in palette into a folder, edit its tokens (surfaces, text, accent, status, code, syntax, terminal) in a pane with colour pickers, light/dark/auto variants, live and in-folder preview, WCAG/APCA contrast readouts, reset/diff against the base, and plain-JSON export/import. The nearest active theme applies to its folder and below. Switch themes in one step with **Use in this folder**. The choice stays with the folder when a theme moves. Choose **Disable here** to skip an inherited theme in a subtree.
- Add the **Always use my palette** preference (off by default) to ignore folder themes personally, an **Open folder theme…** command, and folder themes in the gallery.
- Extend `rcarmo__themes__catalog__list` with folder themes visible from the session (name, mode and active only). Agents still cannot make, edit or activate themes.
- Remembered colours gain a versioned per-folder cache; existing personal palettes are unchanged until a folder theme is placed.

## [0.1.8] - 2026-12-26

- Add an agent guide for `rcarmo.themes:agent-guide` in Pi Roam’s built-in Docs.

## [0.1.7] - 2026-12-25

- Restore only recognised palette properties and colour or shadow values from the local cache. Ignore oversized cache entries.

## [0.1.6] - 2026-12-25

- Filter the palette gallery with Pi Roam search and keyboard-operable mode choices. Clearing search keeps the current mode.

## [0.1.5] - 2026-12-24

- Add an optional **Striped tables** checkbox under **Your preferences → Themes**.

## [0.1.4] - 2026-12-24

- Added `rcarmo__themes__catalog__list` in Code Mode so session agents can introspect all 56 UI/syntax/terminal palettes and Default accent tint options.

## [0.1.3] - 2026-12-23

- Cleaned user-facing descriptions, gallery lead text, and preset labels to remove internal project references.

## [0.1.2] - 2026-12-23

- Aligned `.section` inline and top padding with `MeModalRoute`'s `--me-pane-inset` keyline so the `Themes` heading and gallery body share one flush left margin.
- Read live host `--semantic-color-background-canvas` and `--semantic-color-text-primary` tokens when computing Default accent tint variables, and scoped the plugin's `theme-color` meta tag (`data-rcarmo-themes-color`).

## [0.1.1] - 2026-12-23

- Consolidated all theme controls into **Your preferences -> Themes**, updated the small sidebar icon to render frameless, and added a screenshot of the Themes dialog.

## [0.1.0] - 2026-12-23

- Initial release with 56 colour palettes (3 automatic light/dark pairs, 14 light palettes, and 39 dark palettes), Default accent tinting, zero-flash `<head>` hydration, and `Cmd+K` / `Ctrl+K` palette switching.
