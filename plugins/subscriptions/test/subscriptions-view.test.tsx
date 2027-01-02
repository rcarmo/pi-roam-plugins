// catalogue-test: preferences
// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import {
	allow,
	bool,
	constant,
	BACKGROUND_CONTEXT as context,
	deny,
	type KindName,
	listOf,
	obj,
	plugin,
	Server,
	str,
} from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { ControlPlugins } from "@earendil-works/pi-roam/v1/control";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	type ModelId,
	ModelInfo,
	ModelProvider,
	ModelsRefreshedAt,
	ProviderId,
	SessionModels,
} from "@earendil-works/pi-roam/v1/providers";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor, within } from "@testing-library/dom";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { type FixturePageOptions, fixturePage, standInValue } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import {
	MISTRAL_VIBE_FEATURE,
	RailPanelPreference,
	type SubscriptionAccount,
	type SubscriptionScope,
	Subscriptions,
} from "../contract.ts";
import { type ModelUsageStretch, SubscriptionsModelUsage } from "../model-usage.ts";
import subscriptionsWeb, { readFocusedSubagent, SubscriptionsSidePane, selectFeaturedAccount } from "../web.tsx";

const pi = ids.workspace("pi");
const ownerPerson = ids.person("owner");

const copilotId = ids.thing("copilot", ModelProvider);
const radiusId = ids.thing("radius", ModelProvider);

const COPILOT_ACCOUNT: SubscriptionAccount = {
	providerId: copilotId,
	thingKind: "pi.providers.github-copilot" as KindName,
	accountName: "GitHub Copilot",
	provider: "github-copilot",
	stale: false,
	error: null,
	usage: {
		plan: "individual_pro",
		checkedAt: "2026-12-23T16:00:00Z",
		allowed: true,
		limitReached: false,
		windows: [
			{
				limitName: "Premium requests",
				meteredFeature: null,
				kind: "primary",
				usedPercent: 35,
				durationSeconds: 2_592_000,
				resetsAt: "2027-01-01T00:00:00Z",
			},
		],
	},
};

const RADIUS_ACCOUNT: SubscriptionAccount = {
	providerId: radiusId,
	thingKind: "pi.providers.radius" as KindName,
	accountName: "Radius Credits",
	provider: "radius",
	stale: false,
	error: null,
	usage: {
		plan: null,
		checkedAt: "2026-12-23T16:00:00Z",
		allowed: null,
		limitReached: null,
		windows: [],
		balance: { currency: "USD", available: 84.2, monthSpend: 15.8 },
	},
};

// The host's ModelPicker reads model rows for the providers in this fixture's roster.
const ModelProviderModels = plugin("pi.providers").remote("model-provider-models", {
	version: 2,
	params: { provider: ProviderId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { providerName: str(), refreshedAt: ModelsRefreshedAt, defined: str(), models: listOf(ModelInfo) },
});
const FixtureAdmission = plugin("test.services").local("subscription-admission", {
	version: 1,
	params: {},
	members: { allowed: bool() },
});
const modelName = "Fixture model";
const addFakeComposer = async () => {
	const root = await waitFor(() => {
		const start = document.querySelector("[data-coding-start-composer]");
		assert.ok(start);
		return start;
	});
	return root.appendChild(document.createElement("div"));
};

function Root() {
	const Page = useRegistry(PageRoot);
	return Page === undefined ? null : <Page />;
}

async function startPage(
	t: TestContext,
	accounts: SubscriptionAccount[],
	address: FixturePageOptions["address"] = "/",
	viewport?: FixturePageOptions["viewport"],
	sessionFixture?: {
		session: ReturnType<typeof ids.session>;
		model: ReturnType<typeof standInValue<ModelChoice | null>>;
		usage?: {
			revision: ReturnType<typeof standInValue<number>>;
			stretch: (model: string) => Promise<ModelUsageStretch>;
		};
	},
	colorScheme?: FixturePageOptions["colorScheme"],
	options?: {
		owner?: boolean;
		mayRead?: (scope: SubscriptionScope) => boolean;
		listed?: (scope: SubscriptionScope) => SubscriptionAccount[];
		list?: (
			scope: SubscriptionScope,
			providerId: ProviderId | undefined,
			refresh: boolean,
		) => Promise<SubscriptionAccount[]>;
	},
) {
	let servedAccounts = accounts;
	let listCalls = 0;
	const admission = standInValue<boolean>(true);
	const rosters = new Map<
		string,
		ReturnType<typeof standInValue<{ rows: { provider: ProviderId; name: string; at: number }[]; moreAfter: false }>>
	>();
	const keyOf = ({ workspace, agents }: SubscriptionScope) => `${workspace}:${agents}`;
	const page = await fixturePage(
		{
			as: { person: ownerPerson, name: "Alex", owner: options?.owner ?? true },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				...(sessionFixture
					? {
							children: [
								{
									workspace: sessionFixture.session,
									kind: ids.kind("pi.sessions.session"),
									name: "Quota test",
								},
							],
						}
					: {}),
			},
			serve: [
				...(sessionFixture ? [sendStandIn(sessionFixture.session)] : []),
				{
					serve: (host) => {
						host.serve(
							SessionModels,
							(scope, _principal, _grant, self) => {
								const rows = (options?.listed?.(scope) ?? accounts).map((a, at) => ({
									provider: a.providerId,
									name: a.accountName,
									at,
								}));
								if (sessionFixture && scope.agents === "own") {
									const provider = sessionFixture.model.value?.provider;
									if (provider && !rows.some((row) => row.provider === provider))
										rows.push({ provider, name: modelName, at: rows.length });
								}
								const roster = standInValue({ rows, moreAfter: false as const });
								rosters.set(keyOf(scope), roster);
								return {
									complete: constant(true),
									providers: constant(rows.map(({ provider }) => provider)),
									listed: roster.watch(self),
									definition: async () => {
										throw new Error("Unexpected definition");
									},
									list: async () => [],
									typed: async () => [],
								};
							},
							{ admit: () => constant(allow({})) },
						);
						host.serve(
							ModelProviderModels,
							({ provider }) => ({
								providerName: constant(
									accounts.find((a) => a.providerId === provider)?.accountName ?? modelName,
								),
								refreshedAt: constant({ kind: "none" } as const),
								defined: constant(""),
								models: constant({ rows: [], moreAfter: false }),
							}),
							{ admit: () => constant(allow({})) },
						);
						if (sessionFixture) {
							host.serve(
								ConversationChoice,
								(_params, _principal, _admitted, self) => ({
									model: sessionFixture.model.watch(self),
									name: constant<string | null>(null),
									archived: constant<boolean>(false),
								}),
								{ admit: () => constant(allow({})) },
							);
						}
						const usage = sessionFixture?.usage;
						if (usage) {
							host.serve(
								SubscriptionsModelUsage,
								(_params, _principal, _admitted, self) => ({
									revision: usage.revision.watch(self),
									stretch: ({ model }) => usage.stretch(model),
								}),
								{ admit: () => constant(allow({})) },
							);
						}
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
						host.serve(
							ControlPlugins,
							() => {
								throw new Error("Plugin management is outside this fixture");
							},
							{ admit: () => constant(deny("Plugin management is outside this fixture")) },
						);
						host.serve(FixtureAdmission, (_params, self) => ({ allowed: admission.watch(self) }));
						host.serve(
							Subscriptions,
							(scope) => ({
								list: async ({ providerId, refresh }) => {
									listCalls++;
									if (options?.list)
										return { accounts: await options.list(scope, providerId, refresh === true) };
									const filtered =
										providerId !== undefined
											? servedAccounts.filter((a) => a.providerId === providerId)
											: servedAccounts;
									return { accounts: filtered };
								},
							}),
							{
								admit: (scope, _principal, self) =>
									self.derive([self.get(FixtureAdmission, {}).allowed], ([allowed]) =>
										allowed && options?.mayRead?.(scope) !== false ? allow({}) : deny("No scope access"),
									),
							},
						);
					},
				},
			],
			preferences: [[RailPanelPreference, true]],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"providers",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [{ name: "rcarmo.subscriptions", facet: subscriptionsWeb }],
			address,
			viewport,
			colorScheme,
		},
		context,
	);
	t.after(() => page.close(context));
	page.render(<Root />);
	return {
		...page,
		listCalls: () => listCalls,
		setAdmission: admission.set,
		setAccounts(next: SubscriptionAccount[]) {
			servedAccounts = next;
		},
		setRoster(scope: SubscriptionScope, accounts: SubscriptionAccount[]) {
			const roster = rosters.get(keyOf(scope));
			assert.ok(roster);
			roster.set({
				rows: accounts.map((a, at) => ({ provider: a.providerId, name: a.accountName, at })),
				moreAfter: false,
			});
		},
	};
}

it("separates Codex monthly amounts, banked expiries and a zero-use Vibe allowance", { timeout: 20_000 }, async (t) => {
	const date = new Date(Date.now() + 3_600_000).toISOString();
	const codex = {
		...COPILOT_ACCOUNT,
		providerId: ids.thing("codex-credits", ModelProvider),
		accountName: "Fictional Codex",
		provider: "openai-codex",
		thingKind: "pi.providers.openai-codex" as KindName,
		usage: {
			...COPILOT_ACCOUNT.usage!,
			credits: { balance: "100.50", unlimited: false },
			resets: { available: 2, expiries: [date, new Date(Date.now() + 48 * 3_600_000).toISOString()] },
			monthlyCredits: { used: 123.456, limit: 500 },
		},
	} satisfies SubscriptionAccount;
	const mistral = {
		...COPILOT_ACCOUNT,
		providerId: ids.thing("mistral-vibe", ModelProvider),
		accountName: "Fictional Mistral",
		provider: "mistral",
		thingKind: "pi.providers.mistral" as KindName,
		usage: {
			...COPILOT_ACCOUNT.usage!,
			windows: [
				{ ...COPILOT_ACCOUNT.usage!.windows[0]!, limitName: "API month" },
				{
					...COPILOT_ACCOUNT.usage!.windows[0]!,
					limitName: "Vibe month",
					usedPercent: 0,
					meteredFeature: MISTRAL_VIBE_FEATURE,
				},
			],
		},
	} satisfies SubscriptionAccount;
	const page = await startPage(t, [codex, mistral], "/", DESKTOP, undefined, "light");
	const summary = await waitFor(() => {
		const element = document.querySelector<HTMLElement>(
			'[data-subscriptions-rail] [data-subscription-provider="mistral"] > summary',
		);
		assert.ok(element);
		return element;
	});
	if (!(summary.parentElement as HTMLDetailsElement).open) await page.user.click(summary);
	const rail = within(summary.closest<HTMLElement>("[data-subscriptions-rail]")!);
	assert.ok(rail.getByText(/^Vibe month ·/));
	assert.ok(rail.getByText("123.456 of 500"));
	assert.ok(rail.getByText("100.50"));
	assert.ok(rail.getByText("Next reset credit expiry"));
	assert.ok(rail.getByText("Reset credit expiry 2"));
	const button = document.querySelector<HTMLElement>("[data-subscriptions-foot-gauge]");
	assert.ok(button);
	await page.user.click(button);
	const popup = await waitFor(() => {
		const element = document.querySelector<HTMLElement>("[data-subscriptions-popover]");
		assert.ok(element);
		return element;
	});
	const compareQuotaMeters = () => {
		const inPane = document.querySelector<HTMLElement>(
			'[data-subscriptions-rail] [data-subscription-provider="openai-codex"] [role="meter"]',
		);
		const inPopup = popup.querySelector<HTMLElement>(
			`[data-subscriptions-pop-account="${codex.providerId}"] [role="meter"]`,
		);
		assert.ok(inPane && inPopup);
		assert.equal(inPane.getAttribute("aria-valuenow"), inPopup.getAttribute("aria-valuenow"));
		const background = (meter: HTMLElement) =>
			getComputedStyle(meter.querySelector<HTMLElement>(".subscription-bar")!).backgroundImage;
		assert.match(background(inPane), /linear-gradient/);
		assert.equal(background(inPane), background(inPopup));
		const reference = (meter: HTMLElement) => meter.querySelector<HTMLElement>("[data-subscription-meter-reference]");
		assert.ok(reference(inPane) && reference(inPopup));
		assert.equal(
			getComputedStyle(reference(inPane)!).borderInlineStartColor,
			getComputedStyle(reference(inPopup)!).borderInlineStartColor,
		);
	};
	assert.ok(within(popup).getByText("123.456 of 500"));
	assert.ok(within(popup).getByText("Next reset credit expiry"));
	compareQuotaMeters();
	await page.behavior.setViewport(DESKTOP, "dark");
	compareQuotaMeters();
	assert.ok(document.querySelector("[data-subscriptions-popover]") === popup);
	assert.ok(within(popup).getByText("123.456 of 500"));
	assert.deepEqual(page.errors, []);
});

it("shows the pacing legend only for gaps displayed by the active account", async (t) => {
	const baseWindow = { ...COPILOT_ACCOUNT.usage!.windows[0]!, resetsAt: null };
	const untimed = Array.from({ length: 3 }, (_, i) => ({ ...baseWindow, limitName: `Untimed ${i + 1}` }));
	const account = {
		...COPILOT_ACCOUNT,
		usage: { ...COPILOT_ACCOUNT.usage!, windows: untimed },
	};
	const page = await startPage(t, [account]);
	const card = await waitFor(() => {
		const details = document.querySelector<HTMLDetailsElement>(
			"[data-subscriptions-rail] [data-subscription-active]",
		);
		assert.ok(details);
		return details;
	});
	const rail = card.closest<HTMLElement>("[data-subscriptions-rail]")!;
	const legend = rail.querySelector<HTMLElement>("[data-subscriptions-legend]")!;
	assert.equal(legend.checkVisibility(), false, "untimed windows do not draw a gap");
	const summary = card.querySelector("summary")!;
	await page.user.click(summary);
	await waitFor(() => assert.equal(card.open, false));

	// The fourth window has a coloured gap even when its pace text says “On pace”.
	const shortWindow = {
		...baseWindow,
		limitName: "Short window",
		durationSeconds: 60,
		resetsAt: new Date(Date.now() + 55_000).toISOString(),
		usedPercent: 75,
	};
	page.setAccounts([{ ...account, usage: { ...account.usage, windows: [...untimed, shortWindow] } }]);
	await page.user.click(rail.querySelector<HTMLElement>("[data-subscriptions-refresh]")!);
	await waitFor(() => {
		const window = card.querySelector('[data-subscription-window="Short window"]');
		assert.match(window?.textContent ?? "", /On pace/);
		assert.equal(legend.checkVisibility(), false, "the fourth window is not shown in the collapsed summary");
	});
	await page.user.click(summary);
	await waitFor(() => assert.equal(legend.checkVisibility(), true));
	assert.equal(legend.textContent?.trim(), "ahead of pace · behind pace");
	rail.style.inlineSize = "160px";
	await waitFor(() => {
		const lastLabel = legend.querySelector(".subscription-behind")!;
		const labelBox = lastLabel.getBoundingClientRect();
		const legendBox = legend.getBoundingClientRect();
		assert.ok(labelBox.right <= legendBox.right && labelBox.bottom <= legendBox.bottom, "the legend wraps");
	});
	await page.user.click(summary);
	await waitFor(() => assert.equal(legend.checkVisibility(), false));
	assert.deepEqual(page.errors, []);
});

it("hides the sidebar dock, footer gauge, and pacing legend when no supported provider is connected", async (t) => {
	const activePage = await startPage(t, [], "/?modal=pi.chrome.me/subscriptions");
	await waitFor(() => {
		assert.ok(document.querySelector("[data-subscriptions-settings]") !== null);
		assert.equal(activePage.listCalls(), 0);
	});

	assert.ok(document.querySelector("[data-subscriptions-rail]") === null, "no empty sidebar pane when 0 accounts");
	assert.ok(document.querySelector("[data-subscriptions-legend]") === null, "no legend when 0 accounts");
	assert.ok(document.querySelector("[data-subscriptions-foot-gauge]") === null, "no footer gauge when 0 accounts");
	assert.deepEqual(activePage.errors, []);
});

it("docks at the bottom of the sidebar, mounts a permanent rich-popover gauge beside Inbox, tracks the active chat provider, and stays visible when collapsed", async (t) => {
	const activePage = await startPage(t, [RADIUS_ACCOUNT, COPILOT_ACCOUNT], "/?modal=pi.chrome.me/subscriptions");

	await waitFor(() => {
		assert.ok(document.querySelector("[data-subscriptions-settings]") !== null);
		const rail = document.querySelector<HTMLElement>("[data-subscriptions-rail]");
		assert.ok(rail !== null, "renders fixed bottom sidebar pane");
		assert.equal(rail.querySelectorAll("[data-subscription-account]").length, 2, "renders both connected providers");
		assert.ok(
			rail.querySelector("[data-subscriptions-legend]")?.checkVisibility() === false,
			"an inactive account's pacing ring does not trigger the legend",
		);
	});

	// Close Your settings before interacting with the sidebar, which is behind its modal backdrop.
	await activePage.user.click(await activePage.screen.findByRole("button", { name: "Close" }));
	await waitFor(() => assert.ok(document.querySelector("[data-subscriptions-settings]") === null));

	// Verify the dock sits at the bottom of the sidebar immediately before `[data-coding-rail-foot]` (outside scroll)
	const dock = document.querySelector<HTMLElement>("[data-coding-sidebar] [data-rcarmo-rail-dock]");
	const foot = document.querySelector<HTMLElement>("[data-coding-sidebar] [data-coding-rail-foot]");
	const slot = dock?.querySelector<HTMLElement>('[data-rcarmo-rail-slot="subscriptions"]') ?? null;
	assert.ok(dock !== null && foot !== null && slot !== null, "mounts bottom dock slot");
	assert.ok(dock.nextElementSibling === foot, "docks immediately above [data-coding-rail-foot]");
	assert.ok(dock.closest("[data-coding-rail-scroll]") === null, "sits outside scrolling places/sessions list");
	assert.equal(slot.style.order, "10", "reserves order 10 so CPU pane at order 20 docks below it");

	// Verify permanent gauge sits inside `[data-coding-rail-foot]` directly beside `[data-coding-inbox-entry]`
	const footSlot = foot.querySelector<HTMLElement>("[data-rcarmo-foot-gauge-slot]");
	const inboxEntry = foot.querySelector<HTMLElement>("[data-coding-inbox-entry]");
	assert.ok(footSlot !== null && inboxEntry !== null, "mounts permanent footer gauge slot beside Inbox");
	assert.ok(footSlot.nextElementSibling === inboxEntry, "stands immediately before Inbox icon");

	const railCard = (id: string) =>
		document.querySelector<HTMLDetailsElement>(`[data-subscriptions-rail] [data-subscription-account="${id}"]`)!;
	const radius = railCard(radiusId);
	const copilot = railCard(copilotId);
	assert.equal(radius.open, true, "opens the first featured card initially");
	assert.equal(copilot.open, false, "leaves other cards closed initially");
	const radiusSummary = radius.querySelector("summary")!;
	radiusSummary.focus();
	await activePage.user.keyboard("{Enter}");
	assert.equal(radius.open, false, "a person can collapse the featured account");

	// Simulate active chat composer switching its selected model/provider to GitHub Copilot
	const fakeComposer = await addFakeComposer();
	fakeComposer.setAttribute("data-focused", "");
	fakeComposer.innerHTML = `<div data-composer-root=""><span><span data-providers-name="">Claude Sonnet</span><span>(GitHub Copilot)</span></span></div>`;

	await waitFor(() => {
		assert.equal(railCard(copilotId).hasAttribute("data-subscription-active"), true);
		assert.equal(
			foot.querySelector<HTMLButtonElement>("[data-subscriptions-foot-gauge]")?.dataset.subscriptionsFootGauge,
			copilotId,
		);
	});
	const cards = [...document.querySelectorAll("[data-subscriptions-rail] [data-subscription-account]")];
	assert.equal(cards[0] === copilot && cards[1] === radius, true, "moves the same cards");
	assert.equal(copilot.open, false, "switching providers keeps the new featured card collapsed");
	assert.equal(radius.open, false, "keeps the previous featured card collapsed");
	assert.ok(dock.querySelector("[data-subscriptions-legend]")?.checkVisibility(), "active ring has a gap");

	await activePage.user.click(copilot.querySelector("summary")!);
	assert.equal(copilot.open, true);
	const providerLabel = fakeComposer.querySelector("[data-providers-name]")!.nextElementSibling!;
	providerLabel.textContent = "(Radius Credits)";
	await waitFor(() => {
		assert.equal(radius.hasAttribute("data-subscription-active"), true);
		assert.equal(radius.open, false, "returning to this provider does not reopen it");
		assert.equal(copilot.open, true, "a manually opened card stays open when inactive");
		assert.ok(dock.querySelector("[data-subscriptions-legend]")?.checkVisibility() === false);
	});
	providerLabel.textContent = "(GitHub Copilot)";
	await waitFor(() => assert.equal(copilot.hasAttribute("data-subscription-active"), true));

	// Click the permanent footer gauge to open the rich Context/Cache-style Popover
	const footGaugeBtn = foot.querySelector<HTMLButtonElement>("[data-subscriptions-foot-gauge]")!;
	await activePage.user.click(footGaugeBtn);

	await waitFor(() => {
		const pop = document.querySelector<HTMLElement>("[data-subscriptions-popover]");
		assert.ok(pop !== null, "opens rich detail popover from permanent footer gauge");
		assert.ok(
			pop.querySelector("[data-subscriptions-headline]")?.textContent?.includes("65% left"),
			"renders headline remaining percentage in rich popover",
		);
		assert.equal(
			pop.querySelectorAll("[data-subscriptions-pop-account]").length,
			2,
			"renders rich breakdown sections for connected accounts",
		);
	});

	await activePage.user.keyboard("{Escape}");
	await waitFor(() => {
		assert.ok(document.querySelector("[data-subscriptions-popover]") === null);
		assert.ok(document.activeElement === footGaugeBtn, "Escape returns focus to the quota gauge");
	});

	// Collapse the desktop sidebar and verify the permanent gauge beside Inbox remains visible
	const collapseBtn = document.querySelector<HTMLElement>("[data-coding-rail-collapse]");
	assert.ok(collapseBtn !== null, "finds sidebar collapse trigger");
	await activePage.user.click(collapseBtn);

	await waitFor(() => {
		assert.ok(
			document.querySelector("[data-subscriptions-rail]") === null,
			"hides expanded pane when sidebar collapsed",
		);
		const compact = document.querySelector<HTMLElement>("[data-coding-sidebar] [data-subscriptions-foot-gauge]");
		assert.ok(compact !== null, "keeps permanent footer gauge visible when sidebar is collapsed");
		assert.ok(compact === footGaugeBtn, "collapse preserves the gauge node");
		assert.ok(dock.querySelector('[data-rcarmo-rail-slot="subscriptions"]') === slot);
		assert.ok(document.activeElement === collapseBtn, "collapse keeps focus on its host control");
		assert.equal(compact.dataset.subscriptionsFootGauge, copilotId, "tracks active chat provider when collapsed");
	});

	// Expand sidebar again and uncheck preference -> hides bottom pane while keeping permanent gauge beside Inbox!
	await activePage.user.click(collapseBtn);
	await waitFor(() => {
		assert.equal(railCard(radiusId)?.open, false, "sidebar remount keeps the collapsed account");
		assert.equal(railCard(copilotId)?.open, true, "sidebar remount keeps the expanded account");
	});
	await activePage.user.click(await activePage.screen.findByRole("link", { name: /your settings/i }));
	await activePage.user.click(await activePage.screen.findByRole("link", { name: "Subscriptions" }));
	const railCheckbox = document.querySelector<HTMLElement>(
		"[data-subscriptions-rail-checkbox][role='checkbox'], [data-subscriptions-rail-checkbox] [role='checkbox']",
	);
	assert.ok(railCheckbox !== null);
	await activePage.user.click(railCheckbox);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-subscriptions-rail]") === null, "hides bottom pane when unchecked");
		assert.ok(
			document.querySelector("[data-coding-sidebar] [data-subscriptions-foot-gauge]") !== null,
			"keeps permanent gauge beside Inbox even when bottom pane is unchecked",
		);
	});

	fakeComposer.remove();
	assert.deepEqual(activePage.errors, []);
});

it("docks in the phone drawer and keeps its portal targets when the host drawer is closed and reopened", async (t) => {
	const activePage = await startPage(t, [COPILOT_ACCOUNT], "/", PHONE);
	const openRail = await waitFor(() => {
		const trigger = document.querySelector<HTMLElement>("[data-coding-rail-open]");
		assert.ok(trigger);
		return trigger;
	});
	await activePage.user.click(openRail);

	const { slot, gauge } = await waitFor(() => {
		const drawer = document.querySelector<HTMLElement>("[data-coding-drawer]");
		assert.ok(drawer);
		assert.equal(drawer.querySelectorAll("[data-rcarmo-rail-dock]").length, 1);
		const foot = drawer.querySelector("[data-coding-rail-foot]");
		const dock = drawer.querySelector("[data-rcarmo-rail-dock]");
		const slot = dock?.querySelector('[data-rcarmo-rail-slot="subscriptions"]');
		const gauge = foot?.querySelector("[data-subscriptions-foot-gauge]");
		assert.ok(foot && dock && slot && gauge);
		assert.ok(dock.nextElementSibling === foot);
		assert.ok(slot.querySelector("[data-subscriptions-rail]"));
		assert.ok(gauge.parentElement?.nextElementSibling === foot.querySelector("[data-coding-inbox-entry]"));
		return { slot, gauge };
	});

	history.back();
	await waitFor(() => {
		assert.ok(document.querySelector("[data-coding-drawer]") === null);
		assert.ok(document.querySelector("[data-coding-drawer-kept]")?.contains(slot));
	});
	await activePage.user.click(openRail);
	await waitFor(() => {
		const drawer = document.querySelector("[data-coding-drawer]");
		assert.ok(drawer);
		assert.ok(drawer.contains(slot));
		assert.ok(drawer.contains(gauge));
		assert.ok(drawer.querySelector("[data-subscriptions-foot-gauge]") === gauge);
	});
	assert.deepEqual(activePage.errors, []);
});

for (const [width, viewport, scheme] of [
	["desktop", DESKTOP, "light"],
	["phone", PHONE, "dark"],
] as const) {
	it(`names the exhausted weekly allowance and keeps the ${width} popover open across a theme change`, async (t) => {
		assert.ok(COPILOT_ACCOUNT.usage);
		const end = new Date(Date.now() + 3600000).toISOString();
		const account: SubscriptionAccount = {
			...COPILOT_ACCOUNT,
			provider: "opencode-go",
			thingKind: "pi.providers.opencode-go" as KindName,
			accountName: "OpenCode Go",
			stale: true,
			error: "Temporary provider failure",
			usage: {
				...COPILOT_ACCOUNT.usage,
				windows: [
					{
						limitName: "Rolling",
						meteredFeature: null,
						kind: "primary",
						usedPercent: 10,
						durationSeconds: 18000,
						resetsAt: end,
					},
					{
						limitName: "Weekly",
						meteredFeature: null,
						kind: "secondary",
						usedPercent: 100,
						durationSeconds: 604800,
						resetsAt: end,
						limitReached: true,
					},
				],
			},
		};
		const activePage = await startPage(t, [account], "/", viewport, undefined, scheme);
		if (width === "phone") {
			const openRail = await waitFor(() => {
				const trigger = document.querySelector<HTMLElement>("[data-coding-rail-open]");
				assert.ok(trigger);
				return trigger;
			});
			await activePage.user.click(openRail);
		}
		const composer = await addFakeComposer();
		composer.setAttribute("data-focused", "");
		composer.innerHTML = `<div data-composer-root><span><span data-providers-name>Model</span><span>(OpenCode Go)</span></span></div>`;
		try {
			const gauge = await activePage.screen.findByRole("button", { name: /Weekly · 7d · Limit reached.*Stale/ });
			gauge.focus();
			await activePage.user.keyboard("{Enter}");
			const popup = await waitFor(() => {
				const element = document.querySelector<HTMLElement>("[data-subscriptions-popover]");
				assert.ok(element?.textContent?.includes("Weekly · 7d"));
				return element;
			});
			assert.ok(popup);
			assert.equal(popup.querySelector("[data-subscriptions-headline]")?.textContent, "Limit reached");
			assert.match(popup.textContent ?? "", /Stale · last checked/);
			const focus = document.activeElement;
			await activePage.behavior.setViewport(viewport, scheme === "dark" ? "light" : "dark");
			await waitFor(() => {
				assert.equal(document.querySelector("[data-subscriptions-popover]") === popup, true);
				assert.equal(document.activeElement === focus, true);
			});
			assert.equal(popup.querySelector("[data-subscriptions-headline]")?.textContent, "Limit reached");

			activePage.setAccounts([{ ...account, usage: null, stale: false, error: "Usage access refused" }]);
			const refresh = within(popup).getByRole("button", { name: "Refresh subscriptions" });
			if (width === "phone") {
				// Continue the keyboard flow in the same popup after the scheme change.
				refresh.focus();
				assert.ok(document.activeElement === refresh);
				await activePage.user.keyboard("{Enter}");
			} else {
				await activePage.user.click(refresh);
			}
			await waitFor(() =>
				assert.equal(popup.querySelector("[data-subscriptions-headline]")?.textContent, "Unavailable"),
			);
			assert.doesNotMatch(popup.textContent ?? "", /Weekly|Stale|100%/);
			await activePage.user.keyboard("{Escape}");
			await waitFor(() => assert.equal(document.activeElement === gauge, true));
			assert.deepEqual(activePage.errors, []);
		} finally {
			composer.remove();
		}
	});
}

it("links ChatGPT sign-in to usage settings in the sidebar and footer without a false error", async (t) => {
	const providerId = ids.thing("openai", ModelProvider);
	const activePage = await startPage(t, [
		{ providerId, provider: "openai", accountName: "OpenAI", usage: null, error: null, stale: false },
	]);

	function checkLink(container: Element | null) {
		assert.ok(container);
		const link = container.querySelector("a");
		assert.equal(link?.href, "https://chatgpt.com/settings/usage");
		assert.match(link.textContent, /ChatGPT usage/);
		assert.match(link.textContent, /signed in to this browser/);
		assert.doesNotMatch(container.textContent, /Unavailable|Reconnect|% left/);
	}

	await waitFor(() =>
		checkLink(document.querySelector('[data-subscriptions-rail] [data-subscription-provider="openai"]')),
	);
	const gauge = document.querySelector<HTMLElement>("[data-subscriptions-foot-gauge]");
	assert.ok(gauge);
	await activePage.user.click(gauge);
	await waitFor(() => checkLink(document.querySelector(`[data-subscriptions-pop-account="${providerId}"]`)));
	assert.deepEqual(activePage.errors, []);
});

it("does not assign a known unmetered provider or ambiguous picker label another account's quota", () => {
	const other = { ...COPILOT_ACCOUNT, providerId: ids.thing("other", ModelProvider) };
	const accounts = [RADIUS_ACCOUNT, COPILOT_ACCOUNT, other];
	assert.equal(selectFeaturedAccount(accounts, ids.thing("unmetered", ModelProvider), "Radius Credits"), undefined);
	assert.equal(selectFeaturedAccount(accounts, undefined, "GitHub Copilot"), undefined);
	assert.equal(selectFeaturedAccount(accounts, other.providerId, "Radius Credits"), other);
});

it("matches the start-screen picker by unique account name, never a generic provider label", () => {
	const work: SubscriptionAccount = {
		...COPILOT_ACCOUNT,
		providerId: ids.thing("work", ModelProvider),
		provider: "openai-codex",
		thingKind: "pi.providers.openai-codex" as KindName,
		accountName: "Work",
	};
	assert.equal(selectFeaturedAccount([work], undefined, "OpenAI Codex"), undefined);
	assert.equal(selectFeaturedAccount([work], undefined, "Work"), work);
});

it("labels a Steward-masked account by counts and features it via the steward", async (t) => {
	const stewardId = ids.thing("careful-steward", ModelProvider);
	const viaSteward = [
		{ stewardId, stewardName: "Careful Steward", exposedModels: 1, maskedModels: 2, unavailableModels: 1 },
	];
	// Upstream also directly visible: the row is keyed by the upstream, but a
	// model chosen through the steward still features it, as does the picker.
	const merged: SubscriptionAccount = { ...COPILOT_ACCOUNT, viaSteward };
	assert.equal(selectFeaturedAccount([merged], stewardId, undefined), merged);
	assert.equal(selectFeaturedAccount([merged], undefined, "Careful Steward"), merged);

	// Hidden upstream: the row is keyed by the steward the session can Use.
	const hidden: SubscriptionAccount = { ...COPILOT_ACCOUNT, providerId: stewardId, viaSteward };
	await startPage(t, [hidden]);
	await waitFor(() => {
		const rail = document.querySelector<HTMLElement>("[data-subscriptions-rail]");
		assert.ok(rail !== null);
		assert.ok(within(rail).getByText("Via Steward Careful Steward · 1 exposed · 2 masked · 1 unavailable"));
	});
});

it("features a Steward beyond the displayed labels by provider id or unique picker name", () => {
	const stewardId = ids.thing("steward-33", ModelProvider);
	const extra = { stewardId, stewardName: "Steward 33" };
	const account = { ...COPILOT_ACCOUNT, additionalStewards: [extra] };
	assert.equal(selectFeaturedAccount([account], stewardId, undefined), account);
	assert.equal(selectFeaturedAccount([account], undefined, extra.stewardName), account);
	assert.equal(
		selectFeaturedAccount(
			[account, { ...RADIUS_ACCOUNT, accountName: extra.stewardName }],
			undefined,
			extra.stewardName,
		),
		undefined,
	);
});

it("drops a newly unmetered account on targeted refresh and keeps a neutral footer", async (t) => {
	const activePage = await startPage(t, [RADIUS_ACCOUNT, COPILOT_ACCOUNT]);
	await waitFor(() => {
		const rail = document.querySelector<HTMLElement>("[data-subscriptions-rail]");
		assert.ok(rail !== null);
		assert.equal(rail.querySelectorAll("[data-subscription-account]").length, 2);
	});
	activePage.setAccounts([RADIUS_ACCOUNT]);
	const composer = await addFakeComposer();
	composer.setAttribute("data-focused", "");
	composer.innerHTML = `<div data-composer-root=""><span><span data-providers-name="">Claude Sonnet</span><span>(GitHub Copilot)</span></span></div>`;
	try {
		await waitFor(() => {
			const rail = document.querySelector<HTMLElement>("[data-subscriptions-rail]");
			assert.ok(rail !== null);
			assert.equal(rail.querySelectorAll("[data-subscription-account]").length, 1);
			assert.ok(document.querySelector("[data-subscriptions-rail] [data-subscription-active]") === null);
			const gauge = document.querySelector<HTMLElement>("[data-subscriptions-foot-gauge]");
			assert.equal(gauge?.dataset.subscriptionsFootGauge, "");
			assert.match(gauge?.getAttribute("aria-label") ?? "", /No meter/);
		});
		await activePage.user.click(document.querySelector<HTMLElement>("[data-subscriptions-foot-gauge]")!);
		await waitFor(() => assert.ok(document.querySelector(`[data-subscriptions-pop-account="${radiusId}"]`)));
	} finally {
		composer.remove();
	}
	assert.deepEqual(activePage.errors, []);
});

it("ignores streaming and meter changes but tracks edits to the selected provider label", async (t) => {
	await startPage(t, [RADIUS_ACCOUNT, COPILOT_ACCOUNT]);
	const gauge = await waitFor(() => {
		const el = document.querySelector<HTMLElement>("[data-subscriptions-foot-gauge]");
		assert.ok(el);
		return el;
	});
	const composer = await addFakeComposer();
	composer.setAttribute("data-focused", "");
	composer.innerHTML = `<div data-composer-root><span data-providers-name>Model</span><span>(GitHub Copilot)</span></div>`;
	const transcript = document.body.appendChild(document.createElement("article"));
	transcript.setAttribute("data-transcript", "");
	const meter = document.body.appendChild(document.createElement("span"));
	meter.setAttribute("data-powertoys-meter-value", "cpu");
	try {
		await waitFor(() => assert.equal(gauge.dataset.subscriptionsFootGauge, copilotId));
		const many = t.mock.method(document, "querySelectorAll");
		for (let i = 0; i < 30; i++) {
			const paragraph = transcript.appendChild(document.createElement("p"));
			paragraph.textContent = String(i);
			paragraph.toggleAttribute("data-active");
			meter.textContent = `${i}%`;
			await Promise.resolve();
			await Promise.resolve();
		}
		const scans = [
			many.mock.calls.filter(({ arguments: [selector] }) => selector === "[data-coding-rail-foot]").length,
			many.mock.calls.filter(({ arguments: [selector] }) => selector === "[data-coding-app] > main").length,
		];
		many.mock.restore();
		assert.deepEqual(scans, [0, 0], "no whole-document footer or picker scans");
		composer.querySelector("[data-providers-name]")!.nextElementSibling!.firstChild!.nodeValue =
			`(${RADIUS_ACCOUNT.accountName})`;
		await waitFor(() => assert.equal(gauge.dataset.subscriptionsFootGauge, radiusId));
	} finally {
		composer.remove();
		transcript.remove();
		meter.remove();
	}
});

it("does not write the account list scroll position on provider changes", async (t) => {
	await startPage(t, [RADIUS_ACCOUNT, COPILOT_ACCOUNT]);
	const stack = await waitFor(() => {
		const element = document.querySelector<HTMLElement>("[data-subscriptions-rail] [data-subscriptions-stack]");
		assert.ok(element);
		return element;
	});
	let offset = 0;
	const accesses: string[] = [];
	Object.defineProperty(stack, "scrollTop", {
		configurable: true,
		get() {
			accesses.push("read");
			return offset;
		},
		set(value: number) {
			accesses.push(`write ${value}`);
			offset = value;
		},
	});
	const composer = await addFakeComposer();
	composer.setAttribute("data-focused", "");
	composer.innerHTML = `<div data-composer-root><span data-providers-name>Model</span><span></span></div>`;
	const select = async (account: SubscriptionAccount) => {
		composer.querySelector("[data-providers-name]")!.nextElementSibling!.textContent = `(${account.accountName})`;
		await waitFor(() => {
			const first = stack.querySelector<HTMLDetailsElement>("[data-subscription-account]");
			assert.equal(first?.dataset.subscriptionAccount, account.providerId);
		});
	};
	try {
		await select(COPILOT_ACCOUNT);
		await select(RADIUS_ACCOUNT);
		assert.deepEqual(accesses, [], "no forced layout on a list already at the top");
		offset = 70;
		stack.dispatchEvent(new Event("scroll"));
		accesses.length = 0;
		await select(COPILOT_ACCOUNT);
		assert.equal(offset, 70);
		await select(RADIUS_ACCOUNT);
		assert.deepEqual(accesses, [], "a switch does not reset a scrolled list either");
	} finally {
		composer.remove();
	}
});

it("shares manual account disclosures with the sidebar and keeps them when opening a different chat pane", async (t) => {
	const session = ids.session("subscription-disclosures");
	const choice = { provider: copilotId, model: "fixture" as ModelId, thinking: "off" } as const;
	const model = standInValue<ModelChoice | null>(choice);
	const activePage = await startPage(t, [RADIUS_ACCOUNT, COPILOT_ACCOUNT], "/", undefined, { session, model });
	const routeShape = { parse: () => ({ value: undefined, inner: [] }), format: () => [] };
	function QuotaPane({ conversation }: { readonly conversation: ConversationKey }) {
		const route = useHostedRoute(routeShape, [], () => {});
		return <SubscriptionsSidePane conversation={conversation} route={route} session={session} />;
	}
	const show = (conversation: ConversationKey) => {
		activePage.render(
			<>
				<Root />
				<QuotaPane conversation={conversation} key={conversation} />
			</>,
		);
	};
	const card = (surface: "rail" | "pane", account: string) =>
		document.querySelector<HTMLDetailsElement>(
			`[data-subscriptions-${surface}] [data-subscription-account="${account}"]`,
		);
	const select = (surface: "rail" | "pane", account: string) => {
		const summary = card(surface, account)?.querySelector("summary");
		assert.ok(summary);
		summary.click();
	};
	show(ROOT_CONVERSATION);
	await waitFor(() => {
		assert.equal(card("rail", radiusId)?.open, true);
		assert.equal(card("pane", radiusId)?.open, true);
		assert.equal(card("pane", copilotId)?.hasAttribute("data-subscription-active"), true);
	});
	select("pane", radiusId);
	await waitFor(() => assert.equal(card("rail", radiusId)?.open, false));
	select("rail", copilotId);
	await waitFor(() => assert.equal(card("rail", copilotId)?.open, true));
	select("pane", copilotId);
	await waitFor(() => assert.equal(card("rail", copilotId)?.open, false));

	model.set({ ...choice, provider: radiusId });
	await waitFor(() => {
		assert.equal(card("pane", radiusId)?.hasAttribute("data-subscription-active"), true);
		assert.equal(card("pane", radiusId)?.open, false);
		assert.equal(card("pane", copilotId)?.open, false);
	});
	const before = card("pane", radiusId)!;
	const next = ids.conversation("2");
	show(next);
	await waitFor(() => {
		assert.equal(before.isConnected, false, "the former chat's pane actually unmounted");
		assert.equal(card("pane", radiusId)?.hasAttribute("data-subscription-active"), true);
		assert.equal(card("pane", radiusId)?.open, false);
		assert.equal(card("pane", copilotId)?.open, false);
	});
	select("rail", radiusId);
	await waitFor(() => assert.equal(card("pane", radiusId)?.open, true));
	assert.deepEqual(activePage.errors, []);
});

it("previews just the pane conversation's active provider quota without account names or billing details", async (t) => {
	const session = ids.session("subscription-share-fixture");
	const model = standInValue<ModelChoice | null>({
		provider: copilotId,
		model: "fixture" as ModelId,
		thinking: "off",
	});
	const fakeAccount = { ...COPILOT_ACCOUNT, accountName: "Private subscription account" };
	const vibeId = ids.thing("vibe-send-fixture", ModelProvider);
	const vibe = {
		...fakeAccount,
		providerId: vibeId,
		provider: "mistral",
		accountName: "Mistral Vibe fixture",
		usage: {
			...fakeAccount.usage!,
			windows: [
				{ ...fakeAccount.usage!.windows[0]!, limitName: "Vibe month", meteredFeature: MISTRAL_VIBE_FEATURE },
			],
		},
	} satisfies SubscriptionAccount;
	const activePage = await startPage(t, [fakeAccount, RADIUS_ACCOUNT, vibe], "/", undefined, { session, model });
	const routeShape = { parse: () => ({ value: undefined, inner: [] }), format: () => [] };
	function QuotaPane() {
		const route = useHostedRoute(routeShape, [], () => {});
		return <SubscriptionsSidePane conversation={ROOT_CONVERSATION} route={route} session={session} />;
	}
	activePage.render(<QuotaPane />);
	const { screen, user } = activePage;
	const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send to Agent" });
	await waitFor(() => assert.equal(send().disabled, false));
	const refresh = screen.getByRole("button", { name: "Refresh subscriptions" });
	const toolbar = refresh.closest("header")!;
	assert.ok(!toolbar.querySelector(".subscriptions-title"));
	await checkPaneChrome(activePage, toolbar, [send(), refresh]);
	await user.click(send());
	const dialog = await screen.findByRole("dialog", { name: "Send to Agent" });
	assert.equal(
		dialog.querySelector("[data-pane-send-preview]")?.textContent,
		"Active provider: GitHub Copilot.\nQuota window 1 (30d): 35% used.",
	);
	model.set({ provider: radiusId, model: "fixture" as ModelId, thinking: "off" });
	await waitFor(() => {
		assert.ok(!screen.queryByRole("dialog", { name: "Send to Agent" }));
		assert.equal(send().disabled, true, "balance-only accounts do not send a quota summary");
	});
	model.set({ provider: vibeId, model: "fixture" as ModelId, thinking: "off" });
	await waitFor(() =>
		assert.ok(document.querySelector(`[data-subscription-account="${vibeId}"][data-subscription-active]`)),
	);
	assert.equal(send().disabled, true, "Vibe billing remains UI-only");
	assert.deepEqual(activePage.errors, []);
});

it("selects a visible subagent by conversation key in both layout forms", () => {
	const session = document.createElement("div");
	session.innerHTML = `<div data-pane-layout data-form="split">
		<section data-pane-group><div data-pane-body><div data-subagents-pane="2">Scout</div></div></section>
		<section data-pane-group data-focused><div data-pane-body><div data-subagents-pane="3">Scout</div></div></section>
	</div>`;
	assert.equal(readFocusedSubagent(session), ids.conversation("3"));
	const layout = session.querySelector<HTMLElement>("[data-pane-layout]")!;
	layout.dataset.form = "chips";
	layout.firstElementChild?.remove();
	layout.querySelector("[data-focused]")?.removeAttribute("data-focused");
	assert.equal(readFocusedSubagent(session), ids.conversation("3"));
	layout.querySelector("[data-subagents-pane]")?.setAttribute("data-subagents-pane", "unknown");
	assert.equal(readFocusedSubagent(session), undefined);
});

function assertTokenPlotAlignment(graph: Element) {
	const plot = graph.querySelector(".subscriptions-token-plot");
	const label = graph.querySelector("summary .subscription-name");
	assert.ok(plot && label);
	const start = getComputedStyle(label).direction === "rtl" ? "right" : "left";
	const box = plot.getBoundingClientRect();
	assert.ok(box.width > 0);
	assert.ok(Math.abs(box[start] - label.getBoundingClientRect()[start]) < 0.75, "plot aligns with its label");
}

it("keeps the compact generic-model status in the footer and collapsible rail card", async (t) => {
	const session = ids.session("unmetered-footer-fixture");
	const choice = {
		provider: ids.thing("unmetered-footer", ModelProvider),
		model: "Small model" as ModelId,
		thinking: "off",
	} as const;
	const revision = standInValue<number>(0);
	const model = standInValue<ModelChoice | null>(choice);
	const activePage = await startPage(
		t,
		[COPILOT_ACCOUNT],
		async ({ pi, team }, things) => {
			const actual = await things.makeWorkspace({
				workspace: team,
				kind: ids.kind("pi.sessions.session"),
				name: "Generic quota fixture",
				input: {},
				by: { kind: "plugin", plugin: ids.plugin("test.services") },
			});
			return `/w/${pi}/${team}/${actual}?app=pi.coding.app`;
		},
		DESKTOP,
		{
			session,
			model,
			usage: {
				revision,
				stretch: async () => ({
					histogram: {
						start: 1798448820000,
						end: 1798448850000,
						bars: [{ total: 90, cacheRead: 30 }],
						total: 90,
					},
					partial: false,
					refreshAfterMs: null,
				}),
			},
		},
	);
	const graph = await waitFor(() => {
		const element = document.querySelector<HTMLDetailsElement>(
			"[data-subscriptions-rail] [data-subscriptions-model-usage]",
		);
		assert.ok(element);
		return element;
	});
	assert.equal(graph.open, false, "compact rail starts with the fallback card collapsed");
	const rail = graph.closest<HTMLElement>("[data-subscriptions-rail]")!;
	assert.ok(rail.querySelector("[data-subscription-account]"), "other accounts remain available");
	assert.ok(rail.querySelector("[data-subscriptions-legend]") === null, "an unmatched model has no active meter");
	await waitFor(() => {
		assert.match(graph.querySelector("[data-subscriptions-model-status]")?.textContent ?? "", /90 tokens recorded/);
		const gauge = document.querySelector<HTMLElement>("[data-subscriptions-foot-gauge]");
		assert.ok(gauge);
		assert.match(gauge.getAttribute("aria-label") ?? "", /90 tokens for Small model/);
		assert.ok(gauge.querySelector("[data-subscriptions-foot-bars]"));
	});
	await activePage.user.click(graph.querySelector("summary")!);
	await waitFor(() => assert.equal(graph.open, true));
	await waitFor(() => assertTokenPlotAlignment(graph));
	rail.dir = "rtl";
	rail.style.inlineSize = "160px";
	await waitFor(() => assertTokenPlotAlignment(graph));
	assert.ok(rail.querySelector("[data-subscriptions-legend]") === null);
	model.set({ ...choice, model: "Different model" as ModelId });
	await waitFor(() => {
		assert.match(graph.querySelector("summary")?.textContent ?? "", /Different model/);
		assert.equal(graph.open, true, "changing the unmatched model keeps the disclosure open");
		assert.match(
			document.querySelector("[data-subscriptions-foot-gauge]")?.getAttribute("aria-label") ?? "",
			/90 tokens for Different model/,
		);
	});
	const footer = document.querySelector<HTMLElement>("[data-subscriptions-foot-gauge]")!;
	await activePage.user.click(footer);
	await waitFor(() => {
		const popup = document.querySelector("[data-subscriptions-popover] [data-subscriptions-model-usage]");
		assert.ok(popup);
		assertTokenPlotAlignment(popup);
	});
	assert.deepEqual(activePage.errors, []);
});

it(
	"shows the unmatched model’s own bars and ignores a late result after switching models",
	{ timeout: 25_000 },
	async (t) => {
		const session = ids.session("unmetered-token-fixture");
		const unmetered = ids.thing("unmetered", ModelProvider);
		const choice = { provider: unmetered, model: "Small model" as ModelId, thinking: "off" } as const;
		const model = standInValue<ModelChoice | null>(choice);
		const revision = standInValue<number>(0);
		const slow = Promise.withResolvers<ModelUsageStretch>();
		const requests: string[] = [];
		let total = 90;
		const stretch = (tokens: number): ModelUsageStretch => ({
			histogram: {
				start: 1798448820000,
				end: 1798448850000,
				bars: [
					{ total: 20, cacheRead: 12 },
					{ total: 0, cacheRead: 0 },
					{ total: tokens - 20, cacheRead: 30 },
				],
				total: tokens,
			},
			partial: false,
			refreshAfterMs: null,
		});
		const activePage = await startPage(
			t,
			[COPILOT_ACCOUNT],
			"/",
			PHONE,
			{
				session,
				model,
				usage: {
					revision,
					stretch: async (name) => {
						requests.push(name);
						return name === choice.model ? slow.promise : stretch(total);
					},
				},
			},
			"dark",
		);
		const routeShape = { parse: () => ({ value: undefined, inner: [] }), format: () => [] };
		function QuotaPane() {
			const route = useHostedRoute(routeShape, [], () => {});
			return (
				<div style={{ inlineSize: "min(22rem, 95vw)", blockSize: "95vh" }}>
					<div data-fixture-subscriptions-first="">
						<SubscriptionsSidePane conversation={ROOT_CONVERSATION} route={route} session={session} />
					</div>
					<div data-fixture-subscriptions-second="">
						<SubscriptionsSidePane conversation={ROOT_CONVERSATION} route={route} session={session} />
					</div>
				</div>
			);
		}
		activePage.render(<QuotaPane />);
		const { first, second } = await waitFor(() => {
			const first = document.querySelector<HTMLElement>("[data-fixture-subscriptions-first]");
			const second = document.querySelector<HTMLElement>("[data-fixture-subscriptions-second]");
			assert.ok(first && second);
			return { first, second };
		});
		const screen = within(first);
		const secondScreen = within(second);
		const graph = () => first.querySelector<HTMLElement>("[data-subscriptions-model-usage]");
		try {
			await screen.findByText("Checking session token usage…");
			await waitFor(() => assert.deepEqual(requests, ["Small model"]));
			model.set({ ...choice, model: "Large model" as ModelId });
			await screen.findByText("90 tokens recorded");
			await secondScreen.findByText("90 tokens recorded");
			slow.resolve(stretch(42));
			await slow.promise;
			await activePage.loaded();
			assert.ok(!screen.queryByText("42 tokens recorded"));
			assert.ok(!screen.queryByText("Small model"));
			assert.ok(first.querySelector("[data-subscriptions-legend]") === null);
			assertTokenPlotAlignment(graph()!);
			const bars = graph()?.querySelectorAll("[data-token-bin]");
			assert.equal(bars?.length, 2, "the empty time interval stays blank");
			assert.ok(
				Number(bars?.[0]?.querySelector("rect")?.getAttribute("x")) <
					Number(bars?.[1]?.querySelector("rect")?.getAttribute("x")),
			);
			const chart = screen.getByRole<HTMLInputElement>("slider", { name: /Tokens per time interval/ });
			assert.match(chart.getAttribute("aria-valuetext") ?? "", /70 tokens · 30 cache reads · 40 other/);
			assert.equal(bars?.[1]?.querySelectorAll("rect").length, 2);
			const { left, top, width, height } = chart.getBoundingClientRect();
			await activePage.user.mouse.move({ x: left + width / 2, y: top + height / 2 });
			await activePage.screen.findByText("0 tokens");
			assert.deepEqual(requests, ["Small model", "Large model"], "inspect locally without reading history again");
			const axis = graph()?.querySelector<HTMLElement>(".subscriptions-model-times time");
			const totalLabel = graph()?.querySelector<HTMLElement>("small");
			assert.ok(axis && totalLabel);
			assert.ok(parseFloat(getComputedStyle(axis).fontSize) < parseFloat(getComputedStyle(totalLabel).fontSize));
			assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: "Send to Agent" }).disabled, true);

			const drawing = graph();
			await activePage.behavior.setViewport(DESKTOP, "light");
			assert.equal(graph() === drawing, true);
			assertTokenPlotAlignment(drawing!);
			assert.ok(screen.getByText("90 tokens recorded"));
			total = 120;
			revision.set(1);
			await screen.findByText("120 tokens recorded");
			await secondScreen.findByText("120 tokens recorded");
			assert.deepEqual(requests, ["Small model", "Large model", "Large model"]);
			model.set({ ...choice, provider: copilotId });
			await waitFor(() => assert.equal(Boolean(graph()), false));
			assert.ok(document.querySelector(`[data-subscription-account="${copilotId}"]`));
			assert.equal(requests.length, 3, "a metered model does not read history");
			assert.deepEqual(activePage.errors, []);
		} finally {
			slow.resolve(stretch(42));
		}
	},
);

it(
	"expires the bounded chart once, skips clock reads in hidden panes and resumes on reveal",
	{ timeout: 35_000 },
	async (t) => {
		const session = ids.session("rolling-window-fixture");
		const choice = {
			provider: ids.thing("rolling-window", ModelProvider),
			model: "Fixture model" as ModelId,
			thinking: "off",
		} as const;
		const model = standInValue<ModelChoice | null>(choice);
		const revision = standInValue(0);
		const now = Date.now();
		const cutoff = now - 12 * 60 * 60 * 1000;
		let calls = 0;
		const activePage = await startPage(t, [COPILOT_ACCOUNT], "/", DESKTOP, {
			session,
			model,
			usage: {
				revision,
				stretch: async () => {
					calls++;
					if (calls === 3) return { histogram: null, partial: true, refreshAfterMs: null };
					const tokens = calls === 1 ? 17 : 1999;
					return {
						histogram: { start: cutoff, end: now, bars: [{ total: tokens, cacheRead: 9 }], total: tokens },
						partial: calls === 2,
						refreshAfterMs: 1200,
					};
				},
			},
		});
		const routeShape = { parse: () => ({ value: undefined, inner: [] }), format: () => [] };
		function VisiblePane() {
			const route = useHostedRoute(routeShape, [], () => {});
			return (
				<div style={{ inlineSize: "min(42rem, 95vw)", blockSize: "82vh" }} data-rolling-chart="">
					<SubscriptionsSidePane conversation={ROOT_CONVERSATION} session={session} route={route} />
				</div>
			);
		}
		activePage.render(<VisiblePane />);
		const { screen } = activePage;
		await screen.findByText("17 tokens recorded");
		const chart = document.querySelector<HTMLElement>("[data-rolling-chart]")!;
		const dates = Array.from(chart.querySelectorAll<HTMLTimeElement>(".subscriptions-model-tick time"));
		assert.equal(Date.parse(dates[0]!.dateTime), cutoff);
		assert.equal(Date.parse(dates.at(-1)!.dateTime), now);
		chart.style.display = "none";
		await new Promise((resolve) => setTimeout(resolve, 1450));
		assert.equal(calls, 1, "a hidden pane must not refresh when its deadline passes");
		chart.style.removeProperty("display");
		await screen.findByText("At least 1.9K tokens recorded");
		assert.match(screen.getByRole("slider").getAttribute("aria-valuetext") ?? "", /^1,999 tokens/);
		assert.equal(calls, 2);
		await screen.findByText("No observed session tokens in the available history.");
		assert.equal(calls, 3, "a visible pane expires without a new reply or manual refresh");
		assert.equal(Boolean(screen.queryByText(/Earlier history not included|At least/)), false);
		assert.equal(Boolean(screen.queryByRole("slider")), false);
		assert.deepEqual(activePage.errors, []);
	},
);

it(
	"switches sidebar and footer with the start composer's Where, drops late replies and withdraws a revoked roster",
	{ timeout: 25_000 },
	async (t) => {
		const other = ids.workspace("other-project");
		const slow = Promise.withResolvers<SubscriptionAccount[]>();
		const held = Promise.withResolvers<void>();
		const refreshStarted = Promise.withResolvers<void>();
		const calls: { scope: SubscriptionScope; refresh: boolean }[] = [];
		const page = await startPage(t, [COPILOT_ACCOUNT, RADIUS_ACCOUNT], "/", DESKTOP, undefined, "light", {
			listed: (scope) => [scope.workspace === other ? RADIUS_ACCOUNT : COPILOT_ACCOUNT],
			list: async (scope, _target, refresh) => {
				calls.push({ scope, refresh });
				if (scope.workspace === other) {
					await held.promise;
					// A defensive check at the browser boundary as well: ignore rows outside the live roster.
					return [RADIUS_ACCOUNT, COPILOT_ACCOUNT];
				}
				if (refresh) {
					refreshStarted.resolve();
					return slow.promise;
				}
				return [COPILOT_ACCOUNT];
			},
		});
		const railIds = () =>
			[...document.querySelectorAll<HTMLElement>("[data-subscriptions-rail] [data-subscription-account]")].map(
				(card) => card.dataset.subscriptionAccount,
			);
		const gauge = () => document.querySelector<HTMLElement>("[data-subscriptions-foot-gauge]");
		try {
			await waitFor(() => assert.deepEqual(railIds(), [copilotId]));
			assert.equal(gauge()?.dataset.subscriptionsFootGauge, copilotId);
			await page.user.click(gauge()!);
			await waitFor(() =>
				assert.ok(Boolean(document.querySelector(`[data-subscriptions-pop-account="${copilotId}"]`))),
			);
			const popover = document.querySelector<HTMLElement>("[data-subscriptions-popover]")!;
			await page.user.click(within(popover).getByRole("button", { name: "Refresh subscriptions" }));
			await refreshStarted.promise;

			const where = document.querySelector<HTMLElement>("[data-coding-start-places] [data-coding-where]")!;
			assert.equal(where.dataset.codingWhere, page.pi);
			where.dataset.codingWhere = other;
			await waitFor(() => {
				assert.deepEqual(railIds(), []);
				assert.equal(Boolean(gauge()), false);
				assert.ok(!document.querySelector("[data-subscriptions-popover]"));
				assert.ok(calls.some(({ scope }) => scope.workspace === other));
			});
			held.resolve();
			await waitFor(() => assert.deepEqual(railIds(), [radiusId]));
			slow.resolve([COPILOT_ACCOUNT]);
			await page.loaded();
			assert.deepEqual(railIds(), [radiusId]);
			assert.equal(gauge()?.dataset.subscriptionsFootGauge, radiusId);
			assert.deepEqual(
				[
					...new Set(calls.map(({ scope, refresh }) => JSON.stringify([scope.workspace, scope.agents, refresh]))),
				].map((row) => JSON.parse(row)),
				[
					[page.pi, "new", false],
					[page.pi, "new", true],
					[other, "new", false],
				],
			);

			const trigger = gauge()!;
			trigger.focus();
			await page.behavior.setViewport(DESKTOP, "dark");
			assert.equal(document.activeElement === trigger, true);
			await page.user.keyboard("{Enter}");
			await waitFor(() =>
				assert.ok(Boolean(document.querySelector(`[data-subscriptions-pop-account="${radiusId}"]`))),
			);
			assert.ok(!document.querySelector(`[data-subscriptions-pop-account="${copilotId}"]`));
			page.setRoster({ workspace: other, agents: "new" }, []);
			await waitFor(() => {
				assert.deepEqual(railIds(), []);
				assert.equal(Boolean(gauge()), false);
				assert.ok(!document.querySelector("[data-subscriptions-popover]"));
			});

			// With the provider roster restored and unchanged, a lost Start admission still withdraws both surfaces.
			page.setRoster({ workspace: other, agents: "new" }, [RADIUS_ACCOUNT]);
			await waitFor(() => assert.deepEqual(railIds(), [radiusId]));
			await page.user.click(gauge()!);
			await waitFor(() =>
				assert.ok(Boolean(document.querySelector(`[data-subscriptions-pop-account="${radiusId}"]`))),
			);
			page.setAdmission(false);
			await waitFor(() => {
				assert.deepEqual(railIds(), []);
				assert.equal(Boolean(gauge()), false);
				assert.ok(!document.querySelector("[data-subscriptions-popover]"));
			});
		} finally {
			held.resolve();
			slow.resolve([COPILOT_ACCOUNT]);
		}
	},
);

it("keeps a split pane on its own session roster even when the sidebar shows the start scope", async (t) => {
	const session = ids.session("scope-direct-split");
	const page = await startPage(t, [COPILOT_ACCOUNT, RADIUS_ACCOUNT], "/", DESKTOP, undefined, "dark", {
		listed: ({ agents }) => (agents === "new" ? [COPILOT_ACCOUNT] : [RADIUS_ACCOUNT]),
	});
	function Split() {
		const route = useHostedRoute({ parse: () => ({ value: undefined, inner: [] }), format: () => [] }, [], () => {});
		return <SubscriptionsSidePane conversation={ROOT_CONVERSATION} session={session} route={route} />;
	}
	page.render(
		<>
			<Root />
			<Split />
		</>,
	);
	await waitFor(() => {
		const scopeIds = (surface: string) =>
			[...document.querySelectorAll<HTMLElement>(`[data-subscriptions-${surface}] [data-subscription-account]`)].map(
				(card) => card.dataset.subscriptionAccount,
			);
		assert.deepEqual(scopeIds("rail"), [copilotId]);
		assert.deepEqual(scopeIds("pane"), [radiusId]);
		assert.ok(
			page.log.calls.some(
				({ contract, params, method }) =>
					contract === Subscriptions.name &&
					method === "list" &&
					params.workspace === session &&
					params.agents === "own",
			),
		);
	});
});

for (const owner of [false, true]) {
	it(
		owner
			? "does not poll a split pane's session if the owner lacks Read"
			: "does not poll any owner surface for a viewer",
		async (t) => {
			const session = ids.session("refused-subscriptions");
			const page = await startPage(t, [COPILOT_ACCOUNT], "/", DESKTOP, undefined, "light", {
				owner,
				mayRead: ({ agents }) => agents !== "own",
			});
			function Split() {
				const route = useHostedRoute(
					{ parse: () => ({ value: undefined, inner: [] }), format: () => [] },
					[],
					() => {},
				);
				return <SubscriptionsSidePane conversation={ROOT_CONVERSATION} session={session} route={route} />;
			}
			page.render(
				<>
					<Root />
					<Split />
				</>,
			);
			await page.screen.findByText(
				owner
					? "Subscriptions require Read access to this session."
					: "Subscriptions are available only to Pi owners.",
			);
			assert.ok(!document.querySelector("[data-subscriptions-pane] [data-subscription-account]"));
			assert.equal(
				page.log.calls.some(
					({ contract, params, method }) =>
						contract === Subscriptions.name && method === "list" && (!owner || params.workspace === session),
				),
				false,
			);
			if (!owner) assert.ok(!document.querySelector("[data-subscriptions-rail],[data-subscriptions-foot-gauge]"));
		},
	);
}
