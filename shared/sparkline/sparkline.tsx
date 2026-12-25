import styles from "./sparkline.module.css";

export type MeterTone = "neutral" | "cpu" | "ram" | "storage" | "io" | "gpu";

/** A decorative key placed next to a metric's text label. */
export function MeterSwatch({ tone }: { readonly tone: MeterTone }) {
	return <span aria-hidden="true" className={`${styles.tone} ${styles.swatch}`} data-meter-tone={tone} />;
}

/** Decorative geometry. The caller supplies the metric name and accessible reading. */
export function Sparkline({
	width,
	height,
	strokePath,
	areaPath,
	secondaryDashedPath,
	tone,
	severity,
}: {
	readonly tone?: MeterTone;
	readonly severity?: "normal" | "warning" | "critical" | undefined;
	readonly width: number;
	readonly height: number;
	readonly strokePath: string;
	readonly areaPath?: string;
	readonly secondaryDashedPath?: string | undefined;
}) {
	const midY = height - 1;
	return (
		<svg
			aria-hidden="true"
			className={`${styles.spark} ${styles.tone}`}
			data-meter-tone={tone}
			data-meter-severity={severity}
			preserveAspectRatio="none"
			viewBox={`0 0 ${width} ${height}`}
		>
			<line
				className={styles.sparkBaseline}
				vectorEffect="non-scaling-stroke"
				x1={0}
				x2={width}
				y1={midY}
				y2={midY}
			/>
			{areaPath ? <path className={styles.sparkArea} d={areaPath} /> : null}
			{strokePath ? <path className={styles.sparkLine} d={strokePath} vectorEffect="non-scaling-stroke" /> : null}
			{secondaryDashedPath ? (
				<path className={styles.sparkLineSecondary} d={secondaryDashedPath} vectorEffect="non-scaling-stroke" />
			) : null}
		</svg>
	);
}
