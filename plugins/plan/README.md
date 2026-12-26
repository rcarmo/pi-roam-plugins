# Plan

Share a checklist with the agent and other people in a session. Open **Plan** from the session’s **+** menu to see what’s finished, what’s in progress and what’s next.

[![Three of six steps complete, one in progress and two pending. The Plan pane shows 50% progress.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/plan-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/plan-pane.png)

## Work through a plan

Anyone with read access can follow progress. You need **Send** access to edit the plan or submit it to the agent.

- Choose **Edit** to replace the five starter items with your own Markdown checklist. The editor highlights headings, links and code, and colours each checklist marker by status as you type. Save with **Done**, `Cmd+S` or `Ctrl+S`. The plan can contain up to 64 KiB of Markdown.
- Click the circle beside a step to cycle through pending (`[ ]`), in progress (`[-]`) and complete (`[x]`). Only one step can be in progress. Starting another returns the previous one to pending.
- Choose **Send** to ask the agent in the pane’s conversation to continue with the next relevant step. In edit mode, **Save and send** publishes your draft and submits the continuation request together. If the agent is busy, the request can steer its current turn at the next step.
- To restore the five starter items for everyone, choose **Reset** and confirm the change. Resetting the conversation leaves the plan intact.

Drafts stay in your pane until you save or send them. A newer shared edit can block saving or sending; your draft stays open. Use **Cancel** to discard it or **Overwrite remote** to review and replace the specific shared revision. If another edit lands before confirmation, the replacement is refused.

Switching tabs keeps your draft. An agent’s close request skips panes with unsaved edits or a draft being saved. Closing the tab yourself discards the draft.

You can also run **Open plan pane** from `Cmd+K` or `Ctrl+K`. To hide the pane from session menus, turn off **Enable plan pane** in **Your preferences → Plan**.

## How the agent follows the checklist

The pane and Code Mode tools share a session document (`rcarmo.plan.session`). The checklist survives restarts and stays available when Pi Roam compacts a long conversation. The worker keeps the system instructions fixed and adds a checklist snapshot to the model’s context only when the plan changes. This lets providers reuse the unchanged prompt prefix.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Tools["`**Code Mode tools**
rcarmo__plan`"]
  Pane["`**Plan pane**
Edit steps · change status`"]
  Doc["`**Session checklist**
64 KiB limit · one active step`"]
  Hook["`**Model context**
Only when changed`"]
  Tools --> Doc
  Pane --> Doc
  Doc --> Pane
  Doc --> Hook
```

### Code Mode and plugin access

Use `rcarmo__plan__read` to inspect the checklist, `rcarmo__plan__patch` to add, change or remove several steps and `rcarmo__plan__edit` for exact text replacements. To replace the whole plan, use `rcarmo__plan__update` for structured items or `rcarmo__plan__write` for Markdown. `rcarmo__plan__reset` restores the starter items.

`rcarmo__plan__plan` accepts the same actions, including `get` for `read` and `set` for `write`. Pass `expectedRevision` from your read to guard a change against concurrent edits. `rcarmo__plan__pane__open` opens the pane (`~side/rcarmo.plan.pane`); `rcarmo__plan__pane__close` requests a close in current viewers’ panes. Its `closed: true` result acknowledges the request, even if a pane keeps an unsaved draft open.

Other plugins can inspect progress through `./contract.server`, which exports `SessionPlan`, `readActiveSessionPlan`, `hasIncompletePlanWork` and `nextActivePlanItem`.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.plan
```
