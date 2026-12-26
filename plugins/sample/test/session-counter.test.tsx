import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as ctx, defineFacet, type ThingId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, targetPath } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { type AppProps, appView, HostedView, navigate, PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import type { PaneId } from "@earendil-works/pi-roam/v1/web/layout";
import { waitFor } from "@testing-library/dom";
import { TestSessionTabsProvider, tabArea } from "../../../shared/pane-close/test/tabs.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { type CounterId, CounterKind, CounterTabClose, CounterView } from "../contract.ts";
import { SampleIcon } from "../icon.tsx";
import { messages } from "../messages.ts";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const session = ids.session("counter-session");
const elsewhere = ids.session("elsewhere");
const counter = ids.thing("counter", CounterKind);
const neighbor = ids.thing("neighbor", CounterKind);
const inherited = ids.thing("above", CounterKind);
const counterRow = (thing: CounterId, name: string) => ({ thing, kind: CounterKind.name, name, ticks: ["read"] });
const app = { kind: "app", app: CodingApp } as const;
const beside = (thing: CounterId, workspace = session) =>
	targetPath([pi, workspace], { kind: "workspace", workspace }, app, [thing]);
const detached = targetPath([pi, session], { kind: "thing", workspace: session, thing: counter });

// Stand in for Coding's area only, without booting its rail, models or transcript. HostedView still supplies real Thing props.
function TestArea({ route }: AppProps<ThingId | undefined>) {
	const id = route.value;
	const pane = `thing:${id}` as PaneId;
	const { tabs } = tabArea(pane, []);
	return (
		<>
			<p>Conversation</p>
			{id && (
				<TestSessionTabsProvider
					value={{
						...tabs,
						views: tabs.views.map((tab) => ({ ...tab, kind: "thing" })),
						close: (ids) => {
							if (ids.includes(pane)) route.replace(undefined);
						},
					}}
				>
					<HostedView
						piece={[]}
						onPiece={() => {}}
						view={CounterView}
						target={{ kind: "thing", workspace: id === inherited ? pi : session, thing: id }}
					/>
				</TestSessionTabsProvider>
			)}
		</>
	);
}

const codingStandIn = defineFacet((_host, self) =>
	appView(self, {
		id: CodingApp,
		title: messages.message("kindTitle"),
		icon: SampleIcon,
		component: TestArea,
		route: {
			parse: (piece) => ({ value: piece[0] as ThingId | undefined, inner: [] }),
			format: (id) => (id ? [id] : []),
		},
	}),
);
function Page() {
	return <PageView current page={usePageView()} />;
}

async function mount(t: TestContext, canSend = true) {
	const count = standInValue<number>(2);
	let emit: ((target: { thing: CounterId }) => void) | undefined;
	const page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [counterRow(inherited, "Above")],
				children: [
					{
						workspace: session,
						kind: SessionWorkspace.name,
						name: "Session",
						things: [counterRow(counter, "Visits"), counterRow(neighbor, "Other")],
					},
					{ workspace: elsewhere, kind: SessionWorkspace.name, name: "Other session" },
				],
			},
			builtIns: ["things", "preferences", "sessions", "transcript", "mentions"],
			facets: [
				{ name: "pi.coding", facet: codingStandIn },
				{ name: "rcarmo.sample", facet: web },
			],
			address: beside(counter),
			serve: [
				standIn(CounterKind, ({ self }) => ({ count: () => count.watch(self), increment: async () => null })),
				sendStandIn(session, undefined, canSend),
				{
					session,
					serve: (host) =>
						host.serve(
							CounterTabClose,
							(_params, _principal, _admitted, self) => {
								const event = self.events<{ thing: CounterId }>();
								emit = (target) => event.emit(target);
								return { requested: () => event };
							},
							{ admit: () => constant(allow({ granted: ["read"] })) },
						),
				},
			],
		},
		ctx,
	);
	t.after(() => page.close(ctx));
	page.render(<Page />);
	return { page, count, emit: (thing: CounterId) => emit?.({ thing }) };
}

it("snapshots only the visible counter and keeps Send out of inherited and detached views", async (test) => {
	const { page, count } = await mount(test);
	await page.user.click(await page.screen.findByRole("button", { name: "Send to Agent" }));
	await page.screen.findByRole("dialog", { name: "Send to Agent" });
	assert.equal(page.screen.queryByRole("button", { name: "+1" }), null, "Read did not gain Write");
	assert.equal(document.querySelector("[data-pane-send-preview]")?.textContent, "Visits\nCount: 2");
	count.set(3);
	await page.screen.findByText("3");
	assert.equal(document.querySelector("[data-pane-send-preview]")?.textContent, "Visits\nCount: 2");
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog", { name: "Send to Agent" })));
	await waitFor(() =>
		assert.ok(document.activeElement === page.screen.getByRole("button", { name: "Send to Agent" })),
	);
	for (const path of [beside(inherited), beside(counter, elsewhere), detached]) {
		navigate(path);
		await waitFor(() => {
			assert.ok(document.querySelector("[data-counter-count]"));
			assert.ok(!page.screen.queryByRole("button", { name: "Send to Agent" }));
		});
	}
});

it("closes only the requested Thing, leaves the conversation, and can reopen the same counter", async (test) => {
	const { page, emit } = await mount(test, false);
	await page.screen.findByText("2");
	assert.equal(page.screen.queryByRole("button", { name: "Send to Agent" }), null, "no conversation Send grant");
	emit(neighbor);
	assert.ok(document.querySelector("[data-counter-count]"));
	for (let i = 0; i < 2; i++) {
		await waitFor(() => {
			emit(counter);
			assert.ok(!document.querySelector("[data-counter-count]"));
		});
		assert.ok(page.screen.getByText("Conversation"));
		navigate(beside(counter));
		await page.screen.findByText("2");
	}
});
