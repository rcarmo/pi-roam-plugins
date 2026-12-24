// Shared wire schemas, preferences, and server contract for `rcarmo.dream`.

import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { dreamPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const DreamChunkCitationSchema = obj({
	chunkId: str(),
	sourceRevision: str(),
	path: str(),
	startLine: int({ min: 1 }),
	endLine: int({ min: 1 }),
	text: str(),
});
export type DreamChunkCitation = Static<typeof DreamChunkCitationSchema>;

export const DreamRunStatusSchema = oneOf("consolidated", "skipped_no_activity", "failed");
export type DreamRunStatus = Static<typeof DreamRunStatusSchema>;

export const DreamRunRecordSchema = obj({
	runId: str(),
	trigger: oneOf("manual", "scheduled"),
	daysWindow: int({ min: 1 }),
	status: DreamRunStatusSchema,
	signalsProcessed: int({ min: 0 }),
	filesIndexed: int({ min: 0 }),
	chunksIndexed: int({ min: 0 }),
	journalPath: union([str(), nul()]),
	startedAtMs: int({ min: 0 }),
	finishedAtMs: int({ min: 0 }),
	error: union([str(), nul()]),
});
export type DreamRunRecord = Static<typeof DreamRunRecordSchema>;

export const DreamStatusSchema = obj({
	notesDir: str(),
	autoDreamEnabled: bool(),
	autoDreamCron: str(),
	filesIndexed: int({ min: 0 }),
	chunksIndexed: int({ min: 0 }),
	pendingSignals: int({ min: 0 }),
	lastIndexedAtMs: union([int({ min: 0 }), nul()]),
	lastDreamAtMs: union([int({ min: 0 }), nul()]),
	recentRuns: arr(DreamRunRecordSchema),
});
export type DreamStatus = Static<typeof DreamRunRecordSchema> extends never ? never : Static<typeof DreamStatusSchema>;

/** Personal preference toggling whether Dream appears in session `+` menus and `Cmd+K`. */
export const DreamPanePreference = dreamPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Server remote contract providing FTS5 note search, fail-closed revision-verified chunk reads, and Dream runs. */
export const DreamService = dreamPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		revision: int({ min: 0 }),
	},
	methods: {
		status: method(obj({}), DreamStatusSchema),
		configure: method(
			obj({
				notesDir: opt(str({ min: 1, max: 512 })),
				autoDreamEnabled: opt(bool()),
				autoDreamCron: opt(str({ min: 1, max: 120 })),
			}),
			DreamStatusSchema,
		),
		rebuildIndex: method(obj({}), DreamStatusSchema),
		queryNotes: method(
			obj({
				query: str({ min: 1, max: 400 }),
				limit: opt(int({ min: 1, max: 50 })),
			}),
			obj({ results: arr(DreamChunkCitationSchema) }),
		),
		getNoteChunk: method(
			obj({
				chunkId: str({ min: 1, max: 200 }),
				expectedRevision: opt(str({ min: 1, max: 128 })),
			}),
			DreamChunkCitationSchema,
		),
		recordSignal: method(
			obj({
				session: SessionId,
				excerpt: str({ max: 2000 }),
				timestampMs: int({ min: 0 }),
			}),
			obj({ recorded: lit(true) }),
		),
		runDream: method(
			obj({
				days: opt(int({ min: 1, max: 30 })),
				force: opt(bool()),
				trigger: opt(oneOf("manual", "scheduled")),
			}),
			obj({ run: DreamRunRecordSchema, status: DreamStatusSchema }),
		),
	},
});
