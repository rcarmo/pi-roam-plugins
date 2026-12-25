# Compact Markdown

`CompactMarkdown` renders the body of a note excerpt or log record in a narrow pane. Dream uses it for search hits and Notify for delivery messages.

Import `CompactMarkdown` from `../../shared/compact-markdown/compact-markdown.tsx` in the plugin's web facet and render `<CompactMarkdown text={recordText} />`. Keep format selection, plain text, metadata and access checks in the plugin.

Elanor renders soft line breaks as line breaks and images as labelled links without loading them. Markdown headings levels 1–2 render as level 4, levels 3–4 as level 5, and levels 5–6 as level 6. The root keeps text selectable and forwards Elanor's copy handler so selected formulas copy as TeX.

No additional package or enabled plugin is required. When staging one consumer, preserve the catalog's `plugins/` and `shared/` layout.
