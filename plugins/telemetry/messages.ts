// Localised UI strings for `rcarmo.telemetry` (sentence case per Pi Roam `docs/names.md`).

import { telemetryPlugin } from "./plugin.ts";

export const messages = telemetryPlugin.messages({
	en: {
		sectionTitle: "Telemetry",
		paneTitle: "Telemetry",
		commandOpenPane: "Open telemetry pane",
		commandOpenSettings: "Open telemetry settings...",
		openPaneAction: "Open telemetry pane",
		openSettingsAction: "Telemetry settings",
		refreshAction: "Refresh weekly charts",
		scopeThisInstance: "This instance",
		scopeAllInstances: "All instances",
		ownerOnly: "Only the Pi owner can query telemetry charts or configure Graphite / VictoriaMetrics export.",
		sectionNote:
			"Export recorded session, subagent, compaction, and model-tool token metrics over Carbon TCP to Graphite or VictoriaMetrics, and query 7-day token and prompt-cache charts in the Telemetry session pane.",
		unconfiguredTitle: "Connect Graphite or VictoriaMetrics",
		unconfiguredNote:
			"Save your Graphite or VictoriaMetrics host and query port (default 8086) in Telemetry settings to load 7-day token and prompt-cache charts.",
		configureButton: "Open telemetry settings...",
		enableLabel: "Export token usage",
		enableNote: "Collect new usage from active sessions and deliver interval sums over Carbon TCP.",
		hostLabel: "Graphite / VictoriaMetrics host",
		hostPlaceholder: "192.168.1.250 or metrics.local",
		portLabel: "Carbon TCP port",
		queryPortLabel: "Query HTTP port",
		prefixLabel: "Metric prefix",
		instanceLabel: "Instance name",
		intervalLabel: "Export interval (minutes)",
		previewLabel: "Metric path prefix",
		securityNote:
			"Carbon plaintext TCP and HTTP queries use no TLS or authentication by default; point only at a trusted local network or tunnel. History before enabling export is never backfilled.",
		saveAction: "Save settings",
		testAction: "Test connection",
		flushAction: "Flush now",
		discardAction: "Discard pending exports",
		confirmDiscardAction: "Confirm discard",
		cancelDiscardAction: "Keep queued exports",
		savedNotice: "Telemetry settings saved.",
		testedVmNotice:
			"Connected to Carbon TCP and verified VictoriaMetrics HTTP query endpoint; settings were not saved.",
		testedGraphiteNotice:
			"Connected to Carbon TCP and verified Graphite HTTP render endpoint; settings were not saved.",
		flushedEmptyNotice: "No pending token metrics to flush.",
		flushedNotice: "Delivered queued metrics over Carbon TCP.",
		discardedNotice: "Discarded pending telemetry series and queued batches.",
		statusHeading: "Delivery status",
		statusEnabled: "Enabled",
		statusDisabled: "Disabled",
		stateLabel: "Carbon export",
		pendingSeriesLabel: "Pending provider/model series",
		queuedBatchesLabel: "Queued Carbon batches",
		droppedBatchesLabel: "Dropped batches",
		lastDeliveryLabel: "Last delivery",
		lastDeliveryNever: "None yet",
		retentionNote: "Local WAL SQLite spool retains pending batches and deduplication state for 7 days (10 MiB cap).",
		tokensChartTitle: "Weekly token usage",
		tokensChartSubtitle: "Export-time daily by provider and model",
		cachingChartTitle: "Weekly prompt caching",
		cachingChartSubtitle: "Export-time daily prompt-token reuse",
		perInstanceTokensHeading: "Per instance · consistent route colours",
		perInstanceCachingHeading: "Per instance · token-weighted week rate",
		routeBreakdownSummary: "Provider and model breakdown",
		dailyBreakdownSummary: "Daily prompt breakdown",
		noBatchesYet: "No exported token batches observed in this 7-day UTC window.",
		gapFootnote: "? No exported batches observed on that UTC day (unknown, not zero). * Partial UTC day in progress.",
		accountingFootnote:
			"Cache hit rate = cache reads / (input + cache reads + cache writes); output excluded. Reasoning tokens inside output are not counted twice.",
		underreportedCacheWarning:
			"Some batches in this window omitted prompt-cache counters; hit rates may be understated.",
	},
});
