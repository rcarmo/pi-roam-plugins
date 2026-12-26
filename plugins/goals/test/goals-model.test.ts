import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { formatGoalModelLabel, GoalsService, SessionGoal } from "../contract.ts";
import { admitGoalContinuation, selectContinuationModel } from "../worker.ts";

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

it("rechecks the goal override, global default, current model, and configured session model in order", async () => {
	const provider = ids.thing("account", ModelProvider);
	const choice = (id: string): ModelChoice => ({ provider, model: ids.model(id), thinking: "off" });
	const override = choice("override");
	const global = choice("global");
	const current = choice("current");
	const conversationChoice = choice("conversation in settings");
	const session = choice("session");
	const checked: string[] = [];
	const eligible = new Set([override.model, global.model, current.model, session.model]);
	const select = () =>
		selectContinuationModel({
			override,
			readDefault: async () => global,
			current: async () => current,
			sessionModels: () => [conversationChoice, session],
			isOffered: async (model) => {
				checked.push(model.model);
				return eligible.has(model.model);
			},
		});
	assert.deepEqual(await select(), { kind: "change", choice: override });
	assert.deepEqual(checked.splice(0), [override.model]);
	eligible.delete(override.model);
	assert.deepEqual(await select(), { kind: "change", choice: global });
	assert.deepEqual(checked.splice(0), [override.model, global.model]);
	eligible.delete(global.model);
	assert.deepEqual(await select(), { kind: "current" });
	assert.deepEqual(checked.splice(0), [override.model, global.model, current.model]);
	eligible.delete(current.model);
	assert.deepEqual(await select(), { kind: "change", choice: session });
	assert.deepEqual(checked.splice(0), [
		override.model,
		global.model,
		current.model,
		conversationChoice.model,
		session.model,
	]);
	eligible.delete(session.model);
	assert.deepEqual(await select(), { kind: "unavailable" });
});

it("keeps Goals defaults owner-only, applies a valid override, and skips a revoked override at dispatch", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "goals-model-"));
	try {
		const pluginDir = await stagePlugin(isolated, "goals");
		const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER] }, context);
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
			const revokedProvider = await testModelProvider(
				server,
				{ workspace: pi, by, script: ["Response from the revoked override"] },
				context,
			);
			const revokedOverride = { ...defaultModel, provider: revokedProvider };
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

				await harness.host.root(async (call) => {
					const service = await call.get(GoalsService, {});
					assert.deepEqual(await service.settings({}, call), { defaultModel });
					await assert.rejects(service.configure({ defaultModel: null }, call), /only the machine owner/);
					await assert.rejects(
						service.validateSessionModel({ session: ids.session("another-session"), model: defaultModel }, call),
						/only check models for its own session/,
					);
				}, context);
				assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), { defaultModel });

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
							await tools.rcarmo__goals__goal__set({ objective: "Set the override", modelOverride: ${JSON.stringify(override)}, activate: false });
							const goal = await tools.rcarmo__goals__goal__set({ objective: "Check the override", maxTurns: 2 });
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
					assert.deepEqual(
						(await goal.setGoal({ objective: "Keep the override", activate: false }, call)).modelOverride,
						override,
					);
					assert.equal(
						(await goal.setGoal({ objective: "Clear the override", modelOverride: null, activate: false }, call))
							.modelOverride,
						null,
					);
					const shownToFirstEditor = await goal.readGoal({}, call);
					const secondEdit = await goal.setGoal(
						{ objective: "Second edit", expectedRevision: shownToFirstEditor.revision },
						call,
					);
					await assert.rejects(
						goal.setGoal({ objective: "Stale draft", expectedRevision: shownToFirstEditor.revision }, call),
						/changed while you were editing/,
					);
					assert.deepEqual(await goal.readGoal({}, call), secondEdit);
				}, context);

				const open = await harness.harness(context);
				const conversation = await open.durable.root(context);
				for (const action of ["pause", "edit"] as const) {
					const active = await harness.host.root(async (call) => {
						const goal = await call.get(SessionGoal, { session: harness.session });
						assert.ok(goal.setGoal);
						return goal.setGoal({ objective: "Reject stale continuations" }, call);
					}, context);
					const entered = Promise.withResolvers<void>();
					const release = Promise.withResolvers<void>();
					const dispatch = admitGoalContinuation(open, {
						convId: conversation.id,
						session: harness.session,
						revision: active.revision,
						linkedPlan: null,
						requestId: `stale-${action}`,
						prompt: `Stale continuation after ${action}`,
						selectModel: async () => {
							if (action === "pause") {
								entered.resolve();
								await release.promise;
							}
							return { kind: "change", choice: defaultModel };
						},
						prepareModel: async () => {
							assert.equal(action, "edit", "a paused goal cannot change the conversation model");
							entered.resolve();
							await release.promise;
							return true;
						},
					});
					try {
						await Promise.race([
							entered.promise,
							dispatch.then(() => assert.fail("dispatch did not enter model selection")),
						]);
						await harness.host.root(async (call) => {
							const goal = await call.get(SessionGoal, { session: harness.session });
							assert.ok(goal.pause && goal.setGoal);
							if (action === "pause") await goal.pause({}, call);
							else await goal.setGoal({ objective: "Edited while validating the continuation model" }, call);
						}, context);
					} finally {
						release.resolve();
						await dispatch;
					}
					assert.equal((await conversation.agent(context)).model?.modelId, override.model);
					assert.doesNotMatch(
						JSON.stringify((await conversation.context(context)).messages),
						/Stale continuation after/,
					);
				}
				const last = await readGoal(harness);
				assert.equal(last.status, "active");
				const blocked = await admitGoalContinuation(open, {
					convId: conversation.id,
					session: harness.session,
					revision: last.revision,
					linkedPlan: null,
					requestId: "no-eligible-model",
					prompt: "Must not dispatch without a verified model",
					selectModel: async (_conversation, rejected) => {
						if (rejected.length === 0) return { kind: "change", choice: defaultModel };
						assert.deepEqual(rejected, [defaultModel]);
						return { kind: "unavailable" };
					},
					prepareModel: async () => false,
				});
				assert.equal(blocked?.status, "blocked");
				assert.doesNotMatch(JSON.stringify((await conversation.context(context)).messages), /Must not dispatch/);
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.reset);
					const cleared = await goal.reset({}, call);
					assert.equal(cleared.status, "idle");
					assert.ok(cleared.revision > last.revision);
				}, context);

				let ordinaryModel: string | undefined;
				harness.respond([
					(_req, _options, _state, model) => {
						ordinaryModel = model.id;
						return fauxAssistantMessage("Ordinary chat after the goal");
					},
				]);
				assert.equal((await harness.ask("Ordinary chat", context)).status, "done");
				assert.equal(ordinaryModel, override.model, "Durable's model change persists into ordinary chat");
			} finally {
				await harness.close(context);
			}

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
					assert.deepEqual(
						(
							await goal.setGoal(
								{ objective: "Check the default", maxTurns: 2, modelOverride: revokedOverride },
								call,
							)
						).modelOverride,
						revokedOverride,
					);
				}, context);
				await (await thingsStore(server.host, context)).setSwitch(
					{ workspace: inherited.workspace, item: { kind: "thing", thing: revokedProvider }, shown: false },
					context,
				);
				await admin.root(async (call) => {
					const service = await call.get(GoalsService, {});
					await assert.rejects(
						service.validateSessionModel({ session: inherited.session, model: revokedOverride }, call),
						/not offered/,
					);
				}, context);
				assert.equal((await inherited.ask("Use the default", context)).status, "done");
				const conversation = await waitForBudget(inherited, test.signal);
				const transcript = JSON.stringify((await conversation.context(context)).messages);
				assert.match(transcript, /Autonomous Goal Continuation.*Check the default/);
				assert.match(transcript, /Response from the global default/);
				assert.doesNotMatch(transcript, /Response from the revoked override/);
			} finally {
				await inherited.close(context);
			}
			await admin.root(async (call) => {
				const service = await call.get(GoalsService, {});
				assert.deepEqual(await service.configure({ defaultModel: null }, call), {
					piWorkspace: pi,
					defaultModel: null,
				});
			}, context);
			assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), { defaultModel: null });
		} finally {
			await server.close(context);
		}
	} finally {
		await rm(isolated, { recursive: true, force: true });
	}
});
