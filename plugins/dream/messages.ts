// English strings for `rcarmo.dream` (sentence case per Pi Roam `docs/names.md`).

import { sendLabels } from "../../shared/send-to-agent/messages.ts";
import { dreamPlugin } from "./plugin.ts";

const indexCoverage = (files: number, chunks: number) =>
	`${files} ${files === 1 ? "file" : "files"} · ${chunks} ${chunks === 1 ? "chunk" : "chunks"}`;

export const messages = dreamPlugin.messages({
	en: {
		...sendLabels,
		pickExcerpt: "Note excerpt to send",
		noExcerpt: "Choose a note excerpt",
		sendExcerpt: (citation: string, revision: string, excerpt: string) =>
			`${citation} · rev ${revision}\n\n${excerpt}`,
		sectionTitle: "Dream",
		sectionLead:
			"Configure nightly 4-phase memory consolidation, optional model-backed journal synthesis, and FTS5 Markdown note indexing.",
		paneTitle: "Dream",
		indexCoverage,
		indexStatus: (files: number, chunks: number, pending: number) =>
			`${indexCoverage(files, chunks)} · ${pending} pending`,
		indexRebuilt: (files: number, chunks: number) => `Rebuilt FTS5 index (${indexCoverage(files, chunks)}).`,
		commandOpenPane: "Open dream pane",
		commandOpenSettings: "Open dream settings…",
		enablePaneLabel: "Enable dream pane",
		enablePaneDescription: "Show Dream in session + menus and the command palette to search revision-cited notes.",
		formatSwitchLabel: "Result text format",
		formatMarkdown: "Markdown",
		formatPlain: "Plaintext",
		synthesizerHeading: "Dream synthesis",
		synthesizerEnableLabel: "Synthesize consolidations with a model",
		synthesizerEnableDescription:
			"Synthesize daily Dream journals with a selected provider and model. Token spend is tracked here and in Usage.",
		synthesizerPromptLabel: "Consolidation prompt",
		savePromptButton: "Save prompt",
		resetPromptButton: "Reset default prompt",
		storageHeading: "Notes storage",
		notesDirLabel: "Notes directory",
		storageNeedsReview:
			"Dream paused because the saved notes directory is outside managed storage or is unavailable. Files were not moved. Review and save the notes directory to resume.",
		saveStorageButton: "Save storage",
		autoDreamLabel: "Nightly AutoDream consolidation",
		autoDreamDescription:
			"Run 4-phase consolidation automatically when session activity occurred since the last run.",
		rebuildButton: "Rebuild index",
		runDreamButton: "Consolidate now",
		refreshButton: "Refresh status",
		searchLabel: "Search notes",
		searchPlaceholder: "Search indexed Markdown notes (FTS5)…",
		searchButton: "Search",
		clearSearchButton: "Clear notes search",
		emptyResults: "No matching note chunks.",
		emptyRuns: "No Dream runs recorded yet.",
		runsHeading: "Recent consolidations",
		loading: "Loading Dream index…",
		loadingSettings: "Loading Dream settings…",
		unavailable: "Dream recall requires owner access.",
		settingsUnavailable: "Dream consolidation settings and index controls require owner access.",
	},
});
