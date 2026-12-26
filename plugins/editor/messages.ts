// English strings for `rcarmo.editor` (sentence case per Pi Roam `docs/names.md`).

import { sendLabels } from "../../shared/send-to-agent/messages.ts";
import { editorPlugin } from "./plugin.ts";

export const messages = editorPlugin.messages({
	en: {
		...sendLabels,
		shareFile: (path: string) => `File: ${path}`,
		shareSelected: (first: number, last: number) =>
			first === last ? `Selected text on line ${first}:` : `Selected text on lines ${first}–${last}:`,
		shareTruncated: "Selection shortened.",
		shareDraft: "This selection may include unsaved edits.",
		missingFile: "File not found.",
		discardBeforeOpen: "Save or revert your changes before opening another file in this view.",
		sectionTitle: "Editor",
		sectionLead:
			"CodeMirror 6 + Shiki code editor integrated into File tabs and the Editor pane, with conflict detection and machine RBAC.",
		viewerEdit: "Edit",
		viewerMarkdown: "Rich Markdown",
		paneTitle: "Editor",
		commandOpenPane: "Open editor pane",
		commandOpenSettings: "Open editor settings…",
		enablePaneLabel: "Enable editor pane",
		enablePaneDescription:
			"Show Editor in session + menus and the command palette so extensionless files (Makefile, Dockerfile, .env) can be opened directly.",
		vimModeLabel: "Enable Vim keybindings",
		vimModeDescription: "Use modal Vim navigation and :w to save inside code editor buffers.",
		whitespaceLabel: "Show whitespace markers",
		whitespaceDescription: "Render subtle dots and arrows for spaces, tabs, and trailing whitespace.",
		livePreviewLabel: "Markdown live preview",
		livePreviewDescription:
			"Render headings, emphasis, links, task checkboxes, callouts, and code blocks inline while editing Markdown, revealing raw syntax on the active line.",
		lineWrapLabel: "Soft-wrap long lines",
		lineWrapDescription:
			"Wrap lines horizontally to the pane width across Edit and Source instead of scrolling sideways.",
		proseFontLabel: "Rendered typeface",
		proseFontSans: "Sans-serif",
		proseFontSerif: "Serif",
		fontSizeLabel: "Font size",
		tabSizeLabel: "Tab width",
		saveButton: "Save",
		revertButton: "Revert",
		searchButton: "Find",
		liveToggleLabel: "Live",
		liveToggleTitle: "Toggle cursor-aware Markdown live preview in editor",
		previewToggleLabel: "View",
		previewToggleTitle: "Toggle rendered Markdown view",
		frontmatterLabel: "Frontmatter",
		wrapToggleLabel: "Wrap",
		wrapToggleTitle: "Toggle soft line wrapping",
		vimToggleLabel: "Vim",
		vimToggleTitle: "Toggle Vim modal keybindings (:w to save)",
		reloadDiskButton: "Reload disk",
		overwriteButton: "Overwrite remote",
		openFileButton: "Open",
		pathPlaceholder: "Find file in workspace or enter /path…",
		typeaheadNoMatches: "No matching files in workspace.",
		statusSaved: "Saved",
		statusModified: "Modified",
		statusReadOnly: "Read-only",
		statusConflict: "File changed on disk while you were editing.",
		emptyPane: "Enter a file path on the session machine (or open any code file from Files) to start editing.",
		loading: "Loading file…",
		unavailable: "Editor is unavailable for this file.",
	},
});
