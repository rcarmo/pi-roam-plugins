// Web facet for `rcarmo.office`: registers Document (`.docx`), Spreadsheet (`.xlsx`/`.ods`/`.xls`),
// Presentation (`.pptx`), and sortable/filterable Grid (`.csv`/`.tsv`) `FileViewers` in `pi.files`,
// contributes Office MIME types (`FileTypes`), and mounts the companion `OfficePane` side-part.

import "./office-host.css";
import { contribute, defineFacet, lastName, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { fileTypes } from "@earendil-works/pi-roam/v1/files";
import { type Command, command, useCommand, useEvents, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { type FileViewer, fileViewer } from "@earendil-works/pi-roam/v1/web/files";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	OFFICE_DOC_EXTENSIONS,
	OFFICE_FILE_TYPES,
	OFFICE_GRID_EXTENSIONS,
	OFFICE_SHEET_EXTENSIONS,
	OFFICE_SLIDE_EXTENSIONS,
	OfficePaneClose,
	type OfficeSpot,
} from "./contract.ts";
import { OfficePane, officePaneRoute } from "./contract.web.ts";
import { OfficeIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import {
	OfficeDocumentViewer,
	OfficeGridViewer,
	OfficePresentationViewer,
	OfficeSidePane,
	OfficeSpreadsheetViewer,
} from "./office-viewers.tsx";
import { officePlugin } from "./plugin.ts";

export { OfficeIcon } from "./icon.tsx";
export {
	OfficeDocumentViewer,
	OfficeGridViewer,
	OfficePresentationViewer,
	OfficeSidePane,
	OfficeSpreadsheetViewer,
} from "./office-viewers.tsx";

export const OFFICE_DOCUMENT_VIEWER: FileViewer = {
	viewer: officePlugin.id("document"),
	title: messages.message("viewerDocument"),
	extensions: OFFICE_DOC_EXTENSIONS,
	holds: "bytes",
	component: OfficeDocumentViewer,
};

export const OFFICE_SPREADSHEET_VIEWER: FileViewer = {
	viewer: officePlugin.id("spreadsheet"),
	title: messages.message("viewerSpreadsheet"),
	extensions: OFFICE_SHEET_EXTENSIONS,
	holds: "bytes",
	component: OfficeSpreadsheetViewer,
};

export const OFFICE_PRESENTATION_VIEWER: FileViewer = {
	viewer: officePlugin.id("presentation"),
	title: messages.message("viewerPresentation"),
	extensions: OFFICE_SLIDE_EXTENSIONS,
	holds: "bytes",
	component: OfficePresentationViewer,
};

export const OFFICE_GRID_VIEWER: FileViewer = {
	viewer: officePlugin.id("grid"),
	title: messages.message("viewerGrid"),
	extensions: OFFICE_GRID_EXTENSIONS,
	holds: "text",
	component: OfficeGridViewer,
};

export const OpenOfficePaneCommand: Command = {
	id: officePlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: OfficeIcon,
};

// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;
const handledByArea = new WeakMap<object, { id: number; at: number }>();

function matchesCloseTarget(piece: readonly string[], target: string): boolean {
	return officePaneRoute.parse(piece)?.value?.path === target;
}

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(OfficePaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, ({ value, at }) => {
		if (!tabs) return;
		const prefix = `side:${OfficePane.part}`;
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

function OfficeSessionCommands({ open }: SideCommandsProps<OfficeSpot | undefined>) {
	useCommand(OpenOfficePaneCommand, () => {
		open(undefined);
	});
	return null;
}

const OFFICE_PART: SessionPart = sidePart({
	token: OfficePane,
	title: messages.message("paneTitle"),
	icon: OfficeIcon,
	component: OfficeSidePane,
	tabName: PaneCloseWatcher,
	route: officePaneRoute,
	tabs: "each",
	tabTitle: (spot) => (spot ? lastName(spot.path) || spot.path : undefined),

	opens: "menu",
	commands: OfficeSessionCommands,
});

export default defineFacet((host, self) => {
	self.contribute(Translations, messages.translations);
	fileTypes(self, OFFICE_FILE_TYPES);
	fileViewer(self, OFFICE_DOCUMENT_VIEWER);
	fileViewer(self, OFFICE_SPREADSHEET_VIEWER);
	fileViewer(self, OFFICE_PRESENTATION_VIEWER);
	fileViewer(self, OFFICE_GRID_VIEWER);
	contribute(host, officePlugin.id("session-parts"), (partSelf) => {
		partSelf.contribute(SessionParts, [OFFICE_PART]);
	});
	command(self, OpenOfficePaneCommand);
});
