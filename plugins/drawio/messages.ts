import { drawioPlugin } from "./plugin.ts";

export const messages = drawioPlugin.messages({
	en: {
		drawio: "Draw.io",
		svg: "SVG preview / Draw.io",
		loading: "Opening diagram…",
		frameFailed: "The local Draw.io editor did not start. Reload the diagram to try again.",
		previewFailed: "Could not display this SVG image.",
		noFile: "Open a diagram from Files or use the Draw.io open tool.",
		wrongFileLink: "Could not identify this file’s workspace and machine. Open the diagram from a Files pane.",
		readOnly: "Read only",
		page: "Page",
		pageNumber: (number: number) => `Page ${number}`,
		save: "Save",
		saving: "Saving…",
		saved: "Saved",
		unsaved: "Unsaved changes",
		saveFailed: "Could not save the diagram.",
		exportFailed: "Could not generate the SVG. Try Save again.",
		exportPng: "Export PNG",
		exportSvg: "Export SVG",
		exportingImage: "Preparing image…",
		exportImageFailed: "Could not export this page. The diagram is unchanged.",
		conflict: "The file changed on disk. Your edits are still in this tab. Reloading discards them.",
		reload: "Reload from disk",
	},
});
