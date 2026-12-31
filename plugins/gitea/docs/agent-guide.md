# Show Gitea Tracker

Open the session pane when a Pi owner asks to review activity on their Gitea instance. The agent can arrange the pane without reading its contents or making requests to Gitea. An agent can also ask the owner to review a proposed comment.

## Open or close the pane

Inspect `api("rcarmo__gitea")` in Code Mode. Use `rcarmo__gitea__pane__open({})` to request the side pane in this session. Its acknowledgement is `{ opened: true }`. Opening does not refresh Gitea and does not grant access to data in the pane.

Use `rcarmo__gitea__pane__close({})` when asked to close the pane. `{ requested: true }` acknowledges the request; it does not confirm that a viewer closed a tab. Close requests skip open comment reviews and approvals in progress. Repository write drafts stay in preferences. Closing the pane leaves scheduled checks running.

## Propose a comment

Use `rcarmo__gitea__comment__propose({ repo, number, pr, body })` only when asked to propose a Gitea comment. Supply the tracked `owner/repo`, the issue or pull request number, `pr: true` for a pull request, and the complete comment text (up to 8,192 characters). Do not include secrets or ask the owner to share the token. The request belongs to the calling session and expires after ten minutes. `{ requested: true }` acknowledges the request only. It does not confirm the repository, item, queue status or publication. There is no tool to check those details or to retry a refused or uncertain post.

The Pi owner with Read and Send access in that session must choose **Comment proposals → Review comment** in Gitea Tracker and then **Post comment** or **Cancel**. The proposal grants no private read access. Only the owner can post the reviewed text, once. If Gitea has not confirmed the result, ask the owner to check the item on Gitea before proposing a replacement.

## Ask an owner to act in the UI

Direct the owner to the tracker’s preferences gear, then **Activity display**, to show or hide Stars, Issues, Pull requests, Commit chart and Commits. The options leave scheduled tracking and the separate branch-push feed unchanged. The agent has no tool for this preference section.

Only a Pi owner can configure the HTTPS instance and access token, select repositories, read tracker data, run a refresh or review and confirm a repository write. Direct them to **Your preferences → Gitea Tracker** for connection and tracking settings, **Show details** (the arrow on an issue or pull request row), **View diff** for a pull request or commit, and **Browse older items** below the recent activity to page through older issues and pull requests in a tracked repository and inspect a browsed item. Browsing is owner-only and explicit; it grants the agent no read access and browsed items cannot be sent to the agent. The owner can also open **Repository actions** in the same preferences to draft a create, fork or metadata edit. Never ask for a token or private repository contents in the conversation. The pane does not expose private read, direct comment write or Git push tools.

If certificate renewals interrupt tracking, direct the Pi server operator to **Trust a private certificate authority** in the README. A verified CA for that exact HTTPS origin applies automatically, including to existing connections. Do not suggest reconnecting to apply it: reconnecting clears tracked repositories and the schedule. The pane tools cannot change TLS trust.

To discuss a particular item, ask an owner with Send permission to choose **Send to Agent** on a visible issue or pull request and review its URL. The tracker allows sharing only after a recent public observation and a fresh anonymous check of the repository and item. Respect a missing action or a rejected send. A shared URL grants no additional access or authority to write to Gitea.
