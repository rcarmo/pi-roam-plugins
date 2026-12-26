# Changelog

## [0.1.6] - 2026-12-26

- **Send to Agent** checks the session’s Send permission and previews a fixed selection and revision. Reopen the preview after a revision change.
- Agents can request closing a specific local map tab without deleting the map, losing a draft or stopping its chart scripts.

## [0.1.5]

- Scheduled scripts can update a card’s caption and status, with or without a chart reading. **Test** previews all changes without saving them.

## [0.1.4]

- Schedule JavaScript chart updates on a session map. Agents can configure an HTTPS source, reference a saved token and choose a read-only workspace file. Pi owners review, test and enable each script.
- Keep the Agent arrow visible between successive edits. Move the pointer and badge together and remove the SVG shadow filter to reduce trails.
- Append or replace live chart readings with `sample` without moving the cursor. Show the first sparkline reading as a single point on the map and in SVG exports.
- Point at the affected card when a full map edit changes only chart data.

## [0.1.3]

- The Agent cursor is now an arrow. It moves more slowly and pauses on each edit or annotation. Other viewers still appear as dots.
- Callouts name their card and connect to it with a solid line and pin. The map measures wrapped notes and uses the margins when space is tight.

## [0.1.2]

- Walk an `Agent`-labelled cursor along curved minimum-jerk trajectories to each card or connection being edited or annotated, using shared `presence-cursor` motion helpers.
- Stream live staged edit previews as the agent cursor lands on each target so multi-part `change` and `write` updates unfold in real time and viewers can follow `Agent` while it works.
- Animate added cards, updated cards, shifted card/zone positions, drawn connections, callouts and removed items quickly in `SystemMap`, respecting `prefers-reduced-motion: reduce`.
- Keep remote human viewer chips and cursors steady across map revision saves instead of blinking between heartbeats.

## [0.1.1]

- Fill the full session split pane height and automatically re-fit the map when resizing panes or toggling the JSON editor, while preserving manual zoom and pan.
- Stream remote viewer cursors live over an ephemeral motion channel matching Pi Roam Canvas, and remove stale self-tab presence chips on navigation.
- Add live agent callout annotations (`annotate`) anchored to cards and expand `change` so agents can add or remove cards, connections, loops, headlines and alerts live.
- Allow dragging to pan starting anywhere on the map, double-clicking empty canvas to fit, keyboard zoom/fit (`+`, `-`, `0`, `Escape`), `Cmd/Ctrl+S` in Map JSON, and `Cmd/Ctrl+Enter` in Send to Agent.

## [0.1.0]

- Create a shared system map from JSON or one of five examples. Trace paths, inspect charts and export the selected view as SVG.
- Follow another viewer or ask an agent to point out a card and highlight a path. Use **Send to Agent** to discuss a selection in the session.
- Keep an unsaved draft when another editor changes the map. Agent edits also check the revision before saving.
