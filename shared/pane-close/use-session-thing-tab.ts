import { sessionOf, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useLocate, usePageView } from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { closableThingPaneId } from "./pane-close.ts";

/** A local Thing in the addressed Coding session area. A detached view or inherited Thing has no target. */
export function useSessionThingTab(workspace: WorkspaceId, thing: ThingId) {
	const tabs = useSessionTabs();
	const page = usePageView();
	const pane = tabs && closableThingPaneId(tabs.views, thing);
	const addressed =
		pane !== undefined &&
		page.kind === "app" &&
		page.app.id === CodingApp &&
		page.target?.kind === "workspace" &&
		page.target.workspace === workspace &&
		page.path.at(-1)?.kind === SessionWorkspace.name;
	const location = useLocate(addressed ? { kind: "thing", workspace, thing } : undefined);
	if (
		!tabs ||
		pane === undefined ||
		!addressed ||
		location.kind !== "ready" ||
		location.placement !== "here" ||
		!location.row.letIn
	)
		return;
	return { pane, session: sessionOf(workspace), tabs, name: location.row.name };
}
