import { contribute, defineFacet, lastName, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { fileTypes } from "@earendil-works/pi-roam/v1/files";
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
import { fileViewer } from "@earendil-works/pi-roam/v1/web/files";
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
	MINDMAP_FILE_TYPES,
	MINDMAP_TOOL_SWITCHES,
	MindmapKind,
	MindmapPaneClose,
	type MindmapPaneCloseEvent,
	MindmapToolsKind,
	MindmapView,
	messages,
} from "./contract.ts";
import { MindmapPane, type MindmapPaneSpot, mindmapPaneKey, mindmapPaneRoute } from "./contract.web.ts";
import { useFilePreviewSession } from "./file-location.ts";
import { MindmapFilePreview } from "./file-preview.tsx";
import { MindmapIcon } from "./icon.tsx";
import { MindmapSidePaneView } from "./mindmap-view.tsx";
import { navigationCommands } from "./navigation-keys.ts";
import { mindmapPlugin } from "./plugin.ts";
import { MINDMAP_THING_READ, MindmapThingScreen, MindmapThingSurface } from "./thing.web.tsx";

export { MindmapIcon } from "./icon.tsx";

export function MindmapSidePane(props: SidePartProps<MindmapPaneSpot | undefined>) {
	return <MindmapSidePaneView {...props} ThingSurface={MindmapThingSurface} />;
}

const CLOSE_READ = [] as const;
const handledByArea = new WeakMap<object, { id: number; at: number }>();

function matchesCloseTarget(piece: readonly string[], event: MindmapPaneCloseEvent): boolean {
	const spot = mindmapPaneRoute.parse(piece)?.value;
	if (event.map !== undefined) return isThingSpot(spot) && spot.thing === event.map;
	if (!spot || isThingSpot(spot)) return false;
	if (event.machine !== undefined && spot.machine !== event.machine) return false;
	if (event.path !== undefined && spot.path !== event.path) return false;
	return true;
}

export function MindmapPaneCloseWatcher({
	session,
	value: spot,
	onName,
}: {
	readonly session: SessionId;
	readonly value?: MindmapPaneSpot;
	readonly onName?: (name: string | undefined) => void;
}) {
	const tabs = useSessionTabs();
	const hold = useHeld(MindmapPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, ({ value, at }) => {
		if (!tabs) return;
		const handled = handledByArea.get(tabs.area);
		if (handled?.id === value.id && handled.at === at) return;
		handledByArea.set(tabs.area, { id: value.id, at });
		const targeted = value.machine !== undefined || value.path !== undefined || value.map !== undefined;
		const ids = closableSidePaneIds(
			tabs.views,
			MindmapPane.part,
			targeted ? (piece) => matchesCloseTarget(piece, value) : undefined,
		);
		const clean = unprotectedSidePaneIds(tabs.area, ids, MindmapPane.part, (piece) => {
			const parsed = mindmapPaneRoute.parse(piece);
			return parsed && mindmapPaneKey(parsed.value);
		});
		if (clean.length > 0) tabs.close(clean);
	});
	return isThingSpot(spot) && onName ? (
		<ThingEditorTabName fallback="Mind map" workspace={session} spot={spot} onName={onName} />
	) : null;
}

export const OpenMindmapPaneCommand: Command = {
	id: mindmapPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: MindmapIcon,
};

function MindmapSessionCommands({ open, session }: SideCommandsProps<MindmapPaneSpot | undefined>) {
	useFilePreviewSession(session);
	useCommand(OpenMindmapPaneCommand, () => {
		open(undefined);
	});
	return null;
}

const MINDMAP_PART: SessionPart = sidePart({
	token: MindmapPane,
	title: messages.message("paneTitle"),
	icon: MindmapIcon,
	component: MindmapSidePane,
	tabName: MindmapPaneCloseWatcher,
	route: mindmapPaneRoute,
	tabs: "each",
	keepMounted: true,
	opens: "menu",
	commands: MindmapSessionCommands,
	tabTitle: (spot) => (spot && !isThingSpot(spot) ? lastName(spot.path) || spot.path : undefined),
});

export default defineFacet((host, self) => {
	self.contribute(Translations, messages.translations);
	thingPage(self, MindmapKind, {
		title: messages.message("kindTitle"),
		icon: MindmapIcon,
		views: [
			{
				id: MindmapView,
				area: "main",
				title: messages.message("kindTitle"),
				component: MindmapThingScreen,
				read: MINDMAP_THING_READ,
				keepMounted: true,
			},
		],
	});
	thingMention(self, MindmapKind, { title: messages.message("kindTitle"), icon: MindmapIcon });
	self.contribute(Recommended, [
		{ place: SessionWorkspace, kinds: [MindmapKind] },
		{ place: Project, kinds: [MindmapKind] },
	]);
	fileTypes(self, MINDMAP_FILE_TYPES);
	fileViewer(self, {
		viewer: mindmapPlugin.id("preview"),
		title: messages.message("preview"),
		extensions: ["myaml"],
		holds: "text",
		component: MindmapFilePreview,
	});
	switchesPage(self, MindmapToolsKind, {
		makeRow: CheckRow,
		title: messages.message("toolsKindTitle"),
		icon: MindmapIcon,
		switches: MINDMAP_TOOL_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: {
			read: { label: messages.message("toolRead") },
			view: { label: messages.message("toolView") },
			change: {
				label: messages.message("toolChange"),
				line: messages.message("toolChangeLine"),
			},
			guide: { label: messages.message("toolGuide") },
			open: { label: messages.message("toolOpen") },
			close: { label: messages.message("toolClose") },
		},
	});
	contribute(host, mindmapPlugin.id("session-parts"), (partSelf) => {
		partSelf.contribute(SessionParts, [MINDMAP_PART]);
	});
	command(self, OpenMindmapPaneCommand);
	for (const binding of Object.values(navigationCommands)) command(self, binding);
});
