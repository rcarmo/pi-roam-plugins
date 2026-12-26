// English strings for `rcarmo.goals` (sentence case per Pi Roam `docs/names.md`).

import { sendLabels } from "../../shared/send-to-agent/messages.ts";
import { goalsPlugin } from "./plugin.ts";

export const messages = goalsPlugin.messages({
	en: {
		...sendLabels,
		sectionTitle: "Goals",
		sectionLead: "Bounded autonomous session goal continuation loops with budgets and 3-strike circuit breakers.",
		paneTitle: "Goals",
		sendGoalContext: (status: string, turns: number, objective: string) =>
			`Status: ${status} · Turns used: ${turns}\nObjective: ${objective}`,
		commandOpenPane: "Open goals pane",
		commandOpenSettings: "Open goals settings…",
		enablePaneLabel: "Enable goals pane",
		enablePaneDescription:
			"Show Goals in session + menus and the command palette to configure objectives, budgets, and Pause/Resume/Stop controls.",
		defaultsHeading: "Continuation model defaults",
		loadingSettings: "Loading Goals settings…",
		sessionModelLabel: "Session model",
		defaultModelPrefix: "Default · ",
		setGoalButton: "Set goal",
		editGoalButton: "Edit",
		cancelButton: "Cancel",
		startGoalButton: "Activate goal",
		objectiveLabel: "Objective",
		objectivePlaceholder: "Deliver verified feature with passing tests…",
		rubricLabel: "Acceptance rubric (optional)",
		rubricPlaceholder: "All checks green and CHANGELOG updated",
		maxTurnsLabel: "Max turns",
		maxTokensLabel: "Max tokens",
		maxMinutesLabel: "Max minutes",
		unlimitedPlaceholder: "Unlimited",
		pauseButton: "Pause",
		resumeButton: "Resume",
		stopButton: "Stop",
		resetButton: "Reset",
		readOnlyNotice: "Read-only view — session send access is required to start, pause, or stop goals.",
		emptyGoal:
			"No active goal for this session. Set an objective and optional budgets to start bounded continuation.",
		checkpointsHeading: "Checkpoints",
		emptyCheckpoints: "No checkpoints recorded yet.",
		loading: "Loading session goal…",
		unavailable: "Goals are unavailable for this session.",
	},
});
