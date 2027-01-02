# Changelog

## [0.2.0] - 2027-01-02

- Insert editable recipes for shared controls and pane blueprints. Each expands into ordinary v1 layers. Agents can discover and expand them without editing a design.
- Select several layers, group or ungroup them, move them in the layer tree, and edit common fields as one undoable change. Drill into a container without changing the design.
- Open a pane-local keyboard reference with `?` or the Keyboard shortcuts button. Use Pi Roam command remaps for editor actions. Return activates the focused layer or control while clearing the temporary tree marker.
- Review and replace paint tokens without rewriting locked layers. Use the same box and layout rules in Puck and the offline HTML export.

## [0.1.0] - 2027-01-02

- Edit multiple artboards in revisioned Design canvas Things and `.puck.json` files.
- Insert Elanor and shared catalogue components, place inert SVG artwork, and export design JSON or offline HTML.
- Inspect saved designs, preview batches and make revision-checked edits from Code Mode.
- File saves use a temporary copy. Other users may be able to read that copy or the replacement: a private `0600` file can become `0644`, and custom access control lists (ACLs) are not preserved.
- Puck can overwrite an edit another app makes after the last revision check. **Save as** can overwrite a destination another app creates after Puck checks the name is free.
