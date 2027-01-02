# CRM

Before you write to someone, see what you last discussed and who owes a reply, from your own email instead of memory. An agent answers from the archive, which also tracks contacts, organisations and job, review or consulting pipelines.

**Experimental.** Marked experimental on 2026-12-29. It writes to its own restricted workspace and never to your mailbox. Import a copy of an archive first, and check the Graph sync against a small folder before pointing it at a full mailbox.

## Set up an archive

Enable `rcarmo.crm` in **Settings → This Pi → Plugins**. A workspace editor can add **CRM archive** using **+ New**. Sharing the workspace can give access to its archive, including message bodies and attachments embedded in MIME. Use a private workspace for a private mailbox. People and agents in that workspace can reach the archive. Open the archive’s **Browse** view to search contacts, organisations and pipelines and read a record with its recent mail. Browse is read-only and needs archive Read. You update records by asking such an agent; the archive’s Settings shows its ID and sharing notes.

[![Synthetic CRM archive settings showing native rows and privacy guidance.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/crm-archive-desktop.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/crm-archive-desktop.png)

Attach `.eml`, plain text or other files to a Pi Roam session and ask its agent to import the selected files into a specific archive. The importer accepts files regardless of extension or browser file type. It parses mail headers automatically, indexes plain text and keeps the original bytes. The agent can supply evidence for missing sender, recipient, subject or date fields. The agent needs archive Ingest and Work on the conversation’s machine, including a remote Hydra machine. Each batch accepts up to four files, 16 MiB each and 24 MiB in total. See `rcarmo.crm:agent-guide` in Docs for the selection and retry rules.

A server operator can still stage `.eml` files or mbox exports in the archive’s private **imports** folder. Register the mailbox’s own addresses with the agent before either import. CRM keeps the original bytes, including attachments, and creates unreviewed contacts. Repeat imports deduplicate on Message-ID and on the raw bytes’ SHA-256 digest. The plugin does not expose server paths or direct database access.

An optional Graph sync reads an operator-staged `graph/graph.json` in the archive’s private Graph folder. It previews rule matches before downloading MIME and refuses to apply more than 100 matches, so every selected header can be reviewed. See the [agent guide](docs/agent-guide.md) for staging, authentication and limits. CRM cannot send mail or change the remote mailbox.

Use **CRM contact** and **CRM organisation** to link to a record from a workspace or session. Copy the Thing ID from the archive’s Settings and enter it with the decimal record number returned by the agent. The link still requires archive access. Removing the link leaves the record intact. In the link’s Settings, choose **Read record** to load a snapshot and **Refresh record** to check for changes. The view clears if archive Read is withdrawn. It distinguishes missing records from denied access.

## Browse archived mail

In the archive’s **Browse** view, choose **Show → Messages**. Search by subject, body or participants (From, sender name and stored To/Cc). CRM matches literal text without distinguishing ASCII letter case. Search checks the first 65,536 characters of each indexed plain body, 512 per subject or sender field and 1,024 for the recipient field. Search results appear above the selected thread, newest first. Search excludes bulk mail unless you select **Include bulk mail**. Select **Continue search** if an empty batch has more candidates.

Select a message title from search, recent messages or a contact’s **Recent mail**. CRM opens its stored thread, with undated messages first and dated messages oldest first. A message without a stored thread opens on its own. Selecting a message loads up to 24,000 characters of its saved plain text. **Show formatted body** loads a separate, isolated preview when available. It keeps basic formatting and removes sender links, images, styles and interactive content. Switching archives or losing Read clears the view.

## Read and download attachments

In an open message, choose **List attachments**. **Preview** reads only the selected attachment. It supports UTF-8 plain text and CSV up to 64 KiB, and supported static PNG and JPEG images up to 2 MiB, 4 million pixels and 4,096 pixels per side. PDF, SVG, HTML, and unsupported or malformed files are download-only. **Download** requests the original attachment again and saves it through the browser. Treat downloaded files as untrusted.

Attachments remain embedded in the original MIME message. Agents can call `attachments` with a message ID to list each attachment's stable index, safe filename, MIME type, byte count and SHA-256 digest. Use `download_attachment` with that message ID and index to write the exact bytes into the conversation's working folder.

Preview the canonical destination with `request.dryRun: true`. After approval of that path and any replacement, pass `request.confirm: true` and the returned `previewHash` in the same conversation. An attachment or destination change requires a new preview. Browser and agent downloads are capped at 16 MiB per attachment and never truncated. Attachment parsing and the raw-text preview refuse decoded raw messages above 32 MiB before decompression, bounding memory use; the raw-text preview returns at most 24,000 Unicode code points. Calendar parts (`text/calendar` and `application/ics`) are refused because the MIME parser normalizes their content, rather than returning altered bytes or an incorrect digest.

## Back up or move an archive

Each archive has one SQLite file in its private data folder. SQLite WAL and foreign keys are enabled. Treat the database, staged imports, and any Graph MIME export as private data. A server operator can use SQLite’s supported online backup method or stop the Pi before copying the archive folder; agents have no direct database tool. Deleting the archive Thing cuts off Pi Roam access; the operator can still back up or remove its files on disk.

To move an existing CRM archive, create the destination Thing and note its SQLite path. With both apps stopped and the old database checkpointed, place a backup of the old SQLite file at the destination path before importing new data. The plugin upgrades the copied schema on first open. Back up the archive before upgrading to CRM 0.5.0: it writes SQLite schema version 4. Earlier CRM releases cannot open that schema. To roll back, restore the pre-upgrade backup. It does not import the old application’s settings or read `CRM_DB`.

## Workflows for agents

Agents read three workflow topics through Pi Roam’s docs tools, with no installation step:

- `rcarmo.crm:crm-mbox-import` — importing Apple Mail or Unix mbox exports.
- `rcarmo.crm:crm-graph-mail-sync` — syncing selected Outlook correspondence through Graph.
- `rcarmo.crm:crm-interaction-timeline` — rendering an interaction timeline widget.

Ask an agent to read them by id (`pi__docs__tools__read({ doc: "rcarmo.crm:crm-mbox-import" })`), or find them under the plugin in `pi__docs__tools__list`. The timeline renderer (`plugins/crm/timeline-render.ts`) runs with the Pi’s Node.js runtime and produces local, read-only HTML.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.crm
```
