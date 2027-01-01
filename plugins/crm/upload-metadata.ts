// Supplemental fields contain no body, mail IDs, direction, or contact IDs.
import { arr, checkValue, obj, opt, type Static, str } from "@earendil-works/pi-roam/v1";

const Address = str({ min: 1, max: 254 });
const Name = str({ min: 1, max: 200 });
const common = {
	from: opt(Address),
	to: opt(arr(Address, { min: 1, max: 32 })),
	subject: opt(str({ min: 1, max: 512 })),
	sentAt: opt(str({ min: 1, max: 35 })),
};
export const uploadMetadataFields = { ...common, fromName: opt(Name) };
export const UploadMetadata = obj(uploadMetadataFields);
export type UploadMetadata = Static<typeof UploadMetadata>;

// A supplied name can fill a missing display name for a real From address. Keep its guard separately so that the
// address is not also saved as a sender fallback unless it filled a missing sender.
const StoredMetadata = obj({ ...common, fromName: opt(obj({ address: Address, name: Name })) });
export type StoredMetadata = Static<typeof StoredMetadata>;
export const MAX_STORED_UPLOAD_METADATA_BYTES = 16 * 1024;

const UNSAFE_LINE = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;
const ATOM = /^[a-z0-9!#$%&'*+\-/=?^_`{|}~]+$/i;
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-](\d{2}):(\d{2}))$/;

function mailbox(value: string): string | undefined {
	if (UNSAFE_LINE.test(value)) return;
	const address = value.trim();
	const [local, domain, extra] = address.split("@");
	if (!local || !domain || extra !== undefined || local.length > 64 || domain.length > 253) return;
	if (!local.split(".").every((atom) => ATOM.test(atom))) return;
	if (!domain.split(".").every((label) => DOMAIN_LABEL.test(label))) return;
	return address.toLowerCase();
}

function utc(value: string): string | undefined {
	if (UNSAFE_LINE.test(value)) return;
	const match = TIMESTAMP.exec(value);
	if (!match) return;
	const [, yearText, monthText, dayText, hours, minutes, seconds, offsetHours, offsetMinutes] = match;
	const year = Number(yearText);
	const month = Number(monthText);
	const day = Number(dayText);
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	if (month < 1 || month > 12 || day < 1 || day > days[month - 1]!) return;
	if (
		Number(hours) > 23 ||
		Number(minutes) > 59 ||
		Number(seconds) > 59 ||
		Number(offsetHours ?? 0) > 23 ||
		Number(offsetMinutes ?? 0) > 59
	)
		return;
	const instant = new Date(value);
	if (!Number.isFinite(instant.getTime()) || instant.getUTCFullYear() < 0 || instant.getUTCFullYear() > 9999) return;
	return instant.toISOString();
}

type CommonMetadata = Omit<UploadMetadata, "fromName">;
type FieldError = (field: string, reason: string) => never;

function normalize<T extends CommonMetadata>(metadata: T, fieldError: FieldError): T {
	if (!Object.keys(metadata).length) fieldError("metadata", "supply at least one field");
	const result = { ...metadata };
	if (metadata.from !== undefined)
		result.from = mailbox(metadata.from) ?? fieldError("from", "use a bare mailbox address");
	if (metadata.to !== undefined) {
		const recipients = metadata.to.map(
			(address, index) => mailbox(address) ?? fieldError(`to[${index + 1}]`, "use a bare mailbox address"),
		);
		if (new Set(recipients).size !== recipients.length) fieldError("to", "use distinct recipient addresses");
		result.to = recipients;
	}
	if (metadata.subject !== undefined)
		result.subject = line(metadata.subject) ?? fieldError("subject", "use a nonblank single line");
	if (metadata.sentAt !== undefined)
		result.sentAt =
			utc(metadata.sentAt) ?? fieldError("sentAt", "use a valid RFC 3339 time with an explicit timezone");
	return result;
}

function line(value: string): string | undefined {
	return UNSAFE_LINE.test(value) ? undefined : value.trim() || undefined;
}

/** The tool and wire schemas have already checked types, bounds, and unknown keys. Never echo field values. */
export function normalizeUploadMetadata(metadata: UploadMetadata, fileIndex: number): UploadMetadata {
	const fieldError: FieldError = (field, reason) => {
		throw new Error(`CRM upload file ${fileIndex + 1}, ${field}: ${reason}.`);
	};
	const result = normalize(metadata, fieldError);
	if (result.fromName !== undefined) {
		const name = line(result.fromName);
		if (!result.from || !name) fieldError("fromName", "use a nonblank single line with its sender address");
		result.fromName = name;
	}
	return result;
}

export function storedSupplement(metadata: UploadMetadata): StoredMetadata {
	const { fromName, from, ...fields } = metadata;
	return {
		...fields,
		...(from && { from }),
		...(fromName && from && { fromName: { address: from, name: fromName } }),
	};
}

export function readStoredSupplement(text: string): StoredMetadata {
	const corrupt = () => {
		throw new Error("Invalid stored CRM upload metadata");
	};
	if (new TextEncoder().encode(text).byteLength > MAX_STORED_UPLOAD_METADATA_BYTES) return corrupt();
	const value: unknown = JSON.parse(text);
	if (checkValue(StoredMetadata, value) !== undefined) return corrupt();
	const result = normalize(value as StoredMetadata, corrupt);
	if (result.fromName !== undefined) {
		const address = mailbox(result.fromName.address);
		const name = line(result.fromName.name);
		if (!address || !name || (result.from && address !== result.from)) return corrupt();
		result.fromName = { address, name };
	}
	return result;
}
