import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	ThingsList,
	until,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	builtInPlugin,
	ids,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	type TestHarness,
	testHarness,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, configure, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { MAX_PLAN_ITEMS, SessionPlan } from "../../plan/contract.ts";
import { SessionPlanDoc } from "../../plan/worker.ts";
import { formatGoalModelLabel, GoalsService, SessionGoal } from "../contract.ts";
import { goalsPlugin } from "../plugin.ts";
import { SessionGoalDoc, selectContinuationModel } from "../worker.ts";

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
		thinkingLevels: ["off" as const],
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
				{ workspace: pi, by, script: ["Response from the global default", "Response from the global default"] },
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
					const beforeEdit = await goal.readGoal({}, call);
					const edited = await goal.setGoal({ objective: "Keep the override", activate: false }, call);
					assert.deepEqual(edited.modelOverride, override);
					assert.deepEqual(edited.budgets, beforeEdit.budgets);
					assert.equal(edited.turnsUsed, 0);
					const cleared = await goal.setGoal(
						{
							objective: "Clear the override and turn limit",
							modelOverride: null,
							maxTurns: null,
							activate: false,
						},
						call,
					);
					assert.equal(cleared.modelOverride, null);
					assert.deepEqual(cleared.budgets, { ...beforeEdit.budgets, maxTurns: null });
					const shownToFirstEditor = await goal.readGoal({}, call);
					const secondEdit = await goal.setGoal(
						{ objective: "Second edit", expectedRevision: shownToFirstEditor.revision, activate: false },
						call,
					);
					await assert.rejects(
						goal.setGoal({ objective: "Stale draft", expectedRevision: shownToFirstEditor.revision }, call),
						/changed while you were editing/,
					);
					assert.deepEqual(await goal.readGoal({}, call), secondEdit);
				}, context);

				// Stale-dispatch, budget-recheck, busy-reject, and no-model
				// admission guards are covered deterministically against
				// `admitGoalContinuation` in goals-engine.test.ts: an active
				// goal in an idle conversation now starts work on its own, so
				// there is no stable active-and-idle state to dispatch into.
				const last = await readGoal(harness);
				assert.equal(last.status, "paused");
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
								{
									objective: "Check the default",
									maxTurns: 2,
									modelOverride: revokedOverride,
									activate: false,
								},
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
				// Resuming in the idle conversation admits the first turn
				// itself; no user message is needed to start the loop.
				await inherited.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: inherited.session });
					assert.ok(goal.resume);
					await goal.resume({}, call);
				}, context);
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

it("admits on idle activate/resume and continues after a length ending", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "goals-idle-"));
	try {
		const pluginDir = await stagePlugin(isolated, "goals");
		const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
		try {
			const harness = await testHarness(server, { plugins: [pluginDir, TEST_PLACES] }, context);
			try {
				harness.respond([
					() => fauxAssistantMessage("Cut off mid-thought", { stopReason: "length" }),
					() => fauxAssistantMessage("Finished the objective."),
					() => fauxAssistantMessage("Resumed and finished."),
				]);
				// Pane activation in an idle conversation starts the loop
				// without a user message; the length ending counts as a turn
				// and admits a continuation instead of stalling active.
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.setGoal);
					await goal.setGoal({ objective: "Idle start", maxTurns: 2 }, call);
				}, context);
				const conversation = await waitForBudget(harness, test.signal);
				let transcript = JSON.stringify((await conversation.context(context)).messages);
				assert.match(transcript, /Autonomous Goal Continuation.*Idle start/);
				assert.equal((await readGoal(harness)).turnsUsed, 2);

				// A paused goal stays put; resuming it idle admits a turn.
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.setGoal);
					await goal.setGoal({ objective: "Resume start", maxTurns: 1, activate: false }, call);
				}, context);
				await delay(150);
				assert.equal((await readGoal(harness)).turnsUsed, 0, "paused goal does not self-start");
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.resume);
					await goal.resume({}, call);
				}, context);
				await waitForBudget(harness, test.signal);
				transcript = JSON.stringify((await conversation.context(context)).messages);
				assert.match(transcript, /Autonomous Goal Continuation.*Resume start/);

				// With Plan absent, the breaker still counts quiet runs. It must not
				// mistake a missing plugin for a linked checklist which timed out.
				harness.respond(Array.from({ length: 5 }, () => () => fauxAssistantMessage("No progress to report.")));
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.setGoal);
					await goal.setGoal({ objective: "No linked checklist", maxTurns: 8 }, call);
				}, context);
				const signal = AbortSignal.any([test.signal, AbortSignal.timeout(10_000)]);
				let stalled = await readGoal(harness);
				while (stalled.status === "active" && !signal.aborted) {
					await delay(20);
					stalled = await readGoal(harness);
				}
				assert.equal(stalled.status, "blocked");
				assert.equal(stalled.turnsUsed, 3);
				assert.equal(stalled.linkedPlan, null);
			} finally {
				await harness.close(context);
			}
		} finally {
			await server.close(context);
		}
	} finally {
		await rm(isolated, { recursive: true, force: true });
	}
});

it("uses the promoted main and publishes non-main usage without counting turns or dispatching", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "goals-branch-"));
	try {
		const plugin = await stagePlugin(isolated, "goals");
		const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
		try {
			const harness = await testHarness(
				server,
				{ plugins: [plugin, TEST_PLACES], settings: "agent thing" },
				context,
			);
			try {
				const ctx = withAbortSignal(AbortSignal.any([test.signal, AbortSignal.timeout(20_000)]), context);
				const open = await harness.harness(ctx);
				const root = await open.durable.root(ctx);
				const model = (await root.agent(ctx)).model;
				assert.ok(model);
				const branch = await open.durable.createConversation(
					{ ownership: { kind: "ownerless" }, agent: { model } },
					ctx,
				);
				const other = await open.durable.createConversation(
					{ ownership: { kind: "ownerless" }, agent: { model } },
					ctx,
				);
				const mainKey = conversationKey(branch.id);
				const admin = await server.client(await owner(server, ctx), ctx);
				await admin.root(async (call) => {
					const things = await call.get(ThingsList, {
						workspace: harness.workspace,
						kind: AgentKind.name,
						from: "",
					});
					const [row] = (await until(things.list, (list) => list.rows.length === 1, call)).rows;
					const agent = withTicks(
						await call.get(AgentKind.contract, {
							workspace: harness.workspace,
							thing: idOf(AgentKind, row!)!,
						}),
						"configure",
					)!;
					await agent.setMain({ conversation: mainKey }, call);
				}, ctx);
				const settings = await harness.host.registry(SessionSettings, ctx);
				await until(settings, (value) => value?.known === true && value.main === mainKey, ctx);

				let requests = 0;
				harness.respond(
					Array.from({ length: 5 }, () => () => {
						requests += 1;
						return fauxAssistantMessage("Counted the files.");
					}),
				);
				await open.durable.commit(async (tx) => {
					const doc = await tx.doc(SessionGoalDoc);
					doc.status = "active";
					doc.objective = "Track usage while main is idle";
					doc.startedAtMs = Date.now();
					doc.revision = 1;
					doc.budgets.maxTokens = 100_000;
				}, ctx);
				const run = async (convId: typeof root.id, text: string) => {
					const id = await open.submit(
						conversationKey(convId),
						{
							text,
							requestId: text,
							author: { kind: "plugin", plugin: goalsPlugin.name, name: "Fixture" },
						},
						ctx,
					);
					assert.equal((await (await open.durable.submission(id, ctx))!.wait(ctx)).status, "done");
				};
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.goal && goal.setGoal);
					const watch = await goal.goal.watch(call);
					try {
						await until(goal.goal, (value) => value.revision === 1, call);
						await run(root.id, "Count files in the former root");
						const below = await until(goal.goal, (value) => value.tokensUsed > 0, call);
						assert.equal(below.status, "active");
						assert.equal(below.revision, 1, "usage alone cannot stale a main admission");
						assert.equal(below.turnsUsed, 0);
						assert.equal(below.consecutiveNoProgress, 0);
						await open.durable.commit(async (tx) => {
							(await tx.doc(SessionGoalDoc)).budgets.maxTokens = below.tokensUsed + 1;
						}, ctx);
						await run(other.id, "Count files in another branch");
						const exhausted = await until(goal.goal, (value) => value.status === "budget_limited", call);
						assert.ok(exhausted.tokensUsed > below.tokensUsed);
						assert.equal(exhausted.revision, 2);
						assert.equal(exhausted.turnsUsed, 0);
						assert.equal(exhausted.consecutiveNoProgress, 0);
						assert.equal(requests, 2, "non-main boundaries did not dispatch a continuation");

						await goal.setGoal({ objective: "Continue on promoted main", maxTokens: null, maxTurns: 2 }, call);
						const ended = await until(
							goal.goal,
							(value) => value.status === "budget_limited" && value.turnsUsed === 2,
							call,
						);
						assert.equal(ended.consecutiveNoProgress, 2);
						assert.equal(requests, 4);
					} finally {
						await watch.stop();
					}
				}, ctx);
				const transcript = async (conv: typeof root) => JSON.stringify((await conv.context(ctx)).messages);
				assert.match(await transcript(branch), /Autonomous Goal Continuation.*Continue on promoted main/);
				assert.doesNotMatch(await transcript(root), /Autonomous Goal Continuation/);
				assert.doesNotMatch(await transcript(other), /Autonomous Goal Continuation/);
			} finally {
				await harness.close(context);
			}
		} finally {
			await server.close(context);
		}
	} finally {
		await rm(isolated, { recursive: true, force: true });
	}
});

it("stops a goal if the main run fails before a model request", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "goals-no-request-"));
	try {
		const plugin = await stagePlugin(isolated, "goals");
		const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
		try {
			const harness = await testHarness(server, { plugins: [plugin, TEST_PLACES] }, context);
			try {
				const open = await harness.harness(context);
				const conversation = await open.durable.root(context);
				await open.durable.commit(async (tx) => {
					// Simulate resuming a previously saved goal after the model went away.
					await configure(tx, conversation.id, { model: null });
					const doc = await tx.doc(SessionGoalDoc);
					doc.status = "active";
					doc.objective = "Stop before making a request";
					doc.startedAtMs = Date.now();
					doc.revision = 1;
				}, context);
				const end = await harness.ask("Try an ordinary turn", context);
				assert.equal(end.status, "unanswered");
				if (end.status === "unanswered") assert.equal(end.reason, "no_model");
				const signal = AbortSignal.any([test.signal, AbortSignal.timeout(8_000)]);
				let goal = await readGoal(harness);
				while (goal.status === "active" && !signal.aborted) {
					await delay(20);
					goal = await readGoal(harness);
				}
				assert.equal(goal.status, "blocked");
				assert.equal(goal.turnsUsed, 0);
				assert.match(goal.stopReason ?? "", /before the first model request/);
				await conversation.waitForIdle(withAbortSignal(signal, context));
			} finally {
				await harness.close(context);
			}
		} finally {
			await server.close(context);
		}
	} finally {
		await rm(isolated, { recursive: true, force: true });
	}
});

it("uses the Plan worker’s real checklist to complete a goal", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "goals-checklist-"));
	try {
		const goals = await stagePlugin(isolated, "goals");
		const plan = await stagePlugin(isolated, "plan", ["@lezer/markdown", "@lezer/common", "@lezer/highlight"]);
		const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
		try {
			const harness = await testHarness(server, { plugins: [goals, plan, TEST_PLACES] }, context);
			try {
				const savePlan = (status: "pending" | "completed") =>
					harness.host.root(async (call) => {
						const linked = await call.get(SessionPlan, { session: harness.session });
						assert.ok(linked.update);
						const saved = await linked.update({ plan: [{ step: "Verify output", status }] }, call);
						assert.equal(saved.ok, true);
					}, context);
				// The unadopted template proves there is no saved checklist. A Plan created and completed
				// in the first turn can finish the goal without an earlier read of its pending steps.
				harness.respond([
					async () => {
						await savePlan("completed");
						return fauxAssistantMessage("Created and finished a checklist in this turn.");
					},
				]);
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.goal && goal.setGoal);
					const watch = await goal.goal.watch(call);
					try {
						await goal.setGoal({ objective: "Adopt a checklist", maxTurns: 1 }, call);
						const signal = AbortSignal.any([test.signal, AbortSignal.timeout(15_000)]);
						const finished = await until(
							goal.goal,
							(value) => value.turnsUsed === 1,
							withAbortSignal(signal, call),
						);
						assert.equal(finished.status, "complete");
					} finally {
						await watch.stop();
					}
				}, context);

				let oldPrompt = "";
				harness.respond([
					async (request) => {
						oldPrompt = JSON.stringify(
							request.messages.findLast((message) =>
								JSON.stringify(message).includes("Autonomous Goal Continuation"),
							),
						);
						await savePlan("completed"); // Same text, newer Plan revision.
						return fauxAssistantMessage("Resaved the old finished plan.");
					},
				]);
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.setGoal);
					await goal.setGoal({ objective: "Do not use old checklist evidence", maxTurns: 1 }, call);
				}, context);
				await waitForBudget(harness, test.signal);
				assert.match(oldPrompt, /Do not use old checklist evidence/);
				assert.doesNotMatch(oldPrompt, /Session Plan progress/);

				await savePlan("pending");
				let requests = 0;
				harness.respond([
					async () => {
						// The step is finished while the goal runs; one finished earlier would not complete it.
						await savePlan("completed");
						requests += 1;
						return fauxAssistantMessage("Checked the output.");
					},
				]);
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.setGoal);
					await goal.setGoal({ objective: "Verify the output", maxTurns: 4 }, call);
				}, context);
				const signal = AbortSignal.any([test.signal, AbortSignal.timeout(10_000)]);
				let goal = await readGoal(harness);
				while (goal.status === "active" && !signal.aborted) {
					await delay(20);
					goal = await readGoal(harness);
				}
				assert.equal(goal.status, "complete");
				assert.equal(goal.linkedPlan?.completed, 1);
				assert.equal(goal.linkedPlan?.percent, 100);
				assert.equal(goal.turnsUsed, 1);
				assert.equal(requests, 1);

				// Simulate data saved before the Plan write cap. The adopted checklist
				// must include the last pending step even when all preceding steps are complete.
				const open = await harness.harness(context);
				await open.durable.commit(async (tx) => {
					const doc = await tx.doc(SessionPlanDoc);
					doc.markdown = [
						...Array.from({ length: MAX_PLAN_ITEMS }, () => "- [x] Done"),
						"- [ ] Still pending",
					].join("\n");
					doc.revision += 1;
				}, context);
				harness.respond([() => fauxAssistantMessage("No change to the old plan.")]);
				await harness.host.root(async (call) => {
					const goal = await call.get(SessionGoal, { session: harness.session });
					assert.ok(goal.setGoal);
					await goal.setGoal({ objective: "Keep the old pending step", maxTurns: 1 }, call);
				}, context);
				await waitForBudget(harness, test.signal);
				const legacy = await readGoal(harness);
				assert.equal(legacy.linkedPlan?.completed, MAX_PLAN_ITEMS);
				assert.equal(legacy.linkedPlan?.total, MAX_PLAN_ITEMS + 1);
				assert.equal(legacy.linkedPlan?.nextStep, "Still pending");
			} finally {
				await harness.close(context);
			}
		} finally {
			await server.close(context);
		}
	} finally {
		await rm(isolated, { recursive: true, force: true });
	}
});
