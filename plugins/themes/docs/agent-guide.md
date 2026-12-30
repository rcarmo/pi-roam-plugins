# Recommend a Pi Roam palette or folder theme

When someone wants a fixed light or dark palette, automatic switching, a different accent, or a theme for a folder, match the request against the installed catalogue. The person applies the choice in preferences or in the theme editor; agents cannot change appearance.

## Find a match

Inspect `api("rcarmo__themes")` in Code Mode. Call `rcarmo__themes__catalog__list({})` and filter `palettes` by `mode`: `light`, `dark` or `auto`. Give the exact `label` and, if useful, its `id`. Auto follows Pi Roam’s appearance setting. For an accent alone, look up the label and hex value in `defaultTints`.

The same call returns `folderThemes`: theme Things visible from this session, with `name`, `mode`, `active` and `level` (home-folder depth; the nearest active theme, highest level, is the one applying). Colour values are never exposed to agents.

## Apply the choice

Direct the person to **Your preferences → Themes** or **Open theme gallery…** in the command palette. Applying a **Default accent tint** switches the palette to **Default**. To restore the original appearance, choose **Default** and **Reset tint**.

## Folder themes are people-only

A theme Thing themes its folder and below for everyone there; the nearest active theme wins over personal palettes unless the person turns on **Always use my palette**. You cannot make, edit, activate, move or import a theme, and there is no tool for it: direct the person to **Duplicate as theme Thing** in the gallery (in the target folder), the theme Thing’s editor pane, or **Open folder theme…** in the command palette. Moving a theme does not select it in the new folder. Ask the person to choose **Use in this folder** at the top of the theme Thing’s editor. Switching requires **Edit theme** on the current and new themes. Returning a theme to its original folder restores its selection if that folder has not changed its choice. **Disable here** skips that theme in the subtree. For a local change to an inherited theme, ask the person to duplicate it first. Editing the original affects the parent folder too.

To change an existing theme’s palette, ask the person to choose a **Starting template** and select **Apply to draft**. They confirm before replacing unsaved edits and select **Save** to keep the change. To discard unsaved edits, choose **Reload saved theme** and confirm. This does not activate the theme or change their personal palette.

The catalogue is read-only. You cannot inspect the person’s current personal selection or change it through this plugin.
