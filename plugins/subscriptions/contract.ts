// Shared wire contract, data schemas, and personal preferences for `rcarmo.subscriptions`.

import {
	arr,
	bool,
	int,
	KindName,
	lit,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { subscriptionsPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";
export {
	estimatedTimeToHitLimitSeconds,
	monthlyDurationSeconds,
	type PacedUsageWindow,
	parseSubscriptionUsageDate,
	selectPacingWindow,
	type UsageWindowTiming,
	usageWindowTiming,
} from "./window-math.ts";

export const SUBSCRIPTION_PROVIDERS = [
	"github-copilot",
	"openai-codex",
	"openai",
	"anthropic",
	"xai",
	"radius",
	"opencode-go",
	"openrouter",
	"deepseek",
	"moonshotai",
	"moonshotai-cn",
	"mistral",
	"minimax",
	"minimax-cn",
	"zai",
	"zai-coding-cn",
] as const;

export const SubscriptionProvider = oneOf(...SUBSCRIPTION_PROVIDERS);
export type SubscriptionProvider = Static<typeof SubscriptionProvider>;

export function isSubscriptionProvider(value: string): value is SubscriptionProvider {
	return (SUBSCRIPTION_PROVIDERS as readonly string[]).includes(value);
}

export const ReportedAllowanceSchema = obj({
	quotaId: str(),
	sourceQuotaId: union([str(), nul()]),
	label: str(),
	unit: oneOf("requests", "credits", "completions", "unknown"),
	selected: bool(),
	entitlement: union([num(), nul()]),
	remaining: union([num(), nul()]),
	remainingPercent: union([num(), nul()]),
	remainingPercentSource: oneOf("reported", "quantity-estimate", "unknown"),
	unlimited: bool(),
	overageCount: union([num(), nul()]),
	overagePermitted: union([bool(), nul()]),
	creditsUsed: union([num(), nul()]),
	resetsAt: union([str(), nul()]),
});

export type ReportedAllowance = Static<typeof ReportedAllowanceSchema>;

export const UsageWindowSchema = obj({
	periodBasis: opt(lit("calendar-month-estimate")),
	limitName: str(),
	meteredFeature: union([str(), nul()]),
	kind: oneOf("primary", "secondary"),
	usedPercent: num(),
	durationSeconds: union([num(), nul()]),
	resetsAt: union([str(), nul()]),
	limitReached: opt(bool()),
});

export type UsageWindow = Static<typeof UsageWindowSchema>;

export const MAX_RESET_CREDIT_EXPIRIES = 8;
export const MISTRAL_VIBE_FEATURE = "mistral-vibe";

export const SubscriptionUsageSchema = obj({
	plan: union([str(), nul()]),
	checkedAt: str(),
	allowed: union([bool(), nul()]),
	limitReached: union([bool(), nul()]),
	credits: opt(obj({ unlimited: bool(), balance: union([str(), nul()]) })),
	resets: opt(obj({ available: int({ min: 0 }), expiries: opt(arr(str(), { max: MAX_RESET_CREDIT_EXPIRIES })) })),
	monthlyCredits: opt(obj({ used: num({ min: 0 }), limit: union([num({ min: 0 }), nul()]) })),
	balance: opt(obj({ currency: str(), available: num(), monthSpend: union([num(), nul()]) })),
	details: opt(arr(obj({ label: str(), value: str() }))),
	allowances: opt(arr(ReportedAllowanceSchema)),
	windows: arr(UsageWindowSchema),
});

export type SubscriptionUsage = Static<typeof SubscriptionUsageSchema>;

export const MAX_STEWARD_MASKING_LABELS = 32;

/**
 * A Steward masking relationship, labelled by counts only. The server facet
 * reads the Steward masking hook (which names exposed, masked and unavailable
 * model ids) and reduces it to this label before anything reaches the browser,
 * a worker or an agent: masked model ids never leave the server facet, and
 * neither do exposed or unavailable ones. `stewardId` is the steward provider
 * thing the session can already Use; counts say how many upstream models it
 * exposes, masks and keeps saved but unavailable.
 */
export const StewardMaskingLabelSchema = obj({
	stewardId: ProviderId,
	stewardName: str(),
	exposedModels: int({ min: 0 }),
	maskedModels: int({ min: 0 }),
	unavailableModels: int({ min: 0 }),
});

export type StewardMaskingLabel = Static<typeof StewardMaskingLabelSchema>;

const accountFields = {
	providerId: ProviderId,
	thingKind: opt(KindName),
	accountName: str(),
	provider: SubscriptionProvider,
	usage: union([SubscriptionUsageSchema, nul()]),
	stale: bool(),
	error: union([str(), nul()]),
	/**
	 * Present when this upstream account is reached through one or more
	 * Stewards the scope can Use. `providerId` stays a provider the scope can
	 * Use: the upstream thing when it is also directly visible, otherwise the
	 * first Steward. `thingKind`, `accountName` and `provider` always describe
	 * the upstream account whose usage this is.
	 */
	viaSteward: opt(arr(StewardMaskingLabelSchema, { max: MAX_STEWARD_MASKING_LABELS })),
};
export const SubscriptionAccountSchema = obj(accountFields);
// Owner UI only: match the active provider beyond the 32 visible labels.
// These identities come from the same usable roster as the picker.
const OwnerAccountSchema = obj({
	...accountFields,
	additionalStewards: opt(arr(obj({ stewardId: ProviderId, stewardName: str() }))),
});
export type SubscriptionAccount = Static<typeof OwnerAccountSchema>;

/** Whether an account row serves a usable provider: itself, or a Steward masking its upstream. */
export function accountServesProvider(account: SubscriptionAccount, providerId: ProviderId): boolean {
	return (
		account.providerId === providerId ||
		(account.viaSteward?.some((label) => label.stewardId === providerId) ?? false) ||
		(account.additionalStewards?.some((steward) => steward.stewardId === providerId) ?? false)
	);
}

/** Controls whether the fixed Subscriptions pane appears at the bottom of the Coding sidebar. */
export const RailPanelPreference = subscriptionsPlugin.preference<boolean>("rail-panel", {
	version: 1,
	schema: bool(),
	default: true,
});

export interface SubscriptionScope {
	readonly workspace: WorkspaceId;
	readonly agents: "own" | "new";
}

/** Owner UI: only providers the session's agents or a new session there may Use. */
export const Subscriptions = subscriptionsPlugin.remote("subscriptions", {
	version: 3,
	params: { workspace: WorkspaceId, agents: oneOf("own", "new") },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		list: method(
			obj({
				refresh: opt(bool()),
				providerId: opt(ProviderId),
			}),
			obj({ accounts: arr(OwnerAccountSchema) }),
		),
	},
});

/** Worker-scoped read-only contract returning redacted subscription windows & credit balances (zero OAuth tokens). */
export const SubscriptionsWorkerReader = subscriptionsPlugin.remote("worker-reader", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		list: method(
			obj({
				refresh: opt(bool()),
				providerId: opt(ProviderId),
			}),
			obj({ accounts: arr(SubscriptionAccountSchema) }),
		),
	},
});

// A live request, not saved layout state. Reopening later cannot replay a close.
export const SubscriptionsPaneCloseEvent = obj({});

export const SubscriptionsPaneClose = subscriptionsPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: SubscriptionsPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});
