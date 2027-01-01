// The webhook kinds of `rcarmo.webhooks` (data only: every facet imports it).
//
// - `rcarmo.webhooks.webhook`: one incoming URL, `/x/rcarmo.webhooks/<thing id>`, made in a session and delivering
//   to that session. Its token lives in Pi's vault. Read is a Viewer's; Edit (configure, reveal or rotate the token,
//   test the script) is an Editor's, people and agents alike; its own rate limit is people-only.
// - `rcarmo.webhooks.limits`: one seeded at Pi, the Pi-wide request-body cap and rate limit, changed by people only.

import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Session,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { Location, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { webhooksPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

/** How long invocation history is kept. */
export const WEBHOOK_RETENTION_DAYS = 30;
export const WEBHOOK_RETENTION_MS = WEBHOOK_RETENTION_DAYS * 86_400_000;

/** Bounds on scripts, prompts and previews. */
export const WEBHOOK_SCRIPT_MAX_CHARS = 32_000;
export const WEBHOOK_PROMPT_MAX_CHARS = 24_000;
export const WEBHOOK_PAYLOAD_PROMPT_MAX_CHARS = 16_000;
export const WEBHOOK_PREVIEW_MAX_CHARS = 280;
/** How many invocations a webhook's state shows. */
export const WEBHOOK_HISTORY_SHOWN = 50;
/** The script's deadline and heap. */
export const WEBHOOK_SCRIPT_TIMEOUT_MS = 10_000;
export const WEBHOOK_SCRIPT_HEAP_BYTES = 32 * 1024 * 1024;

/** The Pi-wide limits' bounds and defaults. */
export const PAYLOAD_MIN_BYTES = 1_024;
export const PAYLOAD_MAX_BYTES = 1_048_576;
export const PAYLOAD_DEFAULT_BYTES = 65_536;
export const RATE_MAX_PER_MINUTE = 600;
export const RATE_DEFAULT_PER_MINUTE = 60;

/** The query parameter a bookmarklet carries the token in. */
export const TOKEN_QUERY = "token";

/** The HTTP methods a webhook may accept. */
export const WebhookMethod = oneOf("GET", "POST");
export type WebhookMethod = Static<typeof WebhookMethod>;

/** A webhook's settings: what it accepts, the script it runs, and what it enforces on its session. */
const SettingsFields = {
	methods: arr(WebhookMethod, { min: 1, max: 2 }),
	script: str({ max: WEBHOOK_SCRIPT_MAX_CHARS }),
	model: union([ModelChoice, nul()]),
	location: union([Location, nul()]),
	enabled: bool(),
};

/** A change of a webhook's settings: the fields given are replaced, the others kept. */
const SettingsPatchFields = {
	methods: opt(arr(WebhookMethod, { min: 1, max: 2 })),
	script: opt(str({ max: WEBHOOK_SCRIPT_MAX_CHARS })),
	model: opt(union([ModelChoice, nul()])),
	location: opt(union([Location, nul()])),
	enabled: opt(bool()),
};
export const WebhookSettingsV1 = obj(SettingsFields);
const WebhookSettingsPatchV1 = obj(SettingsPatchFields);

export const REDIRECT_NAME_MAX = 32;
export const REDIRECT_URL_MAX = 2_048;
export const REDIRECT_NAMED_MAX = 8;
export const RedirectName = str({ min: 1, max: REDIRECT_NAME_MAX });
const RedirectUrl = str({ min: 1, max: REDIRECT_URL_MAX });
export const WebhookRedirects = obj({
	defaultUrl: union([RedirectUrl, nul()]),
	named: arr(obj({ name: RedirectName, url: RedirectUrl }), { max: REDIRECT_NAMED_MAX }),
});
export type WebhookRedirects = Static<typeof WebhookRedirects>;
export const EMPTY_REDIRECTS: WebhookRedirects = { defaultUrl: null, named: [] };

export const WebhookSettings = obj({ ...SettingsFields, redirects: WebhookRedirects });
export type WebhookSettings = Static<typeof WebhookSettings>;
export const WebhookInputFields = { ...SettingsPatchFields, redirects: opt(WebhookRedirects) };
export const WebhookSettingsPatch = obj({ ...WebhookInputFields, expectedRedirects: opt(WebhookRedirects) });
export type WebhookSettingsPatch = Static<typeof WebhookSettingsPatch>;

/** The settings a new webhook starts with. */
export const DEFAULT_WEBHOOK_SETTINGS: WebhookSettings = {
	methods: ["POST"],
	script: "",
	model: null,
	location: null,
	enabled: true,
	redirects: EMPTY_REDIRECTS,
};

/** A webhook's own rate limit (0: only the Pi-wide limit applies). */
export const WebhookLimit = obj({ perMinute: int({ min: 0, max: RATE_MAX_PER_MINUTE }) });
export type WebhookLimit = Static<typeof WebhookLimit>;

/** How an invocation ended. */
const InvocationStatusesV1 = ["delivered", "ignored", "failed", "duplicate", "throttled"] as const;
export const InvocationStatus = oneOf(...InvocationStatusesV1, "redirected");
export type InvocationStatus = Static<typeof InvocationStatus>;

/** One recorded invocation, after the token was accepted. */
const InvocationFields = {
	id: str({ min: 1, max: 120 }),
	method: WebhookMethod,
	requestId: str({ max: 200 }),
	error: union([str({ max: 2_000 }), nul()]),
	payloadPreview: str({ max: WEBHOOK_PREVIEW_MAX_CHARS }),
	timestampMs: int({ min: 0 }),
};
export const Invocation = obj({ ...InvocationFields, status: InvocationStatus });
export type Invocation = Static<typeof Invocation>;

/** A webhook's recent invocations and the 30-day count. */
export const WebhookHistory = obj({ rows: arr(Invocation), total: int({ min: 0 }) });
export type WebhookHistory = Static<typeof WebhookHistory>;

/** Where a webhook answers: its path below every origin of the Pi. */
export const WebhookAddress = obj({
	path: str({ min: 1, max: 300 }),
	origins: arr(str({ max: 300 })),
});
export type WebhookAddress = Static<typeof WebhookAddress>;

/** A sample request a script is tested with. */
export const WebhookTestRequest = obj({
	method: WebhookMethod,
	query: opt(str({ max: 4_000 })),
	headers: opt(arr(obj({ name: str({ min: 1, max: 200 }), value: str({ max: 4_000 }) }), { max: 50 })),
	body: opt(str({ max: PAYLOAD_MAX_BYTES })),
});
export type WebhookTestRequest = Static<typeof WebhookTestRequest>;

/** What a script made of a request: the prompt it would send (`null`: none), its value, its console and its error. */
export const ScriptOutcomeFields = {
	ok: bool(),
	prompt: union([str(), nul()]),
	/** The script's value as JSON text (`null`: none). */
	value: union([str(), nul()]),
	output: arr(str()),
	error: union([str(), nul()]),
};
const ScriptOutcomeV1 = obj(ScriptOutcomeFields);
export const ScriptOutcome = obj({
	...ScriptOutcomeFields,
	redirect: opt(obj({ to: RedirectName, url: union([RedirectUrl, nul()]) })),
});
export type ScriptOutcome = Static<typeof ScriptOutcome>;

/** The webhook kind's one view (`rcarmo.webhooks.webhook`). */
export const WebhookView = webhooksPlugin.view("webhook");

/** An incoming webhook: a URL that starts work in the session it lives in. */
const TestArgs = obj({ request: WebhookTestRequest, script: opt(str({ max: WEBHOOK_SCRIPT_MAX_CHARS })) });

export const WebhookKindV1 = webhooksPlugin.thing("webhook", {
	version: 1,
	make: { atLeast: editor },
	input: WebhookSettingsPatchV1,
	state: {
		settings: WebhookSettingsV1,
		rateLimit: WebhookLimit,
		address: WebhookAddress,
		history: obj({
			rows: arr(obj({ ...InvocationFields, status: oneOf(...InvocationStatusesV1) })),
			total: int({ min: 0 }),
		}),
	},
	methods: {
		/** Changes the settings given; answers the settings then. */
		configure: method(WebhookSettingsPatchV1, WebhookSettingsV1),
		/** The token, read from Pi's vault. */
		token: method(undefined, obj({ token: str() })),
		/** Replaces the token: the old URL stops working at once. Answers the new token. */
		rotateToken: method(undefined, obj({ token: str() })),
		/** Runs the webhook's script (or `script`, a draft) on a sample request; sends nothing. */
		test: method(TestArgs, ScriptOutcomeV1),
		/** Sets the webhook's own rate limit. */
		setRateLimit: method(WebhookLimit, WebhookLimit),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["settings", "rateLimit", "address", "history"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "configure", "token", "rotateToken", "test"],
			atLeast: editor,
		},
		limit: { label: messages.message("tickLimit"), for: "people", gives: ["read", "setRateLimit"], atLeast: editor },
	},
});

// Chord fingerprints optional fields too. Keep v1 for existing holders; extend the same ticks in v2.
export const WebhookKind = WebhookKindV1.evolve(
	(e) =>
		e
			.state("settings", WebhookSettings)
			.state("history", WebhookHistory)
			.args("configure", WebhookSettingsPatch)
			.result("configure", WebhookSettings)
			.result("test", ScriptOutcome),
	{ input: obj(WebhookInputFields) },
);

/** A webhook's id. */
export type WebhookId = IdOf<typeof WebhookKind>;
/** A webhook's id as a schema. */
export const WebhookId = str<WebhookId>({ min: 1, max: 120 });

/** The Pi-wide limits on every webhook. */
export const WebhookLimitsValue = obj({
	maxPayloadBytes: int({ min: PAYLOAD_MIN_BYTES, max: PAYLOAD_MAX_BYTES }),
	perMinute: int({ min: 1, max: RATE_MAX_PER_MINUTE }),
});
export type WebhookLimitsValue = Static<typeof WebhookLimitsValue>;

export const DEFAULT_WEBHOOK_LIMITS: WebhookLimitsValue = {
	maxPayloadBytes: PAYLOAD_DEFAULT_BYTES,
	perMinute: RATE_DEFAULT_PER_MINUTE,
};

/** The Pi-wide webhook limits, seeded at Pi: read by everyone at Viewer, changed by people at Admin. */
export const WebhookLimitsKind = webhooksPlugin.thing("limits", {
	version: 1,
	seed: { name: "Webhook limits", input: {} },
	input: obj({}),
	state: { limits: WebhookLimitsValue },
	methods: {
		/** Changes the limits given; answers the limits then. */
		change: method(
			obj({
				maxPayloadBytes: opt(int({ min: PAYLOAD_MIN_BYTES, max: PAYLOAD_MAX_BYTES })),
				perMinute: opt(int({ min: 1, max: RATE_MAX_PER_MINUTE })),
			}),
			WebhookLimitsValue,
		),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["limits"], atLeast: viewer },
		// No rung: Admin's; people only, so no agent changes the Pi-wide limits.
		edit: { label: messages.message("tickEdit"), for: "people", gives: ["read", "change"] },
	},
});

export type WebhookLimitsId = IdOf<typeof WebhookLimitsKind>;

/** A request to close this session's Webhooks side-pane tabs (no payload: every closable one). */
export const WebhooksPaneCloseEvent = obj({});

/** The session's close requests for the Webhooks side pane, read by its pages (session Read). */
export const WebhooksPaneClose = webhooksPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: WebhooksPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

/** A webhook's URL path. */
export function webhookPath(thing: string): string {
	return webhooksPlugin.route(encodeURIComponent(thing));
}

/** A webhook's URL at `origin`, with the token in the query when given (a bookmarklet's form). */
export function webhookUrl(origin: string, path: string, token?: string): string {
	const base = `${origin.replace(/\/+$/, "")}${path}`;
	return token === undefined ? base : `${base}?${TOKEN_QUERY}=${encodeURIComponent(token)}`;
}
