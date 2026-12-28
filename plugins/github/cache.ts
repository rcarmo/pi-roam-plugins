import { randomUUID } from "node:crypto";
import { readFileSync, renameSync } from "node:fs";
import { arr, bool, checkValue, int, obj, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { DailySchema, itemFields, LIMIT, SettingsSchema } from "./contract.ts";
import { fullName } from "./github.ts";

const cachedRepo = obj({
	name: str(),
	at: int({ min: 0 }),
	active: int({ min: 0 }),
	work: arr(obj({ ...itemFields, open: bool() }), { max: 2000 }),
	days: arr(DailySchema, { max: 30 }),
	partial: bool(),
	public: opt(bool()), // Accept this field in a saved file, but never trust it for sharing.
});
const disk = obj({
	settings: SettingsSchema,
	last: int({ min: 0 }),
	cache: arr(cachedRepo, { max: LIMIT }),
	failed: arr(str(), { max: LIMIT }),
});
type Disk = Static<typeof disk>;

function defaults(): Disk {
	return { settings: { enabled: true, start: 0, end: 0, repos: [] }, last: 0, cache: [], failed: [] };
}

function valid(value: unknown): value is Disk {
	if (checkValue(disk, value) !== undefined) return false;
	const { settings, cache, failed } = value as Disk;
	const selected = new Set(settings.repos);
	return (
		selected.size === settings.repos.length &&
		settings.repos.every((name) => fullName.test(name)) &&
		new Set(cache.map(({ name }) => name)).size === cache.length &&
		cache.every(({ name }) => selected.has(name)) &&
		new Set(failed).size === failed.length &&
		failed.every((name) => selected.has(name))
	);
}

export function loadCache(file: string, now: number): Disk {
	let encoded: string;
	try {
		encoded = readFileSync(file, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return defaults();
		throw error;
	}
	let saved: unknown;
	try {
		saved = JSON.parse(encoded);
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
	}
	if (valid(saved)) return saved;

	// Do not pretend to have recovered if we cannot preserve the original.
	renameSync(file, `${file}.corrupt-${now}-${randomUUID()}`);
	return defaults();
}
