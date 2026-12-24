import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { namedContext } from "@earendil-works/pi-roam/v1/web";
import type { SessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import type { PaneId } from "@earendil-works/pi-roam/v1/web/layout";
import { waitFor } from "@testing-library/dom";
import { PortainerPaneClose } from "../contract.ts";
import { PortainerPane } from "../contract.web.ts";
import { PortainerPaneCloseWatcher } from "../web.tsx";

it("closes only closable Portainer tabs, including background tabs, once per request", async () => {
	const session = ids.session("portainer-close");
	const report = namedContext<SessionTabs | undefined>("pi.coding.session-tabs", undefined);
	const prefix = `side:${PortainerPane.part}`;
	const pane = prefix as PaneId;
	const background = `${prefix}/conversation` as PaneId;
	const unclosable = `${prefix}/preview` as PaneId;
	const unrelated = `${prefix}-other` as PaneId;
	const closed: (readonly PaneId[])[] = [];
	const noop = () => {};
	const tabs: SessionTabs = {
		views: [pane, background, unclosable, unrelated].map((id) => ({
			pane: id,
			kind: "part",
			title: id,
			icon: undefined,
			unseen: false,
			closable: id !== unclosable,
			pending: false,
			shown: id === unrelated,
		})),
		shown: unrelated,
		show: noop,
		close: (panes) => closed.push(panes),
		keep: noop,
		entries: [],
		things: { kind: "ready", rows: [] },
		open: noop,
		make: undefined,
		area: { current: null },
	};

	let emit: ((value: { id: number }) => void) | undefined;
	const page = await pageStandIns(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "This Pi",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Portainer tabs" }],
			},
			serve: [
				{
					session,
					serve: (host) =>
						host.serve(
							PortainerPaneClose,
							(_params, _principal, _admitted, self) => {
								const event = self.events<{ id: number }>();
								emit = (value) => event.emit(value);
								return { requested: () => event };
							},
							{ admit: () => constant(allow({ granted: ["read"] })) },
						),
				},
			],
			address: "/",
		},
		context,
	);
	try {
		page.render(
			<report.Provider value={tabs}>
				<PortainerPaneCloseWatcher session={session} />
				<PortainerPaneCloseWatcher session={session} />
			</report.Provider>,
		);
		await waitFor(() => {
			assert.ok(emit);
			if (closed.length === 0) emit({ id: 1 });
			assert.deepEqual(closed, [[pane, background]]);
		});
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
});
