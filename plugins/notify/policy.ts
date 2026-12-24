// Browser-safe outbound HTTPS URL policy and quiet-hour evaluation helpers for `rcarmo.notify` (zero Node builtins).

import type { NotifyPriority, NotifyQuietHours } from "./contract.ts";

function isPrivateOrLoopbackHost(hostname: string): boolean {
	const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0.0.0.0") return true;
	if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
	const m172 = h.match(/^172\.(\d+)\./);
	if (m172) {
		const second = Number(m172[1]);
		if (second >= 16 && second <= 31) return true;
	}
	if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:")) return true;
	return false;
}

/** Enforces strict outbound HTTPS destination bounds (forbidding cleartext HTTP, loopback, and private RFC1918/link-local hosts). */
export function validateHttpsDestinationUrl(rawUrl: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		throw new Error(`Invalid destination URL: "${rawUrl}"`);
	}
	if (parsed.protocol !== "https:") {
		throw new Error(`Outbound notification URL must use https: (got "${parsed.protocol}")`);
	}
	if (!parsed.hostname || isPrivateOrLoopbackHost(parsed.hostname)) {
		throw new Error(`Outbound notification URL host "${parsed.hostname}" is restricted by policy.`);
	}
	return parsed;
}

export function parseNotifyClockMinutes(hhmm: string): number {
	const m = hhmm.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
	if (!m) throw new Error(`Invalid HH:MM clock time "${hhmm}"`);
	return Number(m[1]) * 60 + Number(m[2]);
}

export function isQuietNow(nowMs: number, quiet: NotifyQuietHours): boolean {
	if (!quiet.enabled) return false;
	const startMin = parseNotifyClockMinutes(quiet.start);
	const endMin = parseNotifyClockMinutes(quiet.end);
	if (startMin === endMin) return false;

	const fmt = new Intl.DateTimeFormat("en-US", {
		timeZone: quiet.timezone || "UTC",
		hour: "numeric",
		minute: "numeric",
		hourCycle: "h23",
	});
	let hour = 0;
	let minute = 0;
	for (const part of fmt.formatToParts(new Date(nowMs))) {
		if (part.type === "hour") hour = Number(part.value) % 24;
		if (part.type === "minute") minute = Number(part.value);
	}
	const cur = hour * 60 + minute;
	return startMin < endMin ? cur >= startMin && cur < endMin : cur >= startMin || cur < endMin;
}

/** High-priority alerts and explicit `force` bypass quiet-hour suppression. */
export function shouldSuppressAlert(
	nowMs: number,
	quiet: NotifyQuietHours,
	priority: NotifyPriority,
	force = false,
): boolean {
	if (force || priority === "high") return false;
	return isQuietNow(nowMs, quiet);
}
