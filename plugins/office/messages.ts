// English strings for `rcarmo.office` (sentence case per Pi Roam `docs/names.md`).

import { officePlugin } from "./plugin.ts";

export const messages = officePlugin.messages({
	en: {
		viewerDocument: "Document",
		viewerSpreadsheet: "Spreadsheet",
		viewerPresentation: "Presentation",
		viewerGrid: "Grid",
		paneTitle: "Office",
		commandOpenPane: "Open Office viewer",
		loadFailed: "Could not load this Office file.",
		parseFailed: "Could not parse this Office document.",
		emptySheet: "This sheet has no cells.",
		emptyGrid: "No tabular rows found.",
		emptyPresentation: "This presentation has no slides.",
		noOpenDocument: "Open a DOCX, XLSX, ODS, PPTX, CSV, or TSV file from Files or via rcarmo__office__doc__open.",
		searchPlaceholder: "Filter or search…",
		zoomOut: "Zoom out",
		zoomIn: "Zoom in",
		zoomFit: "Fit",
		zoomReset: "100%",
		toggleContinuous: "Continuous",
		toggleChanges: "Changes",
		toggleComments: "Comments",
		toggleFormulae: "Formulae",
		exportCsv: "CSV",
		exportJson: "JSON",
		slidePrev: "Previous slide",
		slideNext: "Next slide",
		loadMoreRows: "Show more rows",
	},
});
