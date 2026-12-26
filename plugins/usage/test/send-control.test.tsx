import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx, PluginError, type Static } from "@earendil-works/pi-roam/v1";
import { AgentConversation, type Send } from "@earendil-works/pi-roam/v1/sessions";
import { ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHeld } from "@earendil-works/pi-roam/v1/web";
import { fireEvent, waitFor } from "@testing-library/dom";
import { SendToAgent } from "../../../shared/send-to-agent/send-to-agent.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { messages } from "../messages.ts";

const session = ids.session("send-tabs");
const target = { session, conversation: ROOT_CONVERSATION };
const title = "Send to Agent";

async function setup(test: TestContext, submit?: Parameters<typeof sendStandIn>[1], canSend = true) {
	const page = await pageStandIns(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Sample" }],
			},
			serve: [sendStandIn(session, submit, canSend)],
			builtIns: ["things", "chrome", "commands", "sessions", "layout"],
			viewport: PHONE,
			colorScheme: "dark",
		},
		ctx,
	);
	test.after(() => page.close(ctx));
	return page;
}

it("previews one bounded snapshot, sends a follow-up as the person and posts chat without starting a turn", async (test) => {
	const calls: Static<typeof Send>[] = [];
	const page = await setup(test, (args, conversation) => {
		assert.equal(conversation, ROOT_CONVERSATION);
		calls.push(args);
	});
	let shown = `snapshot <sender> & ${"x".repeat(4200)} omitted`;
	page.render(<SendToAgent target={target} source="Usage" context={() => shown} t={messages} />);
	const button = await page.screen.findByRole("button", { name: title });
	await page.user.click(button);
	await page.screen.findByRole("dialog", { name: title });
	const preview = document.querySelector("[data-pane-send-preview]")?.textContent;
	assert.equal(preview, shown.slice(0, 4000));
	assert.ok(page.screen.getByText("Only the excerpt shown will be sent."));
	shown = "new readings";
	assert.equal(calls.length, 0);
	const note = page.screen.getByLabelText("Optional note");
	await page.user.type(note, "What changed?");
	fireEvent.keyDown(note, { key: "Enter", ctrlKey: true, isComposing: true });
	assert.equal(calls.length, 0);
	fireEvent.keyDown(note, { key: "Enter", ctrlKey: true });
	await waitFor(() => assert.equal(calls.length, 1));
	assert.equal(calls[0].to, "agent");
	assert.equal(calls[0].whenBusy, "followUp");
	assert.equal(calls[0].parts.length, 1);
	const sent = String(calls[0].parts[0]);
	assert.match(sent, /What changed\?$/);
	assert.doesNotMatch(sent, /<sender>|omitted|new readings/);
	assert.deepEqual(JSON.parse(sent.split("\n")[1]), { source: "Usage", context: preview });
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
	await page.user.click(button);
	await page.user.click(await page.screen.findByRole("button", { name: "Post to chat" }));
	await waitFor(() => assert.equal(calls.length, 2));
	assert.equal(calls[1].to, "people");
	assert.notEqual(calls[0].requestId, calls[1].requestId);
	assert.match(String(calls[1].parts[0]), /new readings/);
});

it("keeps a refused preview and deduplicates retries, including rapid submissions", async (test) => {
	const calls: Static<typeof Send>[] = [];
	const pending = Promise.withResolvers<void>();
	const page = await setup(test, async (args) => {
		calls.push(args);
		if (calls.length === 1) throw new PluginError("rcarmo.usage.refused", "Refused");
		await pending.promise;
	});
	page.render(<SendToAgent target={target} source="Usage" context="5 totals" t={messages} compact />);
	await page.user.click(await page.screen.findByRole("button", { name: title }));
	const note = await page.screen.findByLabelText("Optional note");
	await page.user.type(note, "Retry this");
	const send = page.screen.getByRole("button", { name: "Send" });
	await page.user.click(send);
	await page.screen.findByText(/Refused/);
	assert.equal((note as HTMLTextAreaElement).value, "Retry this");
	await page.user.click(send);
	await waitFor(() => assert.equal(calls.length, 2));
	assert.equal(calls[1].requestId, calls[0].requestId);
	fireEvent.keyDown(note, { key: "Enter", ctrlKey: true });
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
	await page.user.click(page.screen.getByRole("button", { name: title }));
	await page.screen.findByRole("dialog");
	pending.resolve();
	await waitFor(() => assert.equal(calls.length, 2));
	assert.ok(page.screen.getByRole("dialog"));
});

it("drops a preview when its source becomes disabled and limits chat to the main conversation", async (test) => {
	const calls: string[] = [];
	const page = await setup(test, (_, conversation) => {
		calls.push(conversation);
	});
	const render = (disabled: boolean) =>
		page.render(
			<SendToAgent
				t={messages}
				source="Usage"
				context="current"
				target={{ session, conversation: ids.conversation("2") }}
				disabled={disabled}
			/>,
		);
	render(false);
	await waitFor(() => assert.ok(!(page.screen.getByRole("button", { name: title }) as HTMLButtonElement).disabled));
	await page.user.click(page.screen.getByRole("button", { name: title }));
	await page.screen.findByRole("dialog");
	render(true);
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
	render(false);
	await waitFor(() => assert.ok(!(page.screen.getByRole("button", { name: title }) as HTMLButtonElement).disabled));
	await page.user.click(page.screen.getByRole("button", { name: title }));
	await page.screen.findByRole("dialog");
	assert.ok(!page.screen.queryByRole("button", { name: "Post to chat" }));
	await page.user.click(page.screen.getByRole("button", { name: "Send" }));
	await waitFor(() => assert.deepEqual(calls, ["2"]));
});

it("does not offer Send to readers or detached views", async (test) => {
	const page = await setup(test, undefined, false);
	function Observe() {
		const access = useHeld(AgentConversation, target, []);
		return <output>{access.kind}</output>;
	}
	page.render(
		<>
			<Observe />
			<SendToAgent source="Usage" t={messages} context="No session" />
			<SendToAgent target={target} t={messages} source="Usage" context="Reader" />
		</>,
	);
	await page.screen.findByText("ready");
	assert.ok(!page.screen.queryByRole("button", { name: title }));
});

it("does not reuse a selection or note after cancellation or a conversation switch", async (test) => {
	const sent: string[] = [];
	const page = await setup(test, (_, conversation) => {
		sent.push(conversation);
	});
	let selection: string | null = null;
	const render = (conversation = ROOT_CONVERSATION) =>
		page.render(
			<SendToAgent target={{ session, conversation }} source="Usage" context={() => selection} t={messages} />,
		);
	const open = async () => page.user.click(await page.screen.findByRole("button", { name: title }));
	render();
	await open();
	await page.screen.findByText("Select something to share, then reopen this preview.");
	assert.ok(!page.screen.queryByRole("button", { name: "Send" }));
	await page.user.keyboard("{Escape}");
	selection = "old selection";
	await open();
	await page.user.type(await page.screen.findByLabelText("Optional note"), "my note");
	render(ids.conversation("2"));
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
	selection = "current selection";
	await open();
	assert.equal(((await page.screen.findByLabelText("Optional note")) as HTMLTextAreaElement).value, "");
	assert.equal(document.querySelector("[data-pane-send-preview]")?.textContent, selection);
	await page.user.keyboard("{Escape}");
	assert.deepEqual(sent, []);
});
