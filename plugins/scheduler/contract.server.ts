// Server-only registry contract (`./contract.server`) allowing sibling plugins (such as `rcarmo.dream`)
// to register recurring server-side jobs without hard runtime npm coupling.

import type { TableItem } from "@earendil-works/pi-roam/v1";
import { schedulerPlugin } from "./plugin.ts";

export interface RegisteredServerJob {
	readonly id: string;
	readonly title: string;
	readonly cron: string;
	readonly timezone?: string | undefined;
	run(nowMs: number): Promise<void>;
}

/** Server registry collecting internal plugin cron jobs executed alongside user-scheduled session tasks. */
export const SchedulerJobs = schedulerPlugin.registry<
	readonly RegisteredServerJob[],
	ReadonlyMap<string, TableItem<RegisteredServerJob>>
>("jobs", { version: 1 });
