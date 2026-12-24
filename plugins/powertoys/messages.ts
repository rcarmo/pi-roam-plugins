// English strings for `rcarmo.powertoys` (sentence case per Pi Roam `docs/names.md`).

import { powertoysPlugin } from "./plugin.ts";

export const messages = powertoysPlugin.messages({
	en: {
		sectionTitle: "PowerToys",
		sectionLead: "Session inspection and client shell enhancements. Each option takes effect immediately.",
		commandOpenSettings: "Open PowerToys settings…",
		commandOpenTiming: "Open timing pane",
		commandCloseTiming: "Close timing pane",
		commandShowSystemMeters: "Show system resource meters",
		commandHideSystemMeters: "Hide system resource meters",
		commandShowSubscriptionsDock: "Show subscriptions sidebar dock",
		commandHideSubscriptionsDock: "Hide subscriptions sidebar dock",
		timingPaneTitle: "Timing",
		timingPaneLabel: "Enable timing pane",
		timingPaneDescription:
			"Show the Timing waterfall pane in the session + menu and command palette to inspect model requests, tools, nested calls, and subagent runs.",
		systemMetersLabel: "Show system resource meters in sidebar",
		systemMetersDescription:
			"Display live CPU, host memory, disk space, I/O pressure, process RSS, and GPU sparklines under Subscriptions in the sidebar.",
		metersTitle: "System",
		metersRefresh: "Refresh system meters",
		metersInspectDetails: "Inspect host, process, and GPU metrics",
		composerResizeLabel: "Enable resizable compose box",
		composerResizeDescription:
			"Show a top thumb dragger on compose boxes to resize their height (double-click to reset).",
		hideInviteLabel: 'Hide "Invite people" from the compose box',
		hideInviteDescription:
			"Hide the solo session-invite chip above the compose box while keeping active collaborator indicators visible.",
		focusTitleLabel: "Update browser title with current focus",
		focusTitleDescription:
			"Update the browser tab title with the active session name, focused pane, live turn status, and open modal or view.",
		handleLabel: "Resize compose box",
		handleHint: "Drag vertically to resize compose box; double-click to reset height",
		defaultPaneTitle: "Chat",
		inboxScreenTitle: "Inbox",
		newSessionScreenTitle: "New session",
		timingLoading: "Loading session timing…",
		timingUnavailable: "Timing is unavailable for this session.",
		timingEmpty: "No turns recorded yet. Send a message to inspect model requests and tool timing.",
		timingStartOfSession: "Start of conversation",
		timingLoadEarlier: "Load earlier turns",
		timingZoomOut: "Zoom out",
		timingZoomIn: "Zoom in",
		timingZoomFitTitle: "Reset time scale to horizontal auto-fit",
		timingRefresh: "Refresh timing",
		timingCollapseAll: "Collapse all",
		timingExpandAll: "Expand all",
		timingJumpLatest: "↓ Latest turn",
		timingConversationLabel: "Conversation",
		timingMainConversation: "Main",
		timingLegendWait: "Time to first token",
		timingLegendStream: "Streaming",
		timingLegendTool: "Tool",
		timingLegendNested: "Nested call",
		timingLegendSubagent: "Subagent",
		timingLegendFail: "Failed",
		timingLegendCompact: "Compaction / prompt",
		timingLegendUnknown: "Phase unknown",
		timingLegendArrow: "→ request / return",
	},
});
