// Pure validation for `rcarmo.restic`: repository URIs, paths, retention, and credential env keys.
// Nothing here touches the network, a machine, or a secret value beyond checking its shape.

/** Backends restic accepts as a repository prefix, plus a local absolute path. */
export const REPOSITORY_SCHEMES = ["s3:", "b2:", "azure:", "gs:", "sftp:", "rest:", "rclone:"] as const;

/** Cloud credential environment keys a staged credential may carry. Anything else is refused. */
export const CREDENTIAL_ENV_KEYS = [
	"AWS_ACCESS_KEY_ID",
	"AWS_SECRET_ACCESS_KEY",
	"AWS_SESSION_TOKEN",
	"AWS_DEFAULT_REGION",
	"B2_ACCOUNT_ID",
	"B2_ACCOUNT_KEY",
	"AZURE_ACCOUNT_NAME",
	"AZURE_ACCOUNT_KEY",
	"AZURE_ACCOUNT_SAS",
	"GOOGLE_PROJECT_ID",
	"GOOGLE_APPLICATION_CREDENTIALS",
	"OS_AUTH_URL",
	"OS_USERNAME",
	"OS_PASSWORD",
	"OS_TENANT_NAME",
	"OS_REGION_NAME",
] as const;

export type CredentialEnvKey = (typeof CREDENTIAL_ENV_KEYS)[number];

export interface Retention {
	readonly keepLast: number;
	readonly keepDaily: number;
	readonly keepWeekly: number;
	readonly keepMonthly: number;
}

export const EMPTY_RETENTION: Retention = { keepLast: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 };

function hasControl(value: string): boolean {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
	return /[\u0000-\u001f\u007f]/.test(value);
}

const badRepository = () => new Error("restic: invalid repository address for this backend");
const embeddedAuth = () =>
	new Error(
		"restic: repository URI must not embed a password, URL user info, query or fragment; stage credentials instead",
	);

function endpoint(address: string, protocol: RegExp, allowSftpUser = false): URL {
	const authority = /^[a-z]+:\/\/([^/]+)/.exec(address)?.[1];
	if (!authority) throw badRepository();
	if (authority.includes("@") && !(allowSftpUser && /^[a-zA-Z0-9_][\w.-]*@[^@]+$/.test(authority))) {
		throw embeddedAuth();
	}
	const host = authority.slice(authority.lastIndexOf("@") + 1);
	if (!/^(?:[a-zA-Z0-9][a-zA-Z0-9.-]*|\[[\da-fA-F:]+\])(?::\d{1,5})?$/.test(host)) throw badRepository();
	let url: URL;
	try {
		url = new URL(address);
	} catch {
		throw badRepository();
	}
	if (!protocol.test(url.protocol) || !url.hostname || url.password || (!allowSftpUser && url.username)) {
		throw badRepository();
	}
	return url;
}

/** A supported repository locator, without embedded credentials or backend overrides. */
export function validateRepositoryUri(raw: string): string {
	if (typeof raw !== "string" || !raw.isWellFormed()) throw badRepository();
	if (hasControl(raw)) throw new Error("restic: repository URI must not contain control characters");
	const uri = raw.trim();
	if (!uri) throw new Error("restic: repository URI is empty");
	if (uri.length > 2048) throw new Error("restic: repository URI is too long");
	if (uri.startsWith("-")) throw new Error("restic: repository URI must not start with a dash");
	if (uri.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(uri)) return validateAbsolutePath(uri, "repository path");
	if (/\s/.test(uri)) throw new Error("restic: repository URI must not contain whitespace");
	const scheme = REPOSITORY_SCHEMES.find((prefix) => uri.startsWith(prefix));
	if (!scheme)
		throw new Error(`restic: repository must be an absolute path or start with ${REPOSITORY_SCHEMES.join(", ")}`);
	const address = uri.slice(scheme.length);
	if (!address || address.startsWith("-") || address.includes("\\")) throw badRepository();
	if (/[?#]/.test(address)) throw embeddedAuth();
	const location = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;
	switch (scheme) {
		case "rest:":
			endpoint(address, /^https?:$/);
			break;
		case "s3:": {
			const url = endpoint(address.includes("://") ? address : `https://${address}`, /^https?:$/);
			if (url.pathname === "/" || url.pathname.startsWith("//")) throw badRepository();
			break;
		}
		case "sftp:":
			if (address.startsWith("//")) {
				const url = endpoint(`sftp:${address}`, /^sftp:$/, true);
				if (!url.pathname) throw badRepository();
			} else if (!/^(?:[a-zA-Z0-9_][\w.-]*@)?(?:[a-zA-Z0-9][\w.-]*|\[[\da-fA-F:]+\]):(?:\/)?[^:@]+$/.test(address)) {
				throw badRepository();
			}
			break;
		case "rclone:": // Only named remotes, no inline configuration or on-the-fly backend.
		case "b2:":
		case "azure:":
		case "gs:": {
			const colon = address.indexOf(":");
			if (
				colon < 1 ||
				!location.test(address.slice(0, colon)) ||
				/[:@]/.test(address.slice(colon + 1)) ||
				address.slice(colon + 1).startsWith("//")
			) {
				throw badRepository();
			}
			break;
		}
	}
	return uri;
}

/** An absolute POSIX or Windows path to back up or restore into; the filesystem root is refused. */
export function validateAbsolutePath(raw: string, what = "path"): string {
	if (typeof raw !== "string" || hasControl(raw) || !raw.isWellFormed())
		throw new Error(`restic: ${what} must be a valid path without control characters`);
	const path = raw.trim();
	if (!path) throw new Error(`restic: ${what} is empty`);
	if (path.length > 4096) throw new Error(`restic: ${what} is too long`);
	if (path.startsWith("-")) throw new Error(`restic: ${what} must not start with a dash`);
	if (path.startsWith("//")) throw new Error(`restic: ${what} must not use an ambiguous root`);
	const posix = path.startsWith("/");
	const windows = /^[a-zA-Z]:[\\/]/.test(path);
	if (!posix && !windows) throw new Error(`restic: ${what} must be an absolute path`);
	const segments = (windows ? path.slice(2).split(/[\\/]+/) : path.split(/\/+/)).filter(Boolean);
	if (segments.length === 0) {
		throw new Error(`restic: ${what} must not be the filesystem root`);
	}
	if (segments.some((part) => part === "." || part === ".."))
		throw new Error(`restic: ${what} must not contain dot segments`);
	return path;
}

export function validateBackupPaths(raw: readonly string[]): string[] {
	if (!Array.isArray(raw) || raw.length === 0) throw new Error("restic: at least one backup path is required");
	if (raw.length > 64) throw new Error("restic: at most 64 backup paths");
	const paths = raw.map((path) => validateAbsolutePath(path, "backup path"));
	return [...new Set(paths)];
}

/** One effective POSIX spelling for backup argv and reviewed rotation scope. Does not normalize evidence. */
export function effectiveBackupPaths(raw: readonly string[]): string[] {
	const paths = validateBackupPaths(raw);
	if (paths.some((path) => path.includes("\\") || !path.startsWith("/")))
		throw new Error("restic: rotation requires absolute POSIX backup paths without backslashes");
	return [...new Set(paths.map((path) => path.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/"))];
}

export function validateRetention(retention: Retention): Retention {
	for (const key of ["keepLast", "keepDaily", "keepWeekly", "keepMonthly"] as const) {
		const value = retention[key];
		if (!Number.isInteger(value) || value < 0 || value > 10_000) {
			throw new Error(`restic: retention ${key} must be an integer between 0 and 10000`);
		}
	}
	return retention;
}

/** Whether a retention policy keeps anything; `forget` with an empty policy is refused. */
export function retentionKeepsSomething(retention: Retention): boolean {
	return retention.keepLast + retention.keepDaily + retention.keepWeekly + retention.keepMonthly > 0;
}

/** `forget` policy flags for the non-zero retention counts, in a stable order. */
export function retentionArgs(retention: Retention): string[] {
	const args: string[] = [];
	if (retention.keepLast > 0) args.push("--keep-last", String(retention.keepLast));
	if (retention.keepDaily > 0) args.push("--keep-daily", String(retention.keepDaily));
	if (retention.keepWeekly > 0) args.push("--keep-weekly", String(retention.keepWeekly));
	if (retention.keepMonthly > 0) args.push("--keep-monthly", String(retention.keepMonthly));
	return args;
}

const SNAPSHOT_ID = /^[0-9a-f]{8,64}$/i;

/** A restic snapshot ID (short or full hex); `latest` is refused so a restore names one snapshot. */
export function validateSnapshotId(raw: string): string {
	const id = raw.trim();
	if (!SNAPSHOT_ID.test(id)) throw new Error("restic: snapshot ID must be 8–64 hex characters");
	return id.toLowerCase();
}

/** The staged credential payload: the repository password plus allowlisted cloud env entries. */
export interface Credential {
	readonly password: string;
	readonly env: Readonly<Partial<Record<CredentialEnvKey, string>>>;
}

export function validateCredential(input: {
	readonly password: string;
	readonly env?: Readonly<Record<string, string>>;
}): Credential {
	if (typeof input?.password !== "string" || !input.password) throw new Error("restic: repository password is empty");
	if (input.password.length > 4096) throw new Error("restic: repository password is too long");
	if (hasControl(input.password)) throw new Error("restic: repository password must not contain control characters");
	if (input.env !== undefined && (input.env === null || typeof input.env !== "object" || Array.isArray(input.env))) {
		throw new Error("restic: credential environment must be a record");
	}
	const env: Partial<Record<CredentialEnvKey, string>> = {};
	for (const [key, value] of Object.entries(input.env ?? {})) {
		if (!(CREDENTIAL_ENV_KEYS as readonly string[]).includes(key)) {
			throw new Error("restic: a credential environment key is not allowed");
		}
		if (typeof value !== "string" || !value || value.length > 8192 || hasControl(value)) {
			throw new Error(`restic: credential env value for ${key} is invalid`);
		}
		env[key as CredentialEnvKey] = value;
	}
	return { password: input.password, env };
}

/** Parses `KEY=value` lines from the make/settings form into a credential env record. */
export function parseCredentialEnv(text: string): Record<string, string> {
	const env: Record<string, string> = Object.create(null);
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const eq = trimmed.indexOf("=");
		if (eq <= 0) throw new Error("restic: credential env lines must be KEY=value");
		env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
	}
	return { ...env };
}

/** Replaces every secret value in `text` with a marker, for output that may be shown or stored. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
	let out = text;
	for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
		if (secret) out = out.split(secret).join("[redacted]");
	}
	return out;
}

export const MAX_BACKUP_OPTIONS = 32;
export const MAX_RESTORE_SELECTION = 32;
export const MAX_SNAPSHOT_ROWS = 200;

/** Do not display invisible directional controls or apparent replacement filenames. */
function cleanText(value: string) {
	return value.isWellFormed() && !hasControl(value) && !/[\p{Cf}\u0080-\u009f\u2028\u2029\ufffd]/u.test(value);
}

/** No trimming, normalisation or escape syntax: the LS path must keep its exact spelling. */
export function validateSnapshotPath(path: string, root = false): string {
	if (root && path === "/") return path;
	if (
		typeof path !== "string" ||
		!cleanText(path) ||
		path.length > 4096 ||
		!path.startsWith("/") ||
		path !== path.trimEnd() ||
		path
			.slice(1)
			.split("/")
			.some((part) => !part || part === "." || part === "..")
	)
		throw new Error("restic: snapshot paths must be unambiguous absolute paths");
	return path;
}

export function validateRestoreSelection(paths: readonly string[]): string[] {
	if (!Array.isArray(paths) || !paths.length || paths.length > MAX_RESTORE_SELECTION)
		throw new Error("restic: select between 1 and 32 snapshot paths");
	const unique = [
		...new Set(
			paths.map((path) => {
				const literal = validateSnapshotPath(path);
				// Restic's include option parses Go glob patterns, including backslash escapes.
				if (/[[\]*?\\]/.test(literal))
					throw new Error("restic: cannot restore a selection with glob characters or backslashes");
				return literal;
			}),
		),
	].sort();
	if (unique.some((path) => unique.some((parent) => path.startsWith(`${parent}/`))))
		throw new Error("restic: select a folder or items inside it, not both");
	return unique;
}

export function canSelectSnapshotPath(path: string): boolean {
	try {
		validateRestoreSelection([path]);
		return true;
	} catch {
		return false;
	}
}

// Supported subset of Restic pattern grammar: *, **, ?, and simple literal classes or ranges.
// Restic itself accepts more forms, including escapes. Refuse them rather than allow CLI warnings.
const EXCLUDE_CLASS = /\[\^?(?:[A-Za-z0-9_]-[A-Za-z0-9_]|[A-Za-z0-9_.])+\]/g;

export function validateBackupOptions(
	excludes: readonly string[] = [],
	tags: readonly string[] = [],
): { excludes: string[]; tags: string[] } {
	const list = (items: readonly string[], label: string, valid: (item: string) => boolean) => {
		if (!Array.isArray(items) || items.length > MAX_BACKUP_OPTIONS)
			throw new Error(`restic: at most ${MAX_BACKUP_OPTIONS} ${label} per repository`);
		for (const item of items) {
			if (
				typeof item !== "string" ||
				!item ||
				item.length > 256 ||
				item !== item.trim() ||
				!cleanText(item) ||
				!valid(item)
			)
				throw new Error(`restic: invalid ${label}; use one supported value per line`);
		}
		return [...new Set(items)];
	};
	return {
		excludes: list(excludes, "exclude patterns", (item) => {
			if (item.startsWith("!") || item.includes("\\") || item.includes("//") || item === "/") return false;
			if (item.split("/").some((part) => part === "." || part === "..")) return false;
			for (const [group] of item.matchAll(EXCLUDE_CLASS)) {
				for (const range of group.matchAll(/[A-Za-z0-9_]-[A-Za-z0-9_]/g)) {
					if (range[0].charCodeAt(0) > range[0].charCodeAt(2)) return false;
				}
			}
			return !/[[\]]/.test(item.replace(EXCLUDE_CLASS, ""));
		}),
		tags: list(tags, "backup tags", (item) => !item.includes(",")),
	};
}
