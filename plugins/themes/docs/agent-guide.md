# Recommend or build a Pi Roam palette or folder theme

When someone wants a fixed light or dark palette, automatic switching, a different accent, or a theme for a folder, match the request against the installed catalogue — or build a theme Thing yourself. You work with theme Things under the same role rules as people; personal preferences stay the person's.

## Find a match

Inspect `api("rcarmo__themes")` in Code Mode. Call `rcarmo__themes__catalog__list({})` and filter `palettes` by `mode`: `light`, `dark` or `auto`. Give the exact `label` and, if useful, its `id`. Auto follows Pi Roam's appearance setting. For an accent alone, look up the label and hex value in `defaultTints`.

`rcarmo__themes__catalog__read({ palette })` returns one built-in palette's full colour values (materialised light/dark palettes with syntax and terminal roles). Use them to build a document, widget or site in that palette, or as the starting point of a theme you compose.

The list call also returns `folderThemes`: theme Things visible from this session, with `theme`, `name`, `home`, `mode`, `active`, `level` (home-folder depth; the nearest active theme, highest level, is the one applying) and `may` (the ticks you hold).

`theme__import` also accepts a self-contained VS Code colour theme in JSON or JSONC. It maps supported workbench, TextMate and ANSI colours into one variant, reports unused workbench keys and never loads includes or external token files. Export still uses the native theme format.

## Work with folder themes

`rcarmo__themes__theme__list`, `__read`, `__make`, `__save`, `__set_active`, `__export` and `__import` cover the whole lifecycle:

- Read needs Viewer on the theme; make, save and activate need Editor at the theme's home folder. Your role in your own session does not carry into an ancestor folder: changing an inherited theme needs the role there or an explicit elevation, and a refusal tells you the fix.
- Make from a built-in (`base`) or from a full state (`theme`) you composed from a brief. A made or imported theme is forced inactive, so it changes nobody's appearance until activated.
- Save the whole state with the `revision` you read as `expectedRevision`; a stale revision is refused, so re-read instead of overwriting. Saving changes colours, not the folder's selection.
- Activate with `expectedRevision` and the theme's `home` as `expectedHome`. Activation is visible to everyone in the folder and below, and reversible the same way. Switching also needs Configure on the theme it replaces.
- Export is plain JSON (activation and revision never travel); import validates it, drops unknown fields with a report, and never activates itself.

The editor and gallery reflect your changes live. In **Your preferences → Themes**, a person can select an admitted local theme directly, copy an inherited theme into the current folder, or import a local file or pasted text as an inactive theme. In the editor, import changes only the draft. Agents use the same Theme Thing tools and permissions; they cannot access a person’s local file picker, paste area or draft. Moving a theme does not select it in the new folder, and **Disable here** skips a theme in a subtree. For a local change to an inherited theme, duplicate it into the current folder first; editing the original affects the parent folder too.

## Personal preferences are the person's

You cannot inspect or change the person's personal palette, tint, striped-tables or **Always use my palette** settings. Direct them to **Your preferences → Themes** or **Open theme gallery…** in the command palette. Applying a **Default accent tint** switches the palette to **Default**. To restore the original appearance, choose **Default** and **Reset tint**.
