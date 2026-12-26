// English UI messages for `rcarmo.plan` (sentence case per Pi Roam `docs/names.md`).

import { planPlugin } from "./plugin.ts";

export const messages = planPlugin.messages({
	en: {
		paneTitle: "Plan",
		sectionTitle: "Plan",
		sectionLead: "Session checklist side-pane and menu settings.",
		commandOpenPane: "Open plan pane",
		commandOpenSettings: "Open Plan settings…",
		planPaneLabel: "Enable plan pane",
		planPaneDescription:
			"Show the Plan checklist pane in the session + menu and command palette to inspect, edit, and submit the active session plan.",
		loading: "Loading session plan…",
		unavailable: "Plan is unavailable for this session.",
		readOnlyNotice: "Read-only view (participants with Send access can edit and submit the plan).",
		progressLabel: "Plan progress",
		progressCount: (completed: number, total: number) => `${completed} of ${total} completed`,
		progressText: (completed: number, total: number, percent: number) => `${completed}/${total} · ${percent}%`,
		emptyItems: "No checklist items yet. Click Edit to add items, or ask the agent to draft a plan.",
		markdownLabel: "Plan Markdown",
		statusPending: "Pending",
		statusInProgress: "In progress",
		statusCompleted: "Completed",
		editButton: "Edit",
		doneButton: "Done",
		saveButton: "Save",
		overwriteButton: "Overwrite remote",
		overwriteQuestion: "Replace the shared plan?",
		overwriteConsequence: (revision: number) =>
			`This replaces revision ${revision} of the shared plan with your draft. Changes in that revision will be lost.`,
		reviewSharedPlan: (revision: number) => `Review shared revision ${revision}`,
		confirmOverwriteButton: "Replace plan",
		overwriteConflict: "The plan changed again. Review the latest revision before replacing it.",
		cancelButton: "Cancel",
		resetButton: "Reset",
		resetQuestion: "Reset the session plan?",
		resetConsequence:
			"This replaces the plan with the default checklist for everyone in this session. All current steps, notes and progress will be lost.",
		confirmResetButton: "Reset plan",
		resetConflict: "The plan changed. Cancel and review the updated plan before resetting it.",
		sendButton: "Send",
		saveAndSendButton: "Save and send",
		statusDefault: "Default plan",
		statusLoaded: "Loaded",
		statusSaved: "Saved",
		statusDiscarded: "Edits discarded",
		statusReset: "Reset to default checklist",
		statusSubmitted: "Sent to agent",
		statusConflict: "The plan changed. Review the latest checklist before trying again.",
		statusDraftConflict: (base: number, current: number) =>
			`The shared plan changed from revision ${base} to ${current}. Your local draft is preserved.`,
	},
});
