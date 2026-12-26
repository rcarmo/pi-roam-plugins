import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	collectedByKey,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import { readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	owner,
	person,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testPlugin,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { hasIncompletePlanWork, nextActivePlanItem, readActiveSessionPlan } from "../contract.server.ts";
import {
	applyPlanEdits,
	applyPlanPatches,
	buildPlanSubmissionPrompt,
	DEFAULT_PLAN,
	MAX_PLAN_BYTES,
	normalizeStoredPlanMarkdown,
	PlanContextEntry,
	PlanPaneClose,
	PlanPanePreference,
	parsePlanMarkdown,
	preparePlanArguments,
	SessionPlan,
	summarisePlan,
	toggleChecklistItemStatus,
	updatePlanArgsToMarkdown,
} from "../contract.ts";

const preferencesStub = defineFacet((host) => {
	host.serve(Preferences, {
		compose: (entries, { report }) => collectedByKey(entries, ({ name }) => name, report),
	});
});

it("normalizes 3-state checklists, enforces at most one in_progress step, and applies edit/patch/update/toggle", () => {
	const parsedDefault = parsePlanMarkdown(DEFAULT_PLAN);
	assert.equal(parsedDefault.plan.length, 5);
	assert.equal(parsedDefault.inProgressCount, 0);

	// `update` builds normalized Markdown with optional blockquote explanation.
	const updated = updatePlanArgsToMarkdown({
		explanation: "Ship rcarmo.plan cleanly",
		plan: [
			{ step: "Define contracts", status: "completed" },
			{ step: "Implement worker tools", status: "in_progress" },
			{ step: "Verify Chromium tests", status: "pending" },
		],
	});
	assert.match(updated, /^> Ship rcarmo\.plan cleanly/m);
	assert.deepEqual(summarisePlan(parsePlanMarkdown(updated).plan), {
		total: 3,
		completed: 1,
		inProgress: 1,
		pending: 1,
		percent: 33,
	});

	// Rejects >1 `in_progress` step across `update`, `write`, `edit`, and `patch`.
	assert.throws(
		() =>
			updatePlanArgsToMarkdown({
				plan: [
					{ step: "One", status: "in_progress" },
					{ step: "Two", status: "in_progress" },
				],
			}),
		/at most one in_progress/,
	);
	assert.throws(() => normalizeStoredPlanMarkdown("- [-] First\n- [-] Second"), /at most one in-progress/);

	// `patch` supports batch `update`, `add` (`after` / `before` / `position`), and `remove` in one call.
	const patched = applyPlanPatches(updated, [
		{ operation: "update", index: 2, status: "completed" },
		{ operation: "add", after: "Implement worker tools", step: "Wire context deduplication", status: "in_progress" },
		{ operation: "remove", match: "Verify Chromium" },
	]);
	assert.deepEqual(parsePlanMarkdown(patched).plan, [
		{ step: "Define contracts", status: "completed" },
		{ step: "Implement worker tools", status: "completed" },
		{ step: "Wire context deduplication", status: "in_progress" },
	]);

	// `edit` supports atomic `replace`, `insert_after`, `insert_before`, `delete`, `append`, and `prepend`.
	const edited = applyPlanEdits(patched, [
		{
			operation: "replace",
			oldText: "- [-] Wire context deduplication",
			newText: "- [x] Wire context deduplication",
		},
		{
			operation: "append",
			text: "\n- [-] Publish catalog entry",
		},
	]);
	assert.deepEqual(parsePlanMarkdown(edited).plan.at(-1), {
		step: "Publish catalog entry",
		status: "in_progress",
	});

	// 1-click UI toggling automatically demotes any prior `in_progress` item when promoting another item to `in_progress`.
	const toggled = toggleChecklistItemStatus("- [-] Step A\n- [ ] Step B", 1);
	assert.equal(toggled, "- [ ] Step A\n- [-] Step B");

	// `preparePlanArguments` normalizes `get`/`set` aliases and single-block edit shorthands.
	assert.equal(preparePlanArguments({ action: "get" }).action, "read");
	assert.equal(preparePlanArguments({ action: "set", markdown: "- [ ] x" }).action, "write");
	assert.equal(preparePlanArguments({ patches: [{ operation: "add", step: "x" }] }).action, "patch");
	assert.deepEqual(preparePlanArguments({ action: "edit", oldText: "a", newText: "b" }).edits, [
		{ oldText: "a", newText: "b" },
	]);

	// Enforces 64 KiB ceiling and builds continuation prompt.
	assert.throws(() => normalizeStoredPlanMarkdown(`- [ ] ${"x".repeat(MAX_PLAN_BYTES)}`), /exceeds maximum size/);
	assert.match(buildPlanSubmissionPrompt("- [ ] Next task"), /```markdown\n- \[ \] Next task\n```/);
});

it("persists session plan across turns, guards revision conflicts, and deduplicates unchanged context snapshots", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "plan-isolated-"));
	test.after(() => rm(isolated, { recursive: true, force: true }));
	const pluginDir = await stagePlugin(isolated, "plan");

	const tested = await testPlugin(
		pluginDir,
		{ kind: "server", stubs: [{ name: "pi.preferences", facet: preferencesStub }] },
		context,
	);
	try {
		const declared = (await tested.host.registry(Preferences, context)).value;
		assert.equal(declared.get(PlanPanePreference.name)?.value.default, true);
		assert.equal(readPreferenceValue(PlanPanePreference, { version: 1, value: false }), false);
	} finally {
		await tested.close(context);
	}

	const server = await testServer({ plugins: [pluginDir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const harness = await testHarness(server, { plugins: [pluginDir, TEST_PLACES] }, context);
		try {
			// Initial read before adoption seeds `DEFAULT_PLAN` with `adopted: false`, `revision: 0`.
			const initial = await harness.host.root((rootCtx) => readActiveSessionPlan(rootCtx, harness.session), context);
			assert.equal(initial.adopted, false);
			assert.equal(initial.revision, 0);
			assert.equal(initial.plan.length, 5);
			assert.equal(hasIncompletePlanWork(initial), false);

			// Turn 1: agent updates the plan via Code Mode (`tools.rcarmo__plan__plan({ action: "update", ... })`).
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `return await tools.rcarmo__plan__plan({
								action: "update",
								explanation: "Execution checklist",
								plan: [
									{ step: "Audit contracts", status: "completed" },
									{ step: "Implement worker", status: "in_progress" },
									{ step: "Ship tests", status: "pending" }
								]
							});`,
						}),
						{ stopReason: "toolUse" },
					),
				() => fauxAssistantMessage("Initial plan recorded."),
			]);
			const sub1 = await harness.ask("Create the session plan", context);
			assert.equal(sub1.status, "done");

			const afterTurn1 = await harness.host.root(
				(rootCtx) => readActiveSessionPlan(rootCtx, harness.session),
				context,
			);
			assert.equal(afterTurn1.adopted, true);
			assert.equal(afterTurn1.revision, 1);
			assert.equal(hasIncompletePlanWork(afterTurn1), true);
			assert.deepEqual(nextActivePlanItem(afterTurn1), { step: "Implement worker", status: "in_progress" });

			// Optimistic revision conflict check via `SessionPlan.write`: stale `expectedRevision: 0` fails without clobbering.
			const conflictRes = await harness.host.root(async (rootCtx) => {
				const remote = await rootCtx.get(SessionPlan, { session: harness.session });
				return remote.write!({ markdown: "- [ ] Stale draft", expectedRevision: 0 }, rootCtx);
			}, context);
			assert.equal(conflictRes.ok, false);
			if (!conflictRes.ok) {
				assert.equal(conflictRes.conflict, true);
				assert.equal(conflictRes.current.revision, 1);
			}

			const staleReset = await harness.host.root(async (rootCtx) => {
				const remote = await rootCtx.get(SessionPlan, { session: harness.session });
				return remote.reset!({ expectedRevision: 0 }, rootCtx);
			}, context);
			assert.ok(!staleReset.ok && staleReset.conflict);
			assert.equal(staleReset.current.markdown, afterTurn1.markdown);

			// Count `PlanContextEntry` snapshots committed in the root conversation after Turn 1 (adopted mid-Turn 1 -> materialized on step 2!).
			const countContextSnapshots = async () => {
				const open = await harness.harness(context);
				const conv = await open.durable.conversation(conversationId(ROOT_CONVERSATION), context);
				const entries = await conv!.entries({ order: "ascending" }, 200, undefined, context);
				return entries.items.filter((e) => e.kind === PlanContextEntry.kind).length;
			};
			const snapshotsAfterTurn1 = await countContextSnapshots();
			assert.equal(snapshotsAfterTurn1, 1, "materializes exactly one PlanContextEntry after plan adoption");

			// Turn 2 (plan unchanged): must NOT append a duplicate `PlanContextEntry`, keeping prompt-cache prefix intact!
			harness.respond([() => fauxAssistantMessage("Continuing without mutating the plan.")]);
			const sub2 = await harness.ask("Status check without plan change", context);
			assert.equal(sub2.status, "done");
			assert.equal(
				await countContextSnapshots(),
				1,
				"unchanged plan across turns appends zero duplicate context entries",
			);

			// Turn 3: agent patches the plan (`tools.rcarmo__plan__patch`), opens and closes the pane, then step 2 sees the updated snapshot!

			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `const patched = await tools.rcarmo__plan__patch({
								patches: [
									{ operation: "update", index: 2, status: "completed" },
									{ operation: "update", match: "Ship tests", status: "in_progress" }
								]
							});
							await tools.rcarmo__plan__pane__open({});
							await tools.rcarmo__plan__pane__close({});
							return patched;`,
						}),
						{ stopReason: "toolUse" },
					),
				() => fauxAssistantMessage("Advanced to Ship tests."),
			]);
			const sub3 = await harness.host.root(async (rootCtx) => {
				const close = await rootCtx.get(PlanPaneClose, { session: harness.session });
				const received = Promise.withResolvers<void>();
				const requested = close.requested;
				assert.ok(requested);
				const watched = await requested.on(() => received.resolve(), rootCtx);
				try {
					const turn = await harness.ask("Advance the plan", context);
					let timeout: ReturnType<typeof setTimeout> | undefined;
					try {
						await Promise.race([
							received.promise,
							new Promise<never>((_, reject) => {
								timeout = setTimeout(() => reject(new Error("No live close event")), 2_000);
							}),
						]);
					} finally {
						clearTimeout(timeout);
					}
					return turn;
				} finally {
					await watched.stop();
					close.release();
				}
			}, context);
			assert.equal(sub3.status, "done");
			assert.equal(await countContextSnapshots(), 2, "materializes new snapshot when checklist changes");

			const finalPlan = await harness.host.root(
				(rootCtx) => readActiveSessionPlan(rootCtx, harness.session),
				context,
			);
			assert.equal(finalPlan.revision, 2);
			assert.deepEqual(finalPlan.plan, [
				{ step: "Audit contracts", status: "completed" },
				{ step: "Implement worker", status: "completed" },
				{ step: "Ship tests", status: "in_progress" },
			]);

			await test.test(
				"atomic submit validates permissions, revision and target, and admits each request once",
				async () => {
					const sender = await owner(server, context);
					const viewer = await person(
						server,
						{ name: "Plan reader", in: [harness.session], role: "viewer" },
						context,
					);
					const open = await harness.harness(context);
					const conv = (await open.durable.conversation(conversationId(ROOT_CONVERSATION), context))!;
					const baseArgs = { conversation: ROOT_CONVERSATION, expectedRevision: finalPlan.revision };
					const submit = (
						args: typeof baseArgs & { markdown?: string; requestId: string },
						principal: PiRoamPrincipal | null = sender,
					) =>
						harness.host.root(
							async (call) => {
								const plan = await call.get(SessionPlan, { session: harness.session });
								assert.ok(plan.submit);
								return plan.submit(args, call);
							},
							context,
							principal ? { principal } : undefined,
						);
					const current = () => harness.host.root((call) => readActiveSessionPlan(call, harness.session), context);
					const submission = (id: string) =>
						conv.commit((tx) => tx.submissionByRequest(conv.id, `rcarmo.plan:${sender.person}:${id}`), context);
					await harness.host.root(
						async (call) => {
							const plan = await call.get(SessionPlan, { session: harness.session });
							assert.deepEqual(await plan.readPlan?.({}, call), finalPlan);
							assert.equal(plan.submit, undefined);
							assert.equal(plan.write, undefined);
						},
						context,
						{ principal: viewer },
					);
					await assert.rejects(submit({ ...baseArgs, requestId: "non-person" }, null), /signed-in person/);
					for (const markdown of [undefined, "- [ ] Stale draft"]) {
						const rejected = await submit({
							...baseArgs,
							expectedRevision: finalPlan.revision - 1,
							...(markdown !== undefined ? { markdown } : {}),
							requestId: "stale",
						});
						assert.equal(rejected.ok, false);
						if (!rejected.ok) assert.deepEqual(rejected.current, finalPlan);
					}
					assert.equal(await submission("stale"), undefined);
					await assert.rejects(
						submit({
							...baseArgs,
							conversation: "999999" as ConversationKey,
							markdown: "- [ ] Must not be saved",
							requestId: "missing",
						}),
						/conversation .* does not exist/,
					);
					await assert.rejects(submit({ ...baseArgs, markdown: " ", requestId: "empty" }), /Plan is empty/);
					assert.equal(await submission("empty"), undefined);
					assert.deepEqual(await current(), finalPlan);

					const markdown = "- [-] Send this revision";
					const args = { ...baseArgs, markdown, requestId: "draft" };
					harness.respond([() => fauxAssistantMessage("Received the Plan draft.")]);
					const accepted = await submit(args);
					assert.ok(accepted.ok);
					assert.equal(accepted.plan.markdown, markdown);
					assert.equal(accepted.plan.revision, finalPlan.revision + 1);
					const stored = await submission("draft");
					assert.ok(stored);
					const done = await (await open.durable.submission(stored.id, context))!.wait(context);
					assert.equal(done.status, "done");
					const entries = await conv.entries({ order: "descending" }, 20, undefined, context);
					const sent = entries.items.find((entry) => entry.id === done.entry);
					assert.ok(
						sent?.model?.some(
							(message) =>
								message.role === "user" &&
								(typeof message.content === "string"
									? message.content.includes(buildPlanSubmissionPrompt(markdown))
									: message.content.some(
											(part) =>
												part.type === "text" && part.text.includes(buildPlanSubmissionPrompt(markdown)),
										)),
						),
					);
					assert.deepEqual(
						await submit(args),
						accepted,
						"a retry with the old revision has already been accepted",
					);
					assert.equal((await submission("draft"))?.id, stored.id);
					assert.deepEqual(await current(), accepted.plan);

					harness.respond([() => fauxAssistantMessage("Received the saved Plan.")]);
					const viewOnly = await submit({
						...baseArgs,
						expectedRevision: accepted.plan.revision,
						requestId: "read",
					});
					assert.deepEqual(viewOnly, accepted, "sending an adopted plan leaves its revision intact");
					const sentSaved = await submission("read");
					assert.ok(sentSaved);
					assert.equal(
						(await (await open.durable.submission(sentSaved.id, context))!.wait(context)).status,
						"done",
					);
				},
			);

			assert.deepEqual(harness.errors, []);
			assert.deepEqual(server.errors, []);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
	}
});
