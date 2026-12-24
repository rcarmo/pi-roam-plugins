// Zero-dependency 5-field Cron + IANA Timezone + Quiet-Hours evaluator for `rcarmo.scheduler`.

const CRON_MACROS: Readonly<Record<string, string>> = {
	"@yearly": "0 0 1 1 *",
	"@annually": "0 0 1 1 *",
	"@monthly": "0 0 1 * *",
	"@weekly": "0 0 * * 0",
	"@daily": "0 0 * * *",
	"@midnight": "0 0 * * *",
	"@hourly": "0 * * * *",
};

export interface ParsedCron {
	readonly minutes: ReadonlySet<number>;
	readonly hours: ReadonlySet<number>;
	readonly daysOfMonth: ReadonlySet<number>;
	readonly months: ReadonlySet<number>;
	readonly daysOfWeek: ReadonlySet<number>;
	readonly domWildcard: boolean;
	readonly dowWildcard: boolean;
}

export interface QuietHoursWindow {
	readonly start: string;
	readonly end: string;
}

function parseField(raw: string, min: number, max: number, allowSundaySeven = false): Set<number> {
	const out = new Set<number>();
	const parts = raw.split(",");
	for (const part of parts) {
		const trimmed = part.trim();
		if (!trimmed) throw new Error(`Invalid empty cron segment in "${raw}"`);
		const [rangePart, stepPart] = trimmed.split("/");
		const step = stepPart === undefined ? 1 : Number(stepPart);
		if (!Number.isInteger(step) || step <= 0) {
			throw new Error(`Invalid cron step "${trimmed}"`);
		}

		let start = min;
		let end = max;
		if (rangePart !== "*") {
			if (rangePart!.includes("-")) {
				const [aRaw, bRaw] = rangePart!.split("-");
				start = Number(aRaw);
				end = Number(bRaw);
			} else {
				start = Number(rangePart);
				end = stepPart === undefined ? start : max;
			}
		}

		const upperAllowed = allowSundaySeven ? max + 1 : max;
		if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > upperAllowed || start > end) {
			throw new Error(`Cron value out of bounds [${min}-${max}]: "${trimmed}"`);
		}

		for (let v = start; v <= end; v += step) {
			out.add(allowSundaySeven && v === 7 ? 0 : v);
		}
	}
	if (out.size === 0) throw new Error(`Empty cron field: "${raw}"`);
	return out;
}

export function parseCronExpression(expression: string): ParsedCron {
	const normalized = expression.trim().toLowerCase();
	const expanded = CRON_MACROS[normalized] ?? normalized;
	const fields = expanded.split(/\s+/);
	if (fields.length !== 5) {
		throw new Error(`Expected a 5-field cron expression ("min hour dom month dow"), got "${expression}"`);
	}
	const [minRaw, hourRaw, domRaw, monRaw, dowRaw] = fields as [string, string, string, string, string];
	return {
		minutes: parseField(minRaw, 0, 59),
		hours: parseField(hourRaw, 0, 23),
		daysOfMonth: parseField(domRaw, 1, 31),
		months: parseField(monRaw, 1, 12),
		daysOfWeek: parseField(dowRaw, 0, 6, true),
		domWildcard: domRaw === "*",
		dowWildcard: dowRaw === "*",
	};
}

export function isValidIanaTimezone(tz: string): boolean {
	if (!tz || typeof tz !== "string") return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

export function defaultSystemTimezone(): string {
	try {
		const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
		if (resolved && isValidIanaTimezone(resolved)) return resolved;
	} catch {
		// Fall back to UTC.
	}
	return "UTC";
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getZonedFormatter(tz: string): Intl.DateTimeFormat {
	let fmt = formatterCache.get(tz);
	if (!fmt) {
		fmt = new Intl.DateTimeFormat("en-US", {
			timeZone: tz,
			year: "numeric",
			month: "numeric",
			day: "numeric",
			weekday: "short",
			hour: "numeric",
			minute: "numeric",
			hourCycle: "h23",
		});
		formatterCache.set(tz, fmt);
	}
	return fmt;
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
	Sun: 0,
	Mon: 1,
	Tue: 2,
	Wed: 3,
	Thu: 4,
	Fri: 5,
	Sat: 6,
};

export interface ZonedDateParts {
	readonly year: number;
	readonly month: number;
	readonly day: number;
	readonly weekday: number;
	readonly hour: number;
	readonly minute: number;
}

export function getZonedParts(epochMs: number, timeZone: string): ZonedDateParts {
	const parts = getZonedFormatter(timeZone).formatToParts(new Date(epochMs));
	let year = 1970;
	let month = 1;
	let day = 1;
	let weekday = 0;
	let hour = 0;
	let minute = 0;
	for (const p of parts) {
		switch (p.type) {
			case "year":
				year = Number(p.value);
				break;
			case "month":
				month = Number(p.value);
				break;
			case "day":
				day = Number(p.value);
				break;
			case "weekday":
				weekday = WEEKDAY_INDEX[p.value] ?? 0;
				break;
			case "hour":
				hour = Number(p.value) % 24;
				break;
			case "minute":
				minute = Number(p.value);
				break;
		}
	}
	return { year, month, day, weekday, hour, minute };
}

export function parseClockHhMm(hhmm: string): number {
	const m = hhmm.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
	if (!m) throw new Error(`Expected HH:MM 24-hour time, got "${hhmm}"`);
	return Number(m[1]) * 60 + Number(m[2]);
}

export function isInQuietHours(epochMs: number, timeZone: string, quiet?: QuietHoursWindow | null): boolean {
	if (!quiet?.start || !quiet?.end) return false;
	const startMin = parseClockHhMm(quiet.start);
	const endMin = parseClockHhMm(quiet.end);
	if (startMin === endMin) return false;
	const parts = getZonedParts(epochMs, timeZone);
	const nowMin = parts.hour * 60 + parts.minute;
	if (startMin < endMin) {
		return nowMin >= startMin && nowMin < endMin;
	}
	// Overnight window (e.g. 23:00 -> 07:00)
	return nowMin >= startMin || nowMin < endMin;
}

function matchesCronDay(cron: ParsedCron, day: number, weekday: number): boolean {
	const domMatch = cron.daysOfMonth.has(day);
	const dowMatch = cron.daysOfWeek.has(weekday);
	if (cron.domWildcard && cron.dowWildcard) return true;
	if (cron.domWildcard) return dowMatch;
	if (cron.dowWildcard) return domMatch;
	// POSIX cron OR semantics when both DOM and DOW are restricted.
	return domMatch || dowMatch;
}

/**
 * Computes the next firing epoch timestamp strictly after `afterMs` in `timeZone`,
 * skipping quiet-hour windows when configured. Searches up to 366 days ahead.
 */
export function nextCronFireMs(
	expression: string,
	timeZone: string,
	afterMs: number,
	quiet?: QuietHoursWindow | null,
): number | null {
	if (!isValidIanaTimezone(timeZone)) {
		throw new Error(`Invalid IANA timezone "${timeZone}"`);
	}
	const cron = parseCronExpression(expression);
	if (quiet?.start && quiet?.end) {
		parseClockHhMm(quiet.start);
		parseClockHhMm(quiet.end);
	}

	const MINUTE_MS = 60_000;
	let candidateMs = (Math.floor(afterMs / MINUTE_MS) + 1) * MINUTE_MS;
	const maxMs = candidateMs + 366 * 24 * 60 * MINUTE_MS;

	while (candidateMs <= maxMs) {
		const p = getZonedParts(candidateMs, timeZone);
		if (!cron.months.has(p.month)) {
			// Advance by 12 hours when month doesn't match, then snap when close.
			candidateMs += (24 - p.hour) * 60 * MINUTE_MS - p.minute * MINUTE_MS;
			continue;
		}
		if (!matchesCronDay(cron, p.day, p.weekday)) {
			candidateMs += (24 - p.hour) * 60 * MINUTE_MS - p.minute * MINUTE_MS;
			continue;
		}
		if (!cron.hours.has(p.hour)) {
			candidateMs += (60 - p.minute) * MINUTE_MS;
			continue;
		}
		if (!cron.minutes.has(p.minute)) {
			candidateMs += MINUTE_MS;
			continue;
		}
		if (quiet && isInQuietHours(candidateMs, timeZone, quiet)) {
			candidateMs += MINUTE_MS;
			continue;
		}
		return candidateMs;
	}
	return null;
}
