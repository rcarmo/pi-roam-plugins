// Web facet for `rcarmo.scheduler`: registers the splittable session Scheduler side-pane
// (`~side/rcarmo.scheduler.pane`), `Your preferences -> Scheduler`, and `Cmd+K` commands.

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
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { unprotectedSidePaneIds } from "../../shared/pane-close/protection.ts";
import { SchedulerPanePreference } from "./contract.ts";
import { SchedulerPane, schedulerPaneRoute } from "./contract.web.ts";
import { SchedulerIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { SchedulerPaneClose } from "./pane-close.ts";
import { schedulerPlugin } from "./plugin.ts";
import { CloseSchedulerPaneCommand, SchedulerSettingsPanel, SchedulerSidePane } from "./scheduler-pane.tsx";

export { SchedulerIcon } from "./icon.tsx";
export { CloseSchedulerPaneCommand, SchedulerSettingsPanel, SchedulerSidePane } from "./scheduler-pane.tsx";

const CURRENT = ["current"] as const;
const CLOSE_READ = [] as const;

// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(SchedulerPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const ids = closableSidePaneIds(tabs.views, SchedulerPane.part);
		const clean = unprotectedSidePaneIds(tabs.area, ids, SchedulerPane.part, (piece) => {
			const parsed = schedulerPaneRoute.parse(piece);
			return parsed && (parsed.value ?? "");
		});
		if (clean.length > 0) tabs.close(clean);
	});
	return null;
}

export const OpenSchedulerPaneCommand: Command = {
	id: schedulerPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: SchedulerIcon,
};

export const OpenSchedulerSettingsCommand: Command = {
	id: schedulerPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: SchedulerIcon,
};

function SchedulerSessionCommands({ open }: SideCommandsProps<ConversationKey | undefined>) {
	useCommand(OpenSchedulerPaneCommand, () => open(undefined));
	return null;
}

function makeSchedulerSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: SchedulerPane,
		title: messages.message("paneTitle"),
		icon: SchedulerIcon,
		component: SchedulerSidePane,
		tabName: PaneCloseWatcher,
		route: schedulerPaneRoute,
		keepMounted: true,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: SchedulerSessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makeSchedulerSidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeSchedulerSidePart(false)];

export default defineFacet((host, self) => {
	let setMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, schedulerPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuVisible = (inMenu) => partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const Hold = () => <SchedulerHold onMenuChange={(inMenu) => setMenuVisible?.(inMenu)} />;

	self.contribute(Translations, messages.translations);
	pageHold(self, Hold);
	command(self, OpenSchedulerPaneCommand);
	command(self, CloseSchedulerPaneCommand);
	command(self, OpenSchedulerSettingsCommand);
	preferenceSection(self, {
		name: "scheduler",
		title: messages.message("sectionTitle"),
		icon: SchedulerIcon,
		component: SchedulerPreferenceSection,
	});
});

function SchedulerHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const me = useMe();
	const prefHold = useHeld(MyPreferences, { key: SchedulerPanePreference.name }, CURRENT);
	const enabled =
		prefHold.kind === "ready"
			? readPreferenceValue(SchedulerPanePreference, prefHold.held.data.current)
			: SchedulerPanePreference.default;

	useLayoutEffect(() => {
		onMenuChange(enabled);
	}, [enabled, onMenuChange]);

	const signedIn = me?.kind === "person";
	useCommand(OpenSchedulerSettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["scheduler"]) : undefined);
	return null;
}

function SchedulerPreferenceSection() {
	const { t } = useMessages(messages);
	const [enabled, setEnabled] = usePreference(SchedulerPanePreference);
	const action = useAction();

	return (
		<Stack
			data-scheduler-settings=""
			gap="medium"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={enabled}
					data={{ "data-scheduler-pane-checkbox": "" }}
					description={t("enablePaneDescription")}
					disabled={action.pending}
					label={t("enablePaneLabel")}
					onChange={(next) => void action.run((ctx) => setEnabled(next, ctx))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
			<SchedulerSettingsPanel />
		</Stack>
	);
}
