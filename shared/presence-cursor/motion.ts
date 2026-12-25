/** Pure cursor trajectory and real-time agent walk helpers (no DOM, React, or server imports). */

export interface CursorPoint {
	readonly x: number;
	readonly y: number;
}

export interface CursorBox {
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
}

export interface CursorTarget<T = unknown> {
	readonly x: number;
	readonly y: number;
	/** Optional target bounds used to frame the region for followers. */
	readonly box?: CursorBox;
	/** Optional step payload delivered to `onTarget` as the cursor arrives. */
	readonly data?: T;
}

export interface WalkCursorOptions<T = unknown> {
	readonly targets: readonly CursorTarget<T>[];
	/** Previous cursor position on this surface; if null/omitted, enters from near the first target. */
	readonly from?: CursorPoint | null;
	/** Publishes an ephemeral cursor coordinate (~30 fps). */
	readonly move: (point: CursorPoint) => Promise<unknown> | unknown;
	/** Invoked as the cursor reaches each target so staged changes can animate in live. */
	readonly onTarget?: (target: CursorTarget<T>, index: number) => Promise<unknown> | unknown;
	/** Interval between streamed cursor frames in ms (default: 32ms, ~31 fps). */
	readonly frameMs?: number;
	/** Total cap on walk duration in ms across all targets (default: 1600ms). */
	readonly maxDurationMs?: number;
	/** Maximum targets walked with motion; remaining targets still trigger `onTarget` (default: 12). */
	readonly maxTargets?: number;
	/** Brief pause on each target after `onTarget` fires in ms (default: 90ms). */
	readonly dwellMs?: number;
	readonly signal?: AbortSignal;
	readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function roundCoord(value: number): number {
	return Math.round(value * 10) / 10;
}

/** Flash & Hogan minimum-jerk velocity profile: zero velocity and acceleration at both endpoints. */
export function minimumJerk(t: number): number {
	const u = Math.max(0, Math.min(1, t));
	return u * u * u * (10 + u * (-15 + 6 * u));
}

/** Gentle entry point near `target` when no recent agent cursor exists on the surface. */
export function cursorEntryPoint(target: CursorPoint, box?: CursorBox): CursorPoint {
	const dx = box ? Math.min(64, Math.max(28, box.w * 0.35)) : 42;
	return { x: roundCoord(target.x - dx), y: roundCoord(target.y - 28) };
}

/**
 * Samples a natural curved trajectory from `from` to `to` using minimum-jerk timing
 * and a subtle perpendicular quadratic Bezier arc. Always ends at exact `to`.
 */
export function sampleCursorArc(
	from: CursorPoint,
	to: CursorPoint,
	steps: number,
	bendSign: 1 | -1 = 1,
): CursorPoint[] {
	const count = Math.max(1, Math.floor(steps));
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	const dist = Math.hypot(dx, dy);
	if (count === 1 || dist < 4) {
		return [{ x: roundCoord(to.x), y: roundCoord(to.y) }];
	}
	const arc = Math.min(34, dist * 0.12) * bendSign;
	const nx = -dy / dist;
	const ny = dx / dist;
	const cx = (from.x + to.x) / 2 + nx * arc;
	const cy = (from.y + to.y) / 2 + ny * arc;
	const points: CursorPoint[] = [];
	for (let i = 1; i <= count; i++) {
		if (i === count) {
			points.push({ x: roundCoord(to.x), y: roundCoord(to.y) });
			continue;
		}
		const s = minimumJerk(i / count);
		const inv = 1 - s;
		points.push({
			x: roundCoord(inv * inv * from.x + 2 * inv * s * cx + s * s * to.x),
			y: roundCoord(inv * inv * from.y + 2 * inv * s * cy + s * s * to.y),
		});
	}
	return points;
}

/** Computes a padded bounding rectangle around `targets` so viewers following the agent frame the work. */
export function enclosingCursorRegion(targets: readonly CursorTarget<unknown>[], padding = 48): CursorBox | null {
	if (targets.length === 0) return null;
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const target of targets) {
		if (target.box && target.box.w > 0 && target.box.h > 0) {
			minX = Math.min(minX, target.box.x);
			minY = Math.min(minY, target.box.y);
			maxX = Math.max(maxX, target.box.x + target.box.w);
			maxY = Math.max(maxY, target.box.y + target.box.h);
		} else {
			minX = Math.min(minX, target.x - 40);
			minY = Math.min(minY, target.y - 30);
			maxX = Math.max(maxX, target.x + 40);
			maxY = Math.max(maxY, target.y + 30);
		}
	}
	if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
	return {
		x: roundCoord(minX - padding),
		y: roundCoord(minY - padding),
		w: Math.max(1, roundCoord(maxX - minX + padding * 2)),
		h: Math.max(1, roundCoord(maxY - minY + padding * 2)),
	};
}

/** Bounded per-surface memory so back-to-back agent tool calls glide smoothly from the previous resting spot. */
export function createCursorMemory(ttlMs = 30_000, maxEntries = 64) {
	const entries = new Map<string, { point: CursorPoint; at: number }>();
	return {
		get(key: string, now = Date.now()): CursorPoint | null {
			const entry = entries.get(key);
			if (!entry) return null;
			if (now - entry.at > ttlMs) {
				entries.delete(key);
				return null;
			}
			return entry.point;
		},
		set(key: string, point: CursorPoint, now = Date.now()): void {
			if (entries.size >= maxEntries && !entries.has(key)) {
				for (const [k, v] of entries) {
					if (now - v.at > ttlMs || entries.size >= maxEntries) entries.delete(k);
					if (entries.size < maxEntries) break;
				}
			}
			entries.set(key, { point: { x: roundCoord(point.x), y: roundCoord(point.y) }, at: now });
		},
		clear(key: string): void {
			entries.delete(key);
		},
	};
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
	if (ms <= 0) return Promise.resolve();
	if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
	return new Promise<void>((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * Walks an agent cursor smoothly across `targets` along minimum-jerk arcs, invoking `onTarget`
 * as it reaches each target. Motion hiccups never fail the caller, while `signal` aborts promptly.
 */
export async function walkCursorTargets<T = unknown>({
	targets,
	from,
	move,
	onTarget,
	frameMs = 32,
	maxDurationMs = 1_600,
	maxTargets = 12,
	dwellMs = 90,
	signal,
	sleep = defaultSleep,
}: WalkCursorOptions<T>): Promise<CursorPoint | null> {
	if (targets.length === 0) return from ?? null;
	const walked = targets.slice(0, Math.max(1, maxTargets));
	const start = from ?? cursorEntryPoint(walked[0]!, walked[0]!.box);

	// Estimate raw travel + dwell durations per target, then scale to fit inside `maxDurationMs`.
	const rawLegs: { from: CursorPoint; to: CursorPoint; travelMs: number; dwell: number; bend: 1 | -1 }[] = [];
	let cursor = start;
	let rawTotal = 0;
	for (let i = 0; i < walked.length; i++) {
		const target = walked[i]!;
		const to = { x: roundCoord(target.x), y: roundCoord(target.y) };
		const dist = Math.hypot(to.x - cursor.x, to.y - cursor.y);
		const travelMs = dist < 4 ? frameMs : Math.min(280, Math.max(140, Math.round(95 + Math.sqrt(dist) * 8.5)));
		const bend: 1 | -1 = i % 2 === 0 ? 1 : -1;
		rawLegs.push({ from: cursor, to, travelMs, dwell: dwellMs, bend });
		rawTotal += travelMs + dwellMs;
		cursor = to;
	}
	const budgetScale = rawTotal > maxDurationMs && rawTotal > 0 ? maxDurationMs / rawTotal : 1;

	let last = start;
	if (!from) {
		await Promise.resolve(move(start)).catch(() => null);
	}
	for (let i = 0; i < walked.length; i++) {
		if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
		const leg = rawLegs[i]!;
		const target = walked[i]!;
		const scaledTravel = Math.max(frameMs, Math.round(leg.travelMs * budgetScale));
		const steps = Math.max(1, Math.round(scaledTravel / Math.max(12, frameMs)));
		const stepWait = Math.max(10, Math.round(scaledTravel / steps));
		const arc = sampleCursorArc(leg.from, leg.to, steps, leg.bend);
		for (const pt of arc) {
			if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
			await Promise.resolve(move(pt)).catch(() => null);
			last = pt;
			await sleep(stepWait, signal);
		}
		if (onTarget) {
			await onTarget(target, i);
		}
		const scaledDwell = Math.round(leg.dwell * budgetScale);
		if (scaledDwell >= 10) {
			await sleep(scaledDwell, signal);
		}
	}
	for (let i = walked.length; i < targets.length; i++) {
		if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
		const target = targets[i]!;
		last = { x: roundCoord(target.x), y: roundCoord(target.y) };
		if (onTarget) await onTarget(target, i);
	}
	return last;
}
