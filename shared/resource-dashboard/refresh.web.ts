import { type RefObject, useEffect, useEffectEvent } from "react";

/** Run one read after the preceding load settles. A hidden pane defers a due read until it is visible. */
export function useDashboardRefresh({
	interval,
	panel,
	busy,
	enabled,
	refresh,
}: {
	readonly interval: number;
	readonly panel: RefObject<HTMLElement | null>;
	readonly busy: boolean;
	readonly enabled: boolean;
	readonly refresh: () => void;
}) {
	const run = useEffectEvent(refresh);
	useEffect(() => {
		if (!enabled || busy || interval <= 0) return;
		const dueAt = Date.now() + interval;
		let fired = false;
		const check = () => {
			const element = panel.current;
			if (
				fired ||
				Date.now() < dueAt ||
				document.visibilityState === "hidden" ||
				!element?.getClientRects().length ||
				getComputedStyle(element).visibility === "hidden"
			)
				return;
			fired = true;
			run();
		};
		const timer = setTimeout(check, interval);
		document.addEventListener("visibilitychange", check);
		const observer = typeof ResizeObserver === "function" ? new ResizeObserver(check) : undefined;
		if (panel.current) observer?.observe(panel.current);
		return () => {
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", check);
			observer?.disconnect();
		};
	}, [busy, enabled, interval, panel]);
}
