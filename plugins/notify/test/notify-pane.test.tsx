import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, uuidv7 } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import { NotifyAdmin, NotifyPanePreference, type NotifyPublicStatus } from "../contract.ts";
import { notifyPaneRoute } from "../contract.web.ts";
import notifyWeb, { NotifyIcon, NotifySidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("notify-demo");
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

function StandaloneNotifyPane() {
	const route = useHostedRoute(notifyPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ width: "460px", height: "620px" }}>
			<NotifySidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function PreferencesProbe() {
	const Page = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const side = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.notify.pane");
	return (
		<>
			<span data-notify-opens={side?.slot === "side" ? side.opens : "none"} hidden />
			<span data-notify-icon-probe="">
				<NotifyIcon size={16} />
			</span>
			{Page === undefined ? null : <Page />}
		</>
	);
}

let page: PageStandIns | undefined;

beforeEach(() => {
	page = undefined;
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("seals Pushover credentials, toggles trigger rules, and dispatches Test Notification", async () => {
	let currentStatus: NotifyPublicStatus = {
		pushoverConfigured: false,
		pushoverHint: null,
		webhookConfigured: false,
		webhookHostHint: null,
		triggers: { onFailed: true, onNeedsYou: true, onCompleted: false },
		quietHours: { enabled: false, start: "23:00", end: "07:00", timezone: "UTC" },
		recentDeliveries: [],
	};

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Notify demo" }],
			},
			preferences: [[NotifyPanePreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(
							NotifyAdmin,
							(_params, _principal, _admitted, self) => {
								const rev = self.writable(1);
								return {
									revision: self.derive([rev], ([r]) => r),
									status: async () => currentStatus,
									configure: async (input) => {
										if (input.pushover) {
											currentStatus = {
												...currentStatus,
												pushoverConfigured: true,
												pushoverHint: `user ••••${input.pushover.userKey.slice(-4)}`,
											};
										}
										if (input.triggers) {
											currentStatus = { ...currentStatus, triggers: input.triggers };
										}
										return currentStatus;
									},
									sendTest: async () => {
										const delivery = {
											id: uuidv7(),
											trigger: "test" as const,
											priority: "normal" as const,
											title: "Pi Roam test notification",
											message: "Pushover / HTTPS Web Push delivery verified.",
											channels: ["pushover"],
											status: "sent" as const,
											error: null,
											timestampMs: Date.now(),
										};
										currentStatus = {
											...currentStatus,
											recentDeliveries: [delivery, ...currentStatus.recentDeliveries],
										};
										return { delivery, status: currentStatus };
									},
								};
							},
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [{ name: "rcarmo.notify", facet: notifyWeb }],
			address: "/",
		},
		context,
	);
	page.render(<StandaloneNotifyPane />);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-notify-summary]")?.textContent, "0 channels sealed");
	});

	fireEvent.change(document.querySelector<HTMLInputElement>('[data-notify-input="pushover-token"]')!, {
		target: { value: "azGDORePK8gMaC0Q" },
	});
	fireEvent.change(document.querySelector<HTMLInputElement>('[data-notify-input="pushover-user"]')!, {
		target: { value: "uQiRzpo4DXgh4321" },
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-notify-save-pushover] button")!);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-notify-summary]")?.textContent, "1 channel sealed");
		assert.equal(document.querySelector("[data-notify-pushover-hint]")?.textContent, "user ••••4321");
	});

	// Click `Send test notification` and verify delivery log updates.
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-notify-test] button")!);
	await waitFor(() => {
		assert.match(document.querySelector("[data-notify-deliveries]")?.textContent ?? "", /sent/);
	});

	assert.deepEqual(page.errors, []);
});

it("displays owner-only refusal cleanly and toggles NotifyPanePreference", async () => {
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: [[NotifyPanePreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(
							NotifyAdmin,
							() => {
								throw new Error("unreachable");
							},
							{ admit: () => constant(deny("Owner access required")) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [{ name: "rcarmo.notify", facet: notifyWeb }],
			address: "/?modal=pi.chrome.me/notify",
		},
		context,
	);
	page.render(<PreferencesProbe />);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-notify-pane="unavailable"]') !== null);
		assert.equal(document.querySelector("[data-notify-opens]")?.getAttribute("data-notify-opens"), "menu");
	});

	const checkbox = document.querySelector<HTMLElement>(
		'[data-notify-pane-checkbox][role="checkbox"], [data-notify-pane-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(checkbox);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-notify-opens]")?.getAttribute("data-notify-opens"), "open");
	});

	assert.deepEqual(page.errors, []);
});
