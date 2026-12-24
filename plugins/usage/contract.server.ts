// Server-side loose-coupling extension registry for `rcarmo.usage`.
// Downstream telemetry exporters (such as `rcarmo.telemetry`) contribute to `UsageExporters`
// to receive live token/cost deltas for remote shipping and provide multi-instance remote queries.

import type { TableItem } from "@earendil-works/pi-roam/v1";
import type { TokenUsage, UsageReport, UsageScope, UsageWindowDays } from "./contract.ts";
import { usagePlugin } from "./plugin.ts";

export interface UsageDeltaRecord {
	readonly session: string;
	readonly provider: string;
	readonly model: string;
	readonly timestamp: number;
	readonly delta: TokenUsage;
}

export interface UsageRemoteStatus {
	readonly configured: boolean;
	readonly label: string | null;
}

export interface UsageExporter {
	readonly id: string;
	/** Live status of the remote exporter (shown in the Usage pane header only when an exporter is registered). */
	status(): Promise<UsageRemoteStatus>;
	/** Subscribe to exporter configuration/flush state changes so the Usage pane updates live. */
	subscribe?(listener: () => void): () => void;
	/** Receive deduplicated positive token/cost deltas recorded by `rcarmo.usage`. */
	recordDeltas(records: readonly UsageDeltaRecord[]): Promise<void>;
	/** Query remote backend (`scope: "instance" | "all"`, `windowDays: 7 | 30`) when configured. */
	queryRemote(options: {
		readonly scope: UsageScope;
		readonly windowDays: UsageWindowDays;
	}): Promise<UsageReport | null>;
}

/**
 * Server registry (`rcarmo.usage.exporters`) for loosely-coupled remote telemetry shippers.
 * Bound by Chord registry name `"rcarmo.usage.exporters"`.
 */
export const UsageExporters = usagePlugin.registry<
	readonly UsageExporter[],
	ReadonlyMap<string, TableItem<UsageExporter>>
>("exporters", { version: 1 });
