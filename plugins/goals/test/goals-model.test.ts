import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	ids,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { formatGoalModelLabel, GoalsService, SessionGoal } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const faux = ids.model("faux-1");
const reasoning = ids.model("faux-thinking");

async function readGoal(harness: TestHarness) {
	return harness.host.root(async (call) => {
		const goal = await call.get(SessionGoal, { session: harness.session });
		assert.ok(goal.readGoal);
		return goal.readGoal({}, call);
	}, context);
}

async function waitForBudget(harness: TestHarness, testSignal: AbortSignal) {
	const signal = AbortSignal.any([testSignal, AbortSignal.timeout(15_000)]);
	let goal = await readGoal(harness);
	while (goal.status !== "budget_limited" && !signal.aborted) {
		await delay(20);
		goal = await readGoal(harness);
	}
	assert.equal(goal.status, "budget_limited", `Goal "${goal.objective}" only reached ${goal.turnsUsed} turns`);
	const conversation = await (await harness.harness(context)).durable.root(context);
	await conversation.waitForIdle(withAbortSignal(signal, context));
	return conversation;
}

it("formats a goal model using both provider and model IDs, with a model ID fallback", () => {
	const provider = ids.thing("account-a", ModelProvider);
	const otherProvider = ids.thing("account-b", ModelProvider);
	const choice = { provider, model: faux, thinking: "off" } satisfies ModelChoice;
	const model = {
		model: faux,
		name: "Faux one",
		reasoning: false,
		contextWindow: 80_000,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	const rows = [
		{ provider: otherProvider, name: "Personal account", providerName: "Faux", models: [model] },
		{ provider, name: "Work account", providerName: "Faux", models: [model] },
	];
	assert.equal(formatGoalModelLabel(choice, rows), "Faux one (Work account)");
	assert.equal(formatGoalModelLabel(choice, rows.slice(0, 1)), faux);
	assert.equal(formatGoalModelLabel({ ...choice, model: reasoning }, rows), reasoning);
	assert.equal(formatGoalModelLabel(choice, undefined), faux);
});

it("validates and persists Goals defaults, rejects non-owners, and applies the goal override before the default", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "goals-model-"));
	const pluginDir = join(isolated, "goals");
	try {
		await cp(ROOT, pluginDir, { recursive: true });
		const server = await testServer({ plugins: [pluginDir, TEST_MODEL_PROVIDER] }, context);
		try {
			const by = await owner(server, context);
			const admin = await server.client(by, context);
			const pi = await server.host.root(async (call) => (await call.get(Things, {})).pi({}, call), context);
			const provider = await testModelProvider(
				server,
				{ workspace: pi, by, script: ["Response from the global default"] },
				context,
			);
			const defaultModel = { provider, model: faux, thinking: "off" } satisfies ModelChoice;
			const badModel = { ...defaultModel, model: ids.model("unoffered") };
			const configPath = join(server.dataDir, "rcarmo.goals.json");
			await admin.root(async (call) => {
				const service = await call.get(GoalsService, {});
				assert.deepEqual(await service.settings({}, call), { piWorkspace: pi, defaultModel: null });
				assert.deepEqual(await service.configure({ defaultModel }, call), { piWorkspace: pi, defaultModel });
				await assert.rejects(service.configure({ defaultModel: badModel }, call), /model unoffered .*not offered/);
				assert.deepEqual(await service.settings({}, call), { piWorkspace: pi, defaultModel });
			}, context);
			assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), { defaultModel });

			const harness = await testHarness(server, { plugins: [pluginDir], settings: "agent thing" }, context);
			try {
				const nonowner = await server.client(
					await person(server, { name: "Non-owner", in: [harness.session] }, context),
					context,
				);
				await assert.rejects(
					nonowner.root((call) => call.get(GoalsService, {}), context),
					/owner/i,
				);

				let override: ModelChoice | undefined;
				let continuation: { model: string; input: string } | undefined;
				harness.respond([
					(_req, _options, _state, model) => {
						assert.equal(model.id, faux);
						override = { provider: model.provider as ModelChoice["provider"], model: reasoning, thinking: "low" };
						return fauxAssistantMessage(
							fauxToolCall(CODEMODE_TOOL_NAME, {
								code: `
							const settings = await tools.rcarmo__goals__settings__read({});
							let rejected = false;
							try {
								await tools.rcarmo__goals__goal__set({ objective: "Reject me", modelOverride: ${JSON.stringify({ ...override, model: badModel.model })} });
							} catch (error) { rejected = String(error).includes("not offered"); }
							const goal = await tools.rcarmo__goals__goal__set({ objective: "Check the override", maxTurns: 2, modelOverride: ${JSON.stringify(override)} });
							return { globalProvider: settings.defaultModel?.provider, rejected, chosen: goal.modelOverride?.model };
						`,
							}),
							{ stopReason: "toolUse" },
						);
					},
					() => fauxAssistantMessage("Goal started."),
					(req, _options, _state, model) => {
						continuation = { model: model.id, input: JSON.stringify(req.messages.at(-1)) };
						return fauxAssistantMessage("Response from the override");
					},
				]);
				assert.equal((await harness.ask("Start a goal with an override", context)).status, "done");
				await waitForBudget(harness, test.signal);
				assert.ok(override !== undefined);
				assert.deepEqual((await readGoal(harness)).modelOverride, override);
				assert.ok(continuation !== undefined, "the worker sent a continuation to the override");
				assert.equal(continuation.model, override.model);
				assert.match(continuation.input, /Autonomous Goal Continuation.*Check the override/);
				const toolText = harness.results().at(-1)?.text ?? "";
				assert.ok(toolText.includes(`"globalProvider":"${provider}"`), toolText);
				assert.ok(toolText.includes('"rejected":true'), toolText);
				assert.ok(toolText.includes(`"chosen":"${reasoning}"`), toolText);

				// Validate the pane's write method as well as the Code Mode tool.
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.readGoal && goal.setGoal);
					await assert.rejects(
						goal.setGoal({ objective: "Reject me", modelOverride: badModel }, call),
						/not offered/,
					);
					assert.deepEqual((await goal.readGoal({}, call)).modelOverride, override);
					assert.equal(
						(await goal.setGoal({ objective: "Clear the override", modelOverride: null, activate: false }, call))
							.modelOverride,
						null,
					);
				}, context);

				// Verify the settings tool accepts a worker clear and that later reads see it.
				harness.respond([
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
						const configured = await tools.rcarmo__goals__settings__configure({ defaultModel: null });
						const read = await tools.rcarmo__goals__settings__read({});
						return { cleared: configured.defaultModel === null && read.defaultModel === null };
					`,
						}),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Defaults cleared."),
				]);
				assert.equal((await harness.ask("Clear Goals settings", context)).status, "done");
				assert.match(harness.results().at(-1)?.text ?? "", /"cleared":true/);
				assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), { defaultModel: null });
			} finally {
				await harness.close(context);
			}

			await admin.root(
				async (call) => (await call.get(GoalsService, {})).configure({ defaultModel }, call),
				context,
			);
			// Load the provider worker facet to dispatch to a real Pi-wide faux provider, not the harness's recording model.
			const inherited = await testHarness(
				server,
				{ plugins: [pluginDir, TEST_MODEL_PROVIDER, builtInPlugin("providers")], settings: "agent thing" },
				context,
			);
			try {
				await inherited.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: inherited.session });
					assert.ok(goal.setGoal);
					assert.equal(
						(await goal.setGoal({ objective: "Check the default", maxTurns: 2 }, call)).modelOverride,
						null,
					);
				}, context);
				assert.equal((await inherited.ask("Use the default", context)).status, "done");
				const conversation = await waitForBudget(inherited, test.signal);
				const transcript = JSON.stringify((await conversation.context(context)).messages);
				assert.match(transcript, /Autonomous Goal Continuation.*Check the default/);
				assert.match(transcript, /Response from the global default/);
			} finally {
				await inherited.close(context);
			}
		} finally {
			await server.close(context);
		}
	} finally {
		await rm(isolated, { recursive: true, force: true });
	}
});
