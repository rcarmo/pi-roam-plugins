// Web facet for `rcarmo.kanban`: registers the splittable `Kanban` session side-pane
// (`~side/rcarmo.kanban.pane[/<machine>/<path…>]`) and the `Open kanban board` command.
// Does NOT register a generic `.md` FileViewer so plain Markdown keeps its native Files viewer.

import { contribute, defineFacet, lastName, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckRow,
	type Command,
	command,
	Recommended,
	thingPage,
	useCommand,
	useEvents,
	useHeld,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	type SidePartProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { unprotectedSidePaneIds } from "../../shared/pane-close/protection.ts";
import { ThingEditorTabName } from "../../shared/thing-editor/picker.web.tsx";
import { isThingSpot } from "../../shared/thing-editor/target.ts";
import {
	KANBAN_SWITCHES,
	KanbanBoardKind,
	KanbanBoardView,
	type KanbanCloseTarget,
	KanbanPaneClose,
	KanbanToolsKind,
	messages,
} from "./contract.ts";
import { KanbanPane, type KanbanPaneSpot, kanbanPaneKey, kanbanPaneRoute } from "./contract.web.ts";
import { KanbanIcon } from "./icon.tsx";
import { KanbanSidePaneView } from "./kanban-view.tsx";
import { navigationCommands } from "./navigation-keys.ts";
import { kanbanPlugin } from "./plugin.ts";
import { KANBAN_THING_READ, KanbanThingScreen, KanbanThingSurface } from "./thing.web.tsx";

export { KanbanIcon } from "./icon.tsx";
export { KanbanBoardEditor } from "./kanban-view.tsx";

export function KanbanSidePane(props: SidePartProps<KanbanPaneSpot | undefined>) {
	return <KanbanSidePaneView {...props} ThingSurface={KanbanThingSurface} />;
}

const CLOSE_READ = [] as const;
const handledByArea = new WeakMap<object, { id: number; at: number }>();

function matchesCloseTarget(piece: readonly string[], target: KanbanCloseTarget): boolean {
	const spot = kanbanPaneRoute.parse(piece)?.value;
	return Boolean(spot && !isThingSpot(spot) && spot.machine === target.machine && spot.path === target.path);
}

export function KanbanPaneCloseWatcher({
	session,
	value: spot,
	onName,
}: {
	readonly session: SessionId;
	readonly value?: KanbanPaneSpot;
	readonly onName?: (name: string | undefined) => void;
}) {
	const tabs = useSessionTabs();
	const hold = useHeld(KanbanPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, ({ value, at }) => {
		if (!tabs) return;
		const handled = handledByArea.get(tabs.area);
		if (handled?.id === value.id && handled.at === at) return;
		handledByArea.set(tabs.area, { id: value.id, at });
		const { target, board } = value;
		const ids = closableSidePaneIds(
			tabs.views,
			KanbanPane.part,
			board !== undefined
				? (piece) => {
						const spot = kanbanPaneRoute.parse(piece)?.value;
						return isThingSpot(spot) && spot.thing === board;
					}
				: target === undefined
					? undefined
					: (piece) => matchesCloseTarget(piece, target),
		);
		const clean = unprotectedSidePaneIds(tabs.area, ids, KanbanPane.part, (piece) => {
			const parsed = kanbanPaneRoute.parse(piece);
			return parsed && kanbanPaneKey(parsed.value);
		});
		if (clean.length > 0) tabs.close(clean);
	});
	return isThingSpot(spot) && onName ? (
		<ThingEditorTabName fallback="Kanban board" workspace={session} spot={spot} onName={onName} />
	) : null;
}

export const OpenKanbanPaneCommand: Command = {
	id: kanbanPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: KanbanIcon,
};

function KanbanSessionCommands({ open }: SideCommandsProps<KanbanPaneSpot | undefined>) {
	useCommand(OpenKanbanPaneCommand, () => open(undefined));
	return null;
}

const KANBAN_PART: SessionPart = sidePart({
	token: KanbanPane,
	title: messages.message("paneTitle"),
	icon: KanbanIcon,
	component: KanbanSidePane,
	tabName: KanbanPaneCloseWatcher,
	route: kanbanPaneRoute,
	tabs: "each",
	keepMounted: true,
	tabTitle: (spot) => (spot && !isThingSpot(spot) ? lastName(spot.path) || spot.path : undefined),
	opens: "menu",
	commands: KanbanSessionCommands,
});

export default defineFacet((host, self) => {
	self.contribute(Translations, messages.translations);
	thingPage(self, KanbanBoardKind, {
		title: messages.message("kindTitle"),
		icon: KanbanIcon,
		views: [
			{
				id: KanbanBoardView,
				area: "main",
				title: messages.message("kindTitle"),
				component: KanbanThingScreen,
				read: KANBAN_THING_READ,
				keepMounted: true,
			},
		],
	});
	thingMention(self, KanbanBoardKind, { title: messages.message("kindTitle"), icon: KanbanIcon });
	self.contribute(Recommended, [
		{ place: SessionWorkspace, kinds: [KanbanBoardKind] },
		{ place: Project, kinds: [KanbanBoardKind] },
	]);
	contribute(host, kanbanPlugin.id("session-parts"), (partSelf) => {
		partSelf.contribute(SessionParts, [KANBAN_PART]);
	});
	command(self, OpenKanbanPaneCommand);
	for (const binding of Object.values(navigationCommands)) command(self, binding);
	switchesPage(self, KanbanToolsKind, {
		makeRow: CheckRow,
		title: messages.message("toolsKindTitle"),
		icon: KanbanIcon,
		note: messages.message("toolsKindNote"),
		hiddenLine: messages.message("toolsHiddenLine"),
		switches: KANBAN_SWITCHES,
		labels: {
			read: { label: messages.message("switchRead"), line: messages.message("switchReadLine") },
			change: { label: messages.message("switchChange"), line: messages.message("switchChangeLine") },
			open: { label: messages.message("switchOpen"), line: messages.message("switchOpenLine") },
			close: { label: messages.message("switchClose"), line: messages.message("switchCloseLine") },
			guide: { label: messages.message("switchGuide"), line: messages.message("switchGuideLine") },
		},
	});
});
