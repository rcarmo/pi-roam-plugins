// Theme-native 7-day / 30-day SVG charts, per-instance small multiples, breakdown tables,
// and prompt-cache re-bill diagnostics for `rcarmo.usage`.
// Uses provider-family hue slots + stepped OKLCH luminance (`l`) per model so multiple models
// from the same provider remain effortlessly distinguishable without leaving the active theme palette.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useId, useMemo, useState } from "react";
import type {
	CacheRebillEvent,
	UsageDayBucket,
	UsageInstanceSummary,
	UsageModelSeries,
	UsageReport,
} from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./usage.module.css";

const THEME_SEEDS = [
	"var(--semantic-color-background-fill-data-viz-100, var(--semantic-color-background-fill-primary, AccentColor))",
	"var(--semantic-color-background-fill-data-viz-200, var(--semantic-color-text-positive, AccentColor))",
	"var(--semantic-color-background-fill-data-viz-300, var(--semantic-color-text-warning, AccentColor))",
	"var(--semantic-color-background-fill-data-viz-500, var(--semantic-color-text-code-keyword, AccentColor))",
	"var(--semantic-color-background-fill-data-viz-600, var(--semantic-color-text-code-type, AccentColor))",
	"var(--semantic-color-background-fill-data-viz-400, var(--semantic-color-text-negative, AccentColor))",
	"var(--semantic-color-text-code-function, var(--semantic-color-text-information, AccentColor))",
	"var(--semantic-color-text-code-number, var(--semantic-color-background-fill-data-viz-300, AccentColor))",
] as const;

const THEME_SEED_COUNT = THEME_SEEDS.length;
const THEME_SURFACE = "var(--semantic-color-background-surface, Canvas)";

/** Canonical provider family -> preferred theme hue slot (`0..7`). */
const PREFERRED_PROVIDER_SLOT: Readonly<Record<string, number>> = {
	openai: 0,
	openai_codex: 0,
	"openai-codex": 0,
	azure_openai: 0,
	"azure-openai": 0,
	fauxpenai: 0,
	google: 1,
	gemini: 1,
	vertex: 1,
	noogle: 1,
	xai: 2,
	grok: 2,
	mistral: 3,
	deepseek: 3,
	openrouter: 4,
	radius: 4,
	compatible: 4,
	anthropic: 5,
	anthropickle: 5,
	cohere: 6,
	kimi: 7,
	qwen: 7,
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
const shortDateTimeFmt = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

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
	for (let v = 0; v <= max + step * 0.1; v += step) ticks.push(v);
	return { max, step, ticks };
}

function hashString(input: string): number {
	let hash = 0;
	for (let i = 0; i < input.length; i++) {
		hash = (Math.imul(hash, 31) + input.charCodeAt(i)) >>> 0;
	}
	return hash;
}

export function normalizeProviderFamily(provider: string): string {
	const clean = provider
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "_");
	if (clean.startsWith("openai") || clean.includes("codex") || clean.includes("fauxpenai")) return "openai";
	if (clean.startsWith("anthropic") || clean.includes("anthropickle")) return "anthropic";
	if (clean.startsWith("google") || clean.includes("gemini") || clean.includes("vertex") || clean.includes("noogle")) {
		return "google";
	}
	return clean || "unknown";
}

/**
 * Computes a theme-native OKLCH colour for `providerSlot` and `modelRank` (`0 .. modelCount - 1`).
 * Same-provider models share the provider's base hue while stepping monotonically across a wide
 * perceptual OKLCH lightness ladder (`l` from `0.38` to `0.82`) so sibling models never blend together.
 */
export function providerModelColor(providerSlot: number, modelRank: number, modelCount: number): string {
	const base = ((providerSlot % THEME_SEED_COUNT) + THEME_SEED_COUNT) % THEME_SEED_COUNT;
	const providerRing = Math.floor(Math.max(0, providerSlot) / THEME_SEED_COUNT);
	const rawSeed = THEME_SEEDS[base]!;
	const hueSeed =
		providerRing === 0
			? rawSeed
			: `oklch(from ${rawSeed} l c calc(h + ${Math.round((providerRing * 137.5 + base * 19) % 360)}))`;

	if (modelCount <= 1) {
		return `color-mix(in oklch, ${hueSeed} 84%, ${THEME_SURFACE})`;
	}

	let targetL: number;
	if (modelCount === 2) {
		targetL = modelRank === 0 ? 0.44 : 0.76;
	} else if (modelCount === 3) {
		targetL = [0.39, 0.59, 0.79][modelRank] ?? 0.59;
	} else {
		const minL = 0.35;
		const maxL = 0.83;
		targetL = Number((minL + (modelRank / (modelCount - 1)) * (maxL - minL)).toFixed(3));
	}

	// Gently taper chroma at very bright luminance steps to stay inside sRGB without hue drift.
	const chromaFactor = targetL > 0.72 ? 0.84 : targetL < 0.42 ? 0.94 : 1;
	const chromaExpr = chromaFactor === 1 ? "c" : `calc(c * ${chromaFactor})`;
	return `oklch(from ${hueSeed} ${targetL} ${chromaExpr} h)`;
}

/**
 * Assigns deterministic provider-hue + model-luminance OKLCH colours to all `(provider, model)` routes,
 * and returns a provider-grouped ordering so sibling models stack contiguously by luminance.
 */
export function assignRouteColors(series: readonly UsageModelSeries[]): {
	readonly colors: ReadonlyMap<string, string>;
	readonly orderedSeries: readonly UsageModelSeries[];
} {
	const groups = new Map<string, UsageModelSeries[]>();
	const groupTotals = new Map<string, number>();

	for (const item of series) {
		const family = normalizeProviderFamily(item.provider);
		const list = groups.get(family) ?? [];
		list.push(item);
		groups.set(family, list);
		groupTotals.set(family, (groupTotals.get(family) ?? 0) + item.total);
	}

	// Sort providers by total volume descending; claim distinct hue slots.
	const sortedFamilies = [...groups.keys()].sort(
		(a, b) => (groupTotals.get(b) ?? 0) - (groupTotals.get(a) ?? 0) || a.localeCompare(b),
	);

	const claimedSlots = new Set<number>();
	const familySlot = new Map<string, number>();

	for (const family of sortedFamilies) {
		const preferred = PREFERRED_PROVIDER_SLOT[family];
		const start = preferred ?? hashString(family) % THEME_SEED_COUNT;
		let chosen = start;
		if (claimedSlots.has(chosen)) {
			let foundPrimary = -1;
			for (let offset = 1; offset < THEME_SEED_COUNT; offset++) {
				const candidate = (start + offset) % THEME_SEED_COUNT;
				if (!claimedSlots.has(candidate)) {
					foundPrimary = candidate;
					break;
				}
			}
			if (foundPrimary !== -1) {
				chosen = foundPrimary;
			} else {
				let ring = 1;
				while (claimedSlots.has(start + ring * THEME_SEED_COUNT)) ring += 1;
				chosen = start + ring * THEME_SEED_COUNT;
			}
		}
		claimedSlots.add(chosen);
		familySlot.set(family, chosen);
	}

	const colors = new Map<string, string>();
	const orderedSeries: UsageModelSeries[] = [];

	for (const family of sortedFamilies) {
		const slot = familySlot.get(family) ?? 0;
		const models = [...(groups.get(family) ?? [])].sort(
			(a, b) => b.total - a.total || a.model.localeCompare(b.model),
		);
		models.forEach((item, rank) => {
			const routeKey = `${item.provider}/${item.model}`;
			colors.set(routeKey, providerModelColor(slot, rank, models.length));
			orderedSeries.push(item);
		});
	}

	return { colors, orderedSeries };
}

function dayShortLabel(day: UsageDayBucket, dayOnly = false): string {
	return `${dayOnly ? day.day.slice(8) : day.day.slice(5)}${day.partial ? "*" : ""}`;
}

function shouldShowDayLabel(idx: number, totalDays: number): boolean {
	if (totalDays <= 10) return true;
	if (idx === totalDays - 1) return true;
	const step = Math.ceil(totalDays / 6);
	return idx % step === 0 && totalDays - 1 - idx >= 2;
}

function InstanceMiniTokenPanel({
	instance,
	days,
	miniMax,
	colors,
	hoveredRoute,
}: {
	readonly instance: UsageInstanceSummary;
	readonly days: readonly UsageDayBucket[];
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
	const barW = Math.max(2, Math.round(stride * 0.62));

	return (
		<div className={styles.miniPanel} data-usage-instance-panel={instance.id}>
			<div className={styles.miniHeader}>
				<span className={styles.miniName} title={instance.id}>
					{instance.id}
				</span>
				<span className={styles.miniValue} title={`${fmtInt(instance.total)} tokens`}>
					{fmtCompact(instance.total)}
				</span>
			</div>
			<svg
				aria-label={`${instance.id} ${days.length}-day tokens`}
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
											height={Math.max(1, yBot - yTop)}
											key={r.routeKey}
											opacity={dimmed ? 0.25 : 1}
											style={{ fill: colors.get(r.routeKey) ?? providerModelColor(0, 0, 1) }}
											width={barW}
											x={barX}
											y={yTop}
										>
											<title>{`${instance.id} · ${day.day} · ${r.routeKey}: ${fmtInt(val)}`}</title>
										</rect>
									);
								})
							) : days.length <= 10 ? (
								<text className={styles.miniGapMarker} textAnchor="middle" x={cx} y={top + plotH * 0.62}>
									?
								</text>
							) : null}
							{shouldShowDayLabel(dIdx, days.length) ? (
								<text className={styles.miniAxisLabel} textAnchor="middle" x={cx} y={bottom + 14}>
									{dayShortLabel(day, days.length <= 10)}
								</text>
							) : null}
						</g>
					);
				})}
			</svg>
		</div>
	);
}

export function UsageTokenChart({ report }: { readonly report: UsageReport }) {
	const { t } = useMessages(messages);
	const titleId = useId();
	const descId = useId();
	const [hoveredRoute, setHoveredRoute] = useState<string | null>(null);

	const { colors, orderedSeries } = useMemo(() => assignRouteColors(report.series), [report.series]);
	const maxDailyTokens = useMemo(() => Math.max(0, ...report.days.map((d) => d.total)), [report.days]);
	const yScale = useMemo(() => niceScale(maxDailyTokens, 4), [maxDailyTokens]);
	const miniScale = useMemo(() => {
		const maxInstDay = Math.max(0, ...report.instances.flatMap((inst) => inst.dailyTokens));
		return niceScale(maxInstDay, 3);
	}, [report.instances]);

	const width = 480;
	const height = 200;
	const left = 50;
	const right = 10;
	const top = 24;
	const plotW = width - left - right;
	const plotH = 142;
	const bottom = top + plotH;
	const stride = plotW / report.days.length;
	const barW = Math.max(3, Math.round(stride * (report.days.length > 10 ? 0.72 : 0.58)));

	const showInstancePanels = report.scope === "all" && report.instances.length > 0;
	const showBarTopTotals = report.days.length <= 10;

	return (
		<section className={styles.chartCard} data-usage-chart="tokens">
			<header className={styles.chartHeader}>
				<div className={styles.chartTitleRow}>
					<h3 className={styles.chartTitle}>{t("tokenChartTitle")}</h3>
					<span className={styles.chartWindow}>
						{report.startDate} – {report.endDate} · UTC ({report.windowDays}d)
					</span>
				</div>
				<div className={styles.kpiRow}>
					<span
						className={styles.kpiPrimary}
						data-usage-total-tokens=""
						title={`${fmtInt(report.totals.total)} tokens`}
					>
						{fmtCompact(report.totals.total)} tokens
					</span>
					<span className={styles.kpiSecondary}>
						{orderedSeries.length} {orderedSeries.length === 1 ? "model" : "models"} ·{" "}
						{fmtCompact(report.totals.batches, true)} batches
						{report.totals.cost > 0 ? ` · ${fmtUsd(report.totals.cost)}` : ""}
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
				<title id={titleId}>{`${t("tokenChartTitle")} (${report.startDate} to ${report.endDate} UTC)`}</title>
				<desc id={descId}>
					{`${fmtInt(report.totals.total)} tokens across ${orderedSeries.length} provider/model routes.`}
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

				{report.days.map((day, dayIdx) => {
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
									{orderedSeries.map((route) => {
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
												data-usage-segment={routeKey}
												height={h}
												key={routeKey}
												opacity={dimmed ? 0.25 : 1}
												style={{ fill: colors.get(routeKey) ?? providerModelColor(0, 0, 1) }}
												width={barW}
												x={barX}
												y={yTop}
											>
												<title>{`${day.day} · ${route.provider}/${route.model}: ${fmtInt(value)} tokens`}</title>
											</rect>
										);
									})}
									{showBarTopTotals && accTokens > 0 ? (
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
							) : report.days.length <= 10 ? (
								<text className={styles.gapMarker} textAnchor="middle" x={centerX} y={top + plotH * 0.58}>
									?
								</text>
							) : null}

							{shouldShowDayLabel(dayIdx, report.days.length) ? (
								<>
									<line className={styles.tickLine} x1={centerX} x2={centerX} y1={bottom} y2={bottom + 4} />
									<text className={styles.axisLabel} textAnchor="middle" x={centerX} y={bottom + 17}>
										{dayShortLabel(day)}
									</text>
								</>
							) : null}
						</g>
					);
				})}
			</svg>

			{orderedSeries.length === 0 ? (
				<p className={styles.emptyNote} data-usage-empty="">
					{t("emptyWindow")}
				</p>
			) : (
				<>
					<div className={styles.swatchGrid}>
						{orderedSeries.slice(0, 14).map((route) => {
							const routeKey = `${route.provider}/${route.model}`;
							return (
								<button
									className={styles.swatchBtn}
									data-usage-swatch={routeKey}
									key={routeKey}
									onBlur={() => setHoveredRoute(null)}
									onFocus={() => setHoveredRoute(routeKey)}
									onMouseEnter={() => setHoveredRoute(routeKey)}
									onMouseLeave={() => setHoveredRoute(null)}
									title={`${route.provider}/${route.model}: ${fmtInt(route.total)} tokens`}
									type="button"
								>
									<span
										aria-hidden="true"
										className={styles.swatch}
										style={{ backgroundColor: colors.get(routeKey) }}
									/>
									<span className={styles.swatchText}>{routeKey}</span>
									<strong className={styles.legendValue}>{fmtCompact(route.total, true)}</strong>
								</button>
							);
						})}
					</div>

					{showInstancePanels ? (
						<div className={styles.subSection}>
							<div className={styles.subSectionHeader}>
								<span className={styles.subSectionTitle}>{t("instancesSubtitle")}</span>
								<span className={styles.subSectionMeta}>
									Shared scale: 0–{fmtCompact(miniScale.max, true)}/day
								</span>
							</div>
							<div className={styles.miniGrid} data-usage-instance-grid="tokens">
								{report.instances.map((inst) => (
									<InstanceMiniTokenPanel
										colors={colors}
										days={report.days}
										hoveredRoute={hoveredRoute}
										instance={inst}
										key={inst.id}
										miniMax={miniScale.max}
									/>
								))}
							</div>
						</div>
					) : null}

					<details className={styles.detailsFold} open={orderedSeries.length <= 10}>
						<summary className={styles.detailsSummary}>
							{t("colModel")} ({orderedSeries.length})
						</summary>
						<div className={styles.tableWrap}>
							<table className={styles.dataTable} data-usage-tokens-table="">
								<thead>
									<tr>
										<th scope="col">{t("colModel")}</th>
										<th className={styles.numCol} scope="col">
											{t("colInput")}
										</th>
										<th className={styles.numCol} scope="col">
											{t("colCacheRead")}
										</th>
										<th className={styles.numCol} scope="col">
											{t("colOutput")}
										</th>
										<th className={styles.numCol} scope="col">
											{t("colTotal")}
										</th>
										<th className={styles.numCol} scope="col">
											{t("colHitRate")}
										</th>
										<th className={styles.numCol} scope="col">
											{t("colCost")}
										</th>
									</tr>
								</thead>
								<tbody>
									{orderedSeries.map((route) => {
										const routeKey = `${route.provider}/${route.model}`;
										return (
											<tr className={styles.tableRow} data-usage-route={routeKey} key={routeKey}>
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
												<td className={styles.numCol} title={fmtInt(route.cacheRead)}>
													{fmtCompact(route.cacheRead, true)}
												</td>
												<td className={styles.numCol} title={fmtInt(route.output)}>
													{fmtCompact(route.output, true)}
												</td>
												<td className={`${styles.numCol} ${styles.numStrong}`} title={fmtInt(route.total)}>
													{fmtCompact(route.total, true)}
												</td>
												<td className={styles.numCol}>{fmtPct(route.hitRatePercent)}</td>
												<td className={styles.numCol}>{fmtUsd(route.cost)}</td>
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

export function UsageCachingChart({ report }: { readonly report: UsageReport }) {
	const { t } = useMessages(messages);
	const titleId = useId();
	const descId = useId();

	const maxPrompt = useMemo(() => Math.max(0, ...report.days.map((d) => d.promptTokens)), [report.days]);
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
	const stride = plotW / report.days.length;
	const barW = Math.max(3, Math.round(stride * (report.days.length > 10 ? 0.72 : 0.58)));

	let ratePath = "";
	let prevConnected = -2;
	report.days.forEach((day, idx) => {
		if (!day.observed || day.hitRatePercent === null) return;
		const cx = left + idx * stride + stride / 2;
		const cy = rateBottom - (Math.max(0, Math.min(100, day.hitRatePercent)) / 100) * ratePlotH;
		ratePath += `${prevConnected === idx - 1 ? "L" : "M"}${cx.toFixed(1)} ${cy.toFixed(1)} `;
		prevConnected = idx;
	});

	const promptCategories = [
		{ key: "cacheRead", label: t("cacheReadLabel"), color: CACHE_COLORS.cacheRead, value: report.totals.cacheRead },
		{
			key: "cacheWrite",
			label: t("cacheWriteLabel"),
			color: CACHE_COLORS.cacheWrite,
			value: report.totals.cacheWrite,
		},
		{ key: "input", label: t("uncachedInputLabel"), color: CACHE_COLORS.uncachedInput, value: report.totals.input },
	] as const;

	return (
		<section className={styles.chartCard} data-usage-chart="caching">
			<header className={styles.chartHeader}>
				<div className={styles.chartTitleRow}>
					<h3 className={styles.chartTitle}>{t("cacheChartTitle")}</h3>
					<span className={styles.chartWindow}>
						{report.startDate} – {report.endDate} · UTC ({report.windowDays}d)
					</span>
				</div>
				<div className={styles.kpiRow}>
					<span className={styles.kpiPrimary} data-usage-hit-rate="">
						{fmtPct(report.totals.hitRatePercent)} hit rate
					</span>
					<span className={styles.kpiSecondary}>
						{fmtCompact(report.totals.cacheRead)} cached / {fmtCompact(report.totals.promptTokens)} prompt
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
				<title id={titleId}>{`${t("cacheChartTitle")} (${report.startDate} to ${report.endDate} UTC)`}</title>
				<desc id={descId}>{`${fmtPct(report.totals.hitRatePercent)} prompt-cache hit rate.`}</desc>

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

				{report.days.map((day, idx) => {
					const colX = left + idx * stride;
					const barX = colX + (stride - barW) / 2;
					const centerX = colX + stride / 2;
					const segments = [
						{ key: "cacheRead", label: t("cacheReadLabel"), color: CACHE_COLORS.cacheRead, val: day.cacheRead },
						{
							key: "cacheWrite",
							label: t("cacheWriteLabel"),
							color: CACHE_COLORS.cacheWrite,
							val: day.cacheWrite,
						},
						{ key: "input", label: t("uncachedInputLabel"), color: CACHE_COLORS.uncachedInput, val: day.input },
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
												height={Math.max(1, yBot - yTop)}
												key={seg.key}
												style={{ fill: seg.color }}
												width={barW}
												x={barX}
												y={yTop}
											>
												<title>{`${day.day} · ${seg.label}: ${fmtInt(seg.val)} tokens`}</title>
											</rect>
										);
									})}
									{report.days.length <= 10 && day.hitRatePercent !== null ? (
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
							) : report.days.length <= 10 ? (
								<text className={styles.gapMarker} textAnchor="middle" x={centerX} y={barTop + barPlotH * 0.58}>
									?
								</text>
							) : null}
						</g>
					);
				})}

				<text className={styles.stripTitle} x={left} y={rateTop - 10}>
					Daily hit rate (0–100%)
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

				{report.days.map((day, idx) => {
					const centerX = left + idx * stride + stride / 2;
					const rateY =
						day.observed && day.hitRatePercent !== null
							? rateBottom - (Math.max(0, Math.min(100, day.hitRatePercent)) / 100) * ratePlotH
							: null;
					return (
						<g key={`x-${day.day}`}>
							{rateY !== null ? (
								<circle
									className={styles.ratePoint}
									cx={centerX}
									cy={rateY}
									r={report.days.length > 10 ? 2.4 : 3.2}
								>
									<title>
										{`${day.day}: ${fmtPct(day.hitRatePercent)} (${fmtInt(day.cacheRead)} / ${fmtInt(day.promptTokens)} prompt tokens)`}
									</title>
								</circle>
							) : null}
							{shouldShowDayLabel(idx, report.days.length) ? (
								<>
									<line
										className={styles.tickLine}
										x1={centerX}
										x2={centerX}
										y1={rateBottom}
										y2={rateBottom + 4}
									/>
									<text className={styles.axisLabel} textAnchor="middle" x={centerX} y={rateBottom + 17}>
										{dayShortLabel(day)}
									</text>
								</>
							) : null}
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
		</section>
	);
}

export function CacheRebillDiagnosticsCard({ rebills }: { readonly rebills: readonly CacheRebillEvent[] }) {
	const { t } = useMessages(messages);

	return (
		<section className={styles.chartCard} data-usage-chart="rebills">
			<header className={styles.chartHeader}>
				<div className={styles.chartTitleRow}>
					<h3 className={styles.chartTitle}>{t("rebillTitle")}</h3>
					<span className={styles.chartWindow}>
						{rebills.length} {rebills.length === 1 ? "event" : "events"}
					</span>
				</div>
			</header>

			{rebills.length === 0 ? (
				<p className={styles.emptyNote} data-usage-rebills-empty="">
					{t("rebillNone")}
				</p>
			) : (
				<div className={styles.tableWrap}>
					<table className={styles.dataTable} data-usage-rebills-table="">
						<thead>
							<tr>
								<th scope="col">{t("rebillColWhen")}</th>
								<th scope="col">{t("rebillColModel")}</th>
								<th className={styles.numCol} scope="col">
									{t("rebillColPrevPrompt")}
								</th>
								<th className={styles.numCol} scope="col">
									{t("rebillColRebilled")}
								</th>
								<th className={styles.numCol} scope="col">
									{t("rebillColExtraCost")}
								</th>
							</tr>
						</thead>
						<tbody>
							{rebills.slice(0, 15).map((ev) => (
								<tr className={styles.tableRow} data-usage-rebill-row={ev.id} key={ev.id}>
									<td>{shortDateTimeFmt.format(new Date(ev.timestamp))}</td>
									<td>
										<span className={styles.providerName}>{ev.provider}</span>
										<span className={styles.routeSlash}>/</span>
										<span className={styles.modelName}>{ev.model}</span>
									</td>
									<td className={styles.numCol}>{fmtCompact(ev.prevPromptTokens, true)}</td>
									<td className={`${styles.numCol} ${styles.rebillWarn}`}>
										{fmtCompact(ev.reBilledTokens, true)}
									</td>
									<td className={styles.numCol}>
										{ev.estimatedExtraCost > 0 ? fmtUsd(ev.estimatedExtraCost) : "—"}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</section>
	);
}
