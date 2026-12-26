# Office

Review documents, spreadsheets and slides in **Files** without changing the originals. In Code Mode, agents can extract text and tables or create Word documents and Excel workbooks.

[![Office spreadsheet showing weekly film processing volumes, sales, costs and margins, with comment markers and tabs for Weekly sales and Rates.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/office-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/office-pane.png)

Download the [sample film lab workbook](https://github.com/rcarmo/pi-roam-plugins/raw/refs/heads/main/demo-data/office/lab-orders.xlsx) and open it in **Files**.

## Inspect a spreadsheet or table

Open a file from **Files** or select its path in a message. If the file opens in another view, use **Show as** in the **File** pane to switch views.

- **Spreadsheet** (`.xlsx`, `.ods`, `.xls`) shows up to 200 columns per sheet. Use the tabs at the bottom to switch sheets. Turn on **Formulae** to see how values are calculated. **Comments** marks cells with notes. Hover over a marked cell to read its comment.
- **Grid** (`.csv`, `.tsv`) detects commas, semicolons, tabs or pipes in CSV files and always uses tabs for TSV. It handles quoted fields, including line breaks and escaped quotes, following RFC 4180. Choose **Source** to check the original text.

In either view, type in **Filter or search…** to narrow the rows. Select a column heading to sort by number, date or text. Select it again to reverse the order and a third time to clear the sort. **Show more rows** displays another 500 rows at a time. The spreadsheet shows merged cells only when no sort or filter is active.

## Export a sheet

In **Spreadsheet**, choose **CSV** or **JSON** to download the active sheet. The export uses the original sheet data, including rows hidden by a filter. Sorting the view does not change the order of the exported rows.

## Review a document or presentation

- **Document** (`.docx`) shows pages with headings, lists, tables, inline images, headers, footers and footnotes. Use **Continuous** to read without page breaks. Turn on **Changes** or **Comments** to review annotations. Search within the document or adjust the zoom with **−**, **+**, **Fit** and **100%**.
- **Presentation** (`.pptx`) lets you search across slides and zoom in on details. Use the previous and next buttons, press the left or right arrow key, or enter a slide number.

## Share the current view

In the **Office** session pane, choose **Send to Agent** to preview a reference to the open file and the current sheet or slide. If you select text within a spreadsheet or grid, the preview can include the cell addresses at either end of the selection. It leaves out cell values and document contents. You need permission to send to the session. The **File** pane’s Office previews do not show this action.

## Read and create files in Code Mode

The `rcarmo__office` tools read and write files on the conversation’s active machine: **This device** or a `pi-env` host connected by SSH or Radius.

- `rcarmo__office__doc__read` extracts structured Markdown and available metadata from all the formats above, plus `.odt` and `.odp`. These two formats have no Office viewer. Legacy OLE2 `.doc` and `.ppt` files are unsupported. The input limit is 32 MiB. Use `maxChars` to change the default output limit of 100,000 characters.
- `rcarmo__office__doc__write_xlsx` creates an `.xlsx` workbook from Markdown pipe tables or `sheets: [{ name, rows }]`. It uses Markdown headings to name sheets and sets column widths automatically.
- `rcarmo__office__doc__write_docx` creates a `.docx` document from Markdown. It handles headings, bold and italic text, inline code, code blocks, external links, nested bullet and numbered lists, horizontal rules and shaded tables.

Both writers reject symbolic links at the final path. To replace an existing regular file, pass `overwrite: true`. Another process can change the target between the check and the write.

Use `rcarmo__office__doc__open` to show a file in the **Office** pane for everyone viewing the session. Each reader needs access through **Files**. `rcarmo__office__doc__close` closes all Office tabs in the session, or only those matching an optional `path`.

## How Office handles files

The browser reads binary files or UTF-8 text through **Files** and renders them locally, without an external conversion service. Code Mode tools run in the session worker.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Env["`**Session machine**
Local or remote`"]
  subgraph Worker["Session worker"]
    Tools["`**rcarmo__office**
read · write_xlsx · write_docx`"]
  end
  subgraph Browser["Browser"]
    Docx["Document"]
    Sheet["Spreadsheet and Grid"]
    Slide["Presentation"]
  end
  Env <--> Tools
  Env --> Files["Files"]
  Files --> Docx & Sheet & Slide
```

Office checks the ZIP directory before opening a package. It allows up to 4,096 entries, with declared uncompressed sizes of at most 32 MiB per entry and 128 MiB in total.

For Word files, `docx-preview` runs with `renderAltChunks: false`. Before displaying the result, Office removes scripts, frames, objects, forms, inline event handlers, external image URLs and unsafe links such as `javascript:` and `data:text/html`.

Office strips `@import`, `expression()` and external `url()` references from document styles. It applies the filtered styles inside a `ShadowRoot` using `adoptedStyleSheets`.

The spreadsheet viewer uses `@e965/xlsx` for workbook data, including number and date formats. It checks external links before displaying them. Both table viewers render cell text through React without `innerHTML`. For presentations, `pptxviewjs` draws slides on an HTML canvas and uses `chart.js` for charts.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.office
```
