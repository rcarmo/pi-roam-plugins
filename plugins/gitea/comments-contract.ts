import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	obj,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { giteaPlugin } from "./plugin.ts";

export const COMMENT_LIMIT = 8192;
export const COMMENT_TTL = 10 * 60_000;
export const COMMENT_QUEUE_LIMIT = 32;
const id = str({ min: 36, max: 36 });
const time = int({ min: 1 });
export const CommentInput = obj({
	repo: str({ min: 3, max: 201 }),
	number: int({ min: 1 }),
	pr: bool(),
	body: str({ min: 1, max: COMMENT_LIMIT }),
});
export type CommentInput = Static<typeof CommentInput>;
const requested = obj({ requested: lit(true) });
export const commentRequested = { requested: true } as const;
export const CommentProposals = giteaPlugin.remote("comment-proposals", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { propose: method(CommentInput, requested) },
});

const pending = obj({ id, requester: str({ max: 200 }), expires: time });
export type PendingComment = Static<typeof pending>;
const preview = obj({
	ticket: id,
	requester: str({ max: 200 }),
	session: SessionId,
	origin: str({ max: 300 }),
	account: str({ max: 100 }),
	repo: str({ max: 201 }),
	visibility: union([lit("public"), lit("private"), lit("internal"), lit("private-internal"), lit("unknown")]),
	number: int({ min: 1 }),
	pr: bool(),
	title: str({ max: 4096 }),
	state: union([lit("open"), lit("closed"), lit("draft"), lit("merged")]),
	updatedAt: str({ max: 40 }),
	body: str({ max: COMMENT_LIMIT }),
	expires: time,
});
export type CommentPreview = Static<typeof preview>;
const outcome = union([lit("posted"), lit("refused"), lit("uncertain")]);
export type CommentOutcome = Static<typeof outcome>;
export const CommentReviews = giteaPlugin.remote("comment-reviews", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { pending: arr(pending, { max: COMMENT_QUEUE_LIMIT }) },
	methods: {
		preview: method(obj({ id }), union([preview, nul()])),
		cancel: method(obj({ id }), bool()),
		approve: method(obj({ ticket: id }), outcome),
	},
});

// LF and tab are visible as whitespace in the literal preview; reject other controls,
// direction overrides, line separators and unpaired surrogates instead of rewriting.
export function literalCommentText(value: string): boolean {
	return (
		value.isWellFormed() &&
		value.trim().length > 0 &&
		!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.replaceAll(/[\n\t]/g, ""))
	);
}
