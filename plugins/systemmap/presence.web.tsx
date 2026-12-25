import { type Caller, callerKeyOf } from "@earendil-works/pi-roam/v1";
import { type Access, PageConnection, useAction, useEvents, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { SystemMapSpec } from "../../shared/system-map/schema.ts";
import type { Look, MapKind, Point } from "./contract.ts";

export type MapRead = Access<typeof MapKind.contract, "read">;

/** How often the view publishes its viewport and selection (`look`) at most, matching Canvas. */
const LOOK_MS = 250;
/** How often live cursor motion goes out at most (~30 fps, within the server's 60/s budget). */
const MOTION_MS = 33;
/** How long another viewer's streamed cursor stays without updates before falling back. */
const STALE_MS = 10_000;
/** How long an uncommitted staged edit preview remains visible if a walk disconnects mid-flight. */
const STAGE_STALE_MS = 4_000;

export type HeardCursor = { readonly who: Caller; readonly cursor: Point | null; readonly at: number };
export type StagedMap = {
	readonly by: string;
	readonly revision: number;
	readonly spec: SystemMapSpec;
	readonly at: number;
};

/** Stream live cursor coordinates and staged edit previews via the map's ephemeral `motion` channel. */
export function useLiveCursors(read: MapRead | undefined, myIdentity: string | undefined) {
	const connection = useRegistry(PageConnection);
	const motion = useAction(read);
	const [heard, setHeard] = useState<ReadonlyMap<string, HeardCursor>>(() => new Map());
	const [staged, setStaged] = useState<StagedMap | null>(null);

	useEvents(read?.motion, ({ value }) => {
		const key = callerKeyOf(value.who);
		if (value.stage !== undefined) {
			if (value.stage === null) {
				setStaged((cur) => (cur && cur.by === key ? null : cur));
			} else {
				setStaged({ by: key, revision: value.stage.revision, spec: value.stage.spec, at: Date.now() });
			}
		}
		if (value.at === undefined || key === myIdentity) return;
		const cursor = value.at;
		setHeard((now) => {
			const next = new Map(now);
			next.set(key, { who: value.who, cursor, at: Date.now() });
			return next;
		});
	});

	useEffect(() => {
		const timer = setInterval(() => {
			const nowTime = Date.now();
			setHeard((now) => {
				const cutoff = nowTime - STALE_MS;
				let expired = false;
				for (const one of now.values()) {
					if (one.at < cutoff) {
						expired = true;
						break;
					}
				}
				if (!expired) return now;
				const kept = new Map<string, HeardCursor>();
				for (const [key, one] of now) {
					if (one.at >= cutoff) kept.set(key, one);
				}
				return kept;
			});
			setStaged((cur) => (cur && nowTime - cur.at > STAGE_STALE_MS ? null : cur));
		}, 1_000);
		return () => clearInterval(timer);
	}, []);

	const pending = useRef<{ readonly has: boolean; readonly at: Point | null }>({ has: false, at: null });
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const flush = useEffectEvent(() => {
		timer.current = undefined;
		if (!pending.current.has) return;
		const at = pending.current.at;
		pending.current = { has: false, at: null };
		if (connection !== "connected" || read === undefined) return;
		void motion.overlap((ctx) => read.point(at, ctx));
	});

	useEffect(
		() => () => {
			clearTimeout(timer.current);
		},
		[],
	);

	const pointAt = useCallback((at: Point | null) => {
		pending.current = { has: true, at };
		if (at === null) {
			clearTimeout(timer.current);
			flush();
			return;
		}
		if (timer.current === undefined) {
			flush();
			timer.current = setTimeout(flush, MOTION_MS);
		}
	}, []);

	return { heard, staged, pointAt };
}

/** Keep look/viewport heartbeats (and the action's pending renders) separate from the map and its editor. */
export function Presence({ read, tab, current }: { read: MapRead; tab: string; current: () => Omit<Look, "tab"> }) {
	const { overlap } = useAction(read);
	const connection = useRegistry(PageConnection);
	const latest = useEffectEvent(current);
	useEffect(() => {
		if (connection !== "connected") return;
		let previous = "";
		let heartbeat = 0;
		function publish() {
			const look = { ...latest(), tab };
			const key = JSON.stringify(look);
			const now = Date.now();
			if (key === previous && now < heartbeat) return;
			previous = key;
			heartbeat = now + 10_000;
			void overlap((ctx) => read.look(look, ctx)).then((result) => {
				if (result.kind === "failed" && previous === key) previous = "";
			});
		}
		// Coalesce viewport and focus changes. Reconnect starts a fresh lease immediately.
		publish();
		const timer = setInterval(publish, LOOK_MS);
		return () => clearInterval(timer);
	}, [read, tab, overlap, connection]);
	useEffect(() => {
		function onLeave() {
			void overlap((ctx) => read.leave({ tab }, ctx));
		}
		window.addEventListener("pagehide", onLeave);
		return () => {
			window.removeEventListener("pagehide", onLeave);
			onLeave();
		};
	}, [read, tab, overlap]);
	return null;
}
