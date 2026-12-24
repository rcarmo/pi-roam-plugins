// Web facet for `rcarmo.dream`: registers the read-only Dream recall viewer side-pane (`~side/rcarmo.dream.pane`),
// `Your preferences -> Dream` (all schedule, storage, model synthesis, and rebuild/consolidate controls),
// and `Cmd+K` commands.

import { Stack } from "@earendil-works/elanor-react";
import { contribute, defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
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
	useMe,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect } from "react";
import { DreamPaneClose, DreamPanePreference } from "./contract.ts";
import { DreamPane, dreamPaneRoute } from "./contract.web.ts";
import { DreamSettingsPanel, DreamSidePane } from "./dream-pane.tsx";
import { DreamIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { dreamPlugin } from "./plugin.ts";

export { DreamSettingsPanel, DreamSidePane, DreamViewerPanel } from "./dream-pane.tsx";
export { DreamIcon } from "./icon.tsx";

const CURRENT = ["current"] as const;
// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(DreamPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const prefix = `side:${DreamPane.part}`;
		const ids = tabs.views
			.filter(({ pane, closable }) => {
				if (!closable || (pane !== prefix && !pane.startsWith(`${prefix}/`))) return false;
				return true;
			})
			.map((view) => view.pane);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

export const OpenDreamPaneCommand: Command = {
	id: dreamPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: DreamIcon,
};

export const OpenDreamSettingsCommand: Command = {
	id: dreamPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: DreamIcon,
};

function DreamSessionCommands({ open }: SideCommandsProps<ConversationKey | undefined>) {
	useCommand(OpenDreamPaneCommand, () => open(undefined));
	return null;
}

function makeDreamSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: DreamPane,
		title: messages.message("paneTitle"),
		icon: DreamIcon,
		component: DreamSidePane,
		tabName: PaneCloseWatcher,
		route: dreamPaneRoute,
		keepMounted: false,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: DreamSessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makeDreamSidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeDreamSidePart(false)];

export default defineFacet((host, self) => {
	let setMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, dreamPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuVisible = (inMenu) => partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const Hold = () => <DreamHold onMenuChange={(inMenu) => setMenuVisible?.(inMenu)} />;

	self.contribute(Translations, messages.translations);
	pageHold(self, Hold);
	command(self, OpenDreamPaneCommand);
	command(self, OpenDreamSettingsCommand);
	preferenceSection(self, {
		name: "dream",
		title: messages.message("sectionTitle"),
		icon: DreamIcon,
		component: DreamPreferenceSection,
	});
});

function DreamHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const me = useMe();
	const prefHold = useHeld(MyPreferences, { key: DreamPanePreference.name }, CURRENT);
	const enabled =
		prefHold.kind === "ready"
			? readPreferenceValue(DreamPanePreference, prefHold.held.data.current)
			: DreamPanePreference.default;

	useLayoutEffect(() => {
		onMenuChange(enabled);
	}, [enabled, onMenuChange]);

	const signedIn = me?.kind === "person";
	useCommand(OpenDreamSettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["dream"]) : undefined);
	return null;
}

function DreamPreferenceSection() {
	const { t } = useMessages(messages);
	const [enabled, setEnabled] = usePreference(DreamPanePreference);
	const action = useAction();

	return (
		<Stack
			data-dream-settings=""
			gap="medium"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={enabled}
					data={{ "data-dream-pane-checkbox": "" }}
					description={t("enablePaneDescription")}
					disabled={action.pending}
					label={t("enablePaneLabel")}
					onChange={(next) => void action.run((ctx) => setEnabled(next, ctx))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
			<DreamSettingsPanel />
		</Stack>
	);
}
