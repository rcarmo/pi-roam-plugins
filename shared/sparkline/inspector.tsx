import { Tooltip } from "@earendil-works/elanor-react";
import { type PointerEvent, type ReactNode, useId, useState } from "react";
import styles from "./inspector.module.css";
import { nearestBucket } from "./path.ts";

// Native range input for keyboard, touch and AT access to the same readings as pointer hover.
export function SparklineInspector({
	label,
	summary,
	times,
	values,
	min = 0,
	max,
	height,
	describe,
	children,
}: {
	label: string;
	summary: string;
	times: readonly number[];
	values: readonly (number | null)[];
	min?: number;
	max: number;
	height: number;
	describe: (index: number) => { valueText: string; tooltip: ReactNode };
	children: ReactNode;
}) {
	const id = useId();
	const [selectedBucket, setBucket] = useState(() =>
		Math.max(
			0,
			values.findLastIndex((v) => v !== null),
		),
	);
	const [open, setOpen] = useState(false);
	const [hovering, setHovering] = useState(false);
	const bucket = Math.max(0, Math.min(selectedBucket, times.length - 1));
	const time = times[bucket] ?? times[0] ?? 0;
	const reading = values[bucket];
	const { valueText, tooltip } = describe(bucket);
	const first = times[0] ?? time;
	const span = (times.at(-1) ?? time) - first;
	const position = span ? (time - first) / span : 0;
	// Use the sparkline's 1px vertical inset and clamp to its displayed scale.
	const fraction = reading == null ? null : max > min ? Math.max(0, Math.min(1, (reading - min) / (max - min))) : 0.5;
	const y = fraction === null ? null : (1 + (height - 2) * (1 - fraction)) / height;
	const pointAt = (event: PointerEvent<HTMLElement>) => {
		const { left, width } = event.currentTarget.getBoundingClientRect();
		if (width > 0) setBucket(nearestBucket(times, (event.clientX - left) / width));
	};
	return (
		<span className={styles.chartTrack}>
			{children}
			{hovering || open ? (
				<span
					aria-hidden="true"
					className={styles.chartCrosshair}
					data-sparkline-crosshair=""
					style={{ left: `${position * 100}%` }}
				>
					{y === null ? null : (
						<span className={styles.chartPoint} data-sparkline-point="" style={{ top: `${y * 100}%` }} />
					)}
				</span>
			) : null}
			<Tooltip.Root onOpenChange={setOpen} open={open} triggerId={id}>
				<Tooltip.Trigger
					id={id}
					closeOnClick={false}
					delay={200}
					render={
						<input
							aria-label={label}
							aria-description={summary}
							aria-valuetext={valueText}
							className={styles.chartInput}
							min={0}
							max={times.length - 1}
							onChange={(event) => {
								setBucket(event.currentTarget.valueAsNumber);
								setOpen(true);
							}}
							onPointerEnter={(event) => {
								if (event.pointerType === "touch") return;
								pointAt(event);
								setHovering(true);
							}}
							onPointerLeave={() => setHovering(false)}
							onPointerCancel={() => setHovering(false)}
							onPointerMove={(event) => {
								if (event.pointerType !== "touch") pointAt(event);
							}}
							onPointerUp={(event) => {
								pointAt(event);
								setOpen(true);
							}}
							type="range"
							value={bucket}
						/>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup className={styles.chartTooltip} role="tooltip">
							{tooltip}
						</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
		</span>
	);
}
