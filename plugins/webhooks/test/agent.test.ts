import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	type TestHarness,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stageWebhooks } from "./source.ts";

test(
	"the session's agents make, configure, inspect, test and reveal a webhook, but get no rate-limit tool",
	{ timeout: 90_000 },
	async () => {
		const source = await stageWebhooks();
		const server = await testServer({ plugins: [source, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
		let harness: TestHarness | undefined;
		try {
			harness = await testHarness(server, { plugins: [source, TEST_PLACES], settings: "agent thing" }, context);
			harness.respond([
				fauxAssistantMessage(
					[
						fauxToolCall("codemode", {
							code: [
								'const { webhook } = await tools.rcarmo__webhooks__webhook__make({ name: "Agent hook", methods: ["GET", "POST"], redirects: { defaultUrl: "https://example.org/done", named: [] } });',
								'await tools.rcarmo__webhooks__webhook__configure({ webhook, script: "return { prompt: request.query.q };" });',
								"const seen = await tools.rcarmo__webhooks__webhook__inspect({ webhook });",
								'const tried = await tools.rcarmo__webhooks__webhook__test({ webhook, request: { method: "GET", query: "q=hi" } });',
								`const redirect = await tools.rcarmo__webhooks__webhook__test({ webhook, request: { method: "GET" }, script: 'return { redirect: { to: "default" } };' });`,
								"const { token } = await tools.rcarmo__webhooks__webhook__token({ webhook });",
								"const names = ALL_TOOLS.map((tool) => tool.name).filter((name) => name.startsWith('rcarmo__webhooks'));",
								"return { webhook, methods: seen.settings.methods, rate: seen.rateLimit.perMinute, path: seen.address.path, prompt: tried.prompt, redirect: redirect.redirect, tokenLength: token.length, names };",
							].join("\n"),
						}),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Done.")]),
			]);
			assert.equal((await harness.ask("Make a webhook.", context)).status, "done");
			const text = harness.results()[0]!.text;
			const answer = JSON.parse(text.slice(text.indexOf("{")));
			assert.deepEqual(answer.methods, ["GET", "POST"]);
			assert.equal(answer.rate, 0);
			assert.equal(answer.path, `/x/rcarmo.webhooks/${encodeURIComponent(answer.webhook)}`);
			assert.equal(answer.prompt, "hi");
			assert.deepEqual(answer.redirect, { to: "default", url: "https://example.org/done" });
			assert.equal(answer.tokenLength, 43);
			assert.deepEqual([...answer.names].sort(), [
				"rcarmo__webhooks__pane__close",
				"rcarmo__webhooks__pane__open",
				"rcarmo__webhooks__webhook__configure",
				"rcarmo__webhooks__webhook__inspect",
				"rcarmo__webhooks__webhook__make",
				"rcarmo__webhooks__webhook__rotate_token",
				"rcarmo__webhooks__webhook__test",
				"rcarmo__webhooks__webhook__token",
			]);
		} finally {
			if (harness) await harness.close(context);
			await server.close(context);
			await rm(source, { recursive: true, force: true });
		}
	},
);
