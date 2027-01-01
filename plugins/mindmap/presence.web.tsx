import { type Caller, callerKeyOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	type Access,
	PageConnection,
	useAction,
	useEvents,
	useHeld,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
	type MindmapChangeRecord,
	type MindmapId,
	MindmapKind,
	type MindmapLook,
	type MindmapPoint,
	MindmapRoom,
	type MindmapRoomStateSnapshot,
	type MindmapViewer,
} from "./contract.ts";

export type MindmapRoomRead = Access<typeof MindmapRoom, "read"> | Access<typeof MindmapKind.contract, "read">;

const ROOM_READ_FIELDS = ["snapshot", "here", "activity"] as const;
const THING_READ_FIELDS = ["content", "here", "activity"] as const;
const LOOK_MS = 250;
const MOTION_MS = 33;
const STALE_CURSOR_MS = 10_000;

export interface HeardMindmapCursor {
	readonly who: Caller;
	readonly name: string;
	readonly cursor: MindmapPoint | null;
	readonly pulse: number | undefined;
	readonly revision: string;
	readonly at: number;
}

export function useMindmapRoom(
	params: { readonly workspace: WorkspaceId; readonly machine: MachineId; readonly path: string } | undefined,
	tabId: string,
	thing?: { readonly workspace: WorkspaceId; readonly thing: MindmapId },
) {
	const hold = useHeld(MindmapRoom, params, ROOM_READ_FIELDS);
	const nativeHold = useHeld(MindmapKind.contract, thing, THING_READ_FIELDS);
	const native = nativeHold.kind === "ready" ? nativeHold.held.can.read : undefined;
	const file = hold.kind === "ready" ? hold.held.can.read : undefined;
	const revision = native?.content.value.revision;
	const nativeSnapshot = useMemo(() => (revision ? { revision, valid: true } : undefined), [revision]);
	const roomSnapshot: Pick<NonNullable<MindmapRoomStateSnapshot>, "revision" | "valid"> | null | undefined = thing
		? (nativeSnapshot ?? (nativeHold.kind === "loading" ? undefined : null))
		: file?.snapshot.value;
	const read = native ?? file;
	const here: readonly MindmapViewer[] = read?.here.value ?? [];
	const activity: readonly MindmapChangeRecord[] = read?.activity.value ?? [];

	const me = here.find((v) => v.tab === tabId);
	const myIdentity = me ? callerKeyOf(me.by) : undefined;

	const connection = useRegistry(PageConnection);
	const motionAction = useAction(read);

	const pendingPointRef = useRef<{ readonly revision: string; readonly at: MindmapPoint | null } | undefined>(
		undefined,
	);
	const flushTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

	const flushPoint = useEffectEvent(() => {
		flushTimerRef.current = undefined;
		const pending = pendingPointRef.current;
		if (!pending) return;
		pendingPointRef.current = undefined;
		if (connection !== "connected" || !read) return;
		void motionAction.overlap((ctx) => read.point({ ...pending, tab: tabId }, ctx));
	});

	useEffect(
		() => () => {
			clearTimeout(flushTimerRef.current);
		},
		[],
	);

	const pointAt = useCallback((revision: string, at: MindmapPoint | null) => {
		pendingPointRef.current = { revision, at };
		if (at === null) {
			clearTimeout(flushTimerRef.current);
			flushPoint();
			return;
		}
		if (flushTimerRef.current === undefined) {
			flushPoint();
			flushTimerRef.current = setTimeout(flushPoint, MOTION_MS);
		}
	}, []);

	return {
		holdKind: thing ? nativeHold.kind : hold.kind,
		canEdit: thing
			? nativeHold.kind === "ready" && nativeHold.held.can.write !== undefined
			: hold.kind === "ready"
				? hold.held.can.edit !== undefined
				: undefined,
		read,
		roomSnapshot,
		here,
		activity,
		myIdentity,
		pointAt,
	};
}

export function useMindmapCursors(read: MindmapRoomRead, myTab: string) {
	const [heard, setHeard] = useState<ReadonlyMap<string, HeardMindmapCursor>>(() => new Map());

	useEvents(read?.motion, ({ value }) => {
		const identity = JSON.stringify([callerKeyOf(value.who), value.tab]);
		if (value.tab === myTab) return;
		setHeard((prev) => {
			const existing = prev.get(identity);
			if (value.at === null && existing?.revision !== value.revision) return prev;
			const next = new Map(prev);
			next.delete(identity);
			if (value.at === null) return next;
			if (next.size >= 128) next.delete(next.keys().next().value!);
			next.set(identity, {
				who: value.who,
				name: value.name,
				cursor: value.at,
				pulse: value.pulse ?? (existing?.revision === value.revision ? existing.pulse : undefined),
				revision: value.revision,
				at: Date.now(),
			});
			return next;
		});
	});

	useEffect(() => {
		const timer = setInterval(() => {
			const cutoff = Date.now() - STALE_CURSOR_MS;
			setHeard((prev) => {
				let expired = false;
				for (const item of prev.values()) {
					if (item.at < cutoff) {
						expired = true;
						break;
					}
				}
				if (!expired) return prev;
				const kept = new Map<string, HeardMindmapCursor>();
				for (const [k, item] of prev) {
					if (item.at >= cutoff) kept.set(k, item);
				}
				return kept;
			});
		}, 1_000);
		return () => clearInterval(timer);
	}, []);

	return heard;
}

/**
 * Isolated zero-DOM heartbeat component for publishing `look` and `leave` without re-rendering
 * the Mindmap canvas or active inline editors on every viewport/cursor pulse.
 */
export function MindmapPresencePublisher({
	read,
	tab,
	current,
}: {
	readonly read: MindmapRoomRead;
	readonly tab: string;
	readonly current: () => Omit<MindmapLook, "tab">;
}) {
	const { overlap } = useAction(read);
	const connection = useRegistry(PageConnection);
	const latest = useEffectEvent(current);

	useEffect(() => {
		if (connection !== "connected") return;
		let previousJson = "";
		let heartbeatDeadline = 0;

		function publish(): void {
			const payload: MindmapLook = { ...latest(), tab };
			const serialized = JSON.stringify(payload);
			const now = Date.now();
			if (serialized === previousJson && now < heartbeatDeadline) return;
			previousJson = serialized;
			heartbeatDeadline = now + 10_000;
			void overlap((ctx) => read.look(payload, ctx)).then((res) => {
				if (res.kind === "failed" && previousJson === serialized) {
					previousJson = "";
				}
			});
		}

		publish();
		const timer = setInterval(publish, LOOK_MS);
		return () => clearInterval(timer);
	}, [connection, overlap, read, tab]);

	useEffect(() => {
		function onLeave(): void {
			void overlap((ctx) => read.leave({ tab }, ctx));
		}
		window.addEventListener("pagehide", onLeave);
		return () => {
			window.removeEventListener("pagehide", onLeave);
			onLeave();
		};
	}, [overlap, read, tab]);

	return null;
}
