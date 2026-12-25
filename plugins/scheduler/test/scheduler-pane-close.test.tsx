import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, type SessionId } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import type { StandIn } from "@earendil-works/pi-roam/v1/testing/page";
import { CommandScope, useCommandKeys, useHostedRoute } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { CloseReady, closePage, closeTabFixture } from "../../../shared/pane-close/test/close-request.tsx";
import { TestSessionTabsProvider } from "../../../shared/pane-close/test/tabs.tsx";
import { SchedulerService } from "../contract.ts";
import { SchedulerPane, schedulerPaneRoute } from "../contract.web.ts";
import { SchedulerPaneClose } from "../pane-close.ts";
import web, { CloseSchedulerPaneCommand, SchedulerSidePane } from "../web.tsx";

const piece: readonly string[] = [];
const noOp = () => {};

function MountedScheduler({ session }: { readonly session: SessionId }) {
	const route = useHostedRoute(schedulerPaneRoute, piece, noOp);
	return <SchedulerSidePane conversation={ROOT_CONVERSATION} route={route} session={session} />;
}

function FocusTarget() {
	const keys = useCommandKeys(CloseSchedulerPaneCommand);
	return (
		<button data-close-keys={keys} type="button">
			Focus Scheduler area
		</button>
	);
}

it("runs Scheduler's command and event only in the mounted pane and requesting session", async () => {
	const session = ids.session("scheduler-close");
	const otherSession = ids.session("scheduler-close-other");
	const active = closeTabFixture(SchedulerPane.part);
	const other = closeTabFixture(SchedulerPane.part);
	const emits = new Map<SessionId, () => void>();
	const page = await closePage(
		[session, otherSession],
		{ name: "rcarmo.scheduler", facet: web },
		[
			{
				serve: (host) =>
					host.serve(
						SchedulerService,
						() => {
							throw new Error("Not used");
						},
						{
							admit: () => constant(deny("Only close requests are served by this fixture")),
						},
					),
			},
			...[session, otherSession].map((id) => ({
				session: id,
				serve: (host: Parameters<StandIn["serve"]>[0]) =>
					host.serve(
						SchedulerPaneClose,
						(_params, _principal, _admitted, self) => {
							const event = self.events<Record<string, never>>();
							emits.set(id, () => event.emit({}));
							return { requested: () => event };
						},
						{ admit: () => constant(allow({ granted: ["read"] })) },
					),
			})),
		],
		CloseSchedulerPaneCommand.id,
	);
	try {
		const render = (mounted: boolean) =>
			page.render(
				<>
					<TestSessionTabsProvider value={active.tabs}>
						<CommandScope>
							<FocusTarget />
							{mounted ? <MountedScheduler session={session} /> : null}
						</CommandScope>
					</TestSessionTabsProvider>
					<TestSessionTabsProvider value={other.tabs}>
						<CommandScope>
							<MountedScheduler session={otherSession} />
						</CommandScope>
					</TestSessionTabsProvider>
					<CloseReady contract={SchedulerPaneClose} session={session} />
					<CloseReady contract={SchedulerPaneClose} session={otherSession} />
				</>,
			);
		render(true);
		await waitFor(() => assert.equal(document.querySelectorAll("[data-close-ready]").length, 2));
		const focus = page.screen.getByRole("button", { name: "Focus Scheduler area" });
		await waitFor(() => assert.ok(focus.hasAttribute("data-close-keys")));
		assert.deepEqual([active.closed, other.closed], [[], []]);

		const emit = emits.get(session);
		const emitOther = emits.get(otherSession);
		assert.ok(emit);
		assert.ok(emitOther);
		emit();
		await waitFor(() => assert.deepEqual(active.closed, [active.expected]));
		assert.deepEqual(other.closed, []);

		await page.user.click(focus);
		await page.user.keyboard("{Alt>}{Shift>}Q{/Shift}{/Alt}");
		assert.deepEqual(active.closed, [active.expected, active.expected]);
		assert.deepEqual(other.closed, []);

		render(false);
		await page.user.click(focus);
		await page.user.keyboard("{Alt>}{Shift>}Q{/Shift}{/Alt}");
		emit();
		emitOther();
		await waitFor(() => assert.deepEqual(other.closed, [other.expected]));
		assert.deepEqual(active.closed, [active.expected, active.expected]);
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
});
