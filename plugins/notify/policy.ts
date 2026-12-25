// Browser-safe outbound HTTPS URL policy, quiet-hour evaluation, and Markdown stripping helpers for `rcarmo.notify` (zero Node builtins).

import type { NotifyPriority, NotifyQuietHours } from "./contract.ts";

/** Tests canonical URL IP literals and DNS answers against a conservative public-address policy. */
export function isPublicNotifyAddress(address: string): boolean {
	if (address.includes(":")) {
		// Use the browser's IPv6 parser to canonicalize DNS answers as well as URL literals.
		// Only global unicast is eligible; this also excludes mapped IPv4 and NAT64 prefixes.
		if (!/^[\da-f:.]+$/i.test(address)) return false;
		let host: string;
		try {
			host = new URL(`https://[${address}]/`).hostname.slice(1, -1);
		} catch {
			return false;
		}
		const [first, second] = host.split(":").map((part) => Number.parseInt(part, 16));
		return (
			first >= 0x2000 &&
			first <= 0x3fff &&
			!(first === 0x2001 && (second < 0x200 || second === 0xdb8 || Number.isNaN(second))) &&
			first !== 0x2002 && // 6to4
			first !== 0x3ffe && // retired 6bone
			first !== 0x3fff // documentation (conservatively exclude the entire /16)
		);
	}
	if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return false;
	const parts = address.split(".").map(Number);
	if (parts.some((part) => part > 255) || parts.join(".") !== address) return false;
	const [a, b, c] = parts;
	return !(
		a === 0 ||
		a === 10 ||
		a === 127 ||
		a >= 224 ||
		(a === 100 && b >= 64 && b < 128) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b < 32) ||
		(a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168)) ||
		(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
		(a === 203 && b === 0 && c === 113)
	);
}

/** Checks the URL itself; the server must separately validate and pin DNS answers at connect time. */
export function validateHttpsDestinationUrl(rawUrl: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		throw new Error("Invalid outbound notification URL.");
	}
	if (parsed.protocol !== "https:") {
		throw new Error(`Outbound notification URL must use https: (got "${parsed.protocol}")`);
	}
	if (parsed.username || parsed.password) {
		throw new Error("Outbound notification URL must not include credentials.");
	}
	const host = parsed.hostname.replace(/\.$/, "");
	const literal = host.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(host);
	const publicHost = literal
		? isPublicNotifyAddress(host.replace(/^\[|\]$/g, ""))
		: host.length <= 253 &&
			host.includes(".") &&
			host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
			!["localhost", "local", "internal", "lan", "home.arpa", "ts.net", "onion"].some(
				(suffix) => host === suffix || host.endsWith(`.${suffix}`),
			);
	if (!publicHost) {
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

/**
 * Strips CommonMark and GitHub-Flavored Markdown syntax into clean plain text for push notifications,
 * while preserving literal code contents, URLs when unlabelled, and snake_case identifiers.
 */
export function stripNotifyMarkdown(input: string): string {
	if (!input) return "";
	let text = input.replace(/\r\n?/g, "\n");

	// 1. Protect fenced code blocks (` ```lang ... ``` ` and `~~~lang ... ~~~`), keeping inner code verbatim.
	const placeholders: string[] = [];
	const stash = (literal: string): string => {
		const idx = placeholders.push(literal) - 1;
		return `\uE000MD${idx}\uE001`;
	};

	text = text.replace(/^(?:`{3,}|~{3,})[^\n]*\n([\s\S]*?)^(?:`{3,}|~{3,})\s*$/gm, (_match, body: string) =>
		stash(body.replace(/\n$/, "")),
	);

	// 2. Protect inline code spans (`code` or ``code``) so underscores, asterisks, and brackets inside code survive.
	text = text.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_match, _ticks: string, code: string) =>
		stash(code.trim() || code),
	);

	// 3. Convert HTML `<br>` tags to newlines and strip remaining inline HTML tags.
	text = text.replace(/<br\s*\/?>/gi, "\n");
	text = text.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^>\n]*)?>/g, "");

	// 4. Unwrap Markdown images, links, reference links, and autolinks.
	text = text.replace(/!\[([^\]]*)\]\((?:[^()\s]+|\([^()\s]*\))+(?:\s+["'][^"']*["'])?\)/g, (_m, alt: string) =>
		alt.trim(),
	);
	text = text.replace(
		/\[([^\]]*)\]\(([^()\s]+|\([^()\s]*\))(?:\s+["'][^"']*["'])?\)/g,
		(_m, label: string, url: string) => label.trim() || url.replace(/^\(|\)$/g, ""),
	);
	text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");
	text = text.replace(/<(https?:\/\/[^>\s]+)>/gi, "$1");
	text = text.replace(/<mailto:([^>\s]+)>/gi, "$1");

	// 5. Line-by-line structural cleanup (headings, blockquotes, lists, horizontal rules, GFM tables).
	const cleanedLines: string[] = [];
	for (const rawLine of text.split("\n")) {
		let line = rawLine;
		// Skip horizontal rules, Setext underlines, and GFM table alignment rows.
		if (/^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|={3,})\s*$/.test(line)) continue;
		if (/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line)) continue;
		// Strip reference link definitions (`[id]: https://...`).
		if (/^\s{0,3}\[[^\]]+\]:\s+\S+/.test(line)) continue;

		// Strip nested blockquotes (`> > text`).
		line = line.replace(/^\s{0,3}(?:>\s?)+/, "");
		// Strip ATX headings (`### Heading ###`).
		line = line.replace(/^\s{0,3}#{1,6}\s+/, "").replace(/\s+#+\s*$/, "");
		// Strip task list checkboxes and bullet / numbered list markers.
		line = line.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/, "");
		line = line.replace(/^\s*[-*+]\s+/, "");
		line = line.replace(/^\s*\d+[.)]\s+/, "");

		// Convert GFM table pipes (`| col1 | col2 |`) into clean ` · `-separated cells.
		if (/^\s*\|.*\|\s*$/.test(line)) {
			line = line
				.trim()
				.replace(/^\||\|$/g, "")
				.split("|")
				.map((cell) => cell.trim())
				.filter(Boolean)
				.join(" · ");
		}

		cleanedLines.push(line.replace(/[ \t]+$/g, ""));
	}
	text = cleanedLines.join("\n");

	// 6. Unwrap inline emphasis & strikethrough iteratively (preserving word-internal `snake_case`).
	for (let pass = 0; pass < 3; pass++) {
		const prev = text;
		text = text
			.replace(/~~([^~\n]+)~~/g, "$1")
			.replace(/\*\*\*([^*\n]+)\*\*\*/g, "$1")
			.replace(/\*\*([^*\n]+)\*\*/g, "$1")
			.replace(/\*([^*\n]+)\*/g, "$1")
			.replace(/(^|[^\w])___([^_\n]+)___(?=$|[^\w])/g, "$1$2")
			.replace(/(^|[^\w])__([^_\n]+)__(?=$|[^\w])/g, "$1$2")
			.replace(/(^|[^\w])_([^_\n]+)_(?=$|[^\w])/g, "$1$2");
		if (text === prev) break;
	}

	// 7. Unescape backslash-escaped Markdown punctuation (`\*`, `\_`, `\[`, etc.).
	text = text.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1");

	// 8. Restore stashed code spans and code blocks.
	text = text.replace(/\uE000MD(\d+)\uE001/g, (_m, indexStr: string) => placeholders[Number(indexStr)] ?? "");

	return text.replace(/\n{3,}/g, "\n\n").trim();
}
