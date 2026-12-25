import { type Access, PageConnection, useAction, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useEffectEvent } from "react";
import type { Look, MapKind } from "./contract.ts";

export type MapRead = Access<typeof MapKind.contract, "read">;

/** Keep cursor traffic (and the action's pending renders) separate from the map and its editor. */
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
		// Coalesce movement and view changes. Reconnect starts a fresh lease immediately.
		publish();
		const timer = setInterval(publish, 100);
		return () => clearInterval(timer);
	}, [read, tab, overlap, connection]);
	useEffect(
		() => () => {
			void overlap((ctx) => read.leave({ tab }, ctx));
		},
		[read, tab, overlap],
	);
	return null;
}
