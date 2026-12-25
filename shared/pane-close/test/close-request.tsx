import assert from "node:assert/strict";
import type { MockTracker } from "node:test";
import {
	allow,
	type Contract,
	constant,
	BACKGROUND_CONTEXT as context,
	deny,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandInsOptions, pageStandIns, type StandIn } from "@earendil-works/pi-roam/v1/testing/page";
import { useHeld } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { useEffect, useState } from "react";
import { sidePaneId, TabNameReporters, tabArea } from "./tabs.tsx";

export function closeTabFixture(part: string) {
	const bare = sidePaneId(part);
	const routed = sidePaneId(part, ["background/route", "detail"]);
	const locked = sidePaneId(part, ["locked"]);
	const similar = sidePaneId(`${part}-other`, ["route"]);
	return {
		...tabArea(similar, [bare, locked, sidePaneId("rcarmo.other.pane"), routed], [locked]),
		expected: [bare, routed],
	};
}

export function CloseReady({ contract, session }: { readonly contract: Contract; readonly session: SessionId }) {
	const hold = useHeld(contract, { session }, []);
	const [ready, setReady] = useState(false);
	// Let the preceding reporters commit their passive useEvents subscriptions before emitting.
	useEffect(() => setReady(hold.kind === "ready"), [hold.kind]);
	return <span data-close-ready={ready ? session : undefined} hidden />;
}

export function closePage(
	sessions: readonly SessionId[],
	facet: NonNullable<PageStandInsOptions["facets"]>[number],
	serve: readonly StandIn[],
	shortcutFor?: string,
) {
	return pageStandIns(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "This Pi",
				children: sessions.map((workspace) => ({
					workspace,
					kind: ids.kind("pi.sessions.session"),
					name: workspace,
				})),
			},
			serve: [
				{
					serve: (host) => {
						host.serve(
							PiKeys,
							() => ({
								keys: constant(shortcutFor ? { [shortcutFor]: { add: ["alt+shift+q"] } } : {}),
								admin: constant({}),
							}),
							{
								admit: (_params, principal) =>
									constant(
										principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
									),
							},
						);
					},
				},
				...serve,
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [facet],
		},
		context,
	);
}

// Exercise the real registered reporters even though no pane body is mounted.
export async function assertCloseReporters<T>({
	contract,
	facet,
	part,
	serve,
	request,
	dedup,
}: {
	readonly contract: Contract;
	readonly facet: NonNullable<PageStandInsOptions["facets"]>[number]["facet"];
	readonly part: string;
	readonly serve: (host: Parameters<StandIn["serve"]>[0], setEmit: (emit: (value: T) => void) => void) => void;
	readonly request: T;
	readonly dedup?: { readonly mock: MockTracker; readonly nextId: T };
}) {
	const session = ids.session("close-primary");
	const otherSession = ids.session("close-other");
	const left = closeTabFixture(part);
	const rightId = sidePaneId(part, ["right"]);
	const right = tabArea(rightId, []);
	const otherId = sidePaneId(part, ["other"]);
	const other = tabArea(otherId, []);
	const lockedId = sidePaneId(part, ["not-closable"]);
	const locked = tabArea(lockedId, [], [lockedId]);
	const emits = new Map<SessionId, (value: T) => void>();
	const page = await closePage(
		[session, otherSession],
		{ name: part.slice(0, part.lastIndexOf(".")), facet },
		[session, otherSession].map((id) => ({
			session: id,
			serve: (host) => serve(host, (emit) => emits.set(id, emit)),
		})),
	);
	try {
		const pieces = dedup ? [[], ["background/route", "detail"]] : [[]];
		page.render(
			<>
				<TabNameReporters part={part} pieces={pieces} session={session} tabs={left.tabs} />
				<TabNameReporters part={part} pieces={pieces} session={session} tabs={right.tabs} />
				<TabNameReporters part={part} pieces={pieces} session={session} tabs={locked.tabs} />
				<TabNameReporters part={part} pieces={pieces} session={otherSession} tabs={other.tabs} />
				<CloseReady contract={contract} session={session} />
				<CloseReady contract={contract} session={otherSession} />
			</>,
		);
		await waitFor(() => assert.equal(document.querySelectorAll("[data-close-ready]").length, 2));
		assert.deepEqual([left.closed, right.closed, locked.closed, other.closed], [[], [], [], []]);

		const emit = emits.get(session);
		const emitOther = emits.get(otherSession);
		assert.ok(emit);
		assert.ok(emitOther);
		const stamp = Date.now();
		const dispatch = (value: T, at: number) => {
			const clock = dedup?.mock.method(Date, "now", () => at);
			try {
				emit(value);
			} finally {
				clock?.mock.restore();
			}
		};
		dispatch(request, stamp);
		await waitFor(
			() => {
				assert.deepEqual(left.closed, [left.expected]);
				assert.deepEqual(right.closed, [[rightId]]);
			},
			{ timeout: 1000 },
		);
		assert.deepEqual(other.closed, []);

		if (dedup) {
			dispatch(request, stamp); // Same ID and timestamp, including across reporters in the same area.
			dispatch(request, stamp + 1); // Same ID alone must not suppress a new request.
			dispatch(dedup.nextId, stamp + 1); // Same timestamp alone must not suppress a new request.
			await waitFor(() => {
				assert.deepEqual(left.closed, [left.expected, left.expected, left.expected]);
				assert.deepEqual(right.closed, [[rightId], [rightId], [rightId]]);
			});
			assert.deepEqual(other.closed, []);
		}

		emitOther(request);
		await waitFor(() => assert.deepEqual(other.closed, [[otherId]]));
		assert.equal(left.closed.length, dedup ? 3 : 1);
		assert.equal(right.closed.length, dedup ? 3 : 1);
		assert.deepEqual(locked.closed, []);
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
}
