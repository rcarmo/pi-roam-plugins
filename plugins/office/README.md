# Office

Open Word documents (`.docx`), spreadsheets (`.xlsx`, `.ods`, `.xls`), presentations (`.pptx`), and delimited tables (`.csv`, `.tsv`) directly in **Files**, and read or generate Office files on the active session machine from Code Mode.

[![Office spreadsheet showing weekly film processing volumes, sales, costs and margins, with comment markers and tabs for Weekly sales and Rates.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/office-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/office-pane.png)

Download the [sample film lab workbook](https://github.com/rcarmo/pi-roam-plugins/raw/refs/heads/main/demo-data/office/lab-orders.xlsx) and open it in **Files**.

## File viewers

Once enabled, clicking any supported file in **Files** or a message chip opens its dedicated viewer beside the conversation:

- **Document (`.docx`):** Renders pages, headings, lists, tables, headers, footers, footnotes, and inline images through `docx-preview`. Includes zoom controls (**−**, **+**, **Fit**, **100%**), **Continuous** flow, **Changes** and **Comments** toggles, and in-document text search.
- **Spreadsheet (`.xlsx`, `.ods`, `.xls`):** Renders multi-sheet workbooks with `@e965/xlsx`, preserving merged cells, number/date formatting, cell comments, and external links. Includes a bottom sheet switcher, **Formulae** and **Comments** toggles, column sorting, row filtering, and **CSV ↓** / **JSON ↓** export for the active sheet.
- **Presentation (`.pptx`):** Renders slides onto an HTML canvas with `pptxviewjs` (including `chart.js` charts), slide step controls, keyboard arrow navigation, zoom scaling, and cross-slide text search.
- **Grid (`.csv`, `.tsv`):** Auto-detects comma, semicolon, tab, and pipe delimiters with RFC 4180 quoted-field parsing. Click any column header to sort numerically, chronologically, or alphabetically while keeping the raw **Text** viewer available in the viewer menu.

## Isolation and safety

Untrusted document content never executes scripts or leaks styles into the Pi Roam interface:

- **Shadow DOM style isolation:** Word documents render with `renderAltChunks: false` inside an isolated `ShadowRoot` whose styles are sanitized (`@import`, `expression()`, and external `url()` rules stripped) and attached via `adoptedStyleSheets`.
- **Markup and link scrubbing:** Executable elements (`<script>`, `<iframe>`, `<object>`, `<form>`), inline event attributes, external tracking pixels, and `javascript:` / `data:text/html` links are stripped before attach. Spreadsheet cells and CSV grids render through React text nodes without `innerHTML`.

## Agent tools (`rcarmo__office`)

Agents read and write files on the conversation's active machine (`This device` or a connected SSH / Radius `pi-env` host). Both writers refuse an existing file unless you pass `overwrite: true`. They reject links at the final path. The check and write are separate operations.

Office checks ZIP directories before opening a package. The limits are 4,096 entries, 32 MiB per expanded entry and 128 MiB of declared expanded data in total.

| Tool | Purpose |
|---|---|
| `rcarmo__office__doc__read` | Extract `.docx`, `.odt`, `.xlsx`, `.ods`, `.xls`, `.pptx`, `.odp`, `.csv`, or `.tsv` files (up to 32 MiB) into structured Markdown plus package metadata. Legacy OLE2 `.doc` / `.ppt` containers are rejected with a clear message. |
| `rcarmo__office__doc__write_xlsx` | Create an `.xlsx` workbook from Markdown pipe tables (grouped by heading) or structured `sheets: [{ name, rows }]` arrays, with automatic column widths. |
| `rcarmo__office__doc__write_docx` | Create a styled `.docx` document from Markdown headings, bold/italic/code runs, external links, nested bullet and numbered lists, horizontal rules, and shaded tables. |
| `rcarmo__office__doc__open` | Open any supported Office or CSV/TSV path in the session **Office** side-pane for everyone viewing the session. |
| `rcarmo__office__doc__close` | Close open **Office** side-panes in the session (all open tabs or tabs matching an optional `path`). |

## How it works

Browser viewers stream bytes or UTF-8 text from the session's `Files` capability and render them client-side without external conversion services. In worker sessions, Code Mode tools read and write files directly through the active conversation's `pi-env` execution environment.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Env["`**Session machine**
Local or SSH pi-env`"]
  subgraph Worker["Session worker"]
    Tools["`**rcarmo__office**
read · write_xlsx · write_docx`"]
  end
  subgraph Browser["Browser File pane"]
    Docx["`**Document**
ShadowRoot docx-preview`"]
    Sheet["`**Spreadsheet & Grid**
@e965/xlsx · CSV sort/filter`"]
    Slide["`**Presentation**
Canvas pptxviewjs`"]
  end
  Env <--> Tools
  Env --> Docx & Sheet & Slide
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.office
```
