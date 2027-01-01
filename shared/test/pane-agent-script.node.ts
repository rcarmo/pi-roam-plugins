import assert from "node:assert/strict";
import { type Context, idOf, sessionOf, ThingsList, until, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner,
	ROOT_CONVERSATION,
	type TestServer,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-roam/v1/worker";

/** Script the server's real session worker, not testHarness's isolated worker: Shows must reach the browser. */
export async function paneAgentScript(
	server: TestServer,
	workspace: WorkspaceId,
	steps: readonly string[],
	context: Context,
	previousAnswers = 0,
) {
	const session = sessionOf(workspace);
	const by = await owner(server, context);
	const model = {
		provider: await testModelProvider(
			server,
			{
				workspace,
				by,
				script: [
					// The fixture provider indexes the script by prior assistant messages in this conversation.
					...Array.from({ length: previousAnswers }, () => "Already answered."),
					...steps.flatMap((code, index) => [
						callAnswer(CODEMODE_TOOL_NAME, { code }),
						`Pane agent step ${index + 1} finished.`,
					]),
				],
			},
			context,
		),
		model: ids.model("faux-1"),
		thinking: "off" as const,
	};
	const admin = await server.client(by, context);
	await admin.root(async (ctx) => {
		const agents = await ctx.get(ThingsList, { workspace, kind: AgentKind.name, from: "" });
		const { rows } = await until(agents.list, (value) => value.rows.length === 1, within("pane agent", ctx));
		const thing = idOf(AgentKind, rows[0]!);
		assert.ok(thing);
		const agent = await ctx.get(AgentKind.contract, { workspace, thing });
		assert.ok(agent.setModel);
		await agent.setModel({ model }, ctx);
		await agent.setModel({ conversation: ROOT_CONVERSATION, model }, ctx);
	}, context);
	return (index: number) =>
		admin.root(async (ctx) => {
			const feed = await ctx.get(AgentConversation, { session, conversation: ROOT_CONVERSATION });
			assert.ok(feed.submit);
			await feed.submit(
				{ parts: [`Exercise pane step ${index + 1}`], whenBusy: "followUp", requestId: `pane-step-${index + 1}` },
				ctx,
			);
		}, context);
}
