import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { memo } from "react";
import { SparklineInspector } from "../../shared/sparkline/inspector.tsx";
import { sparklinePath } from "../../shared/sparkline/path.ts";
import { Sparkline } from "../../shared/sparkline/sparkline.tsx";
import type { Repo } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./tracker.module.css";

const metrics = ["stars", "issues", "pulls"] as const;
const width = 160,
	height = 24;
const format = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
export const History = memo(function History({ name, days }: Pick<Repo, "name" | "days">) {
	const { t } = useMessages(messages);
	const times = days.map((day) => day.day);
	const peak = Math.max(1, ...days.flatMap((d) => [d.issues ?? 0, d.pulls ?? 0]));
	return (
		<div className={styles.charts}>
			<small>{t("history")}</small>
			{metrics.map((key) => {
				const series = days.map((day) => day[key]);
				const values = series.filter((n) => n !== null);
				const min = key === "stars" ? Math.min(...values) : 0,
					max = key === "stars" ? Math.max(...values) : peak;
				const total =
					key === "stars"
						? series.at(-1)
						: values.length === series.length
							? values.reduce((a, b) => a + b, 0)
							: null;
				const label = t(key === "stars" ? "stars" : key === "issues" ? "openedIssues" : "openedPulls");
				const summary = `${label}: ${total ?? "—"} · ${t("scale", min, max)}`;
				return (
					<div key={key} className={styles.metric}>
						<div className={styles.reading}>
							<span>{t(key)}</span> <strong>{total == null ? "—" : format.format(total)}</strong>
						</div>
						<SparklineInspector
							label={t("inspect", name, label)}
							summary={summary}
							times={times}
							values={series}
							min={min}
							max={max}
							height={height}
							describe={(index) => {
								const day = days[index]!;
								const stamp = new Date(day.day).toISOString().slice(0, 10);
								const value = day[key];
								const note =
									value === null
										? t("missing")
										: key === "stars" && !day.observed
											? t("estimated")
											: index === days.length - 1
												? t("today")
												: null;
								const reading = `${label} · ${value ?? "—"}`;
								return {
									valueText: `${stamp} UTC · ${reading}${note ? ` · ${note}` : ""}`,
									tooltip: (
										<>
											<time dateTime={stamp}>{stamp} UTC</time>
											<strong>{reading}</strong>
											{note && <span>{note}</span>}
											<span>{t("scale", min, max)}</span>
										</>
									),
								};
							}}
						>
							<Sparkline
								width={width}
								height={height}
								strokePath={sparklinePath(series, width, height, { min, max })}
							/>
						</SparklineInspector>
					</div>
				);
			})}
		</div>
	);
});
