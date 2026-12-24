// English strings for `rcarmo.dream` (sentence case per Pi Roam `docs/names.md`).

import { dreamPlugin } from "./plugin.ts";

export const messages = dreamPlugin.messages({
	en: {
		sectionTitle: "Dream",
		sectionLead: "Nightly 4-phase memory consolidation and revision-cited Markdown FTS5 note recall.",
		paneTitle: "Dream",
		commandOpenPane: "Open dream pane",
		commandOpenSettings: "Open dream settings…",
		enablePaneLabel: "Enable dream pane",
		enablePaneDescription:
			"Show Dream in session + menus and the command palette to search revision-cited notes, trigger consolidation, and rebuild the FTS5 index.",
		autoDreamLabel: "Nightly AutoDream consolidation",
		autoDreamDescription:
			"Run 4-phase consolidation automatically at 03:00 when session activity occurred since the last run.",
		rebuildButton: "Rebuild index",
		runDreamButton: "Consolidate now",
		refreshButton: "Refresh status",
		searchPlaceholder: "Search indexed Markdown notes (FTS5)…",
		searchButton: "Search",
		emptyResults: "No matching note chunks.",
		emptyRuns: "No Dream runs recorded yet.",
		runsHeading: "Recent consolidations",
		loading: "Loading Dream index…",
		unavailable: "Dream memory service is unavailable.",
	},
});
