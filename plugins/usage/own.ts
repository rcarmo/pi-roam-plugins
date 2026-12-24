// Internal worker <-> server RPC contract (`rcarmo.usage.session-feed`) for `rcarmo.usage`.

import { arr, bool, int, method, obj, opt, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { CacheRebillEventSchema, TokenUsageSchema, UsageReportSchema, UsageWindowDaysSchema } from "./contract.ts";
import { usagePlugin } from "./plugin.ts";

export const WorkerUsageCounterSchema = obj({
	id: str({ min: 1, max: 512 }),
	providerRef: str({ min: 1, max: 256 }),
	providerKind: opt(str({ min: 1, max: 256 })),
	providerName: opt(str({ min: 1, max: 256 })),
	model: str({ min: 1, max: 256 }),
	latestAt: opt(int({ min: 0 })),
	usage: TokenUsageSchema,
});

export type WorkerUsageCounter = Static<typeof WorkerUsageCounterSchema>;

export const WorkerUsageReportArgsSchema = obj({
	baseline: opt(bool()),
	counters: arr(WorkerUsageCounterSchema, { max: 512 }),
	rebills: opt(arr(CacheRebillEventSchema, { max: 128 })),
});

export type WorkerUsageReportArgs = Static<typeof WorkerUsageReportArgsSchema>;

export const SessionUsageFeed = usagePlugin.remote("session-feed", {
	version: 1,
	params: {},
	hostAddress: () => Server({}),
	admission: obj({ session: str() }),
	state: {
		epoch: int({ min: 0 }),
	},
	methods: {
		report: method(WorkerUsageReportArgsSchema),
		readLedger: method(
			obj({
				windowDays: opt(UsageWindowDaysSchema),
				sessionOnly: opt(bool()),
			}),
			UsageReportSchema,
		),
	},
});
