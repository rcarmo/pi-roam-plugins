// Theme-native 7-day SVG charts, per-instance small multiples, and exact breakdown tables for `rcarmo.telemetry`.
// Derives all series and caching colours from Pi Roam's active `--semantic-color-*` theme variables and extrapolates
// additional series via perceptual `color-mix(in oklch, ...)` chords — zero hardcoded hex colours.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useId, useMemo, useState } from "react";
import type { TelemetryWeekly, WeeklyDayBucket, WeeklyInstanceSummary, WeeklyModelSeries } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./telemetry.module.css";

const THEME_SEEDS = [
	"var(--semantic-color-background-fill-data-viz-100, var(--semantic-color-background-fill-primary, rgb(47 129 247)))",
	"var(--semantic-color-background-fill-data-viz-200, var(--semantic-color-text-positive, rgb(45 164 78)))",
	"var(--semantic-color-background-fill-data-viz-300, var(--semantic-color-text-warning, rgb(210 153 34)))",
	"var(--semantic-color-background-fill-data-viz-500, var(--semantic-color-text-code-keyword, rgb(148 113 245)))",
	"var(--semantic-color-background-fill-data-viz-600, var(--semantic-color-text-code-type, rgb(57 197 207)))",
	"var(--semantic-color-background-fill-data-viz-400, var(--semantic-color-text-negative, rgb(229 83 75)))",
	"var(--semantic-color-text-code-function, var(--semantic-color-text-information, rgb(32 166 179)))",
	"var(--semantic-color-text-code-number, var(--semantic-color-background-fill-data-viz-300, rgb(224 122 95)))",
] as const;

const THEME_SEED_COUNT = THEME_SEEDS.length;
const THEME_SURFACE = "var(--semantic-color-background-surface, rgb(24 28 32))";
const THEME_INK = "var(--semantic-color-text-primary, rgb(230 237 243))";

/** Preferred theme seed slot (0..7) for common model stems so recurring models keep familiar relative roles. */
const PREFERRED_MODEL_SLOT: Readonly<Record<string, number>> = {
	"gpt-6-2-sol": 0,
	"gpt-6-1-sol": 6,
	"gpt-5-6-sol": 0,
	"gpt-5-6-sol-fast": 0,
	"gemini-4-carbon": 1,
	"gpt-6-3-astra": 2,
	"gpt-6-astra": 2,
	"mai-code-2": 3,
	"gpt-6-1-terra": 4,
	"gpt-5-6-terra": 4,
	"claude-opus-5-5": 5,
	"claude-opus-4-6": 5,
	"claude-sonnet-4-6": 5,
	"deepseek-v4-1-flash": 6,
	"kimi-k3-1-pro": 7,
	"gpt-5-4": 2,
	"gpt-5-4-mini": 4,
};

export const CACHE_COLORS = {
	cacheRead: `color-mix(in oklch, ${THEME_SEEDS[1]} 84%, ${THEME_SURFACE})`,
	cacheWrite: `color-mix(in oklch, ${THEME_SEEDS[0]} 52%, ${THEME_SURFACE})`,
	uncachedInput: `color-mix(in oklch, ${THEME_SEEDS[2]} 84%, ${THEME_SURFACE})`,
} as const;

const intFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const compactFmt = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const compactAxisFmt = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const usdFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

export function fmtCompact(n: number, axis = false): string {
	if (!Number.isFinite(n) || n === 0) return "0";
	if (Math.abs(n) < 1_000) return intFmt.format(Math.round(n));
	return (axis ? compactAxisFmt : compactFmt).format(n);
}

export function fmtInt(n: number): string {
	return intFmt.format(Math.round(n));
}

export function fmtPct(n: number | null, digits = 1): string {
	if (n === null || !Number.isFinite(n)) return "N/A";
	return `${n.toFixed(digits)}%`;
}

export function fmtUsd(n: number): string {
	if (n > 0 && n < 0.01) return "<$0.01";
	return usdFmt.format(n);
}

export function niceScale(maxValue: number, targetSteps = 4): { max: number; step: number; ticks: number[] } {
	const safeMax = Math.max(maxValue * 1.02, 1);
	const raw = safeMax / targetSteps;
	const mag = 10 ** Math.floor(Math.log10(raw));
	const norm = raw / mag;
	const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
	const step = Math.max(1, Math.round(niceNorm * mag));
	const max = Math.ceil(safeMax / step) * step;
	const ticks: number[] = [];
	for (let v = 0; v <= max + step * 0.1; v += step) {
		ticks.push(v);
	}
	return { max, step, ticks };
}

function hashString(input: string): number {
	let hash = 0;
	for (let i = 0; i < input.length; i++) {
		hash = (Math.imul(hash, 31) + input.charCodeAt(i)) >>> 0;
	}
	return hash;
}

/**
 * Extrapolates an unlimited sequence of theme-coherent CSS colours from `--telemetry-seed-0..7`,
 * `--semantic-color-text-primary`, and `--semantic-color-background-surface` in perceptual `oklch` space.
 */
export function extrapolateThemeColor(slot: number): string {
	const base = ((slot % THEME_SEED_COUNT) + THEME_SEED_COUNT) % THEME_SEED_COUNT;
	const ring = Math.floor(Math.max(0, slot) / THEME_SEED_COUNT);
	const seed = THEME_SEEDS[base]!;

	if (ring === 0) {
		return `color-mix(in oklch, ${seed} 85%, ${THEME_SURFACE})`;
	}
	// Extrapolate extra series by rotating hue in perceptual OKLCH while preserving the theme's own
	// lightness & chroma, and stepping surface/ink blend so monochrome themes (chroma = 0) stay distinct too.
	const hueShift = Math.round((ring * 137.5 + base * 17) % 360);
	const rotated = `oklch(from ${seed} l c calc(h + ${hueShift}))`;
	const anchor = ring % 2 === 1 ? THEME_SURFACE : THEME_INK;
	const keep = ring === 1 ? 84 : Math.max(66, 82 - ring * 4);
	return `color-mix(in oklch, ${rotated} ${keep}%, ${anchor})`;
}

/** Assigns a unique, deterministic theme-extrapolated CSS colour to every `(provider, model)` route. */
export function assignRouteColors(series: readonly WeeklyModelSeries[]): ReadonlyMap<string, string> {
	const claimedSlots = new Set<number>();
	const result = new Map<string, string>();

	for (const item of series) {
		const routeKey = `${item.provider}/${item.model}`;
		const modelStem = item.model.toLowerCase().replace(/[_.]/g, "-");
		const preferred = PREFERRED_MODEL_SLOT[modelStem];
		const startBase = preferred ?? hashString(routeKey) % THEME_SEED_COUNT;

		let chosenSlot = startBase;
		// First try unclaimed primary seeds if no explicit model preference collided, else extrapolate outward by ring.
		if (claimedSlots.has(chosenSlot)) {
			let foundFreePrimary = -1;
			if (preferred === undefined) {
				for (let offset = 1; offset < THEME_SEED_COUNT; offset++) {
					const candidate = (startBase + offset) % THEME_SEED_COUNT;
					if (!claimedSlots.has(candidate)) {
						foundFreePrimary = candidate;
						break;
					}
				}
			}
			if (foundFreePrimary !== -1) {
				chosenSlot = foundFreePrimary;
			} else {
				let ring = 1;
				while (claimedSlots.has(startBase + ring * THEME_SEED_COUNT)) {
					ring += 1;
				}
				chosenSlot = startBase + ring * THEME_SEED_COUNT;
			}
		}

		claimedSlots.add(chosenSlot);
		result.set(routeKey, extrapolateThemeColor(chosenSlot));
	}

	return result;
}

function dayShortLabel(day: WeeklyDayBucket, dayOnly = false): string {
	return `${dayOnly ? day.day.slice(8) : day.day.slice(5)}${day.partial ? "*" : ""}`;
}

function InstanceMiniTokenPanel({
	instance,
	days,
	miniMax,
	colors,
	hoveredRoute,
}: {
	readonly instance: WeeklyInstanceSummary;
	readonly days: readonly WeeklyDayBucket[];
	readonly miniMax: number;
	readonly colors: ReadonlyMap<string, string>;
	readonly hoveredRoute: string | null;
}) {
	const w = 224;
	const h = 104;
	const left = 36;
	const right = 6;
	const top = 8;
	const plotW = w - left - right;
	const plotH = 74;
	const bottom = top + plotH;
	const stride = plotW / days.length;
	const barW = Math.round(stride * 0.6);

	return (
		<div className={styles.miniPanel} data-telemetry-instance-panel={instance.id}>
			<div className={styles.miniHeader}>
				<span className={styles.miniName} title={instance.id}>
					{instance.id}
				</span>
				<span className={styles.miniValue} title={`${fmtInt(instance.total)} tokens`}>
					{fmtCompact(instance.total)}
				</span>
			</div>
			<svg
				aria-label={`${instance.id} 7-day tokens`}
				className={styles.miniSvg}
				role="img"
				viewBox={`0 0 ${w} ${h}`}
			>
				{[0, miniMax / 2, miniMax].map((tick) => {
					const y = bottom - (tick / miniMax) * plotH;
					return (
						<g key={tick}>
							<line
								className={tick === 0 ? styles.axisLine : styles.gridLine}
								x1={left - 2}
								x2={left + plotW}
								y1={y}
								y2={y}
							/>
							{tick === 0 || tick === miniMax ? (
								<text className={styles.miniAxisLabel} textAnchor="end" x={left - 4} y={y + 3}>
									{fmtCompact(tick, true)}
								</text>
							) : null}
						</g>
					);
				})}
				{days.map((day, dIdx) => {
					const colX = left + dIdx * stride;
					const barX = colX + (stride - barW) / 2;
					const cx = colX + stride / 2;
					const observed = instance.observedDays[dIdx] ?? false;
					let acc = 0;

					return (
						<g key={day.day}>
							{day.partial ? (
								<rect className={styles.partialBand} height={plotH} width={stride} x={colX} y={top} />
							) : null}
							{observed ? (
								instance.byRoute.map((r) => {
									const val = r.dailyTokens[dIdx] ?? 0;
									if (val <= 0) return null;
									const prev = acc;
									acc += val;
									const yTop = Math.max(top, bottom - (acc / miniMax) * plotH);
									const yBot = bottom - (prev / miniMax) * plotH;
									const dimmed = hoveredRoute !== null && hoveredRoute !== r.routeKey;
									return (
										<rect
											fill={colors.get(r.routeKey) ?? extrapolateThemeColor(0)}
											height={Math.max(1, yBot - yTop)}
											key={r.routeKey}
											opacity={dimmed ? 0.25 : 1}
											width={barW}
											x={barX}
											y={yTop}
										>
											<title>{`${instance.id} · ${day.day} · ${r.routeKey}: ${fmtInt(val)}`}</title>
										</rect>
									);
								})
							) : (
								<text className={styles.miniGapMarker} textAnchor="middle" x={cx} y={top + plotH * 0.62}>
									?
								</text>
							)}
							<text className={styles.miniAxisLabel} textAnchor="middle" x={cx} y={bottom + 14}>
								{dayShortLabel(day, true)}
							</text>
						</g>
					);
				})}
			</svg>
		</div>
	);
}

function InstanceMiniCachePanel({
	instance,
	days,
}: {
	readonly instance: WeeklyInstanceSummary;
	readonly days: readonly WeeklyDayBucket[];
}) {
	const w = 224;
	const h = 100;
	const left = 32;
	const right = 8;
	const top = 10;
	const plotW = w - left - right;
	const plotH = 66;
	const bottom = top + plotH;
	const stride = plotW / days.length;

	let path = "";
	let prev = -2;
	days.forEach((_d, idx) => {
		const rate = instance.dailyHitRate[idx];
		if (rate === null || rate === undefined) return;
		const cx = left + idx * stride + stride / 2;
		const cy = bottom - (Math.max(0, Math.min(100, rate)) / 100) * plotH;
		path += `${prev === idx - 1 ? "L" : "M"}${cx.toFixed(1)} ${cy.toFixed(1)} `;
		prev = idx;
	});

	return (
		<div className={styles.miniPanel} data-telemetry-cache-panel={instance.id}>
			<div className={styles.miniHeader}>
				<span className={styles.miniName} title={instance.id}>
					{instance.id}
				</span>
				<span className={styles.miniValue}>{fmtPct(instance.hitRatePercent)}</span>
			</div>
			<div className={styles.miniSub}>
				{fmtCompact(instance.cacheRead)} cached / {fmtCompact(instance.promptTokens)} prompt
			</div>
			<svg
				aria-label={`${instance.id} 7-day cache hit rate`}
				className={styles.miniSvg}
				role="img"
				viewBox={`0 0 ${w} ${h}`}
			>
				{[0, 50, 100].map((pct) => {
					const y = bottom - (pct / 100) * plotH;
					return (
						<g key={pct}>
							<line
								className={pct === 0 ? styles.axisLine : styles.gridLine}
								x1={left - 2}
								x2={left + plotW}
								y1={y}
								y2={y}
							/>
							{pct !== 50 ? (
								<text className={styles.miniAxisLabel} textAnchor="end" x={left - 4} y={y + 3}>
									{pct}%
								</text>
							) : null}
						</g>
					);
				})}
				{path ? <path className={styles.rateLine} d={path.trim()} /> : null}
				{days.map((day, idx) => {
					const cx = left + idx * stride + stride / 2;
					const observed = instance.observedDays[idx] ?? false;
					const rate = instance.dailyHitRate[idx] ?? null;
					const cy = rate === null ? null : bottom - (Math.max(0, Math.min(100, rate)) / 100) * plotH;
					return (
						<g key={day.day}>
							{cy !== null ? (
								<circle className={styles.ratePoint} cx={cx} cy={cy} r={2.6}>
									<title>{`${instance.id} · ${day.day}: ${fmtPct(rate)}`}</title>
								</circle>
							) : !observed ? (
								<text className={styles.miniGapMarker} textAnchor="middle" x={cx} y={top + plotH * 0.62}>
									?
								</text>
							) : null}
							<text className={styles.miniAxisLabel} textAnchor="middle" x={cx} y={bottom + 14}>
								{dayShortLabel(day, true)}
							</text>
						</g>
					);
				})}
			</svg>
		</div>
	);
}

export function WeeklyTokenChart({ weekly }: { readonly weekly: TelemetryWeekly }) {
	const { t } = useMessages(messages);
	const titleId = useId();
	const descId = useId();
	const [hoveredRoute, setHoveredRoute] = useState<string | null>(null);

	const colors = useMemo(() => assignRouteColors(weekly.series), [weekly.series]);
	const maxDailyTokens = useMemo(() => Math.max(0, ...weekly.days.map((d) => d.total)), [weekly.days]);
	const yScale = useMemo(() => niceScale(maxDailyTokens, 4), [maxDailyTokens]);
	const miniScale = useMemo(() => {
		const maxInstDay = Math.max(0, ...weekly.instances.flatMap((inst) => inst.dailyTokens));
		return niceScale(maxInstDay, 3);
	}, [weekly.instances]);

	const width = 480;
	const height = 200;
	const left = 50;
	const right = 10;
	const top = 24;
	const plotW = width - left - right;
	const plotH = 142;
	const bottom = top + plotH;
	const stride = plotW / weekly.days.length;
	const barW = Math.round(stride * 0.58);

	const showInstancePanels = weekly.scope === "all" && weekly.instances.length > 0;

	return (
		<section className={styles.chartCard} data-telemetry-chart="tokens">
			<header className={styles.chartHeader}>
				<div className={styles.chartTitleRow}>
					<h3 className={styles.chartTitle}>{t("tokensChartTitle")}</h3>
					<span className={styles.chartWindow}>
						{weekly.startDate} – {weekly.endDate} · UTC
					</span>
				</div>
				<div className={styles.kpiRow}>
					<span
						className={styles.kpiPrimary}
						data-telemetry-total-tokens=""
						title={`${fmtInt(weekly.totals.total)} tokens`}
					>
						{fmtCompact(weekly.totals.total)} tokens
					</span>
					<span className={styles.kpiSecondary}>
						{weekly.instances.length} {weekly.instances.length === 1 ? "instance" : "instances"} ·{" "}
						{weekly.series.length} {weekly.series.length === 1 ? "route" : "routes"} ·{" "}
						{fmtCompact(weekly.totals.batches, true)} batches
						{weekly.totals.cost > 0 ? ` · ${fmtUsd(weekly.totals.cost)}` : ""}
					</span>
				</div>
			</header>

			<svg
				aria-describedby={descId}
				aria-labelledby={titleId}
				className={styles.chartSvg}
				role="img"
				viewBox={`0 0 ${width} ${height}`}
			>
				<title id={titleId}>{`${t("tokensChartTitle")} (${weekly.startDate} to ${weekly.endDate} UTC)`}</title>
				<desc id={descId}>
					{`${fmtInt(weekly.totals.total)} exported tokens across ${weekly.instances.length} instances and ${weekly.series.length} provider/model routes. Days without exported batches are marked unknown with a question mark.`}
				</desc>

				{yScale.ticks.map((tick) => {
					const y = bottom - (tick / yScale.max) * plotH;
					return (
						<g key={tick}>
							<line
								className={tick === 0 ? styles.axisLine : styles.gridLine}
								x1={left - 3}
								x2={left + plotW}
								y1={y}
								y2={y}
							/>
							<text className={styles.axisLabel} textAnchor="end" x={left - 6} y={y + 3.5}>
								{fmtCompact(tick, true)}
							</text>
						</g>
					);
				})}

				{weekly.days.map((day, dayIdx) => {
					const colX = left + dayIdx * stride;
					const barX = colX + (stride - barW) / 2;
					const centerX = colX + stride / 2;
					let accTokens = 0;

					return (
						<g key={day.day}>
							{day.partial ? (
								<rect className={styles.partialBand} height={plotH} width={stride} x={colX} y={top} />
							) : null}

							{day.observed ? (
								<>
									{weekly.series.map((route) => {
										const routeKey = `${route.provider}/${route.model}`;
										const value = route.dailyTokens[dayIdx] ?? 0;
										if (value <= 0) return null;
										const prevAcc = accTokens;
										accTokens += value;
										const yTop = Math.max(top, bottom - (accTokens / yScale.max) * plotH);
										const yBottom = bottom - (prevAcc / yScale.max) * plotH;
										const h = Math.max(1, yBottom - yTop);
										const dimmed = hoveredRoute !== null && hoveredRoute !== routeKey;
										return (
											<rect
												className={styles.barSegment}
												fill={colors.get(routeKey) ?? extrapolateThemeColor(0)}
												height={h}
												key={routeKey}
												opacity={dimmed ? 0.25 : 1}
												width={barW}
												x={barX}
												y={yTop}
											>
												<title>{`${day.day} · ${route.provider} / ${route.model}: ${fmtInt(value)} tokens`}</title>
											</rect>
										);
									})}
									{accTokens > 0 ? (
										<text
											className={styles.barTopLabel}
											textAnchor="middle"
											x={centerX}
											y={Math.max(13, bottom - (accTokens / yScale.max) * plotH - 5)}
										>
											{fmtCompact(accTokens, true)}
										</text>
									) : null}
								</>
							) : (
								<text className={styles.gapMarker} textAnchor="middle" x={centerX} y={top + plotH * 0.58}>
									?
								</text>
							)}

							<line className={styles.tickLine} x1={centerX} x2={centerX} y1={bottom} y2={bottom + 4} />
							<text className={styles.axisLabel} textAnchor="middle" x={centerX} y={bottom + 17}>
								{dayShortLabel(day)}
							</text>
						</g>
					);
				})}
			</svg>

			{weekly.series.length === 0 ? (
				<p className={styles.emptyNote} data-telemetry-empty="">
					{t("noBatchesYet")}
				</p>
			) : (
				<>
					<div className={styles.swatchGrid}>
						{weekly.series.slice(0, 12).map((route) => {
							const routeKey = `${route.provider}/${route.model}`;
							return (
								<button
									className={styles.swatchBtn}
									data-telemetry-swatch={routeKey}
									key={routeKey}
									onBlur={() => setHoveredRoute(null)}
									onFocus={() => setHoveredRoute(routeKey)}
									onMouseEnter={() => setHoveredRoute(routeKey)}
									onMouseLeave={() => setHoveredRoute(null)}
									title={`${route.provider} / ${route.model}: ${fmtInt(route.total)} tokens`}
									type="button"
								>
									<span
										aria-hidden="true"
										className={styles.swatch}
										style={{ backgroundColor: colors.get(routeKey) }}
									/>
									<span className={styles.swatchText}>
										{route.provider}/{route.model}
									</span>
									<strong className={styles.legendValue}>{fmtCompact(route.total, true)}</strong>
								</button>
							);
						})}
					</div>

					{showInstancePanels ? (
						<div className={styles.subSection}>
							<div className={styles.subSectionHeader}>
								<span className={styles.subSectionTitle}>{t("perInstanceTokensHeading")}</span>
								<span className={styles.subSectionMeta}>
									Shared scale: 0–{fmtCompact(miniScale.max, true)}/day
								</span>
							</div>
							<div className={styles.miniGrid} data-telemetry-instance-grid="tokens">
								{weekly.instances.map((inst) => (
									<InstanceMiniTokenPanel
										colors={colors}
										days={weekly.days}
										hoveredRoute={hoveredRoute}
										instance={inst}
										key={inst.id}
										miniMax={miniScale.max}
									/>
								))}
							</div>
						</div>
					) : null}

					<details className={styles.detailsFold} open={weekly.series.length <= 8}>
						<summary className={styles.detailsSummary}>
							{t("routeBreakdownSummary")} ({weekly.series.length})
						</summary>
						<div className={styles.tableWrap}>
							<table className={styles.dataTable} data-telemetry-tokens-table="">
								<thead>
									<tr>
										<th scope="col">Provider / Model</th>
										<th className={styles.numCol} scope="col">
											Input
										</th>
										<th className={styles.numCol} scope="col">
											Output
										</th>
										<th className={styles.numCol} scope="col">
											Cached
										</th>
										<th className={styles.numCol} scope="col">
											Total
										</th>
										<th className={styles.numCol} scope="col">
											Share
										</th>
									</tr>
								</thead>
								<tbody>
									{weekly.series.map((route) => {
										const routeKey = `${route.provider}/${route.model}`;
										const share = weekly.totals.total > 0 ? (100 * route.total) / weekly.totals.total : 0;
										return (
											<tr className={styles.tableRow} data-telemetry-route={routeKey} key={routeKey}>
												<td className={styles.routeCell}>
													<button
														className={styles.routeBtn}
														onBlur={() => setHoveredRoute(null)}
														onFocus={() => setHoveredRoute(routeKey)}
														onMouseEnter={() => setHoveredRoute(routeKey)}
														onMouseLeave={() => setHoveredRoute(null)}
														type="button"
													>
														<span
															aria-hidden="true"
															className={styles.swatch}
															style={{ backgroundColor: colors.get(routeKey) }}
														/>
														<span className={styles.providerName}>{route.provider}</span>
														<span className={styles.routeSlash}>/</span>
														<span className={styles.modelName}>{route.model}</span>
													</button>
												</td>
												<td className={styles.numCol} title={fmtInt(route.input)}>
													{fmtCompact(route.input, true)}
												</td>
												<td className={styles.numCol} title={fmtInt(route.output)}>
													{fmtCompact(route.output, true)}
												</td>
												<td className={styles.numCol} title={fmtInt(route.cacheRead)}>
													{fmtCompact(route.cacheRead, true)}
												</td>
												<td className={`${styles.numCol} ${styles.numStrong}`} title={fmtInt(route.total)}>
													{fmtCompact(route.total, true)}
												</td>
												<td className={styles.numCol}>{share.toFixed(1)}%</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
					</details>
				</>
			)}
		</section>
	);
}

export function WeeklyCachingChart({ weekly }: { readonly weekly: TelemetryWeekly }) {
	const { t } = useMessages(messages);
	const titleId = useId();
	const descId = useId();

	const maxPrompt = useMemo(() => Math.max(0, ...weekly.days.map((d) => d.promptTokens)), [weekly.days]);
	const yScale = useMemo(() => niceScale(maxPrompt, 3), [maxPrompt]);

	const width = 480;
	const height = 262;
	const left = 50;
	const right = 10;
	const plotW = width - left - right;
	const barTop = 24;
	const barPlotH = 112;
	const barBottom = barTop + barPlotH;
	const rateTop = 168;
	const ratePlotH = 56;
	const rateBottom = rateTop + ratePlotH;
	const stride = plotW / weekly.days.length;
	const barW = Math.round(stride * 0.58);

	let ratePath = "";
	let prevConnected = -2;
	weekly.days.forEach((day, idx) => {
		if (!day.observed || day.hitRatePercent === null) return;
		const cx = left + idx * stride + stride / 2;
		const cy = rateBottom - (Math.max(0, Math.min(100, day.hitRatePercent)) / 100) * ratePlotH;
		ratePath += `${prevConnected === idx - 1 ? "L" : "M"}${cx.toFixed(1)} ${cy.toFixed(1)} `;
		prevConnected = idx;
	});

	const hasIncompleteCacheReporting =
		weekly.totals.batches > 0 && weekly.totals.cacheReportedBatches < weekly.totals.batches;
	const showInstancePanels = weekly.scope === "all" && weekly.instances.length > 0;

	const promptCategories = [
		{ key: "cacheRead", label: "Cache reads", color: CACHE_COLORS.cacheRead, value: weekly.totals.cacheRead },
		{ key: "cacheWrite", label: "Cache writes", color: CACHE_COLORS.cacheWrite, value: weekly.totals.cacheWrite },
		{ key: "input", label: "Uncached input", color: CACHE_COLORS.uncachedInput, value: weekly.totals.input },
	] as const;

	return (
		<section className={styles.chartCard} data-telemetry-chart="caching">
			<header className={styles.chartHeader}>
				<div className={styles.chartTitleRow}>
					<h3 className={styles.chartTitle}>{t("cachingChartTitle")}</h3>
					<span className={styles.chartWindow}>
						{weekly.startDate} – {weekly.endDate} · UTC
					</span>
				</div>
				<div className={styles.kpiRow}>
					<span className={styles.kpiPrimary} data-telemetry-hit-rate="">
						{fmtPct(weekly.totals.hitRatePercent)} hit rate
					</span>
					<span className={styles.kpiSecondary}>
						{fmtCompact(weekly.totals.cacheRead)} cached / {fmtCompact(weekly.totals.promptTokens)} prompt
					</span>
				</div>
			</header>

			<svg
				aria-describedby={descId}
				aria-labelledby={titleId}
				className={styles.chartSvg}
				role="img"
				viewBox={`0 0 ${width} ${height}`}
			>
				<title id={titleId}>{`${t("cachingChartTitle")} (${weekly.startDate} to ${weekly.endDate} UTC)`}</title>
				<desc id={descId}>
					{`${fmtPct(weekly.totals.hitRatePercent)} weekly prompt-cache hit rate (${fmtInt(weekly.totals.cacheRead)} cache reads out of ${fmtInt(weekly.totals.promptTokens)} prompt tokens). Unobserved days are marked unknown.`}
				</desc>

				{yScale.ticks.map((tick) => {
					const y = barBottom - (tick / yScale.max) * barPlotH;
					return (
						<g key={`p-${tick}`}>
							<line
								className={tick === 0 ? styles.axisLine : styles.gridLine}
								x1={left - 3}
								x2={left + plotW}
								y1={y}
								y2={y}
							/>
							<text className={styles.axisLabel} textAnchor="end" x={left - 6} y={y + 3.5}>
								{fmtCompact(tick, true)}
							</text>
						</g>
					);
				})}

				{weekly.days.map((day, idx) => {
					const colX = left + idx * stride;
					const barX = colX + (stride - barW) / 2;
					const centerX = colX + stride / 2;
					const segments = [
						{ key: "cacheRead", label: "Cache reads", color: CACHE_COLORS.cacheRead, val: day.cacheRead },
						{ key: "cacheWrite", label: "Cache writes", color: CACHE_COLORS.cacheWrite, val: day.cacheWrite },
						{ key: "input", label: "Uncached input", color: CACHE_COLORS.uncachedInput, val: day.input },
					];
					let acc = 0;

					return (
						<g key={day.day}>
							{day.partial ? (
								<>
									<rect className={styles.partialBand} height={barPlotH} width={stride} x={colX} y={barTop} />
									<rect
										className={styles.partialBand}
										height={ratePlotH}
										width={stride}
										x={colX}
										y={rateTop}
									/>
								</>
							) : null}

							{day.observed ? (
								<>
									{segments.map((seg) => {
										if (seg.val <= 0) return null;
										const prev = acc;
										acc += seg.val;
										const yTop = Math.max(barTop, barBottom - (acc / yScale.max) * barPlotH);
										const yBot = barBottom - (prev / yScale.max) * barPlotH;
										return (
											<rect
												className={styles.barSegment}
												fill={seg.color}
												height={Math.max(1, yBot - yTop)}
												key={seg.key}
												width={barW}
												x={barX}
												y={yTop}
											>
												<title>{`${day.day} · ${seg.label}: ${fmtInt(seg.val)} tokens`}</title>
											</rect>
										);
									})}
									{day.hitRatePercent !== null ? (
										<text
											className={styles.barTopLabel}
											textAnchor="middle"
											x={centerX}
											y={Math.max(13, barBottom - (acc / yScale.max) * barPlotH - 5)}
										>
											{fmtPct(day.hitRatePercent, 0)}
										</text>
									) : null}
								</>
							) : (
								<text className={styles.gapMarker} textAnchor="middle" x={centerX} y={barTop + barPlotH * 0.58}>
									?
								</text>
							)}
						</g>
					);
				})}

				<text className={styles.stripTitle} x={left} y={rateTop - 10}>
					Daily hit rate (0–100% · gaps = no exported batches)
				</text>

				{[0, 50, 100].map((pct) => {
					const y = rateBottom - (pct / 100) * ratePlotH;
					return (
						<g key={`r-${pct}`}>
							<line
								className={pct === 0 ? styles.axisLine : styles.gridLine}
								x1={left - 3}
								x2={left + plotW}
								y1={y}
								y2={y}
							/>
							<text className={styles.axisLabel} textAnchor="end" x={left - 6} y={y + 3.5}>
								{pct}%
							</text>
						</g>
					);
				})}

				{ratePath ? <path className={styles.rateLine} d={ratePath.trim()} /> : null}

				{weekly.days.map((day, idx) => {
					const centerX = left + idx * stride + stride / 2;
					const rateY =
						day.observed && day.hitRatePercent !== null
							? rateBottom - (Math.max(0, Math.min(100, day.hitRatePercent)) / 100) * ratePlotH
							: null;
					return (
						<g key={`x-${day.day}`}>
							{rateY !== null ? (
								<circle className={styles.ratePoint} cx={centerX} cy={rateY} r={3.2}>
									<title>
										{`${day.day}: ${fmtPct(day.hitRatePercent)} (${fmtInt(day.cacheRead)} / ${fmtInt(day.promptTokens)} prompt tokens)`}
									</title>
								</circle>
							) : null}
							<line className={styles.tickLine} x1={centerX} x2={centerX} y1={rateBottom} y2={rateBottom + 4} />
							<text className={styles.axisLabel} textAnchor="middle" x={centerX} y={rateBottom + 17}>
								{dayShortLabel(day)}
							</text>
						</g>
					);
				})}
			</svg>

			<div className={styles.legendRow}>
				{promptCategories.map((cat) => (
					<span className={styles.legendItem} key={cat.key}>
						<span aria-hidden="true" className={styles.swatch} style={{ backgroundColor: cat.color }} />
						<span>{cat.label}</span>
						<strong className={styles.legendValue} title={fmtInt(cat.value)}>
							{fmtCompact(cat.value, true)}
						</strong>
					</span>
				))}
			</div>

			{hasIncompleteCacheReporting ? <p className={styles.warnNote}>{t("underreportedCacheWarning")}</p> : null}

			{showInstancePanels ? (
				<div className={styles.subSection}>
					<div className={styles.subSectionHeader}>
						<span className={styles.subSectionTitle}>{t("perInstanceCachingHeading")}</span>
						<span className={styles.subSectionMeta}>Shared 0–100% scale</span>
					</div>
					<div className={styles.miniGrid} data-telemetry-instance-grid="caching">
						{weekly.instances.map((inst) => (
							<InstanceMiniCachePanel days={weekly.days} instance={inst} key={inst.id} />
						))}
					</div>
				</div>
			) : null}

			<details className={styles.detailsFold}>
				<summary className={styles.detailsSummary}>{t("dailyBreakdownSummary")}</summary>
				<div className={styles.tableWrap}>
					<table className={styles.dataTable} data-telemetry-caching-table="">
						<thead>
							<tr>
								<th scope="col">UTC day</th>
								<th className={styles.numCol} scope="col">
									Prompt
								</th>
								<th className={styles.numCol} scope="col">
									Cache read
								</th>
								<th className={styles.numCol} scope="col">
									Cache write
								</th>
								<th className={styles.numCol} scope="col">
									Uncached
								</th>
								<th className={styles.numCol} scope="col">
									Hit %
								</th>
							</tr>
						</thead>
						<tbody>
							{weekly.days.map((day) => (
								<tr className={styles.tableRow} key={day.day}>
									<td>{dayShortLabel(day)}</td>
									<td className={styles.numCol} title={day.observed ? fmtInt(day.promptTokens) : "No batches"}>
										{day.observed ? fmtCompact(day.promptTokens, true) : "—"}
									</td>
									<td className={styles.numCol} title={day.observed ? fmtInt(day.cacheRead) : "No batches"}>
										{day.observed ? fmtCompact(day.cacheRead, true) : "—"}
									</td>
									<td className={styles.numCol} title={day.observed ? fmtInt(day.cacheWrite) : "No batches"}>
										{day.observed ? fmtCompact(day.cacheWrite, true) : "—"}
									</td>
									<td className={styles.numCol} title={day.observed ? fmtInt(day.input) : "No batches"}>
										{day.observed ? fmtCompact(day.input, true) : "—"}
									</td>
									<td className={`${styles.numCol} ${styles.numStrong}`}>
										{day.observed ? fmtPct(day.hitRatePercent) : "—"}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</details>
		</section>
	);
}
