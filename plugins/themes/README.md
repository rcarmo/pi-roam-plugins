# Themes

Choose a colour palette for Pi Roam’s interface, code highlighting and terminals. To change only the accent colour, apply a tint to the default appearance. Or make an editable theme Thing in a folder: it themes that folder and everything below it, for everyone there.

[![Themes preferences with the Default palette selected, accent swatches and filters for dark, light and automatic palettes.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/themes-dialog.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/themes-dialog.png)

## Choose a palette

Open **Your preferences → Themes** or run **Open theme gallery…** from `Cmd+K` or `Ctrl+K`. Search the 56 palettes by name or ID, then select a swatch. If you know the name, run **Choose colour palette…** to switch directly.

**Light** and **Dark** filter the gallery to palettes with a fixed appearance. **Auto** lists palettes such as Default, GitHub and Solarized that follow Pi Roam’s appearance setting. If Pi Roam follows the system, those palettes switch when the system changes.

Agents can list palettes, accent swatches and visible folder themes with `rcarmo__themes__catalog__list` in Code Mode. For each folder theme, the tool returns its name, mode, active status and home folder depth.

## Folder themes

Open a theme and choose **Use in this folder**. Each folder selects one theme at a time. Switching requires **Edit theme** on both the new theme and the current one. You do not need to turn off the previous theme first. **Save** changes colours, not the selection.

The nearest available selection applies to the folder and its descendants. **Disable here** skips that theme in a subtree. If no ancestor theme applies, Pi uses your personal palette.

Moving a theme does not replace the destination folder’s choice. Select it there to use it. The original folder ignores the theme while it is away. Moving it back restores that choice unless someone selected another theme in the meantime. Moving a whole folder keeps its choice.

The gallery marks themes from above as **Inherited**. Use **Use in this folder** or **Stop using in this folder** at the top of the theme Thing. The editor confirms the home folder before enabling **Save** or activation. Editing or activating an inherited theme affects its home folder. If the theme moves before a switch, check the new location and try again. Choose **Duplicate** in the editor to make an inactive copy in the current folder.

To make one, open the gallery in the folder and choose **Duplicate as theme Thing** on any palette, or make a Theme from the folder’s New sheet (it starts as Default, auto). Duplicates are copies: editing a built-in in a later plugin version never changes your theme, and the editor shows how your copy differs from its base.

Precedence is folder theme, then your personal palette/tint, then Default. If you would rather always see your own palette, turn on **Always use my palette** in **Your preferences → Themes** (off by default). A theme’s striped-tables setting can follow your preference, or force stripes on or off in its folder; glow is a theme property too.

Only people can create, edit or activate themes. The catalogue tool never exposes folder theme colour values. Deleting the selected theme restores the nearest ancestor theme or your palette.

## Edit a theme

Open the theme Thing for its editor: token groups (surfaces, text, accent, status, code, syntax, terminal) with a colour picker and hex field per token, light/dark/auto modes with variant tabs, and an explicit **Derive dark from light** (or the reverse) when you want the other variant. The scoped preview and **Preview in this folder** show the draft live; preview never persists and reverts when you turn it off or close the editor. Save is revision-fenced, so a second editor’s save prompts a reload instead of overwriting.

Choose a **Starting template** by name or mode, then select **Apply to draft**. Confirm if you have unsaved edits. This replaces the draft’s base, mode, palettes and glow, but keeps its striped-tables setting and activation. A fixed light or dark template clears the other variant; you can still derive it. Select **Save** to keep the change, or **Reload saved theme** to discard unsaved edits.

Contrast readouts show WCAG ratios and APCA Lc per pair (targets Lc 75 for body text, 60 for labels, 24 for non-text), authored versus derived where derivation lifts a colour. They warn, never block. Reset a token, a group, or everything back to the base palette; duplicate the theme; or export/import plain JSON. Import is validated and size-capped, unknown fields are dropped with a report, and an imported theme never activates itself. VS Code theme JSON is not accepted yet.

## Adjust the default colours

Under **Default accent tint**, choose a preset or enter a colour such as `#1D9BF0` and select **Apply**. This switches the palette to **Default** and keeps Pi Roam’s light and dark backgrounds. Choose **Reset tint** to clear the accent override.

**Striped tables** shades alternate rows, including in Markdown tables. It works with any palette and is off by default.

## How colours apply

When a palette or folder theme applies, the plugin updates open Ghostty terminals and Pi Roam’s `--semantic-color-*` properties. It adjusts interface text to target a contrast ratio of at least 4.5:1 against its background. Shiki keeps the palette’s original syntax colours. Terminal (ANSI) tokens are stored, edited, previewed and exported with the theme; the host has no custom-ANSI surface yet, so terminals repaint from the semantic colours and light/dark scheme.

On reload, the page can restore your personal colours before it knows which folder you are opening. You may briefly see those colours before the folder theme loads. Once the page identifies the folder, it can show that folder’s last saved colours while it checks for updates. It skips cached Auto colours from the other scheme. Draft previews are never cached. To restore Pi Roam’s original colours, choose **Default**, clear any tint, and deactivate or move away any folder theme.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  subgraph Input["Settings"]
    Prefs["`**Preferences**
Palette or tint`"]
    Folder["`**Folder theme Thing**
Nearest active ancestor`"]
    Scheme["`**Pi Roam appearance**
Light or dark`"]
  end
  Derive["`**Resolve theme**
Folder, then personal, then Default`"]
  subgraph Targets["Browser"]
    UI["`**Pi Roam UI**
CSS variables`"]
    Code["`**Code and terminals**
Shiki and Ghostty`"]
    Head["`**Next page load**
Saved theme`"]
  end
  Folder --> Derive
  Prefs --> Derive
  Scheme --> Derive
  Derive --> UI
  Derive --> Code
  Derive --> Head
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.themes
```
