// catalogue-test: preferences
// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, type KindName } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { ControlPlugins } from "@earendil-works/pi-roam/v1/control";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { type ModelId, ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor, within } from "@testing-library/dom";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { type FixturePageOptions, fixturePage, standInValue } from "../../../shared/test/component.ts";
import { RailPanelPreference, type SubscriptionAccount, Subscriptions } from "../contract.ts";
import subscriptionsWeb, { SubscriptionsSidePane, selectFeaturedAccount } from "../web.tsx";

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

function Root() {
	const Page = useRegistry(PageRoot);
	return Page === undefined ? null : <Page />;
}

async function startPage(
	t: TestContext,
	accounts: SubscriptionAccount[],
	address = "/",
	viewport?: FixturePageOptions["viewport"],
	sessionFixture?: {
		session: ReturnType<typeof ids.session>;
		model: ReturnType<typeof standInValue<ModelChoice | null>>;
	},
	colorScheme?: FixturePageOptions["colorScheme"],
) {
	let servedAccounts = accounts;
	let listCalls = 0;
	const page = await fixturePage(
		{
			as: { person: ownerPerson, name: "Alex", owner: true },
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
						host.serve(
							Subscriptions,
							() => ({
								list: async ({ providerId }) => {
									listCalls++;
									const filtered =
										providerId !== undefined
											? servedAccounts.filter((a) => a.providerId === providerId)
											: servedAccounts;
									return { accounts: filtered };
								},
							}),
							{ admit: () => constant(allow({})) },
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
		setAccounts(next: SubscriptionAccount[]) {
			servedAccounts = next;
		},
	};
}

it("hides the sidebar dock, footer gauge, and pacing legend when no supported provider is connected", async (t) => {
	const activePage = await startPage(t, [], "/?modal=pi.chrome.me/subscriptions");
	await waitFor(() => {
		assert.ok(document.querySelector("[data-subscriptions-settings]") !== null);
		assert.equal(activePage.listCalls(), 1);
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
			rail.querySelector("[data-subscriptions-legend]") !== null,
			"renders legend when window provider connected",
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
	const fakeComposer = document.createElement("div");
	fakeComposer.setAttribute("data-focused", "");
	fakeComposer.innerHTML = `<div data-composer-root=""><span><span data-providers-name="">Claude Sonnet</span><span>(GitHub Copilot)</span></span></div>`;
	document.body.append(fakeComposer);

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

	await activePage.user.click(copilot.querySelector("summary")!);
	assert.equal(copilot.open, true);
	const providerLabel = fakeComposer.querySelector("[data-providers-name]")!.nextElementSibling!;
	providerLabel.textContent = "(Radius Credits)";
	await waitFor(() => {
		assert.equal(radius.hasAttribute("data-subscription-active"), true);
		assert.equal(radius.open, false, "returning to this provider does not reopen it");
		assert.equal(copilot.open, true, "a manually opened card stays open when inactive");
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
		const composer = document.createElement("div");
		composer.setAttribute("data-focused", "");
		composer.innerHTML = `<div data-composer-root><span><span data-providers-name>Model</span><span>(OpenCode Go)</span></span></div>`;
		document.body.append(composer);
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

it("drops a newly unmetered account on targeted refresh and keeps a neutral footer", async (t) => {
	const activePage = await startPage(t, [RADIUS_ACCOUNT, COPILOT_ACCOUNT]);
	await waitFor(() => {
		const rail = document.querySelector<HTMLElement>("[data-subscriptions-rail]");
		assert.ok(rail !== null);
		assert.equal(rail.querySelectorAll("[data-subscription-account]").length, 2);
	});
	activePage.setAccounts([RADIUS_ACCOUNT]);
	const composer = document.createElement("div");
	composer.setAttribute("data-focused", "");
	composer.innerHTML = `<div data-composer-root=""><span><span data-providers-name="">Claude Sonnet</span><span>(GitHub Copilot)</span></span></div>`;
	document.body.append(composer);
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
	const composer = document.body.appendChild(document.createElement("div"));
	composer.setAttribute("data-focused", "");
	composer.innerHTML = `<div data-composer-root><span data-providers-name>Model</span><span>(GitHub Copilot)</span></div>`;
	const transcript = document.body.appendChild(document.createElement("article"));
	transcript.setAttribute("data-transcript", "");
	const meter = document.body.appendChild(document.createElement("span"));
	meter.setAttribute("data-powertoys-meter-value", "cpu");
	try {
		await waitFor(() => assert.equal(gauge.dataset.subscriptionsFootGauge, copilotId));
		const one = t.mock.method(document, "querySelector");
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
			one.mock.calls.filter(
				({ arguments: [selector] }) => selector === "[data-focused] [data-composer-root] [data-providers-name]",
			).length,
		];
		one.mock.restore();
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
	const composer = document.body.appendChild(document.createElement("div"));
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
	const activePage = await startPage(t, [fakeAccount, RADIUS_ACCOUNT], "/", undefined, { session, model });
	const routeShape = { parse: () => ({ value: undefined, inner: [] }), format: () => [] };
	function QuotaPane() {
		const route = useHostedRoute(routeShape, [], () => {});
		return <SubscriptionsSidePane conversation={ROOT_CONVERSATION} route={route} session={session} />;
	}
	activePage.render(<QuotaPane />);
	const { screen, user } = activePage;
	const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send to Agent" });
	await waitFor(() => assert.equal(send().disabled, false));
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
	assert.deepEqual(activePage.errors, []);
});
