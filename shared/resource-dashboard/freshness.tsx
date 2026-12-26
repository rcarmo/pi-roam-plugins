import { Tooltip } from "@earendil-works/elanor-react";
import { useEffect, useState } from "react";
import styles from "./resource-dashboard.module.css";

const relativeTime = new Intl.RelativeTimeFormat(undefined, { style: "short" });

/** A relative label with an exact timestamp available on hover and keyboard focus. */
export function Freshness({
	at,
	staleAfterSeconds = Infinity,
	label,
}: {
	readonly at: number;
	readonly staleAfterSeconds?: number;
	readonly label: (age: string, stale: boolean) => string;
}) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 10000);
		return () => clearInterval(timer);
	}, []);
	const date = new Date(at);
	if (!Number.isFinite(date.valueOf())) return null;
	const seconds = Math.max(0, Math.floor((now - at) / 1000));
	const age =
		seconds < 60
			? relativeTime.format(-seconds, "second")
			: seconds < 3600
				? relativeTime.format(-Math.floor(seconds / 60), "minute")
				: seconds < 86400
					? relativeTime.format(-Math.floor(seconds / 3600), "hour")
					: relativeTime.format(-Math.floor(seconds / 86400), "day");
	const stale = seconds >= staleAfterSeconds;
	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={<time dateTime={date.toISOString()} className={stale ? styles.stale : styles.age} />}
				tabIndex={0}
			>
				{label(age, stale)}
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup role="tooltip">{date.toLocaleString()}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
