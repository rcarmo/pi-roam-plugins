# Transfer picker

Use [TransferPicker](transfer-picker.tsx) to move items between two searchable lists in preferences. It uses Elanor’s inline, multiple-selection `SearchableDropdown` and two `IconButton` controls. The lists stack when their container is narrow.

## Add a picker

1. Import `TransferPicker` from `../../shared/transfer-picker/transfer-picker.tsx` in the web facet. Pass disjoint `available` and `allowed` lists. Each side needs `groups` of `{ key, label, items }`, a `title`, a `search` prompt and an `empty` message. The count defaults to the number of items. Set `badge` to explain a special case, such as an empty list that allows everything.
2. Provide `itemKey` for stable identity and `itemLabel` for display and case-insensitive search. Supply translated `labels` for the actions, no matches and capacity warning. See [GitHub Tracker](../../plugins/github/web.tsx) for string items grouped by owner.
3. Set `remaining` to the number of items that can still be added. Set `pending` while saving. The plugin handles permissions, errors and persistence. Return `true` from `onAdd` and `onRemove` after saving and update the lists. Return `false` on failure to keep the selection for retry.
4. For ranked search, supply a side’s `rank(query)` function. Return `undefined` to show groups or a flat array of matches. For custom rows, `renderOption(item, move)` must return a keyed `SearchableDropdown.Item` with the item as its value, an indicator and a double-click handler that calls `move(item)`. See [PowerToys](../../plugins/powertoys/model-picker.tsx).

Searches are independent. Changing a filter keeps prior selections. **Select visible** adds the matches to the selection. The arrows move the entire selection, including hidden items. Double-click moves only that item.

Test both directions through the consuming plugin, including keyboard use, refused saves, limits and empty lists. Stage `shared/` alongside `plugins/` when testing a single plugin.
