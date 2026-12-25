import { arr, bool, int, nul, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";

export const scriptFields = {
	name: str({ min: 1, max: 48, pattern: "^[a-zA-Z][a-zA-Z0-9_-]*$" }),
	code: str({ min: 1, max: 8192 }),
	seconds: int({ min: 10, max: 86400 }),
};

const version = str({ max: 64 });
const sources = { url: str({ max: 2048 }), path: str({ max: 512 }) };
const sourceFields = { url: opt(sources.url), path: opt(sources.path), tokenFrom: opt(str({ max: 48 })) };
export const proposalFields = { ...scriptFields, ...sourceFields };
export const Proposal = obj(proposalFields);
export const SourceChange = obj({ name: scriptFields.name, version, ...sourceFields });
export type SourceChange = Static<typeof SourceChange>;
export const SourceList = obj({
	scripts: arr(
		obj({
			name: scriptFields.name,
			version,
			enabled: bool(),
			hasUrl: bool(),
			hasFile: bool(),
			hasToken: bool(),
			tokenFrom: opt(scriptFields.name),
		}),
	),
});
const config = {
	tokenFrom: opt(scriptFields.name),
	...scriptFields,
	...sources,
	version,
	hasToken: bool(),
	enabled: bool(),
	last: int(),
	status: oneOf("idle", "ok", "failed", "paused"),
};
export const FeedConfig = obj(config);
const ReviewedFeed = obj({ ...config, folder: str(), proposed: bool() });
export type ReviewedFeed = Static<typeof ReviewedFeed>;
const key = { name: scriptFields.name, version };
export const FeedAction = union([
	obj({ action: oneOf("list") }),
	obj({ action: oneOf("enable", "disable", "remove", "test"), ...key }),
	obj({ action: oneOf("save"), ...scriptFields, ...sources, version, token: opt(str({ max: 4096 })) }),
]);
export type FeedAction = Static<typeof FeedAction>;
export const FeedReply = union([nul(), obj({ items: arr(ReviewedFeed), preview: opt(str({ max: 1024 })) })]);
