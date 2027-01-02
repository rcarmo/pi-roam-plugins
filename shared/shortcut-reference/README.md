# Keyboard shortcut reference

Show a pane-local table of active command bindings, built-in fallback defaults and local gestures inside an editor pane without changing the document or stealing Escape from other panes.

Render [`ShortcutReference`](shortcut-reference.tsx) inside a `Popover.Root` with `modal="trap-focus"` and `draftPopup(popup)`. Pass the owning pane element so the dialog centres inside that split and scrolls within its bounds on narrow screens. The consuming plugin registers its own `Command` constants, gates write groups when the view is read-only, and restores focus to the invoking control or a surviving fallback item on close.

Use `useCommandBinding` to bind a command in the editor's scope and read its active formatted shortcut. Use `commandDefaultLabels` and `commandShortcutRow` to list built-in alternative defaults and show `Unassigned` when all bindings for a command have been removed.

```tsx
<Popover.Root modal="trap-focus" popup={draftPopup(shortcutPopup)}>
  <Popover.Trigger render={<IconButton aria-label={t("shortcuts")} title={t("shortcuts")} />}>
    <KeyboardIcon />
  </Popover.Trigger>
  <ShortcutReference
    pane={paneRef}
    labels={{
      title: t("shortcuts"),
      close: t("shortcutClose"),
      action: t("shortcutAction"),
      shortcut: t("shortcutKey"),
      unassigned: t("shortcutUnassigned"),
      defaults: t("shortcutDefaults"),
    }}
    groups={groups}
    notes={[t("shortcutSettings")]}
  />
</Popover.Root>
```

Link `Preferences → Keyboard shortcuts` in `footerAction` when the host registers the `keys` preference section. Hold a dismissed Escape with `holdDismissedEscape` from [`../canvas-gestures/gestures.ts`](../canvas-gestures/gestures.ts) so key repeats do not cancel a draft in another pane.

Run `bun run test:shared` to verify narrow-pane geometry, remapped bindings, unassigned commands and focus placement.
