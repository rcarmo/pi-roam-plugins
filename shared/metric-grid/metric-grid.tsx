import { Stack } from "@earendil-works/elanor-react";
import type { ReactNode } from "react";
import styles from "./metric-grid.module.css";

export function MetricGrid({
	children,
	data,
}: {
	readonly children: ReactNode;
	readonly data?: Readonly<Record<`data-${string}`, string>>;
}) {
	return (
		<dl className={styles.grid} {...data}>
			{children}
		</dl>
	);
}

export function MetricCell({
	label,
	value,
	detail,
}: {
	readonly label: ReactNode;
	readonly value: ReactNode;
	readonly detail?: ReactNode;
}) {
	return (
		<Stack className={styles.cell} gap="xxSmall" align="stretch">
			<dt>{label}</dt>
			<dd className={styles.reading}>
				<span className={styles.value}>{value}</span>
				{detail == null ? null : <span className={styles.detail}>{detail}</span>}
			</dd>
		</Stack>
	);
}
