// Web facet for `rcarmo.subscriptions`: contributes the owner-only frameless bottom sidebar meter,
// the permanent footer gauge beside Inbox (with a rich Context/Cache-style `Popover`),
// the splittable session `SubscriptionsPane` (`SessionParts`), `Your preferences -> Subscriptions`, and ⌘K commands.

import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import "./subscriptions.css";
import { IconButton, Meter, Stack } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	checkValue,
	defineFacet,
	type KindName,
	PI_WORKSPACE,
	type SessionId,
	sessionOf,
	Translations,
	WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckRow,
	type Command,
	command,
	DockToRightIcon,
	ErrorLine,
	type Held,
	Popover,
	pageHold,
	RefreshIcon,
	RowList,
	RowNote,
	useAction,
	useCommand,
	useEvents,
	useHeld,
	useMe,
	useMessages,
	usePageSlot,
	usePopup,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { openModalRoute, type Route, useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { ProviderMark } from "@earendil-works/pi-roam/v1/web/providers";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	SessionParts,
	type SideCommandsProps,
	type SidePartProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type CSSProperties,
	Fragment,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { changesSubtree } from "../../shared/dom-observer/changes.ts";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { useRailSlots } from "../../shared/rail-slot/rail-slot.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import {
	accountServesProvider,
	estimatedTimeToHitLimitSeconds,
	MISTRAL_VIBE_FEATURE,
	RailPanelPreference,
	type ReportedAllowance,
	type SubscriptionAccount,
	type SubscriptionProvider,
	type SubscriptionScope,
	Subscriptions,
	SubscriptionsPaneClose,
	type SubscriptionUsage,
	type UsageWindow,
	usageWindowTiming,
} from "./contract.ts";
import { SubscriptionAccountOpenSlot, SubscriptionRailDefaultSlot, SubscriptionsPane } from "./contract.web.ts";
import { DisclosureChevron } from "./disclosure.tsx";
import { SubscriptionsIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import {
	type ActiveModel,
	ModelUsageChart,
	useModelUsage,
	useModelUsageLabel,
	useModelUsageVisible,
} from "./model-usage-view.tsx";
import { subscriptionsPlugin } from "./plugin.ts";
import { TokenBars } from "./token-bars.tsx";
import { isExhaustedWindow, selectSummaryWindow } from "./window-math.ts";

const CURRENT = ["current"] as const;
const CHOICE_MODEL = ["model"] as const;
const EMPTY_READ = [] as const;
const ROSTER = ["listed", "complete"] as const;
const WORKSPACE_INFO = ["info"] as const;
const POLL_INTERVAL_MS = 60_000;
const CLOCK_INTERVAL_MS = 15_000;
/** Shared bottom-dock ordering: Subscriptions sits at 10 so a CPU/system pane at 20 docks directly below it. */
const SUBSCRIPTIONS_DOCK_ORDER = 10;

const PROVIDER_META: Readonly<Record<SubscriptionProvider, readonly [string, string, KindName]>> = {
	"github-copilot": ["GitHub Copilot", "Subscription", "pi.providers.github-copilot" as KindName],
	"openai-codex": ["OpenAI Codex", "Subscription", "pi.providers.openai-codex" as KindName],
	openai: ["OpenAI", "ChatGPT OAuth", "pi.providers.openai" as KindName],
	anthropic: ["Anthropic", "Subscription OAuth", "pi.providers.anthropic" as KindName],
	xai: ["xAI", "Subscription OAuth", "pi.providers.xai" as KindName],
	mistral: ["Mistral", "Beta API allowance", "pi.providers.mistral" as KindName],
	minimax: ["MiniMax", "M Plan", "pi.providers.minimax" as KindName],
	"minimax-cn": ["MiniMax CN", "M Plan", "pi.providers.minimax-cn" as KindName],
	zai: ["Z.AI", "GLM Coding Plan", "pi.providers.zai" as KindName],
	"zai-coding-cn": ["Z.AI Coding CN", "GLM Coding Plan", "pi.providers.zai-coding-cn" as KindName],
	radius: ["Radius", "Prepaid credits", "pi.providers.radius" as KindName],
	"opencode-go": ["OpenCode Go", "Subscription", "pi.providers.opencode-go" as KindName],
	openrouter: ["OpenRouter", "API credits", "pi.providers.openrouter" as KindName],
	deepseek: ["DeepSeek", "Prepaid balance", "pi.providers.deepseek" as KindName],
	moonshotai: ["Moonshot AI", "Prepaid balance", "pi.providers.moonshotai" as KindName],
	"moonshotai-cn": ["Moonshot AI CN", "Prepaid balance", "pi.providers.moonshotai-cn" as KindName],
};

const numberFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const creditFmt = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 17 });
const compactFmt = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function fmtCountCompact(n: number): string {
	return Math.abs(n) >= 10_000 ? compactFmt.format(n) : numberFmt.format(n);
}

function clampPct(n: number): number {
	return Math.max(0, Math.min(100, n));
}

function fmtPercent(n: number): string {
	return `${numberFmt.format(n)}%`;
}

function fmtMoney(currency: string, value: number): string {
	try {
		return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
	} catch {
		return `${currency} ${value.toFixed(2)}`;
	}
}

function fmtTimestamp(at: string): string {
	const ms = Date.parse(at);
	return Number.isFinite(ms) ? dateFmt.format(ms) : at;
}

function fmtDuration(seconds: number): string {
	if (seconds < 60) return "<1m";
	const minutes = Math.floor(seconds / 60);
	const days = Math.floor(minutes / 1440);
	const hours = Math.floor(minutes / 60) % 24;
	if (days > 0) return `${days}d${hours ? ` ${hours}h` : ""}`;
	if (hours > 0) return `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`;
	return `${minutes}m`;
}

function windowLength(s: number | null): string {
	return s === null ? "" : s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : fmtDuration(s);
}

function windowLabels(w: UsageWindow) {
	const length = windowLength(w.durationSeconds);
	const short = w.limitName === "AI credits" ? "AI" : length || w.limitName.slice(0, 2);
	const label = `${w.limitName}${length ? ` · ${length}${w.periodBasis ? " (estimated)" : ""}` : ""}`;
	return { short, label };
}

function buildWindowView(w: UsageWindow, now: number) {
	const at = new Date(now);
	const timing = usageWindowTiming(w, at);
	const elapsed = timing.elapsedPercent;
	const diff = timing.paceDifferenceSeconds;
	const reset = w.resetsAt === null ? null : Date.parse(w.resetsAt) - now;
	const estimate = estimatedTimeToHitLimitSeconds({ reported: w, timing });
	const resetText =
		reset === null ? "Reset not reported" : reset <= 0 ? "Reset due" : `Resets in ${fmtDuration(reset / 1000)}`;
	const resetShort = reset === null ? "–" : reset <= 0 ? "Due now" : `in ${fmtDuration(reset / 1000)}`;
	const elapsedText =
		elapsed === null ? "Elapsed not reported" : `${fmtPercent(elapsed)} elapsed${w.periodBasis ? " (est.)" : ""}`;
	const pace =
		diff === null
			? "Pace unavailable"
			: Math.abs(diff) < 60
				? "On pace"
				: `${fmtDuration(Math.abs(diff))} ${diff > 0 ? "ahead of" : "behind"} pace`;
	const forecast = isExhaustedWindow(w, at)
		? "Limit reached"
		: timing.state !== "active" || (w.limitReached === false && w.usedPercent >= 100)
			? "Unavailable"
			: Number.isFinite(estimate)
				? `in ${fmtDuration(estimate)}`
				: "Not before reset";
	const { short, label } = windowLabels(w);
	const used = clampPct(w.usedPercent);
	const reference = clampPct(elapsed ?? used);
	const style = {
		"--sub-shared-end": `${Math.min(used, reference)}%`,
		"--sub-gap-end": `${Math.max(used, reference)}%`,
		"--sub-elapsed": `${reference}%`,
		"--sub-gap": used > reference ? "var(--sub-ahead)" : "var(--sub-behind)",
	} as CSSProperties;
	const tooltip = `${label}: ${fmtPercent(w.usedPercent)} used; ${elapsedText}\n${resetText}${w.resetsAt ? ` (${fmtTimestamp(w.resetsAt)})` : ""}\n${pace} · ${forecast}`;
	return {
		short,
		label,
		style,
		used,
		reference,
		hasGap: used !== reference,
		elapsed,
		diff,
		resetText,
		resetShort,
		elapsedText,
		pace,
		forecast,
		tooltip,
	};
}

export const OpenSubscriptionsPaneCommand: Command = {
	id: subscriptionsPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: SubscriptionsIcon,
};

export const ToggleSidebarSubscriptionsCommand: Command = {
	id: subscriptionsPlugin.id("toggle-sidebar"),
	title: messages.message("commandToggleSidebar"),
	icon: DockToRightIcon,
};

export const OpenSubscriptionsSettingsCommand: Command = {
	id: subscriptionsPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: SubscriptionsIcon,
};

type SessionPaneOpener = { readonly session: SessionId; readonly open: () => void };
let activeSessionPaneOpener: SessionPaneOpener | undefined;
const openerListeners = new Set<() => void>();

function setSessionPaneOpener(opener: SessionPaneOpener | undefined): void {
	activeSessionPaneOpener = opener;
	for (const listener of openerListeners) listener();
}

function useSessionPaneOpener(session: SessionId | undefined): (() => void) | undefined {
	const [opener, setOpener] = useState(() => activeSessionPaneOpener);
	useEffect(() => {
		const sync = () => setOpener(() => activeSessionPaneOpener);
		openerListeners.add(sync);
		sync();
		return () => {
			openerListeners.delete(sync);
		};
	}, []);
	return opener?.session === session ? opener?.open : undefined;
}

// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(SubscriptionsPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const ids = closableSidePaneIds(tabs.views, SubscriptionsPane.part);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	pageHold(self, SubscriptionsPageHold);
	command(self, OpenSubscriptionsPaneCommand);
	command(self, ToggleSidebarSubscriptionsCommand);
	command(self, OpenSubscriptionsSettingsCommand);

	self.contribute(SessionParts, [
		sidePart({
			token: SubscriptionsPane,
			title: messages.message("title"),
			icon: SubscriptionsIcon,
			component: SubscriptionsSidePane,
			tabName: PaneCloseWatcher,
			route: { parse: () => ({ value: undefined, inner: [] }), format: () => [] },
			keepMounted: true,
			commands: SubscriptionsSessionCommands,
		}),
	]);

	preferenceSection(self, {
		name: "subscriptions",
		title: messages.message("title"),
		icon: SubscriptionsIcon,
		component: SubscriptionsPreferenceSection,
	});
});

function SubscriptionsPageHold() {
	const me = useMe();
	const isOwner = me?.kind === "person" && me.owner;
	const prefHold = useHeld(MyPreferences, isOwner ? { key: RailPanelPreference.name } : undefined, CURRENT);
	const railShown =
		prefHold.kind === "ready"
			? readPreferenceValue(RailPanelPreference, prefHold.held.data.current)
			: RailPanelPreference.default;
	const [, setRailShown] = usePreference(RailPanelPreference);
	const action = useAction();

	const toggleRail = useCallback(() => {
		void action.run((ctx) => setRailShown(!railShown, ctx));
	}, [action, railShown, setRailShown]);

	useCommand(ToggleSidebarSubscriptionsCommand, isOwner ? toggleRail : undefined);
	useCommand(
		OpenSubscriptionsSettingsCommand,
		isOwner ? () => openModalRoute(MeModalRoute, ["subscriptions"]) : undefined,
	);

	if (!isOwner) return null;
	return <SubscriptionsBottomDockController key={me.person} onToggleRail={toggleRail} railShown={railShown} />;
}

function SubscriptionsSessionCommands({ open, session }: SideCommandsProps<undefined>) {
	const me = useMe();
	const isOwner = me?.kind === "person" && me.owner;
	useCommand(OpenSubscriptionsPaneCommand, isOwner ? () => open() : undefined);

	useEffect(() => {
		if (!isOwner) return;
		const handler = { session, open: () => open() };
		setSessionPaneOpener(handler);
		return () => {
			if (activeSessionPaneOpener === handler) setSessionPaneOpener(undefined);
		};
	}, [isOwner, open, session]);

	return null;
}

interface SubscriptionPollState {
	readonly checked: boolean;
	readonly accounts: readonly SubscriptionAccount[];
	readonly loading: boolean;
	readonly error: string | undefined;
	readonly now: number;
	readonly refresh: () => void;
	readonly refreshProvider: (providerId: ProviderId) => void;
}

type StoreSnapshot = {
	readonly checked: boolean;
	readonly accounts: readonly SubscriptionAccount[];
	readonly loading: boolean;
	readonly error: string | undefined;
};

const INITIAL_STORE: StoreSnapshot = { checked: false, accounts: [], loading: false, error: undefined };
type SubscriptionClient = Held<typeof Subscriptions, typeof EMPTY_READ>["plain"];

/** A snapshot belongs to one admitted, mounted scope and live provider roster. */
function SubscriptionScopeData({
	client,
	providers,
	children,
}: {
	readonly client: SubscriptionClient;
	readonly providers: ReadonlySet<ProviderId>;
	readonly children: (state: SubscriptionPollState, providers: ReadonlySet<ProviderId>) => ReactNode;
}) {
	const [snap, setSnap] = useState(INITIAL_STORE);
	const [now, setNow] = useState(Date.now);
	const request = useRef<AbortController | null>(null);
	const load = useCallback(
		(manual: boolean, target?: ProviderId) => {
			if (document.visibilityState === "hidden" || (target !== undefined && !providers.has(target))) return;
			if (request.current !== null && !manual && target === undefined) return;
			request.current?.abort();
			const controller = new AbortController();
			request.current = controller;
			const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
			setSnap((before) => ({ ...before, loading: true }));
			void client
				.list(
					{ ...(manual ? { refresh: true } : {}), ...(target !== undefined ? { providerId: target } : {}) },
					withAbortSignal(signal, BACKGROUND_CONTEXT),
				)
				.then(
					({ accounts }) => {
						if (signal.aborted || request.current !== controller) return;
						const allowed = accounts.filter((a) => providers.has(a.providerId));
						setSnap((before) => {
							let next = allowed;
							if (target !== undefined) {
								const replacement = allowed.find((a) => a.providerId === target);
								next = before.accounts.filter((a) => a.providerId !== target);
								if (replacement) {
									const index = before.accounts.findIndex((a) => a.providerId === target);
									next.splice(index < 0 ? next.length : index, 0, replacement);
								}
							}
							return { checked: true, accounts: next, loading: false, error: undefined };
						});
					},
					(err: unknown) => {
						if (controller.signal.aborted || request.current !== controller) return;
						setSnap((before) => ({
							...before,
							accounts: before.accounts.map((a) => (a.usage ? { ...a, stale: true } : a)),
							loading: false,
							error: err instanceof Error ? err.message : "Could not check subscriptions.",
						}));
					},
				)
				.finally(() => {
					if (request.current === controller) {
						request.current = null;
						setSnap((before) => (before.loading ? { ...before, loading: false } : before));
					}
				});
		},
		[client, providers],
	);

	useLayoutEffect(() => {
		if (providers.size === 0) {
			setSnap({ ...INITIAL_STORE, checked: true });
			return;
		}
		load(false);
		const tick = () => {
			if (document.visibilityState !== "hidden") setNow(Date.now());
		};
		const poll = setInterval(() => load(false), POLL_INTERVAL_MS);
		const clock = setInterval(tick, CLOCK_INTERVAL_MS);
		const onVisible = () => {
			tick();
			load(false);
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			request.current?.abort();
			request.current = null;
			clearInterval(poll);
			clearInterval(clock);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [load, providers]);

	return children(
		{
			...snap,
			now,
			refresh: useCallback(() => {
				if (providers.size) load(true);
			}, [load, providers]),
			refreshProvider: useCallback((providerId) => load(false, providerId), [load]),
		},
		providers,
	);
}

function ScopedSubscriptions({
	scope,
	status,
	children,
}: {
	readonly scope: SubscriptionScope;
	readonly status?: (state: "loading" | "unavailable") => ReactNode;
	readonly children: Parameters<typeof SubscriptionScopeData>[0]["children"];
}) {
	const hold = useHeld(Subscriptions, scope, EMPTY_READ);
	const offered = useHeld(SessionModels, hold.kind === "ready" ? scope : undefined, ROSTER);
	const roster = offered.kind === "ready" && offered.held.data.complete ? offered.held.data.listed.rows : undefined;
	const rosterKey = JSON.stringify(roster?.map(({ provider }) => provider).sort() ?? []);
	const providers = useMemo(() => new Set<ProviderId>(JSON.parse(rosterKey)), [rosterKey]);
	if (hold.kind !== "ready" || roster === undefined) {
		const refused =
			hold.kind === "unavailable" ||
			hold.kind === "failed" ||
			offered.kind === "unavailable" ||
			offered.kind === "failed";
		return status?.(refused ? "unavailable" : "loading") ?? null;
	}
	return (
		<SubscriptionScopeData
			client={hold.held.plain}
			providers={providers}
			key={JSON.stringify([scope.workspace, scope.agents, rosterKey])}
		>
			{children}
		</SubscriptionScopeData>
	);
}

/** Reads the `(ProviderLabel)` text rendered inside the active composer's `ModelPicker` (Start screen or optimistic pick). */
function readActiveComposerProviderLabel(root: HTMLElement): string | undefined {
	const nameEl =
		root.querySelector<HTMLElement>("[data-focused] [data-composer-root] [data-providers-name]") ??
		root.querySelector<HTMLElement>("[data-composer-root] [data-providers-name]");
	const siblingText = nameEl?.nextElementSibling?.textContent?.trim();
	if (!siblingText) return undefined;
	const match = /^\((.+)\)$/.exec(siblingText);
	return match?.[1]?.trim() || undefined;
}

/** Resolve a visible subagent by its conversation key, not by a possibly duplicated tab label. */
export function readFocusedSubagent(root: HTMLElement): ConversationKey | undefined {
	const body =
		root.querySelector("[data-pane-group][data-focused] > [data-pane-body]") ??
		root.querySelector('[data-pane-layout][data-form="chips"] [data-pane-body]');
	const key = body?.querySelector<HTMLElement>("[data-subagents-pane]")?.dataset.subagentsPane;
	return key && /^[1-9]\d{0,19}$/.test(key) ? (key as ConversationKey) : undefined;
}

interface ActiveChatContext {
	readonly workspace: WorkspaceId;
	readonly agents: SubscriptionScope["agents"];
	readonly startPreset?: WorkspaceId;
	readonly focusedConversation?: ConversationKey;
	readonly pickerProviderLabel: string | undefined;
}

const SESSION_MARK = "data-coding-session";
const START_MARK = "data-coding-start-composer";
const WHERE_MARK = "data-coding-where";
const MAIN = "[data-coding-app] > main";
const CODING_CONTEXT = `[${SESSION_MARK}],[${START_MARK}],[${WHERE_MARK}]`;

function workspaceOf(value?: string | null): WorkspaceId | undefined {
	return value && checkValue(WorkspaceId, value) === undefined ? (value as WorkspaceId) : undefined;
}

function readDomChatContext(): ActiveChatContext | undefined {
	// The phone drawer is portalled outside the app. Both rails follow the main area, not another app's embedded composer.
	const mains = document.querySelectorAll<HTMLElement>(MAIN);
	const main = mains.length === 1 ? mains[0] : undefined;
	if (!main) return;
	const root = main.querySelector<HTMLElement>(`[${SESSION_MARK}],[${START_MARK}]`);
	if (!root) return;
	const session = workspaceOf(root.getAttribute(SESSION_MARK));
	if (session !== undefined)
		return {
			workspace: session,
			agents: "own",
			focusedConversation: readFocusedSubagent(root),
			pickerProviderLabel: readActiveComposerProviderLabel(root),
		};
	const startPreset = workspaceOf(root.getAttribute(START_MARK));
	const workspace = workspaceOf(
		root.querySelector(`[data-coding-start-places] [${WHERE_MARK}]`)?.getAttribute(WHERE_MARK),
	);
	if (workspace !== undefined && startPreset !== undefined)
		return {
			workspace,
			agents: "new",
			startPreset,
			pickerProviderLabel: readActiveComposerProviderLabel(root),
		};
}

/** The host may keep the previous view mounted while the selected address resolves. Never use its old scope. */
function atCurrentAddress(context: ActiveChatContext, route: Route, pi: WorkspaceId | undefined): boolean {
	if (route.kind === "unknown" || (route.kind !== "home" && route.face.kind === "settings")) return false;
	const piece = route.kind === "at" ? [] : route.piece;
	if (piece[0] === "~inbox" || piece[0] === "~settings") return false;
	if (piece[0] === "~new") return context.agents === "new" && context.startPreset === piece[1];
	const addressed =
		route.kind === "home" ? pi : route.target.kind === "workspace" ? route.target.workspace : undefined;
	return addressed !== undefined && (context.agents === "own" ? context.workspace : context.startPreset) === addressed;
}

function domChatStore() {
	let current = readDomChatContext();
	const subscribe = (changed: () => void) => {
		const sync = () => {
			const next = readDomChatContext();
			if (
				current?.workspace === next?.workspace &&
				current?.agents === next?.agents &&
				current?.startPreset === next?.startPreset &&
				current?.focusedConversation === next?.focusedConversation &&
				current?.pickerProviderLabel === next?.pickerProviderLabel
			)
				return;
			current = next;
			// Store listeners synchronously withdraw the old scope before the next browser paint.
			changed();
		};
		const observer = new MutationObserver((records) => {
			const relevant = records.some((record) => {
				const target = record.target instanceof Element ? record.target : record.target.parentElement;
				if (!target) return false;
				if (record.type === "attributes") {
					if (record.attributeName === "data-focused") return target.hasAttribute("data-pane-group");
					return true;
				}
				// The account label is a sibling of the model name. Ignore edits to the prompt itself.
				if (target.closest("[data-composer-root]") && !target.closest("[data-message]")) return true;
				return changesSubtree(
					record,
					`${MAIN},${CODING_CONTEXT},[data-subagents-pane],[data-pane-body],[data-providers-name]`,
				);
			});
			if (relevant) sync();
		});
		observer.observe(document.body, {
			childList: true,
			subtree: true,
			characterData: true,
			attributes: true,
			attributeFilter: [
				SESSION_MARK,
				START_MARK,
				WHERE_MARK,
				"data-focused",
				"data-form",
				"data-pane",
				"data-subagents-pane",
				"data-composer-root",
				"data-providers-name",
			],
		});
		sync();
		return () => observer.disconnect();
	};
	return { subscribe, snapshot: () => current };
}

function useDomChatContext(): ActiveChatContext | undefined {
	const route = useRoute();
	const pi = useWorkspace(
		route.kind === "home" && route.piece[0] !== "~new" ? PI_WORKSPACE : undefined,
		WORKSPACE_INFO,
	);
	const [store] = useState(domChatStore);
	const ctx = useSyncExternalStore(store.subscribe, store.snapshot);

	return ctx && atCurrentAddress(ctx, route, pi.kind === "ready" ? pi.held.data.info.workspace : undefined)
		? ctx
		: undefined;
}

/** Read executed-history scope from the focused subagent or the session's current main conversation. */
function SessionActiveModelProbe({
	session,
	focusedConversation,
	onModel,
}: {
	readonly session: SessionId;
	readonly focusedConversation: ConversationKey | undefined;
	readonly onModel: (activeModel: ActiveModel | undefined) => void;
}) {
	const main = useMainConversation(session);
	const activeConversation = focusedConversation ?? (main.kind === "ready" ? main.main : undefined);

	const choiceHold = useHeld(
		ConversationChoice,
		activeConversation !== undefined ? { session, conversation: activeConversation } : undefined,
		CHOICE_MODEL,
	);
	const choice = choiceHold.kind === "ready" ? choiceHold.held.data.model : null;

	useLayoutEffect(() => {
		onModel(choice && activeConversation ? { session, conversation: activeConversation, choice } : undefined);
	}, [session, activeConversation, choice, onModel]);

	return null;
}

/** Portals the permanent quota gauge beside Inbox, independently of the collapsible dock panel. */
function FootGaugeSlot({ footer, children }: { readonly footer: HTMLElement; readonly children: ReactNode }) {
	const [slot, setSlot] = useState<HTMLSpanElement | null>(null);

	useLayoutEffect(() => {
		const target = footer.ownerDocument.createElement("span");
		target.setAttribute("data-rcarmo-foot-gauge-slot", "");
		let active = true;
		const sync = () => {
			if (!active) return;
			const anchor =
				footer.querySelector(":scope > [data-coding-inbox-entry]") ??
				footer.querySelector(":scope > [data-coding-things-switch]") ??
				footer.querySelector(":scope > [data-coding-pi-settings]");
			if (target.parentElement === footer && (anchor === null || target.nextElementSibling === anchor)) return;
			if (target.parentElement === footer && typeof footer.moveBefore === "function") {
				footer.moveBefore(target, anchor);
				return;
			}
			const focused = footer.ownerDocument.activeElement;
			footer.insertBefore(target, anchor);
			if (
				focused instanceof HTMLElement &&
				target.contains(focused) &&
				footer.ownerDocument.activeElement !== focused
			) {
				focused.focus({ preventScroll: true });
			}
		};
		sync();
		setSlot(target);
		const observer = new MutationObserver(sync);
		observer.observe(footer, { childList: true });
		return () => {
			active = false;
			observer.disconnect();
			target.remove();
		};
	}, [footer]);

	return slot?.parentElement === footer ? createPortal(children, slot) : null;
}

export function selectFeaturedAccount(
	accounts: readonly SubscriptionAccount[],
	activeProviderId: ProviderId | undefined,
	pickerProviderLabel: string | undefined,
): SubscriptionAccount | undefined {
	if (activeProviderId !== undefined) return accounts.find((a) => accountServesProvider(a, activeProviderId));
	if (!pickerProviderLabel) return accounts[0];
	// The start screen shows the provider row name, not a generic provider type.
	// A Steward row shows the steward's name; its account row is the upstream's.
	const matches = accounts.filter(
		(account) =>
			account.accountName === pickerProviderLabel ||
			(account.viaSteward?.some((label) => label.stewardName === pickerProviderLabel) ?? false) ||
			account.additionalStewards?.some((steward) => steward.stewardName === pickerProviderLabel),
	);
	return matches.length === 1 ? matches[0] : undefined;
}

function orderAccountsByActive(
	accounts: readonly SubscriptionAccount[],
	activeAccountId: ProviderId | undefined,
): readonly SubscriptionAccount[] {
	if (!activeAccountId) return accounts;
	const match = accounts.find((a) => accountServesProvider(a, activeAccountId));
	if (!match) return accounts;
	return [match, ...accounts.filter((a) => a.providerId !== match.providerId)];
}

function SubscriptionsBottomDockController({
	railShown,
	onToggleRail,
}: {
	readonly railShown: boolean;
	readonly onToggleRail: () => void;
}) {
	const domChat = useDomChatContext();
	const mounts = useRailSlots("subscriptions", SUBSCRIPTIONS_DOCK_ORDER);
	if (domChat === undefined || mounts.length === 0) return null;
	const { workspace, agents } = domChat;
	return (
		<ScopedSubscriptions scope={{ workspace, agents }}>
			{(state, providers) => (
				<SubscriptionsDockReadout
					domChat={domChat}
					mounts={mounts}
					onToggleRail={onToggleRail}
					providers={providers}
					railShown={railShown}
					state={state}
				/>
			)}
		</ScopedSubscriptions>
	);
}

function SubscriptionsDockReadout({
	domChat,
	mounts,
	onToggleRail,
	providers,
	railShown,
	state,
}: {
	readonly domChat: ActiveChatContext;
	readonly mounts: ReturnType<typeof useRailSlots>;
	readonly onToggleRail: () => void;
	readonly providers: ReadonlySet<ProviderId>;
	readonly railShown: boolean;
	readonly state: SubscriptionPollState;
}) {
	const session = domChat.agents === "own" ? sessionOf(domChat.workspace) : undefined;
	const [sessionModel, setSessionModel] = useState<ActiveModel | undefined>(undefined);
	const activeModel =
		sessionModel?.session === session && sessionModel && providers.has(sessionModel.choice.provider)
			? sessionModel
			: undefined;
	const effectiveProviderId = sessionModel?.session === session ? sessionModel?.choice.provider : undefined;

	const featured = useMemo(
		() => selectFeaturedAccount(state.accounts, effectiveProviderId, domChat.pickerProviderLabel),
		[state.accounts, effectiveProviderId, domChat.pickerProviderLabel],
	);
	const activeAccountId = featured?.providerId;
	const prevActiveRef = useRef<ProviderId | undefined>(undefined);

	useEffect(() => {
		if (effectiveProviderId === undefined && !domChat.pickerProviderLabel) return;
		if (activeAccountId !== undefined && activeAccountId !== prevActiveRef.current) {
			prevActiveRef.current = activeAccountId;
			state.refreshProvider(activeAccountId);
		} else if (activeAccountId === undefined) {
			prevActiveRef.current = undefined;
		}
	}, [activeAccountId, state.refreshProvider, effectiveProviderId, domChat.pickerProviderLabel]);

	const openPane = useSessionPaneOpener(session);

	const orderedAccounts = useMemo(
		() => orderAccountsByActive(state.accounts, activeAccountId),
		[state.accounts, activeAccountId],
	);
	const footers = useMemo(() => mounts.map(({ footer }) => footer), [mounts]);
	const railVisible = useModelUsageVisible(footers);
	const modelUsage = useModelUsage(
		state.checked && !featured && mounts.length > 0 ? activeModel : undefined,
		railVisible,
	);
	const hasReadout = orderedAccounts.length > 0 || modelUsage !== undefined;

	return (
		<>
			{session !== undefined ? (
				<SessionActiveModelProbe
					focusedConversation={domChat.focusedConversation}
					onModel={setSessionModel}
					session={session}
				/>
			) : null}
			{mounts.map((mount) => (
				<Fragment key={mount.id}>
					<FootGaugeSlot footer={mount.footer}>
						{hasReadout ? (
							<PermanentFootSubscriptionGauge
								accounts={orderedAccounts}
								collapsed={mount.collapsed}
								featured={featured}
								loading={state.loading}
								modelUsage={modelUsage}
								now={state.now}
								onOpenPane={openPane}
								onRefresh={state.refresh}
								onToggleRail={onToggleRail}
								railShown={railShown}
							/>
						) : null}
					</FootGaugeSlot>
					{hasReadout && railShown && !mount.collapsed
						? createPortal(
								<div className="subscriptions-root subscriptions-rail-pane" data-subscriptions-rail="">
									<SubscriptionsPanelContent
										activeAccountId={activeAccountId}
										compactRail
										modelUsage={modelUsage}
										onOpenPane={openPane}
										railScope={`${domChat.agents}:${domChat.workspace}`}
										state={state}
									/>
								</div>,
								mount.slot,
							)
						: null}
				</Fragment>
			))}
		</>
	);
}

function ChatGPTUsageLink() {
	const { t } = useMessages(messages);
	return (
		<a
			className="subscriptions-pop-link"
			href="https://chatgpt.com/settings/usage"
			rel="noopener noreferrer"
			target="_blank"
		>
			{t("viewChatGPTUsage")} <span aria-hidden="true">↗</span>
		</a>
	);
}

/**
 * Count-only Steward masking labels: which Steward reaches this upstream
 * account and how many of its models are exposed, masked or unavailable.
 * Model ids are never part of the account payload, so none can render here.
 */
function ViaStewardLines({ account }: { readonly account: SubscriptionAccount }) {
	const { t } = useMessages(messages);
	if (!account.viaSteward?.length) return null;
	return (
		<>
			{account.viaSteward.map((label) => (
				<small
					className="subscription-via-steward"
					data-subscription-via-steward={label.stewardId}
					key={label.stewardId}
				>
					{t(
						"viaStewardLabel",
						label.stewardName,
						label.exposedModels,
						label.maskedModels,
						label.unavailableModels,
					)}
				</small>
			))}
		</>
	);
}

/** Rich Context/Cache-style figure section inside the permanent Inbox-side gauge Popover (`figures.tsx` parity). */
function AccountPopoverSection({
	account,
	heading,
	now,
}: {
	readonly account: SubscriptionAccount;
	readonly heading: "title" | "part";
	readonly now: number;
}) {
	const { t } = useMessages(messages);
	const [, subtitle, fallbackKind] = PROVIDER_META[account.provider];
	const markKind = account.thingKind ?? fallbackKind;
	const { usage } = account;
	const billing = useCodexBillingFacts(usage, now, true);
	const windows = usage?.windows ?? [];
	const at = new Date(now);
	const selected = selectSummaryWindow(windows, at);
	const balance = usage?.balance;
	const planText = usage?.plan ?? subtitle;

	let headline = "–";
	if (selected !== undefined) {
		headline = isExhaustedWindow(selected, at)
			? t("limitReachedLabel")
			: t("allowanceLeft", fmtPercent(clampPct(100 - selected.usedPercent)));
	} else if (balance !== undefined) {
		headline = fmtMoney(balance.currency, balance.available);
	} else if (account.error !== null) {
		headline = t("unavailable");
	}

	const titleInner = (
		<>
			<ProviderMark kind={markKind} name={account.accountName} size="12px" />
			<span className="subscriptions-pop-name">{account.accountName}</span>
			{planText ? <span className="subscriptions-pop-plan">· {planText}</span> : null}
		</>
	);

	const staleReading =
		account.stale && usage ? (
			<div>
				<dt>{t("readingLabel")}</dt>
				<dd>{t("staleReading", fmtTimestamp(usage.checkedAt))}</dd>
			</div>
		) : null;

	if (selected !== undefined) {
		const view = buildWindowView(selected, now);

		const ahead = view.used > view.reference;
		const matchingQuota = usage?.allowances?.find((q) => q.quotaId === selected.meteredFeature);
		const usedQty =
			matchingQuota?.creditsUsed ??
			(matchingQuota && matchingQuota.entitlement !== null && matchingQuota.remaining !== null
				? Math.max(0, matchingQuota.entitlement - matchingQuota.remaining)
				: null);
		const usedDetail =
			matchingQuota && matchingQuota.entitlement !== null && usedQty !== null
				? `${fmtPercent(selected.usedPercent)} (${fmtCountCompact(usedQty)}/${fmtCountCompact(matchingQuota.entitlement)})`
				: fmtPercent(selected.usedPercent);

		return (
			<section className="subscriptions-pop-section" data-subscriptions-pop-account={account.providerId}>
				<header className="subscriptions-pop-head">
					{heading === "title" ? (
						<Popover.Title className="subscriptions-pop-title">{titleInner}</Popover.Title>
					) : (
						<h3 className="subscriptions-pop-heading">{titleInner}</h3>
					)}
					<span className="subscriptions-pop-headline" data-subscriptions-headline="">
						{headline}
					</span>
				</header>
				<QuotaMeter view={view} />
				<ViaStewardLines account={account} />
				<dl className="subscriptions-pop-rows">
					<div>
						<dt>{t("allowanceLabel")}</dt>
						<dd>{view.label}</dd>
					</div>
					{staleReading}
					<div data-part="used">
						<dt>{t("usedLabel")}</dt>
						<dd>{usedDetail}</dd>
					</div>
					{view.elapsed !== null ? (
						<div data-part={ahead ? "ahead" : "behind"}>
							<dt>{t("elapsedLabel")}</dt>
							<dd>
								{fmtPercent(view.elapsed)} · {view.pace}
							</dd>
						</div>
					) : null}
					<div>
						<dt>{t("resetsLabel")}</dt>
						<dd>{view.resetShort}</dd>
					</div>
					<div>
						<dt>{t("forecastLabel")}</dt>
						<dd>{view.forecast}</dd>
					</div>
					<CodexFactRows facts={billing} />
				</dl>
			</section>
		);
	}

	return (
		<section className="subscriptions-pop-section" data-subscriptions-pop-account={account.providerId}>
			<header className="subscriptions-pop-head">
				{heading === "title" ? (
					<Popover.Title className="subscriptions-pop-title">{titleInner}</Popover.Title>
				) : (
					<h3 className="subscriptions-pop-heading">{titleInner}</h3>
				)}
				<span className="subscriptions-pop-headline" data-subscriptions-headline="">
					{account.provider === "openai" && !account.error ? null : headline}
				</span>
			</header>
			{account.provider === "openai" && !account.error ? <ChatGPTUsageLink /> : null}
			<ViaStewardLines account={account} />

			<dl className="subscriptions-pop-rows">
				{staleReading}
				{balance !== undefined ? (
					<div data-part={balance.available > 0 ? "behind" : "ahead"}>
						<dt>{t("availableCreditLabel")}</dt>
						<dd>{fmtMoney(balance.currency, balance.available)}</dd>
					</div>
				) : null}
				{balance && balance.monthSpend !== null ? (
					<div>
						<dt>{t("monthSpendLabel")}</dt>
						<dd>{fmtMoney(balance.currency, balance.monthSpend)}</dd>
					</div>
				) : null}
				<CodexFactRows facts={billing} />
				{account.error !== null ? (
					<div>
						<dt>{t("unavailable")}</dt>
						<dd>{account.error}</dd>
					</div>
				) : null}
			</dl>
		</section>
	);
}

function PermanentFootSubscriptionGauge({
	featured,
	accounts,
	collapsed,
	railShown,
	loading,
	modelUsage,
	now,
	onToggleRail,
	onOpenPane,
	onRefresh,
}: {
	readonly featured: SubscriptionAccount | undefined;
	readonly modelUsage?: ReturnType<typeof useModelUsage>;
	readonly accounts: readonly SubscriptionAccount[];
	readonly collapsed: boolean;
	readonly railShown: boolean;
	readonly loading: boolean;
	readonly now: number;
	readonly onToggleRail: () => void;
	readonly onOpenPane: (() => void) | undefined;
	readonly onRefresh: () => void;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const usageLabel = useModelUsageLabel(modelUsage);
	const meta = featured && PROVIDER_META[featured.provider];
	const windows = featured?.usage?.windows ?? [];
	const at = new Date(now);
	const selected = selectSummaryWindow(windows, at);
	const balance = featured?.usage?.balance;

	let ringStyle: CSSProperties;
	let summaryLine: string;

	if (!featured) {
		ringStyle = {};
		summaryLine = usageLabel ?? t("unmeteredActive");
	} else if (selected !== undefined) {
		const view = buildWindowView(selected, now);
		ringStyle = view.style;
		const status = isExhaustedWindow(selected, at)
			? t("limitReachedLabel")
			: t("allowanceRemaining", fmtPercent(clampPct(100 - selected.usedPercent)));
		summaryLine = `${featured.accountName} · ${view.label} · ${status} (${view.resetText})`;
	} else if (balance !== undefined) {
		const healthy = balance.available > 0;
		ringStyle = {
			"--sub-shared-end": "0%",
			"--sub-gap-end": "100%",
			"--sub-gap": healthy ? "var(--semantic-color-icon-positive)" : "var(--semantic-color-icon-negative)",
		} as CSSProperties;
		summaryLine = `${featured.accountName} · ${fmtMoney(balance.currency, balance.available)} left`;
	} else if (featured.error !== null) {
		ringStyle = {
			"--sub-shared-end": "0%",
			"--sub-gap-end": "100%",
			"--sub-gap": "var(--semantic-color-icon-negative)",
		} as CSSProperties;
		summaryLine = `${featured.accountName} · ${featured.error}`;
	} else {
		ringStyle = {
			"--sub-shared-end": "0%",
			"--sub-gap-end": "100%",
			"--sub-gap": "var(--semantic-color-icon-secondary)",
		} as CSSProperties;
		summaryLine = `${featured.accountName} · ${meta?.[1]}`;
	}

	if (featured?.stale && featured.usage) {
		summaryLine = `${summaryLine} · ${t("staleReading", fmtTimestamp(featured.usage.checkedAt))}`;
	}

	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger
				aria-label={summaryLine}
				className="subscriptions-root subscriptions-foot-btn"
				closeDelay={140}
				data-subscriptions-compact={featured?.providerId ?? ""}
				data-subscriptions-foot-gauge={featured?.providerId ?? ""}
				delay={160}
				openOnHover
			>
				{featured && meta ? (
					<span className="subscriptions-compact-ring" style={ringStyle}>
						<ProviderMark kind={featured.thingKind ?? meta[2]} name={featured.accountName} size="10px" />
					</span>
				) : modelUsage?.kind === "ready" && modelUsage.stretch.histogram ? (
					<span className="subscriptions-foot-bars" data-subscriptions-foot-bars="">
						<TokenBars miniature histogram={modelUsage.stretch.histogram} />
					</span>
				) : (
					<SubscriptionsIcon size={18} />
				)}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner
					align={collapsed ? "end" : "end"}
					side={collapsed ? "inline-end" : "top"}
					sideOffset={6}
				>
					<Popover.Popup data-subscriptions-popover="" initialFocus={false}>
						<div className="subscriptions-root subscriptions-pop-body">
							{modelUsage ? (
								<ModelUsageChart usage={modelUsage} />
							) : !featured ? (
								<span>{t("unmeteredActive")}</span>
							) : null}
							{accounts.slice(0, 3).map((acc, idx) => (
								<AccountPopoverSection
									account={acc}
									heading={idx === 0 ? "title" : "part"}
									key={acc.providerId}
									now={now}
								/>
							))}
							<div className="subscriptions-pop-foot">
								{!collapsed ? (
									<button
										className="subscriptions-pop-link"
										data-subscriptions-pop-toggle=""
										onClick={onToggleRail}
										type="button"
									>
										{railShown ? t("hideSidebarPane") : t("showSidebarPane")}
									</button>
								) : null}
								<div className="subscriptions-pop-actions">
									{onOpenPane ? (
										<IconButton
											aria-label={t("openPaneLabel")}
											density="compact"
											hierarchy="tertiary"
											onClick={onOpenPane}
											title={t("openPaneLabel")}
										>
											<DockToRightIcon />
										</IconButton>
									) : null}
									<IconButton
										aria-label={t("refreshLabel")}
										density="compact"
										disabled={loading}
										hierarchy="tertiary"
										onClick={onRefresh}
										title={t("refreshLabel")}
									>
										<RefreshIcon />
									</IconButton>
								</div>
							</div>
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

function useSessionConversationModel(session: SessionId, conversation: ConversationKey) {
	const choiceHold = useHeld(ConversationChoice, { session, conversation }, CHOICE_MODEL);
	return choiceHold.kind === "ready" ? choiceHold.held.data.model : undefined;
}

export function SubscriptionsSidePane({ session, conversation }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const me = useMe();
	const isOwner = me?.kind === "person" && me.owner;
	return (
		<div className="subscriptions-root subscriptions-pane" data-subscriptions-pane="">
			{isOwner ? (
				<ScopedSubscriptions
					key={me.person}
					scope={{ workspace: session, agents: "own" }}
					status={(status) =>
						status === "loading" ? (
							<LoadingStatus className="subscriptions-empty" label={t("checkingAccounts")} />
						) : (
							<ErrorLine text={t("sessionReadRequired")} />
						)
					}
				>
					{(state, providers) => (
						<SubscriptionsSessionReadout
							session={session}
							conversation={conversation}
							state={state}
							providers={providers}
						/>
					)}
				</ScopedSubscriptions>
			) : (
				<ErrorLine text={t("ownerOnly")} />
			)}
		</div>
	);
}

function SubscriptionsSessionReadout({
	session,
	conversation,
	state,
	providers,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly state: SubscriptionPollState;
	readonly providers: ReadonlySet<ProviderId>;
}) {
	const choice = useSessionConversationModel(session, conversation);
	const activeAccount = choice ? state.accounts.find((a) => accountServesProvider(a, choice.provider)) : undefined;
	const [pane, setPane] = useState<HTMLDivElement | null>(null);
	const elements = useMemo(() => (pane ? [pane] : []), [pane]);
	const paneVisible = useModelUsageVisible(elements);
	const modelUsage = useModelUsage(
		state.checked && choice && providers.has(choice.provider) && !activeAccount
			? { session, conversation, choice }
			: undefined,
		paneVisible,
	);
	return (
		<div className="subscriptions-pane-inner" ref={setPane}>
			<SubscriptionsPanelContent
				activeAccountId={activeAccount?.providerId}
				compactRail={false}
				modelUsage={modelUsage}
				sendTarget={{ session, conversation }}
				state={state}
			/>
		</div>
	);
}

function SubscriptionsPanelContent({
	state,
	activeAccountId,
	compactRail,
	modelUsage,
	onOpenPane,
	railScope,
	sendTarget,
}: {
	readonly state: SubscriptionPollState;
	readonly activeAccountId: ProviderId | undefined;
	readonly compactRail: boolean;
	readonly modelUsage?: ReturnType<typeof useModelUsage>;
	readonly onOpenPane?: (() => void) | undefined;
	readonly railScope?: string;
	readonly sendTarget?: SendTarget;
}) {
	const { t } = useMessages(messages);
	const [railDefault, setRailDefault] = usePageSlot(SubscriptionRailDefaultSlot, railScope);

	const ordered = useMemo(
		() => orderAccountsByActive(state.accounts, activeAccountId),
		[state.accounts, activeAccountId],
	);

	// Seed the dock's default once. Later provider changes affect order and emphasis only.
	const hasAccounts = ordered.length > 0;
	useLayoutEffect(() => {
		if (compactRail && hasAccounts && railDefault === undefined) {
			setRailDefault((before) => (before === undefined ? (activeAccountId ?? null) : before));
		}
	}, [activeAccountId, compactRail, hasAccounts, railDefault, setRailDefault]);
	const defaultOpenId = railDefault === undefined ? activeAccountId : railDefault;

	// Limit the snapshot to the active provider's summary rings. Adapter-provided text,
	// account identifiers, and credit/billing details must not follow the snapshot.
	const snapshot = () => {
		const account = ordered.find((entry) => entry.providerId === activeAccountId);
		if (!account?.usage || account.stale || account.error || state.loading || state.error) return null;
		const windows = shownWindows(
			account.usage.windows.filter((window) => window.meteredFeature !== MISTRAL_VIBE_FEATURE),
		).slice(0, 3);
		if (windows.length === 0) return null;
		return [
			t("sendProvider", PROVIDER_META[account.provider][0]),
			...windows.map((w, index) =>
				t("sendQuotaUsed", index + 1, windowLength(w.durationSeconds), fmtPercent(w.usedPercent)),
			),
		].join("\n");
	};
	const sendContext = sendTarget ? snapshot() : null;

	return (
		<>
			<header className="subscriptions-header">
				<span className="subscriptions-title">{t("title")}</span>
				<div className="subscriptions-actions">
					<output className="subscriptions-status">
						{state.loading ? t("checking") : state.error ? t("unavailable") : ""}
					</output>
					{onOpenPane ? (
						<IconButton
							aria-label={t("openPaneLabel")}
							density="compact"
							hierarchy="tertiary"
							onClick={onOpenPane}
							title={t("openPaneLabel")}
						>
							<DockToRightIcon />
						</IconButton>
					) : null}
					{sendTarget ? (
						<SendToAgent
							compact
							context={() => sendContext}
							disabled={!sendContext}
							key={activeAccountId}
							source={t("title")}
							t={t}
							target={sendTarget}
						/>
					) : null}
					<IconButton
						aria-label={t("refreshLabel")}
						data-subscriptions-refresh=""
						density="compact"
						disabled={state.loading}
						hierarchy="tertiary"
						onClick={state.refresh}
						title={t("refreshLabel")}
					>
						<RefreshIcon />
					</IconButton>
				</div>
			</header>

			{ordered.length === 0 && state.loading ? (
				<LoadingStatus className="subscriptions-empty" label={t("checkingAccounts")} />
			) : null}
			<div aria-busy={state.loading} className="subscriptions-stack" data-subscriptions-stack="">
				{modelUsage ? <ModelUsageChart initiallyOpen={!compactRail} usage={modelUsage} /> : null}
				{ordered.map((account) => (
					<SubscriptionAccountCard
						account={account}
						compactRail={compactRail}
						initiallyOpen={!compactRail || account.providerId === defaultOpenId}
						isActive={account.providerId === activeAccountId}
						key={account.providerId}
						now={state.now}
					/>
				))}
				{ordered.length === 0 && !state.loading && !modelUsage ? (
					<p className="subscriptions-empty">{state.error ? t("couldNotCheck") : t("noAccounts")}</p>
				) : null}
			</div>

			{activeAccountId ? (
				<div className="subscriptions-legend" data-subscriptions-legend="">
					<span className="subscription-ahead">{t("legendAhead")}</span> ·{" "}
					<span className="subscription-behind">{t("legendBehind")}</span>
				</div>
			) : null}
		</>
	);
}

type FactPair = readonly [string, string];

function useCodexBillingFacts(usage: SubscriptionUsage | null | undefined, now: number, compact = false): FactPair[] {
	const { t } = useMessages(messages);
	const facts: FactPair[] = [];
	if (usage?.resets) {
		facts.push([t("availableResets"), numberFmt.format(usage.resets.available)]);
		const future = (usage.resets.expiries ?? []).filter((date) => Date.parse(date) > now);
		for (const [i, date] of (compact ? future.slice(0, 1) : future).entries()) {
			facts.push([i === 0 ? t("nextResetCreditExpiry") : t("resetCreditExpiry", i + 1), fmtTimestamp(date)]);
		}
	}
	if (usage?.monthlyCredits) {
		const { used, limit } = usage.monthlyCredits;
		const amount = creditFmt.format(used);
		facts.push([
			t("monthlyCreditsUsed"),
			limit === null
				? t("monthlyCreditsUncapped", amount)
				: t("monthlyCreditsCapped", amount, creditFmt.format(limit)),
		]);
	}
	return facts;
}

// Popover rows keep the native figure layout. The account card uses its own facts grid.
function CodexFactRows({ facts }: { readonly facts: readonly FactPair[] }) {
	return facts.map(([key, value]) => (
		<div data-subscriptions-billing-detail="" key={key}>
			<dt>{key}</dt>
			<dd>{value}</dd>
		</div>
	));
}

function quotaFacts(quota: ReportedAllowance, compact = false): FactPair[] {
	const entries: FactPair[] = [];
	if (quota.unlimited) {
		entries.push(["Allowance", "Unlimited"]);
	} else if (quota.remaining !== null || (quota.entitlement !== null && quota.entitlement > 0)) {
		const fmt = compact ? fmtCountCompact : (v: number) => numberFmt.format(v);
		const count = quota.remaining === null ? "Not reported" : fmt(quota.remaining);
		const total = quota.entitlement === null || quota.entitlement <= 0 ? "" : ` / ${fmt(quota.entitlement)}`;
		entries.push(["Remaining", `${count}${total}${quota.unit === "unknown" ? "" : ` ${quota.unit}`}`]);
	} else if (quota.remainingPercent === null) {
		entries.push(["Usage", "Not reported"]);
	}
	if (!compact && quota.remainingPercent !== null) {
		entries.push([
			"Remaining %",
			`${fmtPercent(quota.remainingPercent)}${quota.remainingPercentSource === "quantity-estimate" ? " (derived)" : ""}`,
		]);
	}
	if (quota.creditsUsed !== null) {
		entries.push([
			"Credits used",
			compact ? fmtCountCompact(quota.creditsUsed) : numberFmt.format(quota.creditsUsed),
		]);
	}
	if (quota.overagePermitted !== null || quota.overageCount !== null) {
		const parts = [
			quota.overagePermitted === null ? null : quota.overagePermitted ? "Permitted" : "Not permitted",
			quota.overageCount === null || quota.overageCount === 0 ? null : numberFmt.format(quota.overageCount),
		].filter((x): x is string => x !== null);
		entries.push(["Overage", parts.join(" · ")]);
	}
	return entries;
}

function FactList({ entries }: { readonly entries: readonly FactPair[] }) {
	if (entries.length === 0) return null;
	return (
		<dl className="subscription-facts">
			{entries.map(([key, value]) => (
				<div key={key} style={{ display: "contents" }}>
					<dt>{key}</dt>
					<dd>{value}</dd>
				</div>
			))}
		</dl>
	);
}

function RingGauge({ view }: { readonly view: ReturnType<typeof buildWindowView> }) {
	return (
		<span
			aria-label={view.tooltip}
			className="subscription-ring"
			data-subscription-pace-gap={view.hasGap ? "" : undefined}
			role="img"
			style={view.style}
			title={view.tooltip}
		>
			{view.short}
		</span>
	);
}

/** Native meter anatomy; the extra reference marks elapsed time, not another measure of usage. */
function QuotaMeter({ view }: { readonly view: ReturnType<typeof buildWindowView> }) {
	return (
		<Meter.Root aria-label={view.tooltip} value={view.used} className="subscription-meter" style={view.style}>
			<Meter.Track className="subscription-bar" />
			{view.elapsed !== null ? <span data-subscription-meter-reference="" aria-hidden="true" /> : null}
		</Meter.Root>
	);
}

function WindowDetailView({
	window: w,
	now,
	allowance,
	compact = false,
}: {
	readonly window: UsageWindow;
	readonly now: number;
	readonly allowance?: ReportedAllowance | undefined;
	readonly compact?: boolean | undefined;
}) {
	const detail = buildWindowView(w, now);
	const paceClass =
		detail.diff === null || Math.abs(detail.diff) < 60
			? undefined
			: detail.diff > 0
				? "subscription-ahead"
				: "subscription-behind";

	return (
		<div
			className="subscription-window"
			data-subscription-pace-gap={detail.hasGap ? "" : undefined}
			data-subscription-window={w.limitName}
		>
			<div className="subscription-window-title">
				<b>{detail.label}</b>
				<span>{fmtPercent(w.usedPercent)} used</span>
			</div>
			<QuotaMeter view={detail} />
			<div className="subscription-parts">
				<span>{detail.elapsedText}</span>
				<span title={w.resetsAt ? fmtTimestamp(w.resetsAt) : undefined}>{detail.resetText}</span>
				<span className={paceClass} title="Distance from an even spending schedule, not time left">
					{detail.pace}
				</span>
				<span title="Forecast at the average rate so far, ending at reset">{detail.forecast}</span>
			</div>
			{allowance ? <FactList entries={quotaFacts(allowance, compact)} /> : null}
		</div>
	);
}

function shownWindows(windows: readonly UsageWindow[]): UsageWindow[] {
	const shown = windows.filter(
		(w) => w.usedPercent > 0 || !w.meteredFeature || w.limitReached || w.meteredFeature === MISTRAL_VIBE_FEATURE,
	);
	if (shown.length === 0 && windows[0]) shown.push(windows[0]);
	return shown;
}

function SubscriptionAccountCard({
	account,
	initiallyOpen,
	isActive,
	compactRail,
	now,
}: {
	readonly account: SubscriptionAccount;
	readonly initiallyOpen: boolean;
	readonly isActive: boolean;
	readonly compactRail: boolean;
	readonly now: number;
}) {
	const { t } = useMessages(messages);
	const [open, setOpen] = usePageSlot(SubscriptionAccountOpenSlot, account.providerId);
	const expanded = open ?? initiallyOpen;

	const [, subtitle, fallbackKind] = PROVIDER_META[account.provider];
	const markKind = account.thingKind ?? fallbackKind;
	const { usage } = account;
	const windows = usage?.windows ?? [];
	const shown = shownWindows(windows);
	const unused = windows.filter((w) => !shown.includes(w));
	const other = usage?.allowances?.filter((entry) => !windows.some((w) => w.meteredFeature === entry.quotaId)) ?? [];

	const billing = useCodexBillingFacts(usage, now);
	const info: FactPair[] = usage?.details?.map(({ label, value }) => [label, value] as const) ?? [];
	const balance = usage?.balance;
	if (usage?.credits?.unlimited) info.push(["Credit balance", "Unlimited"]);
	else if (usage?.credits?.balance != null) info.push(["Credit balance", usage.credits.balance]);
	info.push(...billing);
	if (balance) info.push(["Available credit", fmtMoney(balance.currency, balance.available)]);
	if (balance && balance.monthSpend !== null)
		info.push(["Spent this month", fmtMoney(balance.currency, balance.monthSpend)]);
	if (usage?.limitReached) info.push(["Account status", "Limit reached"]);

	const quotaFor = (w: UsageWindow) => usage?.allowances?.find((entry) => entry.quotaId === w.meteredFeature);

	return (
		<details
			className="subscription-account"
			data-subscription-account={account.providerId}
			data-subscription-active={isActive ? "" : undefined}
			data-subscription-provider={account.provider}
			onToggle={(event) => {
				// Ignore nested folds and the native event from a change we already applied.
				const details = event.currentTarget;
				if (event.target === details && details.open !== expanded) setOpen(details.open);
			}}
			open={expanded}
		>
			<summary>
				<DisclosureChevron />
				<span className="subscription-provider-mark">
					<ProviderMark kind={markKind} name={account.accountName} size="14px" />
				</span>
				<span className="subscription-name">
					{account.accountName} <small>· {usage?.plan || subtitle}</small>
				</span>
				<span className="subscription-indicators">
					{shown.slice(0, 3).map((w, idx) => (
						<RingGauge key={`${w.limitName}-${idx}`} view={buildWindowView(w, now)} />
					))}
					{shown.length > 3 ? <small>+{shown.length - 3}</small> : null}
					{shown.length === 0 && balance ? (
						<small>{fmtMoney(balance.currency, balance.available)} left</small>
					) : null}
					{account.error ? <small>{account.stale ? "Stale" : "Unavailable"}</small> : null}
				</span>
			</summary>
			<div className="subscription-account-body">
				{usage ? (
					<small className="subscription-checked">
						{account.stale ? "Last checked" : "Checked"} {fmtTimestamp(usage.checkedAt)}
					</small>
				) : null}
				{account.provider === "openai" && !account.error ? <ChatGPTUsageLink /> : null}
				<ViaStewardLines account={account} />
				{account.error ? <p className="subscription-error">{account.error}</p> : null}
				{shown.map((w, idx) => (
					<WindowDetailView
						allowance={quotaFor(w)}
						compact={compactRail}
						key={`${w.limitName}-${idx}`}
						now={now}
						window={w}
					/>
				))}
				<FactList entries={info} />
				{unused.length > 0 ? (
					<details className="subscription-subfold">
						<summary>
							<DisclosureChevron />
							<span>{t("unusedLimits", unused.length)}</span>
						</summary>
						{unused.map((w, idx) => (
							<WindowDetailView
								allowance={quotaFor(w)}
								compact={compactRail}
								key={`${w.limitName}-${idx}`}
								now={now}
								window={w}
							/>
						))}
					</details>
				) : null}
				{other.length > 0 ? (
					<details className="subscription-subfold">
						<summary>
							<DisclosureChevron />
							<span>{t("otherAllowances")}</span>
						</summary>
						{other.map((quota) => (
							<div className="subscription-window" key={quota.quotaId}>
								<b>{quota.label}</b>
								<FactList entries={quotaFacts(quota, compactRail)} />
								{quota.resetsAt ? <small>Reset: {fmtTimestamp(quota.resetsAt)}</small> : null}
							</div>
						))}
					</details>
				) : null}
				{usage && windows.length === 0 && info.length === 0 && other.length === 0 ? <p>{t("noMetered")}</p> : null}
			</div>
		</details>
	);
}

function SubscriptionsPreferenceSection() {
	const { t } = useMessages(messages);
	const [railShown, setRailShown] = usePreference(RailPanelPreference);
	const action = useAction();
	return (
		<Stack
			data-subscriptions-settings=""
			gap="small"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={railShown}
					data={{ "data-subscriptions-rail-checkbox": "" }}
					description={t("railShowDescription")}
					disabled={action.pending}
					label={t("railShowLabel")}
					onChange={(next) => void action.run((ctx) => setRailShown(next, ctx))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</Stack>
	);
}
