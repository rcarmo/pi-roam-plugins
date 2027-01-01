import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	until,
	type ViewId,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	type Browser,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	type TestHarness,
	targetPath,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { type WebhookId, WebhookKind } from "../contract.ts";
import { stageWebhooks } from "./source.ts";

const narrow = { width: 320, height: PHONE.height, phone: true };
const VIEWPORTS = [
	["desktop", DESKTOP],
	["phone", PHONE],
	["narrow", narrow],
] as const;

async function shot(browser: Browser, name: string) {
	if (process.env.PI_ROAM_SHOTS) await browser.screenshot(join(process.env.PI_ROAM_SHOTS, `${name}.png`));
}

/** In the page: the elements of `scope` past the viewport's right edge, and the worst text contrast in it. */
const LAYOUT_PROBE = (scope: string) => `(() => {
	const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
	const rgb = (value) => {
		paint.clearRect(0, 0, 1, 1);
		paint.fillStyle = "rgba(0, 0, 0, 0)";
		paint.fillStyle = value;
		paint.fillRect(0, 0, 1, 1);
		const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
		return [r, g, b, a / 255];
	};
	const lum = ([r, g, b]) => {
		const c = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
		return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
	};
	const background = (el) => {
		for (let at = el; at; at = at.parentElement || (at.getRootNode && at.getRootNode().host)) {
			const parts = rgb(getComputedStyle(at).backgroundColor);
			if (parts[3] > 0.5) return parts;
		}
		return rgb(getComputedStyle(document.body).backgroundColor);
	};
	const roots = Array.from(document.querySelectorAll(${JSON.stringify(scope)}));
	const all = roots.flatMap((root) => [root, ...root.querySelectorAll("*")]);
	for (const host of all.filter((el) => el.shadowRoot)) all.push(...host.shadowRoot.querySelectorAll(".cm-line span, .cm-line"));
	const past = all.filter((el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.right > innerWidth + 1; });
	const over = past.length;
	const overflow = past.slice(-3).map((el) => el.tagName + "." + String(el.className).slice(0, 50) + " right " + Math.round(el.getBoundingClientRect().right) + " " + el.textContent.trim().slice(0, 30)).join(" | ");
	let worst = 21;
	let culprit = "";
	for (const el of all) {
		if (!Array.from(el.childNodes).some((node) => node.nodeType === 3 && node.textContent.trim())) continue;
		const box = el.getBoundingClientRect();
		if (box.width === 0 || box.height === 0) continue;
		const a = lum(rgb(getComputedStyle(el).color));
		const b = lum(background(el));
		const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
		if (ratio < worst) {
			worst = ratio;
			culprit = el.tagName + "." + String(el.className).slice(0, 60) + " " + el.textContent.trim().slice(0, 40) + " " + getComputedStyle(el).color + " on " + background(el).join(",") + " opacity " + getComputedStyle(el).opacity;
		}
	}
	return { roots: roots.length, over, overflow, worst: Math.round(worst * 100) / 100, culprit };
})()`;

async function everyLayout(browser: Browser, name: string, ready: string, scope?: string) {
	for (const [label, viewport] of VIEWPORTS) {
		await browser.size(viewport);
		for (const scheme of ["light", "dark"] as const) {
			await browser.colorScheme(scheme);
			await browser.wait(`matchMedia('(prefers-color-scheme: ${scheme})').matches`);
			await browser.wait(ready);
			assert.equal(await browser.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), true);
			if (scope !== undefined) {
				const probe = (await browser.evaluate(LAYOUT_PROBE(scope))) as {
					roots: number;
					over: number;
					overflow: string;
					worst: number;
					culprit: string;
				};
				assert.ok(probe.roots > 0, `${name}: ${scope} is shown`);
				assert.equal(probe.over, 0, `${name}-${label}-${scheme}: elements past the right edge: ${probe.overflow}`);
				assert.ok(
					probe.worst >= 4.5,
					`${name}-${label}-${scheme}: text contrast ${probe.worst} (${probe.culprit})`,
				);
			}
			await shot(browser, `${name}-${label}-${scheme}`);
		}
	}
}

/** Waits for `expression`, failing with what the page shows after `ms`. */
async function waitFor(browser: Browser, expression: string, ms = 30_000) {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (await browser.evaluate(`!!(${expression})`)) return;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	if (await browser.evaluate("document.body.innerText.includes('plugin failed')")) {
		// Show why a plugin failed: its row on the Plugins screen.
		await browser.evaluate(
			"Array.from(document.querySelectorAll('button, a, [role=button]')).find((b) => b.textContent.includes('plugin failed'))?.click()",
		);
		await new Promise((resolve) => setTimeout(resolve, 1_500));
		await browser.evaluate(
			"Array.from(document.querySelectorAll('button, a, [role=button], li, div')).filter((b) => b.textContent.trim().startsWith('Webhooks') && b.textContent.includes('Failed')).at(-1)?.click()",
		);
		await new Promise((resolve) => setTimeout(resolve, 1_500));
	}
	const shown = await browser.evaluate("location.pathname + '\\n' + document.body.innerText.slice(0, 3000)");
	throw new Error(`Timed out waiting for ${expression}; the page shows:\n${String(shown)}`);
}

const starterPicker = '[aria-label="Script starter"]';
const starterLoad = "[data-webhook-load-starter]";
const confirmStarter = "[data-webhook-replace-starter]";

async function clickText(browser: Browser, selector: string, label: string) {
	await waitFor(
		browser,
		`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).some((el) => el.textContent.trim() === ${JSON.stringify(label)})`,
	);
	await browser.evaluate(
		`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find((el) => el.textContent.trim() === ${JSON.stringify(label)}).click()`,
	);
}

async function key(browser: Browser, key: string, windowsVirtualKeyCode: number) {
	const args = { key, code: key, windowsVirtualKeyCode };
	await browser.call("Input.dispatchKeyEvent", { ...args, type: "keyDown" });
	await browser.call("Input.dispatchKeyEvent", { ...args, type: "keyUp" });
}

async function focusText(browser: Browser, selector: string, label: string) {
	await waitFor(
		browser,
		`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).some((el) => el.textContent.trim() === ${JSON.stringify(label)})`,
	);
	await browser.evaluate(
		`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find((el) => el.textContent.trim() === ${JSON.stringify(label)}).focus()`,
	);
}

async function targetModel(harness: TestHarness): Promise<ModelChoice> {
	const open = await harness.harness(context);
	const model = await until(open.objects!.agent!.model, (value) => value !== null, context);
	assert.ok(model, "target session has a model");
	return model;
}

test(
	"the webhook thing, the session pane and the Pi-wide limits render in light and dark layouts",
	{ skip: BROWSER_SKIP, timeout: 240_000 },
	async () => {
		const source = await stageWebhooks();
		if (process.env.PI_ROAM_SHOTS) await mkdir(process.env.PI_ROAM_SHOTS, { recursive: true });
		const page = await openPage(
			{ plugins: [source, TEST_MODEL_PROVIDER, TEST_PLACES], as: owner, viewport: DESKTOP, colorScheme: "light" },
			context,
		);
		let harness: TestHarness | undefined;
		try {
			harness = await testHarness(page.server, { plugins: [source, TEST_PLACES], settings: "agent thing" }, context);
			const session = harness.session as unknown as WorkspaceId;
			const pi = await page.server.host.root(async (call) => {
				const things = await call.get(Things, {});
				try {
					return await things.pi({}, call);
				} finally {
					things.release();
				}
			}, context);
			const model = await targetModel(harness);
			const admin = await page.server.client(page.as, context);
			const webhook = await admin.root(async (call) => {
				const place = await call.get(Workspace, { workspace: session });
				await until(place.state, () => place.makeThing !== undefined, call);
				const made = await place.makeThing!(
					{
						kind: WebhookKind.name,
						name: "Deploy notices",
						input: {
							model,
							methods: ["POST"],
							script:
								'const sig = await crypto.hmac({ key: "shared", data: request.body });\nif (request.headers["x-signature"] !== sig) return null;\nreturn { prompt: "Deploy " + (request.json?.ref ?? "main"), sha: request.json?.sha };',
						},
					},
					call,
				);
				return made.thing as WebhookId;
			}, context);
			const token = await admin.root(async (call) => {
				const ref = await call.get(WebhookKind.contract, { workspace: session, thing: webhook });
				try {
					return (await ref.token!(call)).token;
				} finally {
					ref.release();
				}
			}, context);
			for (const [headers, body] of [
				[
					{ "x-signature": createHmac("sha256", "shared").update('{"ref":"main"}').digest("hex") },
					'{"ref":"main"}',
				],
				[{ "x-signature": "nope" }, '{"ref":"dev"}'],
			] as const) {
				await fetch(`${page.origin}/x/rcarmo.webhooks/${webhook}`, {
					method: "POST",
					headers: { authorization: `Bearer ${token}`, ...headers },
					body,
				});
			}

			// The webhook's own view: address, delivery, script editor, test and history.
			await page.open(targetPath([pi, session], { kind: "thing", workspace: session, thing: webhook }));
			await waitFor(page.browser, "document.querySelector('[data-webhook-view] [data-webhook-history]')");
			await page.browser.wait("document.querySelectorAll('[data-invocation-status]').length === 2");
			assert.equal(
				await page.browser.evaluate(
					"document.querySelector('[data-webhook-url]')?.getAttribute('data-webhook-url')?.endsWith('/x/rcarmo.webhooks/" +
						webhook +
						"')",
				),
				true,
			);
			await page.browser.wait(
				"document.querySelector('[data-webhook-script-editor]')?.shadowRoot?.textContent.includes('crypto.hmac')",
			);
			// The script is highlighted: its tokens take several of the code palette's colours.
			const colours = await page.browser.evaluate(
				"new Set(Array.from(document.querySelector('[data-webhook-script-editor]').shadowRoot.querySelectorAll('.cm-line span')).map((span) => getComputedStyle(span).color)).size",
			);
			assert.ok(Number(colours) >= 3, `highlighted in ${colours} colours`);
			assert.deepEqual(
				await page.browser.evaluate(
					"Array.from(document.querySelectorAll('[data-invocation-status]')).map((row) => row.dataset.invocationStatus)",
				),
				["ignored", "delivered"],
			);
			// Type a draft at the top of the script: Test runs the draft, not the saved script.
			await page.browser.evaluate(
				"document.querySelector('[data-webhook-script-editor]').shadowRoot.querySelector('.cm-content').focus()",
			);
			await page.browser.call("Input.insertText", {
				text: 'return { prompt: "Draft " + (request.json?.type ?? "none") };\n',
			});
			await waitFor(page.browser, "document.querySelector('[data-webhook-script-save]')?.disabled === false");
			await page.browser.click("[data-webhook-test-run]");
			await waitFor(page.browser, "document.querySelector('[data-webhook-test-outcome]')");
			assert.equal(
				await page.browser.evaluate(
					"document.querySelector('[data-webhook-test-outcome]').dataset.webhookTestOf + ' ' + document.querySelector('[data-webhook-test-outcome]').textContent.includes('Draft ping')",
				),
				"draft true",
			);
			await page.browser.evaluate(
				"document.querySelector('[data-webhook-script]')?.scrollIntoView({ block: 'start' })",
			);
			await everyLayout(
				page.browser,
				"webhook-thing",
				"!!document.querySelector('[data-webhook-test-outcome]')",
				"[data-webhook-view]",
			);
			// A live scheme change keeps the editor's focus and selection in the same document.
			const editor = `document.querySelector('[data-webhook-script-editor]')?.shadowRoot`;
			await page.browser.evaluate(`(${editor}).querySelector('.cm-content').focus()`);
			await page.browser.call("Input.dispatchKeyEvent", {
				type: "keyDown",
				key: "ArrowLeft",
				code: "ArrowLeft",
				modifiers: 8,
			});
			await page.browser.call("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft" });
			const selected = await page.browser.evaluate(`(${editor}).getSelection().toString()`);
			assert.notEqual(selected, "", "the editor had a selection before changing scheme");
			await page.browser.colorScheme("light");
			await page.browser.wait("matchMedia('(prefers-color-scheme: light)').matches");
			assert.ok(await page.browser.evaluate(`(${editor}).activeElement?.classList.contains('cm-content')`));
			assert.equal(await page.browser.evaluate(`(${editor}).getSelection().toString()`), selected);

			// Theme and size changes keep the draft, the unsaved state and the result.
			assert.equal(
				await page.browser.evaluate(
					"document.querySelector('[data-webhook-script-editor]').shadowRoot.textContent.includes('prompt: \"Draft ') && document.querySelector('[data-webhook-script-save]').disabled === false && !!document.querySelector('[data-webhook-test-outcome]')",
				),
				true,
			);
			await page.browser.evaluate(
				"document.querySelector('[data-webhook-address]')?.scrollIntoView({ block: 'start' })",
			);
			await everyLayout(page.browser, "webhook-address", "!!document.querySelector('[data-webhook-address]')");

			// The six ranked starters appear in order. Select Shortcut with the keyboard.
			await page.browser.size(DESKTOP);
			await page.browser.evaluate(`document.querySelector('${starterPicker}').focus()`);
			await page.browser.enter();
			await waitFor(page.browser, "document.querySelectorAll('[role=option]').length === 6");
			assert.deepEqual(
				await page.browser.evaluate(
					"Array.from(document.querySelectorAll('[role=option]')).map((el) => el.textContent.trim())",
				),
				[
					"Quick test",
					"Shortcut redirect",
					"Bookmark triage",
					"Form intake → thank you",
					"CI failure",
					"Critical service alert",
				],
			);
			await key(page.browser, "ArrowDown", 40);
			await page.browser.enter();
			await waitFor(
				page.browser,
				`document.querySelector('${starterPicker}').textContent.includes('Shortcut redirect')`,
			);
			const testQuery = "[data-webhook-test] input";
			await page.browser.type(testQuery, "keep=sample");
			await page.browser.click(starterLoad);
			await clickText(page.browser, `${confirmStarter} button`, "Cancel");
			await waitFor(page.browser, `!document.querySelector('${confirmStarter}')`);
			assert.equal(await page.browser.evaluate(`document.querySelector('${testQuery}').value`), "keep=sample");
			assert.ok(await page.browser.evaluate(`(${editor}).textContent.includes('prompt: "Draft ')`));
			await waitFor(page.browser, `document.activeElement?.matches('${starterLoad}')`);

			await page.browser.click(starterLoad);
			await clickText(page.browser, `${confirmStarter} button`, "Replace draft");
			await waitFor(page.browser, `(${editor}).textContent.includes('to: "default"')`);
			await waitFor(page.browser, `document.activeElement?.matches('${starterLoad}')`);
			assert.ok(
				await page.browser.evaluate(
					"document.querySelector('[data-webhook-test]').textContent.includes('GET is available in Test')",
				),
			);
			await waitFor(page.browser, "!document.querySelector('[data-webhook-test-body]')");
			const pageUrl = await page.browser.evaluate("location.href");
			await page.browser.click("[data-webhook-test-run]");
			await waitFor(
				page.browser,
				"document.querySelector('[data-webhook-redirect-preview]')?.textContent.includes('not configured')",
			);
			await page.browser.type("[data-webhook-redirects] input", "https://example.org/done");
			await clickText(page.browser, "[data-webhook-redirects] button", "Save destinations");
			await waitFor(
				page.browser,
				"Array.from(document.querySelectorAll('[data-webhook-redirects] button')).find((el) => el.textContent.trim() === 'Save destinations')?.disabled",
			);
			await page.browser.click("[data-webhook-test-run]");
			await waitFor(
				page.browser,
				"document.querySelector('[data-webhook-redirect-preview]')?.textContent.includes('303 → https://example.org/done')",
			);
			assert.equal(await page.browser.evaluate("location.href"), pageUrl);
			assert.equal(await page.browser.evaluate("document.querySelectorAll('[data-invocation-status]').length"), 2);
			for (const viewport of [DESKTOP, narrow]) {
				await page.browser.size(viewport);
				await page.browser.evaluate(`document.querySelector('${testQuery}').focus()`);
				for (const scheme of ["dark", "light"] as const) {
					await page.browser.colorScheme(scheme);
					await page.browser.wait(`matchMedia('(prefers-color-scheme: ${scheme})').matches`);
					await waitFor(page.browser, `document.activeElement?.matches('${testQuery}')`);
					assert.ok(
						await page.browser.evaluate(
							"document.querySelector('[data-webhook-redirect-preview]')?.textContent.includes('303')",
						),
					);
					const probe = (await page.browser.evaluate(
						LAYOUT_PROBE("[data-webhook-starters], [data-webhook-redirects], [data-webhook-test]"),
					)) as { over: number; worst: number; overflow: string; culprit: string };
					assert.equal(probe.over, 0, probe.overflow);
					assert.ok(probe.worst >= 4.5, probe.culprit);
				}
			}

			// Keyboard removal must focus the next row, then the previous row, then Add.
			const destinations = "[data-webhook-redirects]";
			const remove = (number: number) => `${destinations} button[aria-label="Remove destination ${number}"]`;
			for (const [index, name] of ["first", "middle", "last"].entries()) {
				await clickText(page.browser, `${destinations} button`, "Add named destination");
				await page.browser.evaluate(
					`document.querySelectorAll('${destinations} input[placeholder="thanks"]')[${index}].focus()`,
				);
				await page.browser.call("Input.insertText", { text: name });
			}
			await page.browser.evaluate(`document.querySelector(${JSON.stringify(remove(2))}).focus()`);
			await page.browser.enter();
			await waitFor(
				page.browser,
				`document.activeElement?.matches(${JSON.stringify(remove(2))}) && document.querySelectorAll('${destinations} input[placeholder="thanks"]')[1]?.value === 'last'`,
			);
			await page.browser.enter();
			await waitFor(
				page.browser,
				`document.activeElement?.matches(${JSON.stringify(remove(1))}) && document.querySelectorAll('${destinations} input[placeholder="thanks"]')[0]?.value === 'first'`,
			);
			await page.browser.enter();
			await waitFor(
				page.browser,
				`document.activeElement?.textContent.trim() === 'Add named destination' && !document.querySelector(${JSON.stringify(remove(1))})`,
			);

			await page.browser.evaluate(`document.querySelector('${starterPicker}').focus()`);
			await page.browser.enter();
			await waitFor(page.browser, "document.querySelectorAll('[role=option]').length === 6");
			for (let index = 0; index < 3; index++) await key(page.browser, "ArrowDown", 40);
			await page.browser.enter();
			await waitFor(page.browser, `document.querySelector('${starterPicker}').textContent.includes('CI failure')`);
			if (
				await page.browser.evaluate(
					`document.querySelector('${starterPicker}').getAttribute('aria-expanded') === 'true'`,
				)
			) {
				await page.browser.escape();
			}
			await waitFor(
				page.browser,
				`document.querySelector('${starterPicker}').getAttribute('aria-expanded') !== 'true'`,
			);
			await page.browser.evaluate(`document.querySelector('${starterLoad}').focus()`);
			await page.browser.enter();
			await clickText(page.browser, `${confirmStarter} button`, "Replace draft");
			await waitFor(
				page.browser,
				"document.querySelector('[data-webhook-test-headers]')?.value.includes('x-hub-signature-256: sha256=')",
			);
			await page.browser.click("[data-webhook-test-run]");
			await waitFor(
				page.browser,
				"document.querySelector('[data-webhook-test-outcome]')?.textContent.includes('failed CI run')",
			);
			const testButtons = "[data-webhook-test] button";
			const alternate = "Load invalid signature sample";
			await page.browser.type(testQuery, "keep=edited");
			await focusText(page.browser, testButtons, alternate);
			await page.browser.enter();
			await clickText(page.browser, `${confirmStarter} button`, "Cancel");
			await waitFor(
				page.browser,
				`document.activeElement?.textContent.trim() === '${alternate}' && document.querySelector('${testQuery}').value === 'keep=edited'`,
			);
			await page.browser.enter();
			await focusText(page.browser, `${confirmStarter} button`, "Replace draft");
			await page.browser.enter();
			await waitFor(
				page.browser,
				`document.activeElement?.textContent.trim() === '${alternate}' && document.querySelector('${testQuery}').value === ''`,
			);
			await page.browser.click("[data-webhook-test-run]");
			await waitFor(
				page.browser,
				"document.querySelector('[data-webhook-test-outcome]')?.textContent.includes('would be ignored')",
			);
			assert.equal(await page.browser.evaluate("location.href"), pageUrl);
			await admin.root(async (call) => {
				const ref = await call.get(WebhookKind.contract, { workspace: session, thing: webhook });
				try {
					const settings = await until(ref.settings!, () => true, call);
					assert.ok(settings.script.includes('"shared"'));
					assert.deepEqual(settings.methods, ["POST"]);
					assert.deepEqual(settings.redirects, { defaultUrl: "https://example.org/done", named: [] });
				} finally {
					ref.release();
				}
			}, context);

			// The session's Webhooks pane.
			await page.open(
				targetPath(
					[pi, session],
					{ kind: "workspace", workspace: session },
					{ kind: "app", app: "pi.coding.app" as ViewId },
					["~side", "rcarmo.webhooks.pane"],
				),
			);
			await page.browser.wait("document.querySelectorAll('[data-webhooks-item]').length === 1");
			await everyLayout(
				page.browser,
				"webhooks-pane",
				"document.querySelectorAll('[data-webhooks-item]').length === 1",
			);

			// Your preferences -> Webhooks: the Pi-wide limits.
			await page.open(
				`${targetPath([pi, session], { kind: "workspace", workspace: session }, { kind: "app", app: "pi.coding.app" as ViewId })}&modal=pi.chrome.me/webhooks`,
			);
			await page.browser.wait("!!document.querySelector('[data-webhook-limit=\"payload\"]')");
			await everyLayout(
				page.browser,
				"webhooks-preferences",
				"!!document.querySelector('[data-webhook-limit]')",
				"[data-webhook-limits]",
			);

			// An actual phone tab switch keeps a dirty webhook view mounted, even with Chat in front.
			await page.browser.size(PHONE);
			await page.open(
				targetPath(
					[pi, session],
					{ kind: "workspace", workspace: session },
					{ kind: "app", app: "pi.coding.app" as ViewId },
					["~thing", webhook],
				),
			);
			await waitFor(page.browser, `(${editor})?.querySelector('.cm-content')`);
			await page.browser.evaluate(`(${editor}).querySelector('.cm-content').focus()`);
			await page.browser.call("Input.insertText", { text: "// Keep this draft\n" });
			await waitFor(page.browser, "document.querySelector('[data-webhook-script-save]')?.disabled === false");
			await page.browser.click('[data-coding-chip="transcript"] [role="tab"]');
			const tab = `thing:${webhook}`;
			await waitFor(page.browser, `document.querySelector('[data-coding-strip-kept="${tab}"] [data-webhook-view]')`);
			await page.browser.click(`[data-coding-chip="${tab}"] [role="tab"]`);
			await waitFor(page.browser, `document.querySelector('[data-coding-strip-body="${tab}"] [data-webhook-view]')`);
			assert.equal(await page.browser.evaluate(`(${editor}).textContent.includes('Keep this draft')`), true);
			assert.equal(
				await page.browser.evaluate("document.querySelector('[data-webhook-script-save]').disabled"),
				false,
			);
		} finally {
			if (harness) await harness.close(context);
			await page.close(context);
			await rm(source, { recursive: true, force: true });
		}
	},
);
