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
		metersTitle: "System",
		metersDetailsTitle: "System metrics",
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
		paneControlsLabel: "Show quick pane zoom and split controls",
		paneControlsDescription:
			"Add 1-click Zoom/Restore (Shift+Mod+Enter), Split right/down, and directional Move buttons to desktop pane tab bars.",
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
		modelAllowlistLabel: "Filter model picker with active model allowlist",
		modelAllowlistDescription:
			"Show only your selected models in session composers, New Session pickers, and Change model… commands. Leave Allowed models empty or uncheck this option to show every offered model.",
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
