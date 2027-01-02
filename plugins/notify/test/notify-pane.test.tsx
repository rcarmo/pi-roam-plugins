// roam-test: server shared/test/scheme.node.ts
// catalogue-test: preferences
import assert from "node:assert/strict";
import { it } from "node:test";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as context,
	deny,
	invalid,
	type SessionId,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { DESKTOP, ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHeld, useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { type FixturePage, fixturePage } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import {
	type ConfigureNotifyInput,
	DEFAULT_NOTIFY_SUMMARIZER,
	DEFAULT_NOTIFY_SUMMARIZER_PROMPT,
	EMPTY_NOTIFY_SUMMARIZER_USAGE,
	NotifyAdmin,
	NotifyLogFormatPreference,
	NotifyPanePreference,
	type NotifyPublicStatus,
} from "../contract.ts";
import { notifyPaneRoute } from "../contract.web.ts";
import { parseNotifyClockMinutes, shouldSuppressAlert, validateHttpsDestinationUrl } from "../policy.ts";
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
		<div style={{ width: "min(460px, 100vw)", height: "620px", display: "flex", flexDirection: "column" }}>
			<NotifySidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function SavedFormatProbe() {
	const hold = useHeld(MyPreferences, { key: NotifyLogFormatPreference.name }, ["current"]);
	return <span data-saved-format={hold.kind === "ready" ? String(hold.held.data.current.value) : undefined} hidden />;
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

const code = `  ${"1234567890".repeat(32)}\n    end`;
const message = [
	"## Build report",
	"Build check exited with **code 1**.",
	"راجع سجل البناء.",
	"[Build log](https://example.invalid/log) · ![Build chart](https://example.invalid/chart.png)",
	"[![Build badge](https://example.invalid/badge.png)](https://example.invalid/build)",
	"Distance: $x^2$",
	`\`\`\`text\n${code}\n\`\`\``,
].join("\n\n");

async function openViewer(
	readStatus: (status: NotifyPublicStatus, session?: SessionId) => NotifyPublicStatus | Promise<NotifyPublicStatus> = (
		status,
	) => status,
	allowSend = false,
): Promise<FixturePage> {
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
				message,
				channels: ["pushover"],
				status: "sent",
				error: null,
				timestampMs: Date.parse("2026-12-24T08:15:00Z"),
				summarized: true,
				summarizerTokens: 52,
			},
		],
	};

	return fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Notify demo" }],
			},
			preferences: [
				[NotifyPanePreference, true],
				[NotifyLogFormatPreference, "markdown"],
			],
			serve: [
				...(allowSend ? [sendStandIn(testSession)] : []),
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
						host.serve(
							NotifyAdmin,
							(_params, _principal, _admitted, self) => {
								const rev = self.writable(1);
								return {
									revision: self.derive([rev], ([r]) => r),
									status: async ({ session }) => readStatus(status, session),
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
}

it("offers only selected current-session delivery metadata, not private log contents", async (test) => {
	const scopes: (SessionId | undefined)[] = [];
	const page = await openViewer((status, session) => {
		scopes.push(session);
		const record = status.recentDeliveries[0]!;
		const row = { ...record, error: "private endpoint failure", channels: ["pushover", "private endpoint"] };
		return {
			...status,
			recentDeliveries: session ? [row] : [row, { ...row, id: "other", title: "Other session delivery" }],
		};
	}, true);
	test.after(() => page.close(context));
	page.render(<StandaloneNotifyPane />);
	await page.screen.findByText("Other session delivery");
	assert.ok(page.screen.queryByRole("button", { name: "Send to Agent" }) === null);
	await page.user.click(page.screen.getByText("This session"));
	const picker = await page.screen.findByRole("combobox", { name: "Delivery status to send" });
	assert.deepEqual(scopes, [undefined, testSession]);
	assert.ok(page.screen.queryByText("Other session delivery") === null);
	assert.ok(page.screen.queryByRole("button", { name: "Send to Agent" }) === null);
	await page.user.click(picker);
	await page.user.click(await page.screen.findByRole("option", { name: /Session failed/ }));
	await page.user.click(await page.screen.findByRole("button", { name: "Send to Agent" }));
	const dialog = await page.screen.findByRole("dialog", { name: "Send to Agent" });
	const preview = dialog.querySelector("[data-pane-send-preview]")?.textContent ?? "";
	assert.match(preview, /^Delivery: .+ · sent\nTrigger: failed · Priority: high\nChannels delivered: pushover$/);
	assert.doesNotMatch(preview, /Session failed|Build report|private endpoint|4321/);
	await page.user.keyboard("{Escape}");
	await page.user.click(page.screen.getByText("All notifications"));
	await page.screen.findByText("Other session delivery");
	assert.ok(page.screen.queryByRole("button", { name: "Send to Agent" }) === null);
	assert.deepEqual(scopes, [undefined, testSession], "the all-notifications read is still warm");
	assert.deepEqual(page.errors, []);
});

it("renders NotifySidePane strictly as a read-only notification viewer with compact Markdown/Plaintext toggle", async (test) => {
	let statusReads = 0;
	const page = await openViewer((status) => {
		statusReads++;
		return status;
	});
	test.after(() => page.close(context));
	const renderViewer = (key = "initial") => {
		page.render(
			<>
				<StandaloneNotifyPane key={key} />
				<SavedFormatProbe />
			</>,
		);
	};
	renderViewer();

	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-notify-viewer-summary]")?.textContent,
			"1 notification · 1 channel active",
		);
		assert.match(document.querySelector("[data-notify-deliveries]")?.textContent ?? "", /Session failed/);
		assert.match(document.querySelector("[data-notify-deliveries]")?.textContent ?? "", /summarized \(52 tok\)/);
	});

	const paneRoot = document.querySelector<HTMLElement>('[data-notify-pane="ready"]')!;
	assert.equal(paneRoot.querySelectorAll("[data-selectable]").length, 1);
	assert.ok(paneRoot.querySelector("[data-notify-deliveries][data-selectable] [data-notify-body=markdown]"));
	const pane = within(paneRoot);
	const body = paneRoot.querySelector<HTMLElement>('[data-notify-body="markdown"]')!;
	const markdown = within(body);
	assert.equal(markdown.getByRole("heading", { level: 4, name: "Build report" }).dir, "auto");
	const paragraphs = markdown.getAllByRole("paragraph");
	const rtlParagraph = paragraphs.find((paragraph) => paragraph.textContent === "راجع سجل البناء.");
	assert.equal(rtlParagraph?.dir, "auto");
	for (const [name, path] of [
		["Build log", "log"],
		["Build chart", "chart.png"],
		["Build badge", "build"],
	]) {
		const link = markdown.getByRole("link", { name });
		assert.equal(link.getAttribute("href"), `https://example.invalid/${path}`);
		assert.equal(link.getAttribute("target"), "_blank");
	}
	assert.ok(body.querySelector("img") === null);
	assert.equal(body.querySelector("pre code")?.textContent, code);

	const copyButton = markdown.getByRole("button", { name: "Copy" });
	copyButton.focus();
	await page.user.keyboard("{Enter}");
	await waitFor(async () => assert.equal(await navigator.clipboard.readText(), code));
	assert.ok(document.activeElement === copyButton, "Expected focus on the active control");

	// A selection that includes a formula uses Elanor's copy handler on the Markdown root.
	const formulaParagraph = paragraphs.find((paragraph) => paragraph.textContent?.startsWith("Distance:"));
	assert.ok(formulaParagraph);
	const selection = window.getSelection()!;
	selection.selectAllChildren(formulaParagraph);
	const clipboardData = new DataTransfer();
	try {
		const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData });
		assert.equal(fireEvent(formulaParagraph, event), false);
		assert.equal(clipboardData.getData("text/plain"), "Distance: $x^2$");
	} finally {
		selection.removeAllRanges();
	}

	const selectors = within(pane.getByRole("group", { name: "Notification text format" }));
	const markdownButton = selectors.getByRole("button", { name: "Markdown", pressed: true });
	const plainButton = selectors.getByRole("button", { name: "Plaintext", pressed: false });
	const writes = () =>
		page.log.calls.filter(
			(call) => call.contract === MyPreferences.name && call.params.key === NotifyLogFormatPreference.name,
		);
	const savedFormat = () => document.querySelector("[data-saved-format]")?.getAttribute("data-saved-format");
	const assertPlain = () => {
		selectors.getByRole("button", { name: "Plaintext", pressed: true });
		assert.equal(
			paneRoot.querySelector('[data-notify-deliveries][data-selectable] [data-notify-body="plain"]')?.textContent,
			message,
		);
		assert.ok(paneRoot.querySelector('[data-notify-body="markdown"]') === null);
	};
	await waitFor(() => assert.equal(savedFormat(), "markdown"));

	await page.loaded();
	page.frames.gate('"value":"plain"');
	try {
		markdownButton.focus();
		await page.user.keyboard("{ArrowRight}");
		assert.ok(document.activeElement === plainButton, "Expected focus on the active control");
		assert.equal(markdownButton.getAttribute("aria-pressed"), "true");
		await page.user.keyboard("{Enter}");
		assertPlain();
		await page.user.keyboard("{Enter}"); // Activating the pressed item offers an empty selection; ignore it.
		assertPlain();
		await waitFor(() => assert.equal(page.frames.held().filter((frame) => frame.kind === "call").length, 1));
		assert.deepEqual(await page.readPreference(NotifyLogFormatPreference), {
			version: NotifyLogFormatPreference.version,
			value: "markdown",
		});

		await page.user.keyboard("{ArrowLeft} ");
		assert.ok(document.activeElement === markdownButton, "Expected focus on the active control");
		selectors.getByRole("button", { name: "Markdown", pressed: true });
		const rendered = paneRoot.querySelector<HTMLElement>('[data-notify-body="markdown"]')!;
		within(rendered).getByRole("heading", { level: 4, name: "Build report" });
		assert.ok(paneRoot.querySelector('[data-notify-body="plain"]') === null);

		await page.user.keyboard("{ArrowRight}{Enter}");
		assertPlain();
		await waitFor(() => assert.equal(page.frames.held().filter((frame) => frame.kind === "call").length, 3));
		page.frames.release(1);
		await waitFor(() => assert.equal(savedFormat(), "plain"));
		page.frames.release(1);
		await waitFor(() => assert.equal(savedFormat(), "markdown"));
		await page.user.tab();
		assert.ok(document.activeElement === within(paneRoot).getByRole("button", { name: "Refresh notifications" }));
		await page.user.tab();
		assert.ok(
			document.activeElement === within(paneRoot).getByRole("button", { name: "Open notify settings…" }),
			"Expected focus on the active control",
		);
		assertPlain(); // An older write's success must not override the newest pending selection.
	} finally {
		page.frames.release();
	}
	await waitFor(() => assert.equal(savedFormat(), "plain"));
	assert.deepEqual(
		writes().map((call) => call.args),
		[
			{ version: NotifyLogFormatPreference.version, value: "plain" },
			{ version: NotifyLogFormatPreference.version, value: "markdown" },
			{ version: NotifyLogFormatPreference.version, value: "plain" },
		],
	);

	const readsBeforeRefresh = statusReads;
	await page.user.click(pane.getByRole("button", { name: "Refresh notifications" }));
	await waitFor(() => assert.equal(statusReads, readsBeforeRefresh + 1));
	assertPlain();

	// Strictly read-only viewer: zero forms, text inputs, checkboxes, or seal/test buttons inside the pane.
	assert.equal(paneRoot.querySelectorAll("form").length, 0);
	assert.equal(paneRoot.querySelectorAll("input").length, 0);
	assert.equal(paneRoot.querySelectorAll('[role="checkbox"]').length, 0);
	assert.ok(paneRoot.querySelector("[data-notify-test]") === null);
	assert.ok(paneRoot.querySelector("[data-notify-open-settings] button") !== null);
	assert.ok(paneRoot.querySelector("[data-notify-refresh] button") !== null);

	renderViewer("remounted");
	await waitFor(() => {
		const remounted = document.querySelector<HTMLElement>('[data-notify-pane="ready"]');
		assert.ok(remounted);
		assert.ok(remounted !== paneRoot);
		const selectors = within(within(remounted).getByRole("group", { name: "Notification text format" }));
		selectors.getByRole("button", { name: "Plaintext", pressed: true });
	});

	const current = within(document.querySelector('[data-notify-pane="ready"]')!);
	const gear = current.getByRole("button", { name: "Open notify settings…" });
	await checkPaneChrome(page, gear.closest("header")!, [
		current.getByRole("button", { name: "Refresh notifications" }),
		gear,
	]);
	assert.deepEqual(page.errors, []);
});

it("shows the empty log and setup hint only after loading a status, including after a refusal and retry", async (test) => {
	const response = Promise.withResolvers<void>();
	let statusReads = 0;
	let refuse = true;
	const page = await openViewer(async (status) => {
		statusReads++;
		if (refuse) {
			await response.promise;
			throw invalid("args", "Delivery log temporarily unavailable");
		}
		return { ...status, pushoverConfigured: false, pushoverHint: null, recentDeliveries: [] };
	});
	test.after(() => page.close(context));
	page.render(<StandaloneNotifyPane />);
	const root = await page.screen.findByRole("region", { name: "Notify" });
	const viewer = within(root);
	const refresh = viewer.getByRole<HTMLButtonElement>("button", { name: "Refresh notifications" });
	const loading = "Loading notifications…";
	const emptyLog = "No notifications dispatched yet.";
	try {
		await viewer.findByText(loading);
		assert.equal(refresh.getAttribute("aria-disabled"), "true");
		assert.ok(viewer.queryByText(emptyLog) === null);
		assert.ok(root.querySelector("[data-selectable]") === null);
	} finally {
		response.resolve();
	}
	assert.match((await viewer.findByRole("alert")).textContent ?? "", /Delivery log temporarily unavailable/);
	assert.ok(viewer.queryByText(loading) === null);
	assert.ok(viewer.queryByText(emptyLog) === null);
	assert.notEqual(refresh.getAttribute("aria-disabled"), "true");
	const readsBeforeRetry = statusReads;
	refuse = false;
	await page.user.click(refresh);
	await viewer.findByText(emptyLog);
	viewer.getByText("Configure Pushover or an HTTPS webhook in Your preferences → Notify.");
	assert.ok(viewer.queryByRole("alert") === null);
	assert.ok(root.querySelector("[data-selectable]") === null);
	assert.equal(statusReads, readsBeforeRetry + 1);
	assert.deepEqual(page.errors, []);
});

it("keeps a refused format choice local to the Notify viewer", async (test) => {
	const page = await openViewer();
	test.after(() => page.close(context));
	page.calls.refuseHolds(MyPreferences, "Preferences unavailable");
	page.render(<StandaloneNotifyPane />);

	const group = await page.screen.findByRole("group", { name: "Notification text format" });
	const plain = within(group).getByRole("button", { name: "Plaintext", pressed: false });
	await page.user.click(plain);
	assert.equal(plain.getAttribute("aria-pressed"), "true");
	assert.ok(document.activeElement === plain, "Expected focus on the active control");
	assert.deepEqual(
		page.log.calls.filter((call) => call.contract === MyPreferences.name),
		[],
	);

	// A refused preference write did not persist; only the mounted viewer kept the user's choice.
	page.calls.refuseHolds(MyPreferences, null);
	page.render(
		<>
			<StandaloneNotifyPane key="remounted" />
			<SavedFormatProbe />
		</>,
	);
	await page.screen.findByRole("button", { name: "Markdown", pressed: true });
	await waitFor(() =>
		assert.equal(document.querySelector("[data-saved-format]")?.getAttribute("data-saved-format"), "markdown"),
	);
	assert.equal(group.isConnected, false);
	assert.deepEqual(page.errors, []);
});

async function openSettings({
	address = "/?modal=pi.chrome.me/notify",
	viewport = DESKTOP,
	beforeClear,
	beforeConfigure,
}: {
	address?: string;
	viewport?: typeof DESKTOP;
	beforeClear?: () => Promise<void>;
	beforeConfigure?: (input: ConfigureNotifyInput) => void | Promise<void>;
} = {}) {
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

	const page = await fixturePage(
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
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
						host.serve(
							SessionModels,
							() => ({
								complete: constant(true),
								providers: constant([]),
								listed: constant({ rows: [], moreAfter: false }),
								definition: async () => {
									throw new Error("No fixture models are offered");
								},
								list: async () => [],
								typed: async () => [],
							}),
							{ admit: () => constant(allow({})) },
						);
						host.serve(
							NotifyAdmin,
							(_params, _principal, _admitted, self) => {
								const rev = self.writable(1);
								return {
									revision: self.derive([rev], ([r]) => r),
									status: async () => currentStatus,
									configure: async (input) => {
										await beforeConfigure?.(input);
										if (input.pushover) {
											currentStatus = {
												...currentStatus,
												pushoverConfigured: true,
												pushoverHint: `user ••••${input.pushover.userKey.slice(-4)}`,
											};
										}
										if (input.webhook) {
											try {
												const url = validateHttpsDestinationUrl(input.webhook.url);
												currentStatus = {
													...currentStatus,
													webhookConfigured: true,
													webhookHostHint: url.origin,
												};
											} catch {
												throw invalid("args", "Enter a valid HTTPS destination URL.");
											}
										}
										if (input.stripMarkdown !== undefined) {
											currentStatus = { ...currentStatus, stripMarkdown: input.stripMarkdown };
										}
										if (input.triggers) {
											currentStatus = { ...currentStatus, triggers: input.triggers };
										}
										if (input.quietHours) {
											try {
												parseNotifyClockMinutes(input.quietHours.start);
												parseNotifyClockMinutes(input.quietHours.end);
												new Intl.DateTimeFormat("en-US", { timeZone: input.quietHours.timezone });
											} catch {
												throw invalid("args", "Enter valid quiet hours and timezone.");
											}
											currentStatus = { ...currentStatus, quietHours: input.quietHours };
										}
										if (input.summarizer) {
											currentStatus = { ...currentStatus, summarizer: input.summarizer };
										}
										return currentStatus;
									},
									clearDeliveries: async () => {
										await beforeClear?.();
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
			address,
			viewport,
		},
		context,
	);
	return { page, status: () => currentStatus };
}

const dialogName = "Clear the local notification log?";
const countText = () => document.querySelector("[data-notify-log-count]")?.textContent;
const notice = () => document.querySelector("[data-notify-test-result]")?.textContent;

it("configures summarization, Markdown stripping and overnight quiet hours in Preferences", async (test) => {
	const { page, status } = await openSettings();
	test.after(() => page.close(context));
	page.render(<PreferencesProbe />);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-notify-summary]")?.textContent, "0 channels sealed");
		assert.equal(document.querySelector("[data-notify-summarizer-usage]")?.textContent, "0 tokens");
	});

	const clear = page.screen.getByRole<HTMLButtonElement>("button", { name: "Clear local log" });
	assert.equal(clear.disabled, true, "there is nothing to delete yet");

	// Verify summarizer defaults to OFF and exposes the editable default prompt + ModelPicker row.
	const sumCheckbox = document.querySelector<HTMLElement>(
		'[data-notify-summarizer-enabled][role="checkbox"], [data-notify-summarizer-enabled] [role="checkbox"]',
	)!;
	assert.equal(sumCheckbox.getAttribute("aria-checked"), "false");
	const promptInput = page.screen.getByLabelText<HTMLTextAreaElement>("Summarizer prompt");
	assert.equal(promptInput.value, DEFAULT_NOTIFY_SUMMARIZER_PROMPT);
	assert.equal(promptInput.maxLength, 4000);
	await waitFor(() => {
		const modelTrigger = document.querySelector("[data-notify-summarizer-rows] [data-providers-model-trigger]");
		assert.ok(modelTrigger !== null && modelTrigger.closest("label") === null);
	});

	// Enable summarizer, customize prompt, save, and reset to default prompt.
	await page.user.click(sumCheckbox);
	await waitFor(() => {
		assert.equal(status().summarizer.enabled, true);
	});

	fireEvent.change(promptInput, { target: { value: "   " } });
	const savePrompt = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save prompt" });
	await waitFor(() => assert.equal(promptInput.disabled, false));
	assert.equal(savePrompt.disabled, true);
	fireEvent.change(promptInput, { target: { value: "Summarize in under 100 characters." } });
	await page.user.click(savePrompt);
	await waitFor(() => {
		assert.equal(status().summarizer.prompt, "Summarize in under 100 characters.");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-notify-reset-prompt] button")!);
	await waitFor(() => {
		assert.equal(status().summarizer.prompt, DEFAULT_NOTIFY_SUMMARIZER_PROMPT);
	});

	// Save an overnight period in the chosen zone; test delivery stays inside the page fixture.
	const stripCheckbox = page.screen.getByRole("checkbox", { name: "Strip Markdown from notifications" });
	await page.user.click(stripCheckbox);
	await waitFor(() => assert.equal(status().stripMarkdown, true));

	const quietStart = page.screen.getByLabelText<HTMLInputElement>("Start (HH:MM)");
	const quietEnd = page.screen.getByLabelText<HTMLInputElement>("End (HH:MM)");
	const quietTimezone = page.screen.getByLabelText<HTMLInputElement>("Timezone");
	const enter = (input: HTMLInputElement, value: string) => fireEvent.change(input, { target: { value } });
	enter(quietStart, "22:30");
	enter(quietEnd, "26:45");
	enter(quietTimezone, "America/New_York");
	const quietToggle = page.screen.getByRole("checkbox", { name: "Suppress low and normal alerts during quiet hours" });
	assert.equal(quietToggle.getAttribute("aria-checked"), "false");
	assert.equal(status().quietHours.start, "23:00", "editing alone does not save");
	const saveQuiet = page.screen.getByRole("button", { name: "Save quiet hours" });
	await page.user.click(saveQuiet);
	assert.match((await page.screen.findByRole("alert")).textContent ?? "", /Enter valid quiet hours and timezone/);
	assert.equal(quietEnd.value, "26:45", "input stays editable after a refusal");
	assert.equal(status().quietHours.end, "07:00");
	enter(quietEnd, "06:45");
	await page.user.click(saveQuiet);
	await waitFor(() =>
		assert.deepEqual(status().quietHours, {
			enabled: false,
			start: "22:30",
			end: "06:45",
			timezone: "America/New_York",
		}),
	);
	await page.user.click(quietToggle);
	await waitFor(() => assert.equal(quietToggle.getAttribute("aria-checked"), "true"));
	page.screen.getByText("22:30–06:45 (America/New_York) — high-priority alerts still deliver.");
	for (const hour of ["03:30", "09:30"]) {
		const time = Date.parse(`2026-12-24T${hour}:00Z`);
		assert.equal(shouldSuppressAlert(time, status().quietHours, "normal"), true);
		assert.equal(shouldSuppressAlert(time, status().quietHours, "low"), true);
		assert.equal(shouldSuppressAlert(time, status().quietHours, "high"), false);
	}
	assert.equal(shouldSuppressAlert(Date.parse("2026-12-24T11:45:00Z"), status().quietHours, "normal"), false);

	await page.user.click(page.screen.getByRole("button", { name: "Send test notification" }));
	await waitFor(() => {
		assert.match(notice() ?? "", /Test notification sent/);
		assert.equal(countText(), "1 stored");
	});

	assert.deepEqual(page.errors, []);
});

it("labels and masks channel fields, locks pending writes and retains drafts on refusal", async (test) => {
	const failFirstWrite = Promise.withResolvers<void>();
	let attempts = 0;
	const { page } = await openSettings({
		beforeConfigure: async (input) => {
			attempts++;
			assert.ok(input.pushover?.device === "fixture-phone", "optional device was trimmed and sent");
			if (attempts === 1) {
				await failFirstWrite.promise;
				throw invalid("args", "Could not seal the fixture credentials.");
			}
		},
	});
	test.after(() => page.close(context));
	page.render(<PreferencesProbe />);
	const label = (name: string) => page.screen.getByLabelText<HTMLInputElement>(name);
	const token = await page.screen.findByLabelText<HTMLInputElement>("App token");
	const user = label("User key");
	const device = label("Device (optional)");
	const url = label("HTTPS endpoint URL");
	const secret = label("HMAC signing secret (optional)");
	const seal = page.screen.getByRole<HTMLButtonElement>("button", { name: "Seal Pushover" });
	const sealEndpoint = page.screen.getByRole<HTMLButtonElement>("button", { name: "Seal endpoint" });
	assert.equal(seal.disabled, true);
	assert.equal(sealEndpoint.disabled, true);
	assert.equal(url.getAttribute("autocomplete"), null);
	for (const field of [token, user, secret]) assert.equal(field.type, "password");
	for (const field of [token, user, device, secret]) assert.equal(field.autocomplete, "off");

	await waitFor(() => assert.equal(token.disabled, false));
	await page.user.click(page.screen.getByText("App token", { selector: "label" }));
	assert.ok(document.activeElement === token);
	await page.user.keyboard("fixture-app-token");
	await page.user.tab();
	assert.ok(document.activeElement === user);
	assert.equal(seal.disabled, true, "both Pushover credentials are required");
	await page.user.keyboard("fixture-user-4321");
	await page.user.tab();
	assert.ok(document.activeElement === device);
	await page.user.keyboard(" fixture-phone ");
	const prompt = page.screen.getByLabelText<HTMLTextAreaElement>("Summarizer prompt");
	const quietStart = label("Start (HH:MM)");
	const quietEnd = label("End (HH:MM)");
	const quietTimezone = label("Timezone");
	const testButton = page.screen.getByRole<HTMLButtonElement>("button", { name: "Send test notification" });
	try {
		await page.user.click(seal);
		await waitFor(() => assert.equal(attempts, 1));
		for (const field of [token, user, device, url, secret, prompt, quietStart, quietEnd, quietTimezone]) {
			assert.equal(field.disabled, true);
		}
		for (const button of [seal, sealEndpoint, testButton]) assert.equal(button.disabled, true);
		// Try the same position again while the native button is disabled.
		await page.user.mouse.down();
		await page.user.mouse.up();
		assert.equal(attempts, 1);
	} finally {
		failFirstWrite.resolve();
	}

	assert.match((await page.screen.findByRole("alert")).textContent ?? "", /Could not seal the fixture credentials/);
	assert.ok(token.value === "fixture-app-token" && user.value === "fixture-user-4321", "refused drafts survive");
	assert.equal(seal.disabled, false);
	seal.focus();
	await page.user.keyboard("{Enter}");
	await page.screen.findByText("1 channel sealed");
	assert.equal(attempts, 2);
	assert.ok(
		[token, user, device].every((field) => field.value === ""),
		"successful seal clears live drafts",
	);
	assert.equal(seal.disabled, true);
	assert.deepEqual(page.errors, []);
});

it("discards cancelled edits and only replaces a webhook secret when sealing the endpoint", async (test) => {
	const secretDrafts: boolean[] = [];
	let writes = 0;
	const { page, status } = await openSettings({
		address: "/",
		viewport: PHONE,
		beforeConfigure: (input) => {
			writes++;
			if (input.webhook) secretDrafts.push(Object.hasOwn(input.webhook, "signingSecret"));
		},
	});
	test.after(() => page.close(context));
	page.render(
		<>
			<PreferencesProbe />
			<StandaloneNotifyPane />
		</>,
	);
	const showSettings = async () => {
		const trigger = await page.screen.findByRole("button", { name: "Open notify settings…" });
		// Use keyboard activation in this phone draft case. The clear-log drawer case exercises pointer input.
		trigger.focus();
		assert.ok(document.activeElement === trigger);
		await page.user.keyboard("{Enter}");
	};
	const urlField = () => page.screen.getByLabelText<HTMLInputElement>("HTTPS endpoint URL");
	const secretField = () => page.screen.getByLabelText<HTMLInputElement>("HMAC signing secret (optional)");
	const change = (field: HTMLInputElement | HTMLTextAreaElement, value: string) =>
		fireEvent.change(field, { target: { value } });
	const seal = () => page.screen.getByRole<HTMLButtonElement>("button", { name: "Seal endpoint" });
	await showSettings();
	await page.screen.findByText("0 channels sealed");
	change(urlField(), "http://notify.example.invalid/hook");
	change(secretField(), "fixture-signing-secret");
	await page.user.click(seal());
	assert.match((await page.screen.findByRole("alert")).textContent ?? "", /valid HTTPS destination/);
	assert.ok(urlField().value !== "" && secretField().value !== "");
	assert.equal(status().webhookConfigured, false);

	change(urlField(), "https://notify.example.invalid/hook");
	await page.user.click(seal());
	await page.screen.findByText("1 channel sealed");
	assert.ok(urlField().value === "" && secretField().value === "");
	assert.equal(seal().disabled, true, "an untouched endpoint cannot be resealed");
	assert.deepEqual(secretDrafts, [true, true]);

	const prompt = page.screen.getByLabelText<HTMLTextAreaElement>("Summarizer prompt");
	change(prompt, "A prompt to discard.");
	await waitFor(() => assert.equal(prompt.disabled, false));
	change(page.screen.getByLabelText<HTMLInputElement>("End (HH:MM)"), "06:00");
	change(secretField(), "fixture-discarded-secret");
	assert.equal(seal().disabled, true, "a new secret alone cannot replace the endpoint");
	history.back();
	await waitFor(() => assert.ok(page.screen.queryByLabelText("HTTPS endpoint URL") === null));
	assert.equal(writes, 2, "closing preferences must not submit any draft");
	await showSettings();
	await page.screen.findByText("1 channel sealed");
	assert.ok(urlField().value === "" && secretField().value === "");
	assert.equal(
		page.screen.getByLabelText<HTMLTextAreaElement>("Summarizer prompt").value,
		DEFAULT_NOTIFY_SUMMARIZER_PROMPT,
	);
	assert.equal(page.screen.getByLabelText<HTMLInputElement>("End (HH:MM)").value, "07:00");

	change(urlField(), "https://another.example.invalid/hook");
	change(secretField(), "   ");
	await page.user.click(seal());
	await page.screen.findByText("https://another.example.invalid");
	assert.deepEqual(secretDrafts, [true, true, false], "a blank signing secret is omitted when explicitly resealing");
	assert.equal(writes, 3);
	assert.ok(secretField().value === "");
	assert.deepEqual(page.errors, []);
});

it("asks before clearing the log, honours Back and retries a refusal without a double write", async (test) => {
	let clearCalls = 0;
	const finishClear = Promise.withResolvers<void>();
	const { page } = await openSettings({
		beforeClear: async () => {
			clearCalls++;
			if (clearCalls === 1) throw invalid("args", "The local log could not be cleared.");
			await finishClear.promise;
		},
	});
	test.after(() => page.close(context));
	page.render(<PreferencesProbe />);

	const clear = await page.screen.findByRole<HTMLButtonElement>("button", { name: "Clear local log" });
	fireEvent.change(document.querySelector<HTMLInputElement>('[data-notify-input="pushover-token"]')!, {
		target: { value: "fixture-app-token" },
	});
	fireEvent.change(document.querySelector<HTMLInputElement>('[data-notify-input="pushover-user"]')!, {
		target: { value: "fixture-user-4321" },
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-notify-save-pushover] button")!);
	await waitFor(() => assert.equal(document.querySelector("[data-notify-summary]")?.textContent, "1 channel sealed"));
	await page.user.click(page.screen.getByRole("button", { name: "Send test notification" }));
	await waitFor(() => assert.equal(countText(), "1 stored"));

	const getConfirmation = () => page.screen.queryByRole("dialog", { name: dialogName });
	const openConfirmation = () => page.screen.findByRole("dialog", { name: dialogName });
	const previousNotice = notice();
	const sinceBeforeConfirmation = navigation.currentEntry?.index;
	assert.ok(sinceBeforeConfirmation !== undefined);
	const assertUnchanged = () => {
		assert.equal(countText(), "1 stored");
		assert.equal(notice(), previousNotice);
	};

	assert.ok(getConfirmation() === null);
	assert.equal(clear.disabled, false);
	clear.focus();
	await page.user.keyboard("{Enter}");
	const modal = await openConfirmation();
	assert.ok(modal.querySelector("[data-things-drawer-handle]") === null, "wide viewport uses a modal");
	assert.match(modal.textContent ?? "", /permanently deletes all delivery records/);
	assert.match(modal.textContent ?? "", /channels and settings will not change/);
	assert.equal(clearCalls, 0);
	assert.equal(navigation.currentEntry?.index, sinceBeforeConfirmation + 1);
	assertUnchanged();
	history.back();
	await waitFor(() => {
		assert.ok(getConfirmation() === null);
		assert.ok(document.activeElement === clear);
	});
	assert.equal(clearCalls, 0);
	assertUnchanged();

	await page.user.click(clear);
	const confirmation = within(await openConfirmation());
	const confirm = confirmation.getByRole<HTMLButtonElement>("button", { name: "Clear log" });
	await page.user.click(confirm);
	const refusal = await confirmation.findByRole("alert");
	assert.match(refusal.textContent ?? "", /The local log could not be cleared/);
	assert.equal(clearCalls, 1);
	assert.equal(confirm.disabled, false);
	assertUnchanged();

	try {
		await page.user.click(confirm);
		await waitFor(() => {
			assert.equal(clearCalls, 2);
			assert.equal(confirm.disabled, true);
			assert.equal(clear.disabled, true);
			assert.ok(confirmation.queryByRole("alert") === null);
		});
		await page.user.mouse.down();
		await page.user.mouse.up();
		assert.equal(clearCalls, 2, "a repeated press while pending does not retry again");
		assertUnchanged();
	} finally {
		finishClear.resolve();
	}

	await waitFor(() => {
		assert.ok(getConfirmation() === null);
		assert.equal(countText(), "0 stored");
		assert.equal(notice(), "Cleared local notification log.");
		assert.equal(clear.disabled, true);
		assert.ok(document.activeElement?.matches("h3"));
		assert.match(document.activeElement?.textContent ?? "", /Local notification log.*0 stored/);
	});
	assert.equal(clearCalls, 2);
	assert.equal(document.querySelector("[data-notify-summary]")?.textContent, "1 channel sealed");
	assert.equal(document.querySelector("[data-notify-pushover-hint]")?.textContent, "user ••••4321");
	assert.deepEqual(page.errors, []);
});

it("cancels the clear-log drawer on a phone without changing the log or its notice", async (test) => {
	let clearCalls = 0;
	const { page } = await openSettings({
		viewport: PHONE,
		beforeClear: async () => {
			clearCalls++;
		},
	});
	test.after(() => page.close(context));
	page.render(<PreferencesProbe />);

	const clear = await page.screen.findByRole<HTMLButtonElement>("button", { name: "Clear local log" });
	await page.user.click(page.screen.getByRole("button", { name: "Send test notification" }));
	await waitFor(() => assert.equal(countText(), "1 stored"));
	const previousNotice = notice();

	await page.user.click(clear);
	const sheet = await page.screen.findByRole("dialog", { name: dialogName });
	assert.ok(sheet.querySelector("[data-things-drawer-handle]") !== null, "narrow viewport uses a drawer");
	assert.equal(clearCalls, 0);
	await page.user.click(within(sheet).getByRole("button", { name: "Cancel" }));
	await waitFor(() => {
		assert.ok(page.screen.queryByRole("dialog", { name: dialogName }) === null);
		assert.ok(document.activeElement === clear);
	});
	assert.equal(clearCalls, 0);
	assert.equal(countText(), "1 stored");
	assert.equal(notice(), previousNotice);
	assert.deepEqual(page.errors, []);
});

it("displays owner-only refusal in the pane and Preferences and toggles NotifyPanePreference", async (test) => {
	const page = await fixturePage(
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
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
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
	test.after(() => page.close(context));
	page.render(
		<>
			<StandaloneNotifyPane />
			<PreferencesProbe />
		</>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-notify-pane="unavailable"] [data-things-not-available]'));
		assert.ok(document.querySelector("[data-notify-pane] [data-selectable]") === null);
		assert.ok(document.querySelector('[data-notify-settings-panel="unavailable"]') !== null);
		assert.ok(page.screen.queryByRole("button", { name: "Clear local log" }) === null);
		assert.equal(document.querySelectorAll("[data-notify-input]").length, 0);
		assert.ok(page.screen.queryByRole("button", { name: "Send test notification" }) === null);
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
