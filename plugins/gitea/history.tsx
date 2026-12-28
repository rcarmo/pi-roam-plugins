import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { type CSSProperties, memo } from "react";
import { SparklineInspector } from "../../shared/sparkline/inspector.tsx";
import { sparklinePath } from "../../shared/sparkline/path.ts";
import { Sparkline } from "../../shared/sparkline/sparkline.tsx";
import type { Repo } from "./contract.ts";
import type { ActivityDisplay } from "./display.tsx";
import { messages } from "./messages.ts";
import styles from "./tracker.module.css";

const shown = { stars: "stars", issues: "issues", pulls: "pulls", commits: "commitChart" } as const;
const readings = { stars: "stars", issues: "issues", pulls: "pulls", commits: "dailyCommits" } as const;
const labels = { stars: "stars", issues: "openedIssues", pulls: "openedPulls", commits: "dailyCommits" } as const;
const width = 160;
const height = 24;
const format = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
export const History = memo(function History({
	name,
	days,
	display,
}: Pick<Repo, "name" | "days"> & { display: ActivityDisplay }) {
	const { t } = useMessages(messages);
	const times = days.map((day) => day.day);
	const metrics = (["stars", "issues", "pulls", "commits"] as const).filter((key) => display[shown[key]]);
	if (!metrics.length) return null;
	const available = metrics.filter((key) =>
		key === "commits" ? days.length > 0 : days.some((day) => day[key] !== null && (key !== "stars" || day.observed)),
	);
	if (!available.length) return <small>{t("historyUnavailable")}</small>;
	const peak = Math.max(1, ...days.flatMap((day) => [day.issues ?? 0, day.pulls ?? 0]));
	// Commits usually outnumber issues and PRs; their own scale keeps the other charts readable.
	const commitPeak = Math.max(1, ...days.map((day) => day.commits ?? 0));
	return (
		<div
			className={styles.charts}
			data-metrics={available.length}
			style={{ "--metrics": available.length } as CSSProperties}
		>
			<small>{t("history")}</small>
			{available.map((key) => {
				const series = days.map((day) => (key === "stars" && !day.observed ? null : (day[key] ?? null)));
				const values = series.filter((n) => n !== null);
				const min = key === "stars" ? Math.min(...values) : 0;
				const max = key === "stars" ? Math.max(...values) : key === "commits" ? commitPeak : peak;
				const total =
					key === "stars"
						? series.at(-1)
						: values.length === series.length
							? values.reduce((a, b) => a + b, 0)
							: null;
				const label = t(labels[key]);
				const summary = `${label}: ${total ?? "—"} · ${t("scale", min, max)}`;
				return (
					<div key={key} className={styles.metric}>
						<div className={styles.reading}>
							<span>{t(readings[key])}</span> <strong>{total == null ? "—" : format.format(total)}</strong>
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
								const stamp = new Date(times[index]!).toISOString().slice(0, 10);
								const value = series[index];
								const note = value === null ? t("missing") : index === days.length - 1 ? t("today") : null;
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
