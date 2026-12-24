// Web facet for `rcarmo.office`: registers Document (`.docx`), Spreadsheet (`.xlsx`/`.ods`/`.xls`),
// Presentation (`.pptx`), and sortable/filterable Grid (`.csv`/`.tsv`) `FileViewers` in `pi.files`,
// contributes Office MIME types (`FileTypes`), and mounts the companion `OfficePane` side-part.

import "./office-host.css";
import { contribute, defineFacet, lastName, Translations } from "@earendil-works/pi-roam/v1";
import { fileTypes } from "@earendil-works/pi-roam/v1/files";
import { type Command, command, useCommand } from "@earendil-works/pi-roam/v1/web";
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
	route: officePaneRoute,
	tabs: "each",
	tabTitle: (spot) => (spot ? lastName(spot.path) || spot.path : undefined),
	keepMounted: false,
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
