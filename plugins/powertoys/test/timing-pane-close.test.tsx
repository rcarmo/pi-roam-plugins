import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type StandIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useCommandKeys, useHeld, useHostedRoute } from "@earendil-works/pi-roam/v1/web";
import { waitFor, within } from "@testing-library/dom";
import { closePage, closeTabFixture } from "../../../shared/pane-close/test/close-request.tsx";
import { TestSessionTabsProvider } from "../../../shared/pane-close/test/tabs.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { TimingPane, timingPaneRoute } from "../contract.web.ts";
import { SessionTiming, type TimingPage, type TimingTurn } from "../own.ts";
import web, { CloseTimingCommand, TimingSidePane } from "../web.tsx";

const piece: readonly string[] = [];
const noOp = () => {};
const emptyPage: TimingPage = { turns: [], firstEntry: null, more: false, live: false };

function TimingFixture({
	session,
	inspected = piece,
}: {
	readonly session: SessionId;
	readonly inspected?: readonly string[];
}) {
	const route = useHostedRoute(timingPaneRoute, inspected, noOp);
	const keys = useCommandKeys(CloseTimingCommand);
	const hold = useHeld(SessionTiming, { session }, ["timingCloseSeq"]);
	return (
		<>
			<button
				data-close-keys={keys}
				data-close-seq={hold.kind === "ready" ? hold.held.data.timingCloseSeq : undefined}
				type="button"
			>
				Focus Timing area
			</button>
			<TimingSidePane conversation={ROOT_CONVERSATION} route={route} session={session} />
		</>
	);
}

it("uses each Timing session's initial counter as a baseline, then closes matching tabs on an advance or command", async () => {
	const session = ids.session("timing-close");
	const otherSession = ids.session("timing-close-other");
	const local = closeTabFixture(TimingPane.part);
	const other = closeTabFixture(TimingPane.part);
	const primarySeq = standInValue<number>(6);
	const otherSeq = standInValue<number>(42);
	const serve = (id: SessionId, seq: typeof primarySeq): StandIn => ({
		session: id,
		serve: (host) =>
			host.serve(
				SessionTiming,
				(_params, _principal, _admitted, self) => ({
					pulse: () => constant(0),
					timingCloseSeq: () => seq.watch(self),
					timing: async () => emptyPage,
				}),
				{ admit: () => constant(allow({ granted: ["read"] })) },
			),
	});
	const page = await closePage(
		[session, otherSession],
		{ name: "rcarmo.powertoys", facet: web },
		[serve(session, primarySeq), serve(otherSession, otherSeq)],
		CloseTimingCommand.id,
	);
	try {
		const render = (id: SessionId, area: typeof local) =>
			page.render(
				<TestSessionTabsProvider value={area.tabs}>
					<TimingFixture session={id} />
				</TestSessionTabsProvider>,
			);
		const focusButton = () => page.screen.getByRole("button", { name: "Focus Timing area" });
		const pressClose = async () => {
			await waitFor(() => assert.ok(focusButton().hasAttribute("data-close-keys")));
			await page.user.click(focusButton());
			await page.user.keyboard("{Alt>}{Shift>}Q{/Shift}{/Alt}");
		};
		const waitForSeq = (seq: number) =>
			waitFor(() => {
				assert.equal(focusButton().getAttribute("data-close-seq"), String(seq));
				assert.equal(document.querySelectorAll('[data-timing-pane="ready"]').length, 1);
			});

		render(session, local);
		await waitForSeq(6);
		assert.deepEqual(local.closed, []);
		primarySeq.set(7);
		await waitFor(() => assert.deepEqual(local.closed, [local.expected]));
		await pressClose();
		assert.deepEqual(local.closed, [local.expected, local.expected]);

		render(otherSession, other);
		await waitForSeq(42);
		assert.deepEqual(other.closed, []);
		primarySeq.set(8);
		otherSeq.set(43);
		await waitFor(() => assert.deepEqual(other.closed, [other.expected]));
		assert.deepEqual(local.closed, [local.expected, local.expected]);

		render(session, local);
		await waitForSeq(8);
		await pressClose();
		assert.deepEqual(local.closed, [local.expected, local.expected, local.expected]);
		assert.deepEqual(other.closed, [other.expected]);
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
});

it("previews only the selected waterfall and sends to the pane's bound conversation", async () => {
	const session = ids.session("timing-send");
	const inspected = "2" as ConversationKey;
	const draft: TimingTurn = {
		id: "test-turn",
		number: 7,
		entry: 7,
		kind: "prompt",
		status: "done",
		statusDetail: "Private result",
		prompt: "Private prompt",
		received: 10,
		start: 10,
		end: 12,
		calls: [],
		tools: [],
		compactions: [],
		activities: [],
		waits: [],
		notes: [],
	};
	const received: { conversation: ConversationKey; text: string }[] = [];
	const page = await closePage([session], { name: "rcarmo.powertoys", facet: web }, [
		sendStandIn(session, (args, conversation) => {
			received.push({ conversation, text: String(args.parts[0]) });
		}),
		{
			session,
			serve: (host) =>
				host.serve(
					SessionTiming,
					() => ({
						pulse: () => constant(0),
						timingCloseSeq: () => constant(0),
						timing: async ({ conversation }): Promise<TimingPage> =>
							conversation === inspected ? { ...emptyPage, turns: [draft] } : emptyPage,
					}),
					{ admit: () => constant(allow({ granted: ["read"] })) },
				),
		},
	]);
	try {
		page.render(<TimingFixture session={session} />);
		const send = () => page.screen.getByRole<HTMLButtonElement>("button", { name: "Send to Agent" });
		await waitFor(() => assert.equal(send().disabled, true));
		page.render(<TimingFixture inspected={[inspected]} session={session} />);
		await waitFor(() => assert.equal(send().disabled, false));
		await page.user.click(send());
		const dialog = await page.screen.findByRole("dialog", { name: "Send to Agent" });
		const expected =
			"Timing for the other conversation selected in this pane.\nLoaded turns: 1 · model calls: 0 · tool calls: 0 · subagent runs: 0.\nLatest loaded turn: 1 · 2.00 s.";
		assert.equal(dialog.querySelector("[data-pane-send-preview]")?.textContent, expected);
		await page.user.click(within(dialog).getByRole("button", { name: /^Send$/ }));
		await waitFor(() => assert.equal(received[0]?.conversation, ROOT_CONVERSATION));
		assert.match(received[0]?.text ?? "", /Latest loaded turn: 1/);
		assert.doesNotMatch(received[0]?.text ?? "", /Private/);
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
});
