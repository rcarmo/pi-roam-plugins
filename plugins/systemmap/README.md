# System Map

Choose **+ New → System Map** in a session to trace how services connect. Start with one of five examples or paste a JSON map. Share the map with another person or ask the session’s agent to investigate a path.

## Trace a path

Select a card to see its immediate neighbours. Select a path above the diagram to follow a sequence of connections. For example, **Webhook retry storm** in Billing shows how a database lock can delay payment acknowledgements. All five examples use sample data.

[![Billing example showing the webhook consumer, database and retry queue in Pi Roam](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-billing.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-billing.png)

Drag anywhere on the map to pan, scroll to zoom, and double-click the background or choose **Fit** (`0`) to see the whole map. Use `+` and `-` to zoom, or tab to a card and press Enter or Space to select it. **Export SVG** saves the diagram with the current selection.

## Work with someone else

Use Pi Roam’s **Share** controls to grant access. Remote cursors stream live as people move across the map. Select a viewer’s name to follow their selection and viewport. Pan or zoom to take back control. A viewer can inspect the map and follow others. A participant can also edit it. Creating a map requires Editor access to the place.

Open **Map spec** to edit the JSON and choose **Save** (`Cmd/Ctrl+S`) to publish it. If somebody saves first, the panel keeps your draft. Copy it before choosing **Reload**. Maps accept up to 128 KiB of JSON, 20 zones, 64 cards and 100 connections.

## Work with an agent

Mention a map in a message, or choose **Send to Agent** (`Cmd/Ctrl+Enter` to submit) to send the selection, revision and an optional note. The map must belong to that session and you must have permission to send messages there. For example, select **Resize** in Photo service and ask “Which step is holding up the previews?”

[![An agent points to the resize worker, adds a warning callout and highlights the upload API and object store](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-photos.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-photos.png)

The agent can use `make`, `read` and `view` to create a map, inspect the spec and live views, or render SVG with card positions. With edit access it can `change` cards, connections, paths, headlines and alerts live, or `write` a complete spec. Both require the current revision. While someone has the map open, an **Agent** cursor glides naturally to each card or connection it touches and changes animate in live as it works, and you can select **Agent** in the header to follow its view. `point`, `highlight`, `annotate` and `clear` control the agent’s temporary pointer, highlights and card callouts.

## What the map shares

Pi Roam saves the map and its revision. People and agents viewing it in the same workspace can see live cursors, selections, callouts and viewports. Agent guidance expires after 5 minutes. Drafts stay on the device. Only an explicit send or mention puts map context in the conversation.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Person[Map pane] -->|Save| Map[Saved map and revision]
  Agent[Agent tools] -->|Edit| Map
  Person -->|Cursor and selection| Views[Live views]
  Agent -->|Point and highlight| Views
  Map --> Readers[People with access]
  Views --> Readers
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.systemmap
```
