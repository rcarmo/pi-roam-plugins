// English strings for `rcarmo.powertoys` (sentence case per Pi Roam `docs/names.md`).

import { sendLabels } from "../../shared/send-to-agent/messages.ts";
import { powertoysPlugin } from "./plugin.ts";

export const messages = powertoysPlugin.messages({
	en: {
		...sendLabels,
		sendTimingScope: "Timing for this pane’s conversation.",
		sendTimingOtherScope: "Timing for the other conversation selected in this pane.",
		sendTimingTotals: (turns: number, calls: number, tools: number, subagents: number) =>
			`Loaded turns: ${turns} · model calls: ${calls} · tool calls: ${tools} · subagent runs: ${subagents}.`,
		sendTimingLatest: (turn: number, duration: string) =>
			`Latest loaded turn: ${turn}${duration ? ` · ${duration}` : ""}.`,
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
		timingSummary: (turns: number, calls: number, tools: number, subagents: number) =>
			`${turns} ${turns === 1 ? "turn" : "turns"} · ${calls} ${calls === 1 ? "call" : "calls"} · ${tools} ${tools === 1 ? "tool" : "tools"}${subagents > 0 ? ` · ${subagents} ${subagents === 1 ? "subagent" : "subagents"}` : ""}`,
		linkPreviewsLabel: "Preview remote links in the timeline",
		linkPreviewsDescription:
			"The Pi server fetches public pages and images without cookies. Sites can see the URL and the server’s IP address.",
		previewImageMetadata: (format: string, width: string, height: string, bytes: string) =>
			`${format} · ${width} × ${height} px · ${bytes} B`,
		localImagesLabel: "Preview local images in the timeline",
		localImagesDescription:
			"Show compact thumbnails for attachments and image paths that you can open in Files. No external websites are contacted.",
		timingPaneLabel: "Enable timing pane",
		timingPaneDescription:
			"Show the Timing waterfall pane in the session + menu and command palette to inspect model requests, tools, nested calls, and subagent runs.",
		systemMetersLabel: "Show system resource meters in sidebar",
		systemMetersDescription:
			"Display live CPU, host memory, disk space, I/O pressure, process RSS, and GPU sparklines under Subscriptions in the sidebar.",
		activeAgentsLabel: "Show active agents in the sidebar footer",
		activeAgentsDescription:
			"Show the number of agents working in chats you can read. Select the count to open a chat.",
		activeAgentsTitle: "Active agents",
		activeAgentsCount: (count: number) => (count === 1 ? "1 active agent" : `${count} active agents`),
		questionReminderLabel: "Remind me of questions waiting in this chat",
		questionReminderDescription:
			"Show a note under the message box when an agent in the chat you are in asks you a Question. It points to the question in the conversation: answer it there. Uses Pi's request Inbox and needs permission to read the conversation.",
		handoffRequestLabel: "Show a handoff request in the compose box",
		handoffRequestDescription:
			"Add a request for the agent to continue in a fresh context. Review and send it yourself. Automatic compaction stays on.",
		handoffRequestAction: "Draft handoff request",
		handoffRequestText:
			"Please hand off this conversation to a fresh context now. Preserve the objective, current state, decisions, open items and relevant file paths. Omit credentials and private details. Continue the existing task after the handoff.",
		questionReminderRegion: "Questions waiting",
		questionReminderOne: "A question is waiting for your answer in this chat.",
		questionReminderCount: (count: number) => `${count} questions are waiting for your answer in this chat.`,
		questionReminderAtLeast: (count: number) =>
			`At least ${count} questions are waiting for your answer in this chat.`,
		questionReminderShow: "Show the question",
		questionReminderShowNewest: "Show the newest question",
		activeAgentInSession: (agent: string, session: string) => `${agent} in ${session}`,
		activeAgentLocation: (folder: string, machine: string) => `${folder} on ${machine}`,
		activeAgentLocationFor: (agent: string) => `Working location for ${agent}`,
		activeAgentLocationUnavailable: "Working location unavailable",
		activeAgentContext: "Last confirmed context",
		activeAgentContextUnavailable: "No confirmed context",
		activeAgentContextReading: (tokens: string) => `Last confirmed context: ${tokens}`,
		activeAgentTokens: (used: string, limit: string) => `${used} / ${limit} tokens`,
		metersTitle: "System",
		metersDetailsTitle: "System metrics",
		metersRefresh: "Refresh system meters",
		metersInspectDetails: "Inspect host, process, and GPU metrics",
		composerResizeLabel: "Enable resizable compose box",
		composerResizeDescription:
			"Show a top thumb dragger on compose boxes to resize their height (double-click to reset).",
		scribbleLabel: "Use the iPad Scribble workaround",
		scribbleDescription:
			"Allow Apple Pencil handwriting in plain drafts on iPad. This does not turn on the microphone or work in drafts with mention or attachment chips.",
		hideInviteLabel: 'Hide "Invite people" from the compose box',
		hideInviteDescription:
			"Hide the solo session-invite chip above the compose box while keeping active collaborator indicators visible.",
		focusTitleLabel: "Update browser title with current focus",
		focusTitleDescription:
			"Update the browser tab title with the active session name, focused pane, live turn status, and open modal or view.",
		paneControlsLabel: "Show quick pane zoom and split controls",
		paneControlsDescription:
			"Add 1-click Zoom/Restore (Shift+Mod+Enter), Split right/down, and directional Move buttons to desktop pane tab bars.",
		horizontalTerminalTabsLabel: "Use horizontal terminal tabs",
		horizontalTerminalTabsDescription:
			"Show terminal windows above the output in Terminals and Ghostty. The phone switcher stays available in Terminals.",
		terminalDropPasteLabel: "Enable file drop and clipboard image paste in terminals",
		terminalDropPasteDescription:
			"Drop files or paste clipboard images onto a terminal to save them into the session uploads folder and insert their shell-quoted paths without pressing Enter.",
		terminalUploadUnknownTarget:
			"Could not identify one machine for this terminal. Upload via Files on the intended machine instead.",
		terminalUploadInactiveTarget:
			"This terminal is not ready for input. Open a running terminal you can type into and try again.",
		terminalUploadTargetChanged:
			"Terminal target changed. No paths were inserted. Check Files or try again in the intended terminal.",
		modelAllowlistHeading: "Active model allowlist",
		modelAllowlistLabel: "Filter model pickers and subagent tool choices",
		modelAllowlistDescription:
			"Show only your selected models in pickers and in standard agent model lists and subagent model tool calls. On a shared turn, each participating person’s active selection applies. Leave Allowed models empty or turn this off to remove your filter.",
		modelAllowlistAvailableTitle: "Available models",
		modelAllowlistAllowedTitle: "Allowed models",
		modelAllowlistAllShownBadge: "All shown",
		modelAllowlistSearchAvailable: "Search available models…",
		modelAllowlistSearchAllowed: "Search allowed models…",
		modelAllowlistSelectVisible: "Select visible",
		modelAllowlistClearSelection: "Clear selection",
		modelAllowlistAddSelected: "Add selected models to allowlist",
		modelAllowlistRemoveSelected: "Remove selected models from allowlist",
		modelAllowlistFull: (limit: number) =>
			`Allowed models can hold up to ${limit} entries. Select fewer models or remove an allowed model.`,
		modelAllowlistEmptyAvailable: "All offered models are in the allowlist.",
		modelAllowlistLoading: "Loading models…",
		modelAllowlistCatalogUnavailable: "The model catalog is unavailable.",
		modelAllowlistNoProviders: "No model providers are configured yet.",
		modelAllowlistEmptyAllowed: "No models restricted — every offered model appears in the picker.",
		modelAllowlistNoneInWorkspace: "None of your allowlisted models are offered in this workspace.",
		modelAllowlistShowWorkspaceModels: "Show all workspace models",
		modelAllowlistEditSettings: "Edit model allowlist…",
		paneZoomLabel: "Zoom pane (Shift+Mod+Enter)",
		paneRestoreLabel: "Restore pane (Shift+Mod+Enter)",
		paneRestoreBadge: "Restore",
		paneSplitRightLabel: "Split pane to the right",
		paneSplitDownLabel: "Split pane down",
		paneMoveLeftLabel: "Move pane left",
		paneMoveRightLabel: "Move pane right",
		paneMoveUpLabel: "Move pane up",
		paneMoveDownLabel: "Move pane down",
		machineLocationIconLabel: "Show the machine icon in the compose box",
		machineLocationIconDescription:
			"Use the icon for the conversation’s machine type. Keep the computer icon if no other icon is available.",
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
