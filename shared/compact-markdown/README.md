# Compact Markdown

`CompactMarkdown` renders short Markdown bodies in a narrow pane. Dream uses it for search hits, Notify for delivery messages, and Gitea Tracker for issue and pull request descriptions and comments.

Import `CompactMarkdown` from `../../shared/compact-markdown/compact-markdown.tsx` in the plugin's web facet and render `<CompactMarkdown text={recordText} />`. Keep format selection, plain text, metadata and access checks in the plugin.

Elanor renders soft line breaks as line breaks and images as labelled links without loading them. Markdown headings levels 1–2 render as level 4, levels 3–4 as level 5, and levels 5–6 as level 6. The root keeps text selectable and forwards Elanor's copy handler so selected formulas copy as TeX.

For a pane with several records, put `data-selectable` on the visible list rather than on individual Markdown bodies. Pane Select All copies the list as rendered; selecting within a Markdown body still uses Elanor’s formula copy handler.

No additional package or enabled plugin is required. When staging one consumer, preserve the catalog's `plugins/` and `shared/` layout.
