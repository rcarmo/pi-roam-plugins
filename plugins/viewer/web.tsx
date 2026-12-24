// Web facet for `rcarmo.viewer`:
// - Contributes `Vector` (`.svg`), `3D model` (`.stl`, `.step`, `.iges`, `.glb`, `.obj`, `.ply`),
//   and `Interactive` (`.html`, `.htm`, `.xhtml`) to `pi.files` (`FileViewers` + `FileTypes`).
// - Registers the splittable, live-reloading `Viewer` side-pane (`~side/rcarmo.viewer.pane`).
// - Exposes `Your preferences -> Viewer`.

import "./viewer.css";
import { Dropdown, SegmentedControl, Stack } from "@earendil-works/elanor-react";
import { contribute, defineFacet, lastName, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { fileTypes } from "@earendil-works/pi-roam/v1/files";
import {
	CheckRow,
	type Command,
	command,
	ErrorLine,
	pageHold,
	RowList,
	RowNote,
	useAction,
	useCommand,
	useEvents,
	useHeld,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { type FileViewer, fileViewer } from "@earendil-works/pi-roam/v1/web/files";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useMemo } from "react";
import {
	VIEWER_CAD_EXTENSIONS,
	VIEWER_FILE_TYPES,
	VIEWER_SCENE_EXTENSIONS,
	VIEWER_SVG_EXTENSIONS,
	type ViewerBackdrop,
	ViewerBackdropPreference,
	ViewerPaneClose,
	ViewerPanePreference,
	type ViewerWatchInterval,
	ViewerWatchIntervalPreference,
	ViewerWatchPreference,
} from "./contract.ts";
import { ViewerPane, type ViewerRouteSpot, viewerPaneRoute } from "./contract.web.ts";
import { ViewerIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { viewerPlugin } from "./plugin.ts";
import { ViewerCadFileViewer, ViewerSceneFileViewer, ViewerSidePane, ViewerSvgFileViewer } from "./viewer-view.tsx";

export { ViewerIcon } from "./icon.tsx";
export { ViewerCadFileViewer, ViewerSceneFileViewer, ViewerSidePane, ViewerSvgFileViewer } from "./viewer-view.tsx";

export const VIEWER_SVG_FILE_VIEWER: FileViewer = {
	viewer: viewerPlugin.id("svg"),
	title: messages.message("viewerVector"),
	extensions: VIEWER_SVG_EXTENSIONS,
	holds: "text",
	component: ViewerSvgFileViewer,
};

export const VIEWER_CAD_FILE_VIEWER: FileViewer = {
	viewer: viewerPlugin.id("cad"),
	title: messages.message("viewerCad"),
	extensions: VIEWER_CAD_EXTENSIONS,
	holds: "bytes",
	component: ViewerCadFileViewer,
};

export const VIEWER_SCENE_FILE_VIEWER: FileViewer = {
	viewer: viewerPlugin.id("scene"),
	title: messages.message("viewerScene"),
	extensions: VIEWER_SCENE_EXTENSIONS,
	holds: "text",
	component: ViewerSceneFileViewer,
};

export const OpenViewerPaneCommand: Command = {
	id: viewerPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: ViewerIcon,
};

export const OpenViewerSettingsCommand: Command = {
	id: viewerPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: ViewerIcon,
};

// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;
const handledByArea = new WeakMap<object, { id: number; at: number }>();

function matchesCloseTarget(piece: readonly string[], target: string): boolean {
	const spot = viewerPaneRoute.parse(piece)?.value;
	return spot?.kind === "slot" && spot.slot === target;
}

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(ViewerPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, ({ value, at }) => {
		if (!tabs) return;
		const prefix = `side:${ViewerPane.part}`;
		// Several tabs can subscribe to the same event; move the area just once.
		const handled = handledByArea.get(tabs.area);
		if (handled?.id === value.id && handled.at === at) return;
		handledByArea.set(tabs.area, { id: value.id, at });
		const ids = tabs.views
			.filter(({ pane, closable }) => {
				if (!closable || (pane !== prefix && !pane.startsWith(`${prefix}/`))) return false;
				if (value.target === undefined) return true;
				if (pane === prefix) return false;
				try {
					return matchesCloseTarget(
						pane
							.slice(prefix.length + 1)
							.split("/")
							.map(decodeURIComponent),
						value.target,
					);
				} catch {
					return false;
				}
			})
			.map((view) => view.pane);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

function ViewerSessionCommands({ open }: SideCommandsProps<ViewerRouteSpot | undefined>) {
	useCommand(OpenViewerPaneCommand, () => open(undefined));
	return null;
}

function makeViewerSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: ViewerPane,
		title: messages.message("paneTitle"),
		icon: ViewerIcon,
		component: ViewerSidePane,
		tabName: PaneCloseWatcher,
		route: viewerPaneRoute,
		tabs: "each",
		tabTitle: (spot) => {
			if (!spot) return undefined;
			if (spot.kind === "slot") return spot.slot === "preview" ? "Preview" : spot.slot;
			return lastName(spot.path) || spot.path;
		},

		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: ViewerSessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makeViewerSidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeViewerSidePart(false)];

export default defineFacet((host, self) => {
	fileTypes(self, VIEWER_FILE_TYPES);
	fileViewer(self, VIEWER_SVG_FILE_VIEWER);
	fileViewer(self, VIEWER_CAD_FILE_VIEWER);
	fileViewer(self, VIEWER_SCENE_FILE_VIEWER);

	let setMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, viewerPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuVisible = (inMenu) => partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const Hold = () => <ViewerHold onMenuChange={(inMenu) => setMenuVisible?.(inMenu)} />;

	self.contribute(Translations, messages.translations);
	pageHold(self, Hold);
	command(self, OpenViewerPaneCommand);
	command(self, OpenViewerSettingsCommand);
	preferenceSection(self, {
		name: "viewer",
		title: messages.message("sectionTitle"),
		icon: ViewerIcon,
		component: ViewerPreferenceSection,
	});
});

function ViewerHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const [inMenu] = usePreference(ViewerPanePreference);

	useEffect(() => {
		onMenuChange(inMenu);
	}, [inMenu, onMenuChange]);

	useCommand(OpenViewerSettingsCommand, () => openModalRoute(MeModalRoute, ["viewer"]));
	return null;
}

const INTERVAL_OPTIONS: readonly ViewerWatchInterval[] = [1000, 2000, 5000];

function ViewerPreferenceSection() {
	const { t } = useMessages(messages);
	const action = useAction();
	const [paneEnabled, setPaneEnabled] = usePreference(ViewerPanePreference);
	const [watchEnabled, setWatchEnabled] = usePreference(ViewerWatchPreference);
	const [intervalMs, setIntervalMs] = usePreference(ViewerWatchIntervalPreference);
	const [backdrop, setBackdrop] = usePreference(ViewerBackdropPreference);

	const backdropItems = useMemo(
		() =>
			[
				{ value: "theme" as const, label: t("backdropTheme") },
				{ value: "light" as const, label: t("backdropLight") },
				{ value: "dark" as const, label: t("backdropDark") },
				{ value: "grid" as const, label: t("backdropGrid") },
			] as const,
		[t],
	);

	return (
		<Stack
			data-viewer-settings=""
			gap="small"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={paneEnabled}
					description={t("prefPaneNote")}
					disabled={action.pending}
					label={t("prefPaneLabel")}
					onChange={(next) => void action.run((ctx) => setPaneEnabled(next, ctx))}
				/>
				<CheckRow
					checked={watchEnabled}
					description={t("prefWatchNote")}
					disabled={action.pending}
					label={t("prefWatchLabel")}
					onChange={(next) => void action.run((ctx) => setWatchEnabled(next, ctx))}
				/>
				<ValueRow
					label={t("prefWatchIntervalLabel")}
					value={
						<SegmentedControl.Root<string>
							aria-label={t("prefWatchIntervalLabel")}
							density="compact"
							onValueChange={([val]) => {
								const numVal = Number(val) as ViewerWatchInterval;
								if (INTERVAL_OPTIONS.includes(numVal)) {
									void action.run((ctx) => setIntervalMs(numVal, ctx));
								}
							}}
							value={[String(intervalMs)]}
						>
							<SegmentedControl.Item value="1000">{t("interval1s")}</SegmentedControl.Item>
							<SegmentedControl.Item value="2000">{t("interval2s")}</SegmentedControl.Item>
							<SegmentedControl.Item value="5000">{t("interval5s")}</SegmentedControl.Item>
						</SegmentedControl.Root>
					}
				/>
				<ValueRow
					label={t("prefBackdropLabel")}
					value={
						<Dropdown.Root<ViewerBackdrop>
							disabled={action.pending}
							items={backdropItems}
							onValueChange={(next) => {
								if (next === "theme" || next === "light" || next === "dark" || next === "grid") {
									void action.run((ctx) => setBackdrop(next, ctx));
								}
							}}
							value={backdrop}
						>
							<Dropdown.Trigger aria-label={t("prefBackdropLabel")} density="compact">
								<Dropdown.Value />
								<Dropdown.Icon />
							</Dropdown.Trigger>
							<Dropdown.Portal>
								<Dropdown.Positioner sideOffset={4}>
									<Dropdown.Popup>
										<Dropdown.List>
											{backdropItems.map((item) => (
												<Dropdown.Item key={item.value} value={item.value}>
													<Dropdown.ItemText>{item.label}</Dropdown.ItemText>
													<Dropdown.ItemIndicator />
												</Dropdown.Item>
											))}
										</Dropdown.List>
									</Dropdown.Popup>
								</Dropdown.Positioner>
							</Dropdown.Portal>
						</Dropdown.Root>
					}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</Stack>
	);
}
