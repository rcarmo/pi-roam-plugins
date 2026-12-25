// Shared cheap filter. The server independently checks DNS on *every* hop before connecting.
const PRIVATE_SUFFIX = /\.(localhost|local|localdomain|internal|lan|home|arpa|test|invalid|example|onion)$/;
const SENSITIVE =
	/token|password|secret|signature|credential|api[-_]?key|^(key|auth|code|sig|session|jwt|access|x-amz-.+|x-goog-.+)$/i;

export function previewUrl(raw: string, base?: URL): URL | undefined {
	if (!raw || raw.length > 2048 || /[\p{Cc}\s\\]/u.test(raw)) return;
	const url = URL.parse(raw, base);
	if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return;
	// DNS names only. URL canonicalises numeric IPv4 spellings before this check.
	if (!/^[a-z0-9.-]+\.[a-z][a-z0-9-]+$/.test(url.hostname) || PRIVATE_SUFFIX.test(url.hostname)) return;
	if (/^\/(?:_pi-roam|_p4|_chord|local-login)(?:\/|$)/i.test(url.pathname)) return;
	for (const name of url.searchParams.keys()) if (SENSITIVE.test(name)) return;
	url.hash = "";
	return url.href.length <= 2048 ? url : undefined;
}
