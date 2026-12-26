// English UI strings for `rcarmo.telemetry` (sentence case per Pi Roam `docs/names.md`).

import { telemetryPlugin } from "./plugin.ts";

export const messages = telemetryPlugin.messages({
	en: {
		sectionTitle: "Telemetry",
		commandOpenSettings: "Open Telemetry settings…",
		ownerOnly: "Only the Pi owner can configure Graphite / VictoriaMetrics remote shipping.",
		sectionNote:
			"Ship token and cost metrics collected by Usage (`rcarmo.usage`) over Carbon TCP to Graphite or VictoriaMetrics, and enable multi-instance queries in the Usage pane.",
		enableLabel: "Export token usage",
		enableNote: "Ship new usage deltas collected by Usage over Carbon TCP on the configured interval.",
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
		discardQuestion: "Discard pending exports?",
		discardConsequence:
			"This permanently deletes pending telemetry series and queued Carbon batches without sending them. Your settings will not change.",
		confirmDiscardAction: "Discard exports",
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
		retentionNote: "Local WAL SQLite spool retains pending batches and deduplication state for 30 days (10 MiB cap).",
	},
});
