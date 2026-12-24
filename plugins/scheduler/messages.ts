// English strings for `rcarmo.scheduler` (sentence case per Pi Roam `docs/names.md`).

import { schedulerPlugin } from "./plugin.ts";

export const messages = schedulerPlugin.messages({
	en: {
		sectionTitle: "Scheduler",
		sectionLead: "Scheduled cron and one-shot session tasks with quiet-hour gates and fenced dispatch.",
		paneTitle: "Scheduler",
		commandOpenPane: "Open scheduler pane",
		commandOpenSettings: "Open scheduler settings…",
		enablePaneLabel: "Enable scheduler pane",
		enablePaneDescription:
			"Show Scheduler in session + menus and the command palette to create, pause, and run scheduled tasks.",
		scopeSession: "This session",
		scopeAll: "All sessions",
		newTaskButton: "New task",
		cancelButton: "Cancel",
		createButton: "Schedule",
		refreshButton: "Refresh schedules",
		pauseButton: "Pause",
		resumeButton: "Resume",
		runNowButton: "Run now",
		removeButton: "Remove",
		emptyTasks: "No scheduled tasks yet. Create a cron or one-shot task to dispatch prompts automatically.",
		emptyRuns: "No runs recorded yet.",
		runsHeading: "Recent runs",
		loading: "Loading schedules…",
		unavailable: "Scheduler is unavailable.",
		namePlaceholder: "Task name (e.g. Morning digest)",
		cronPlaceholder: "0 9 * * 1-5",
		runAtPlaceholder: "2026-12-25T09:00:00Z",
		timezonePlaceholder: "UTC",
		quietStartPlaceholder: "23:00",
		quietEndPlaceholder: "07:00",
		promptPlaceholder: "Prompt to send when due…",
		kindCron: "Cron",
		kindOnce: "One-shot",
	},
});
