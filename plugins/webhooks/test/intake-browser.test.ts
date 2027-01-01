import assert from "node:assert/strict";
import { accessSync, constants } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as cleanup,
	PI_WORKSPACE,
	until,
	Workspace,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, owner, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { type Browser, chromium } from "playwright";
import { redirectingBookmarklet } from "../bookmarklet.ts";
import { type WebhookId, WebhookKind } from "../contract.ts";
import { STARTERS } from "../starters.ts";
import { stageWebhooks } from "./source.ts";

const THANKS = "https://thanks.example.test/form";
const BOOKMARKS = "https://thanks.example.test/bookmarks";
const MODEL = "intake-fixture";

function browserExecutable(): string | undefined {
	if (process.env.CHROMIUM_BIN) return process.env.CHROMIUM_BIN;
	for (const folder of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
		for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"]) {
			const path = join(folder, process.platform === "win32" ? `${name}.exe` : name);
			try {
				accessSync(path, constants.X_OK);
				return path;
			} catch {
				// Check the remaining PATH entries, then fall back to Playwright's installed binary.
			}
		}
	}
	return undefined;
}

function answer() {
	const frame = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({
			id: "intake",
			object: "chat.completion.chunk",
			created: 1,
			model: MODEL,
			choices: [{ index: 0, delta, finish_reason }],
		})}\n\n`;
	return `${frame({ role: "assistant", content: "Fixture answer" }, null)}${frame({}, "stop")}data: [DONE]\n\n`;
}

test(
	"form 303 precedes model output; redirecting bookmarklets navigate a separate tab over POST and GET",
	{
		skip: BROWSER_SKIP,
		timeout: 100_000,
	},
	async () => {
		const context = withAbortSignal(AbortSignal.timeout(85_000), cleanup);
		const source = await stageWebhooks();
		const selection = "Selected é😀 & notes\n".repeat(540);
		const title = "Reading & notes";
		const modelStarted = Promise.withResolvers<string>();
		const releaseModel = Promise.withResolvers<void>();
		let modelRequests = 0;
		let modelEnded = false;
		const stub = createServer(async (req, res) => {
			if (req.url?.startsWith("/reading")) {
				res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
				res.end(
					`<title>${title}</title><a id="bookmark" href="#">Run bookmarklet</a><p id="sample">${selection.replaceAll("&", "&amp;")}</p>`,
				);
				return;
			}
			if (req.url !== "/v1/chat/completions" || req.method !== "POST") {
				res.writeHead(404).end();
				return;
			}
			modelRequests++;
			try {
				const chunks: Buffer[] = [];
				for await (const chunk of req) chunks.push(Buffer.from(chunk));
				modelStarted.resolve(Buffer.concat(chunks).toString("utf8"));
				await releaseModel.promise;
				res.writeHead(200, { "content-type": "text/event-stream" }).end(answer());
				modelEnded = true;
			} catch {
				res.writeHead(500).end();
			}
		});
		let server: TestServer | undefined;
		let browser: Browser | undefined;
		try {
			await new Promise<void>((done) => stub.listen(0, "127.0.0.1", done));
			const listening = stub.address();
			assert.ok(listening && typeof listening !== "string");
			const local = `http://127.0.0.1:${listening.port}`;
			const dataDir = join(source, "intake-pi");
			await mkdir(dataDir);
			await writeFile(
				join(dataDir, "models.json"),
				JSON.stringify({
					providers: {
						"fixture-intake": {
							baseUrl: `${local}/v1`,
							api: "openai-completions",
							apiKey: "synthetic-intake-fixture-key",
							models: [{ id: MODEL, name: "Fixture model", maxTokens: 1024, contextWindow: 8192 }],
						},
					},
				}),
				{ mode: 0o600 },
			);
			server = await testServer({ plugins: [source], dataDir }, context);
			const admin = await server.client(await owner(server, context), context);
			const session = await admin.root(async (call) => {
				const pi = await call.get(Workspace, { workspace: PI_WORKSPACE });
				try {
					await until(pi.state, () => pi.makeWorkspace !== undefined, call);
					return (
						await pi.makeWorkspace!(
							{ kind: SessionWorkspace.name, name: "Intake", input: { model: null, location: null } },
							call,
						)
					).workspace;
				} finally {
					pi.release();
				}
			}, context);
			const model = await server.host.root(async (call) => {
				const models = await call.get(SessionModels, { workspace: session, agents: "own" });
				try {
					await until(models.complete, Boolean, call);
					const rows = await models.list!({}, call);
					const row = rows.find(({ models }) => models.some(({ model }) => model === MODEL));
					const offered = row?.models.find(({ model }) => model === MODEL);
					assert.ok(row && offered, "synthetic loopback model is offered in this session");
					return { provider: row.provider, model: offered.model, thinking: "off" as const };
				} finally {
					models.release();
				}
			}, context);
			const form = STARTERS.find(({ id }) => id === "form")!;
			const bookmark = STARTERS.find(({ id }) => id === "bookmark")!;
			const { webhook, token } = await admin.root(async (call) => {
				const place = await call.get(Workspace, { workspace: session });
				try {
					await until(place.state, () => place.makeThing !== undefined, call);
					const made = await place.makeThing!(
						{
							kind: WebhookKind.name,
							name: "Intake",
							input: {
								model,
								script: form.script,
								redirects: {
									defaultUrl: null,
									named: [
										{ name: "thanks", url: THANKS },
										{ name: "bookmarks", url: BOOKMARKS },
									],
								},
							},
						},
						call,
					);
					const webhook = made.thing as WebhookId;
					const ref = await call.get(WebhookKind.contract, { workspace: session, thing: webhook });
					try {
						const tested = await ref.test!({ request: form.request }, call);
						assert.match(tested.prompt ?? "", /Sample feature request/);
						assert.deepEqual(tested.redirect, { to: "thanks", url: THANKS });
						assert.deepEqual(await until(ref.history!, () => true, call), { rows: [], total: 0 });
						return { webhook, token: (await ref.token!(call)).token };
					} finally {
						ref.release();
					}
				} finally {
					place.release();
				}
			}, context);
			assert.equal(modelRequests, 0, "Test previews both actions without contacting the model");
			const hook = `http://127.0.0.1:${server.port}/x/rcarmo.webhooks/${webhook}`;
			const response = await fetch(hook, {
				method: "POST",
				redirect: "manual",
				headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded" },
				body: form.request.body,
				signal: AbortSignal.timeout(30_000),
			});
			assert.equal(response.status, 303, await response.clone().text());
			assert.equal(response.headers.get("location"), THANKS);
			const input = await Promise.race([
				modelStarted.promise,
				new Promise<never>((_, reject) =>
					context.abortSignal?.addEventListener("abort", () => reject(context.abortSignal?.reason), {
						once: true,
					}),
				),
			]);
			assert.equal(modelRequests, 1);
			assert.match(input, /Sample feature request/);
			assert.equal(modelEnded, false, "the caller has the 303 while the model response is still blocked");
			releaseModel.resolve();

			const enableBookmark = (methods: ("GET" | "POST")[]) =>
				admin.root(async (call) => {
					const ref = await call.get(WebhookKind.contract, { workspace: session, thing: webhook });
					try {
						await ref.configure!({ script: bookmark.script, methods }, call);
					} finally {
						ref.release();
					}
				}, context);
			browser = await chromium.launch({ executablePath: browserExecutable(), args: ["--no-sandbox"] });
			const chrome = await browser.newContext();
			const page = await chrome.newPage();
			const visits: { method: string; url: string; referrer?: string; bearer?: string; body: string | null }[] = [];
			// Chromium follows the real webhook’s 303; intercept only the final HTTPS page so no traffic leaves the fixture.
			await chrome.route("https://thanks.example.test/**", async (route) => {
				const request = route.request();
				const headers = await request.allHeaders();
				visits.push({
					method: request.method(),
					url: request.url(),
					referrer: headers.referer,
					bearer: headers.authorization,
					body: request.postData(),
				});
				return route.fulfill({ contentType: "text/html", body: "<title>Bookmarks</title><p>Thank you</p>" });
			});
			const reading = `${local}/reading?synthetic=1`;
			await page.goto(reading);
			await page.locator("#sample").evaluate((sample) => {
				const range = document.createRange();
				range.selectNodeContents(sample);
				const selected = window.getSelection()!;
				selected.removeAllRanges();
				selected.addRange(range);
			});
			for (const method of ["POST", "GET"] as const) {
				await enableBookmark([method]);
				const anchor = page.locator("#bookmark");
				await anchor.evaluate(
					(el, code) => el.setAttribute("href", code),
					redirectingBookmarklet(`${hook}?token=${token}`, [method]),
				);
				const popup = chrome.waitForEvent("page", { timeout: 20_000 });
				const call = chrome.waitForEvent("response", {
					predicate: (res) => res.url().startsWith(`${hook}?`),
					timeout: 20_000,
				});
				await anchor.focus();
				await page.keyboard.press("Enter");
				const [tab, webhookResponse] = await Promise.all([popup, call]);
				assert.equal(webhookResponse.status(), 303);
				const request = webhookResponse.request();
				const headers = await request.allHeaders();
				assert.equal(request.method(), method);
				assert.equal(headers.referer, undefined);
				const url = new URL(request.url());
				assert.equal(url.searchParams.get("token"), token);
				if (method === "POST") {
					assert.deepEqual([...url.searchParams.keys()], ["token"]);
					assert.match(headers["content-type"] ?? "", /^application\/x-www-form-urlencoded/);
					const raw = request.postData()!;
					assert.ok(raw.length <= 8192);
					const fields = new URLSearchParams(raw);
					assert.equal(fields.get("url"), reading);
					assert.equal(fields.get("title"), title);
					assert.ok(fields.get("selection")?.startsWith("Selected é😀 & notes"));
					assert.ok(fields.get("selection")!.length <= 2000);
				} else {
					assert.equal(request.postData(), null);
					assert.equal(url.searchParams.get("url"), reading);
					assert.equal(url.searchParams.get("title"), title);
					assert.equal(url.searchParams.has("selection"), false);
				}
				await tab.waitForURL(BOOKMARKS, { timeout: 15_000 });
				assert.equal(await tab.evaluate(() => window.opener === null), true);
				assert.equal(page.url(), reading);
				await tab.close();
			}
			assert.deepEqual(
				visits,
				Array.from({ length: 2 }, () => ({
					method: "GET",
					url: BOOKMARKS,
					referrer: undefined,
					bearer: undefined,
					body: null,
				})),
			);
		} finally {
			releaseModel.resolve();
			await browser?.close();
			await server?.close(cleanup);
			stub.closeAllConnections();
			await new Promise<void>((done) => stub.close(() => done()));
			await rm(source, { recursive: true, force: true });
		}
	},
);
