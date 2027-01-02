# Changelog

## [0.5.0] - 2027-01-01

- Add literal message search to Browse, with results above the selected thread. Select a message title from search, recent messages or a contact to open its chronological thread and read the selected body.
- Add isolated formatted bodies, text and raster attachment previews, and browser downloads of exact attachment bytes within the existing limit. PDFs are download-only. Archive Read gates each fetch; switching archives or losing Read clears the view.
- Add a SQLite thread paging index (schema version 4). Restore a pre-upgrade backup to roll back.

## [0.4.0] - 2027-01-01

- Import selected session uploads, including `.eml`, plain text and extensionless files, on local and Hydra machines. Require person-authored file mentions, archive Ingest, registered identities and machine Work. Preserve original bytes and deduplicate alongside staged and Graph imports.
- Parse mail headers automatically and accept optional, evidence-based supplements for missing fields. Preserve used supplements across reindex. Reindex session uploads with their original parsing policy, including grouped recipients and leading labels in plain notes. Staged and Graph mail keep their existing projections. SQLite schema version 3 requires restoring a pre-upgrade backup to roll back.

## [0.3.0] - 2027-01-01

- Add a read-only Browse view on the CRM archive Thing: archive counts, contacts, organisations and pipelines with search, and a record view with recent mail headers for contacts. It uses the existing archive Read grant; editing still goes through agents and tools.

## [0.2.1] - 2026-12-29

- Mark the plugin experimental and say so at the top of its README. No behaviour change.

## [0.2.0] - 2026-12-29

- Require matching previews for contact triage, organisation reconciliation, Graph imports and attachment writes. CRM refuses changed targets and writes only the displayed batch. Graph apply refuses selections above 100 messages.
- Preserve organisations when forgetting their last contact and keep private storage paths out of errors.
- Show a selectable archive ID in Settings and clear linked record snapshots when Archive Read is withdrawn.

## [0.1.3]

- Fail closed on calendar MIME parts instead of returning parser-normalized attachment bytes and hashes.
- Truncate Unicode attachment metadata and raw previews by code point without splitting surrogate pairs; sanitize display controls and bound raw previews before decompression.
- Align the MIME part budget with the declared attachment index and use `index` consistently in attachment documentation.
- Keep archive Settings and tool contracts free of server-path and direct-database exposure.

## [0.1.2]

- List MIME attachment metadata and download exact bytes into the conversation's working folder with a dry run and explicit confirmation.
- Bound attachment transfers to 16 MiB and decoded raw messages to 32 MiB before MIME parsing; preserve the original raw message in SQLite.

## [0.1.1]

- Use native Pi Roam rows for linked record fields, with wrapping for long values; keep staging under operator control without exposing server paths.
- Add consistent loading, unavailable and empty states while preserving archive permissions and record identities.

## [0.1.0]

- Add workspace CRM archives and contact and organisation links. Store each archive in one Node SQLite database.
- Import `.eml` and mbox exports, search correspondence and track job, review and engagement pipelines. Keep original MIME and rebuild derived fields from it.
- Preview and import selected Microsoft Graph mail using an operator-configured token source. Ship the import, Graph and interaction timeline workflows as plugin docs.
