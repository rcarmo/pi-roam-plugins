import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, uuidv7 } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import {
	DEFAULT_NOTIFY_SUMMARIZER,
	DEFAULT_NOTIFY_SUMMARIZER_PROMPT,
	EMPTY_NOTIFY_SUMMARIZER_USAGE,
	NotifyAdmin,
	NotifyPanePreference,
	type NotifyPublicStatus,
} from "../contract.ts";
import { notifyPaneRoute } from "../contract.web.ts";
import notifyWeb, { NotifyIcon, NotifySidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("notify-demo");
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

const BUILT_INS = [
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
] as const;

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

it("renders NotifySidePane strictly as a read-only notification viewer with compact Markdown/Plaintext toggle", async () => {
	const status: NotifyPublicStatus = {
		piWorkspace: pi,
		pushoverConfigured: true,
		pushoverHint: "user ••••4321",
		webhookConfigured: false,
		webhookHostHint: null,
		stripMarkdown: true,
		triggers: { onFailed: true, onNeedsYou: true, onCompleted: false },
		quietHours: { enabled: false, start: "23:00", end: "07:00", timezone: "UTC" },
		summarizer: DEFAULT_NOTIFY_SUMMARIZER,
		summarizerUsage: { ...EMPTY_NOTIFY_SUMMARIZER_USAGE, calls: 1, totalTokens: 52 },
		recentDeliveries: [
			{
				id: uuidv7(),
				trigger: "failed",
				priority: "high",
				title: "Session failed (01a2a27a)",
				message: "## Build report\n\nBuild check exited with **code 1**.",
				channels: ["pushover"],
				status: "sent",
				error: null,
				timestampMs: Date.parse("2026-12-24T08:15:00Z"),
				summarized: true,
				summarizerTokens: 52,
			},
		],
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
									status: async () => status,
									configure: async () => {
										throw new Error("viewer pane must never call configure");
									},
									clearDeliveries: async () => {
										throw new Error("viewer pane must never call clearDeliveries");
									},
									sendTest: async () => {
										throw new Error("viewer pane must never call sendTest");
									},
								};
							},
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.notify", facet: notifyWeb }],
			address: "/",
		},
		context,
	);
	page.render(<StandaloneNotifyPane />);

	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-notify-viewer-summary]")?.textContent,
			"1 notification · 1 channel active",
		);
		assert.match(document.querySelector("[data-notify-deliveries]")?.textContent ?? "", /Session failed/);
		assert.match(document.querySelector("[data-notify-deliveries]")?.textContent ?? "", /summarized \(52 tok\)/);
	});

	// Default mode renders compact Markdown with downsized heading (`h4` for `## Build report`).
	const mdHeading = document.querySelector<HTMLElement>('[data-notify-body="markdown"] [data-notify-md-heading="2"]');
	assert.ok(mdHeading !== null);
	assert.equal(mdHeading.tagName.toLowerCase(), "h4");
	assert.equal(mdHeading.textContent, "Build report");

	// Clicking the small Plaintext toggle switches to literal unrendered Markdown text.
	await page.user.click(document.querySelector<HTMLButtonElement>('[data-notify-format="plain"]')!);
	await waitFor(() => {
		const plain = document.querySelector<HTMLElement>('[data-notify-body="plain"]');
		assert.ok(plain !== null);
		assert.match(plain.textContent ?? "", /## Build report/);
	});

	// Strictly read-only viewer: zero forms, text inputs, checkboxes, or seal/test buttons inside the pane.
	const paneRoot = document.querySelector('[data-notify-pane="ready"]')!;
	assert.equal(paneRoot.querySelectorAll("form").length, 0);
	assert.equal(paneRoot.querySelectorAll("input").length, 0);
	assert.equal(paneRoot.querySelectorAll('[role="checkbox"]').length, 0);
	assert.equal(paneRoot.querySelector("[data-notify-test]"), null);
	assert.ok(paneRoot.querySelector("[data-notify-open-settings] button") !== null);
	assert.ok(paneRoot.querySelector("[data-notify-refresh] button") !== null);

	assert.deepEqual(page.errors, []);
});

it("configures Pushover, Summarizer (default off + prompt editor), Markdown stripping, quiet hours, and log clearing in Preferences", async () => {
	let currentStatus: NotifyPublicStatus = {
		piWorkspace: pi,
		pushoverConfigured: false,
		pushoverHint: null,
		webhookConfigured: false,
		webhookHostHint: null,
		stripMarkdown: false,
		triggers: { onFailed: true, onNeedsYou: true, onCompleted: false },
		quietHours: { enabled: false, start: "23:00", end: "07:00", timezone: "UTC" },
		summarizer: DEFAULT_NOTIFY_SUMMARIZER,
		summarizerUsage: EMPTY_NOTIFY_SUMMARIZER_USAGE,
		recentDeliveries: [],
	};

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
										if (input.stripMarkdown !== undefined) {
											currentStatus = { ...currentStatus, stripMarkdown: input.stripMarkdown };
										}
										if (input.triggers) {
											currentStatus = { ...currentStatus, triggers: input.triggers };
										}
										if (input.quietHours) {
											currentStatus = { ...currentStatus, quietHours: input.quietHours };
										}
										if (input.summarizer) {
											currentStatus = { ...currentStatus, summarizer: input.summarizer };
										}
										return currentStatus;
									},
									clearDeliveries: async () => {
										currentStatus = { ...currentStatus, recentDeliveries: [] };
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
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.notify", facet: notifyWeb }],
			address: "/?modal=pi.chrome.me/notify",
		},
		context,
	);
	page.render(<PreferencesProbe />);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-notify-summary]")?.textContent, "0 channels sealed");
		assert.equal(document.querySelector("[data-notify-summarizer-usage]")?.textContent, "0 tokens");
	});

	// Verify summarizer defaults to OFF and exposes the editable default prompt + ModelPicker row.
	const sumCheckbox = document.querySelector<HTMLElement>(
		'[data-notify-summarizer-enabled][role="checkbox"], [data-notify-summarizer-enabled] [role="checkbox"]',
	)!;
	assert.equal(sumCheckbox.getAttribute("aria-checked"), "false");
	const promptInput = document.querySelector<HTMLTextAreaElement>('[data-notify-input="summarizer-prompt"]')!;
	assert.equal(promptInput.value, DEFAULT_NOTIFY_SUMMARIZER_PROMPT);

	// Enable summarizer, customize prompt, save, and reset to default prompt.
	await page.user.click(sumCheckbox);
	await waitFor(() => {
		assert.equal(currentStatus.summarizer.enabled, true);
	});

	fireEvent.change(promptInput, { target: { value: "Summarize in under 100 characters." } });
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-notify-save-prompt] button")!);
	await waitFor(() => {
		assert.equal(currentStatus.summarizer.prompt, "Summarize in under 100 characters.");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-notify-reset-prompt] button")!);
	await waitFor(() => {
		assert.equal(currentStatus.summarizer.prompt, DEFAULT_NOTIFY_SUMMARIZER_PROMPT);
	});

	// Seal Pushover, toggle Markdown stripping, edit quiet hours, test notification, and clear local log.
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

	const stripCheckbox = document.querySelector<HTMLElement>(
		'[data-notify-strip-markdown][role="checkbox"], [data-notify-strip-markdown] [role="checkbox"]',
	)!;
	await page.user.click(stripCheckbox);
	await waitFor(() => {
		assert.equal(currentStatus.stripMarkdown, true);
	});

	fireEvent.change(document.querySelector<HTMLInputElement>('[data-notify-input="quiet-start"]')!, {
		target: { value: "22:30" },
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-notify-save-quiet] button")!);
	await waitFor(() => {
		assert.equal(currentStatus.quietHours.start, "22:30");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-notify-test] button")!);
	await waitFor(() => {
		assert.match(document.querySelector("[data-notify-test-result]")?.textContent ?? "", /Test notification sent/);
		assert.equal(document.querySelector("[data-notify-log-count]")?.textContent, "1 stored");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-notify-clear-log] button")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-notify-log-count]")?.textContent, "0 stored");
		assert.match(
			document.querySelector("[data-notify-test-result]")?.textContent ?? "",
			/Cleared local notification log/,
		);
	});

	assert.deepEqual(page.errors, []);
});

it("displays owner-only refusal cleanly in Preferences and toggles NotifyPanePreference", async () => {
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
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.notify", facet: notifyWeb }],
			address: "/?modal=pi.chrome.me/notify",
		},
		context,
	);
	page.render(<PreferencesProbe />);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-notify-settings-panel="unavailable"]') !== null);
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
