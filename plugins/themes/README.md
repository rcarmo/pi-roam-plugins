# Themes

Choose a colour palette for Pi Roam’s interface, code highlighting and terminals. To change only the accent colour, apply a tint to the default appearance.

[![Themes preferences with the Default palette selected, accent swatches and filters for dark, light and automatic palettes.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/themes-dialog.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/themes-dialog.png)

## Choose a palette

Open **Your preferences → Themes** or run **Open theme gallery…** from `Cmd+K` or `Ctrl+K`. Search the 56 palettes by name or ID, then select a swatch. If you know the name, run **Choose colour palette…** to switch directly. Agents can list palettes and accent swatches with `rcarmo__themes__catalog__list` in Code Mode.

**Light** and **Dark** filter the gallery to palettes with a fixed appearance. **Auto** lists palettes such as Default, GitHub and Solarized that follow Pi Roam’s appearance setting. If Pi Roam follows the system, those palettes switch when the system changes.

## Adjust the default colours

Under **Default accent tint**, choose a preset or enter a colour such as `#1D9BF0` and select **Apply**. This switches the palette to **Default** and keeps Pi Roam’s light and dark backgrounds. Choose **Reset tint** to clear the accent override.

**Striped tables** shades alternate rows, including in Markdown tables. It works with any palette and is off by default.

## How colours apply

When you select a palette, the plugin updates open Ghostty terminals and Pi Roam’s `--semantic-color-*` properties. It adjusts interface text to target a contrast ratio of at least 4.5:1 against its background. Shiki keeps the palette’s original syntax colours.

The browser saves the active colours so it can apply them before the next page paints. To restore Pi Roam’s original colours, choose **Default** and clear any tint.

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
    Scheme["`**Pi Roam appearance**
Light or dark`"]
  end
  Derive["`**Resolve theme**
4.5:1 UI text contrast`"]
  subgraph Targets["Browser"]
    UI["`**Pi Roam UI**
CSS variables`"]
    Code["`**Code and terminals**
Shiki and Ghostty`"]
    Head["`**Next page load**
Saved theme`"]
  end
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
