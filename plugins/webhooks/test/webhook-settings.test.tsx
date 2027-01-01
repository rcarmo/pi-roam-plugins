import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { ThingPart } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { fixturePage, standIn, standInValue } from "../../../shared/test/component.ts";
import {
	DEFAULT_WEBHOOK_SETTINGS,
	type ScriptOutcome,
	type WebhookAddress,
	type WebhookHistory,
	WebhookKind,
} from "../contract.ts";
import web from "../web.tsx";

it("honours read-only Settings, reports clipboard refusal and keeps an older test pending through sample replacement", async (test) => {
	const pi = ids.workspace("pi");
	const session = ids.session("session");
	const webhook = ids.thing("webhook", WebhookKind);
	const settings = standInValue(DEFAULT_WEBHOOK_SETTINGS);
	const address = standInValue<WebhookAddress>({ path: `/x/rcarmo.webhooks/${webhook}`, origins: [] });
	const rateLimit = standInValue({ perMinute: 4 });
	const history = standInValue<WebhookHistory>({ rows: [], total: 0 });
	const unexpected = async () => assert.fail("Settings issued an unexpected write or token request");
	const pendingResult = Promise.withResolvers<ScriptOutcome>();
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				children: [
					{
						workspace: session,
						kind: SessionWorkspace.name,
						name: "Session",
						things: [
							{ thing: webhook, kind: WebhookKind.name, name: "Webhook", ticks: ["read", "edit", "limit"] },
						],
					},
				],
			},
			builtIns: ["things", "preferences", "sessions", "transcript", "mentions", "providers"],
			facets: [{ name: "rcarmo.webhooks", facet: web }],
			serve: [
				standIn(WebhookKind, ({ self }) => ({
					settings: () => settings.watch(self),
					address: () => address.watch(self),
					rateLimit: () => rateLimit.watch(self),
					history: () => history.watch(self),
					configure: unexpected,
					token: unexpected,
					rotateToken: unexpected,
					test: () => pendingResult.promise,
					setRateLimit: unexpected,
				})),
			],
		},
		context,
	);
	const part = (readOnly: boolean) => (
		<ThingPart part="Settings" readOnly={readOnly} thing={webhook} workspace={session} />
	);
	page.render(part(false));
	const { screen } = page;
	await screen.findByRole("button", { name: "Copy token" });
	await screen.findByRole("button", { name: "Copy redirecting bookmarklet" });
	const editor = () =>
		document.querySelector("[data-webhook-script-editor]")?.shadowRoot?.querySelector(".cm-content");
	await waitFor(() => assert.equal(editor()?.getAttribute("contenteditable"), "true"));
	assert.ok(screen.getByRole("textbox", { name: "Requests per minute, this webhook" }));

	page.render(part(true));
	await screen.findByText("You can read this webhook but not change it.");
	for (const name of [
		"Copy token",
		"Copy URL with token",
		"Copy bookmarklet",
		"Copy redirecting bookmarklet",
		"Rotate token",
		"Run test",
		"Save script",
	]) {
		assert.ok(!screen.queryByRole("button", { name }), `read-only Settings hid ${name}`);
	}
	await waitFor(() => assert.equal(editor()?.getAttribute("contenteditable"), "false"));
	assert.ok(!screen.queryByRole("textbox", { name: "Requests per minute, this webhook" }));
	assert.ok(screen.getByText("4 per minute"));

	const clipboard = test.mock.method(navigator.clipboard, "writeText", async () => {
		throw new DOMException("Clipboard denied", "NotAllowedError");
	});
	await page.user.click(screen.getByRole("button", { name: "Copy URL" }));
	await screen.findByText(/Couldn't copy\./);
	assert.equal(clipboard.mock.callCount(), 1);
	assert.ok(!screen.queryByText("Copied"));

	page.render(part(false));
	const load = await screen.findByRole("button", { name: "Load starter" });
	await page.user.click(load);
	const sample = screen.getByRole("textbox", { name: "Query string" }) as HTMLInputElement;
	try {
		await page.user.type(sample, "old=1");
		const run = screen.getByRole("button", { name: "Run test" });
		await page.user.click(run);
		await waitFor(() => assert.equal(run.getAttribute("aria-busy"), "true"));
		await page.user.click(load);
		await page.user.click(await screen.findByRole("button", { name: "Replace draft" }));
		await waitFor(() =>
			assert.equal((screen.getByRole("textbox", { name: "Query string" }) as HTMLInputElement).value, ""),
		);
		assert.equal(run.isConnected, true);
		assert.equal(run.getAttribute("aria-busy"), "true");
		pendingResult.resolve({ ok: true, prompt: "stale preview", value: null, output: [], error: null });
		await waitFor(() => assert.notEqual(run.getAttribute("aria-busy"), "true"));
		assert.ok(!screen.queryByText("stale preview"));
	} finally {
		pendingResult.resolve({ ok: true, prompt: null, value: null, output: [], error: null });
	}
});
