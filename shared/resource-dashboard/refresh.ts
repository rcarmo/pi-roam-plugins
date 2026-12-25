export const REFRESH_SCALES = ["hour", "day", "week"] as const;
export type RefreshScale = (typeof REFRESH_SCALES)[number];

export const DEFAULT_REFRESH_MINUTES = 5;
export const MIN_REFRESH_MINUTES = 1;
export const MAX_REFRESH_MINUTES = 60;

export function validRefreshMinutes(minutes: number): boolean {
	return Number.isInteger(minutes) && minutes >= MIN_REFRESH_MINUTES && minutes <= MAX_REFRESH_MINUTES;
}

const hours = { hour: 1, day: 24, week: 24 * 7 } as const;

/** Minutes of refresh interval for every hour represented by the scale. */
export function refreshInterval(scale: RefreshScale, minutesPerHour = DEFAULT_REFRESH_MINUTES): number {
	return hours[scale] * minutesPerHour * 60_000;
}
