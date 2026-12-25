import type { SessionId } from "@earendil-works/pi-roam/v1";
import { namedContext, useRegistry } from "@earendil-works/pi-roam/v1/web";
import type { SessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import type { PaneId } from "@earendil-works/pi-roam/v1/web/layout";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";

// The provider itself is internal to Pi Roam 1.11. Use its named context for isolated areas.
export const TestSessionTabsProvider = namedContext<SessionTabs | undefined>(
	"pi.coding.session-tabs",
	undefined,
).Provider;
const noOp = () => {};

export function sidePaneId(part: string, piece: readonly string[] = []): PaneId {
	return `side:${[part, ...piece.map(encodeURIComponent)].join("/")}` as PaneId;
}

export function tabArea(shown: PaneId, background: readonly PaneId[], nonClosable: readonly PaneId[] = []) {
	const closed: (readonly PaneId[])[] = [];
	const tabs: SessionTabs = {
		views: [shown, ...background].map((pane) => ({
			pane,
			kind: "part",
			title: pane,
			icon: undefined,
			unseen: false,
			closable: !nonClosable.includes(pane),
			pending: false,
			shown: pane === shown,
		})),
		shown,
		show: noOp,
		close: (panes) => closed.push(panes),
		keep: noOp,
		entries: [],
		things: { kind: "ready", rows: [] },
		open: noOp,
		make: undefined,
		area: { current: null },
	};
	return { tabs, closed };
}

export function TabNameReporters({
	tabs,
	part,
	session,
	pieces,
}: {
	readonly tabs: SessionTabs;
	readonly part: string;
	readonly session: SessionId;
	readonly pieces: readonly (readonly string[])[];
}) {
	const parts = useRegistry(SessionParts);
	const side = parts?.find((entry) => entry.part === part);
	const Report = side?.slot === "side" ? side.tabName : undefined;
	if (!Report) return null;
	return (
		<TestSessionTabsProvider value={tabs}>
			{pieces.map((piece) => (
				<Report key={JSON.stringify(piece)} onName={noOp} piece={piece} session={session} />
			))}
		</TestSessionTabsProvider>
	);
}
