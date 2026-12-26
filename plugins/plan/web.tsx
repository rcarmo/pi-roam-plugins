// Web facet for `rcarmo.plan`: contributes the session Plan checklist side-pane (`SessionParts`),
// registers a hidden `EntryRenderer` for `PlanContextEntry` so prefix-preserving snapshots stay out of
// visible chat bubbles, and exposes `Your preferences -> Plan` ("Enable plan pane").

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
	SettingsIcon,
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
	entryRenderer,
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect } from "react";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { unprotectedSidePaneIds } from "../../shared/pane-close/protection.ts";
import { messages, PlanContextEntry, PlanPaneClose, PlanPanePreference } from "./contract.ts";
import { PlanPane, planPaneRoute } from "./contract.web.ts";
import { PlanIcon } from "./icon.tsx";
import { PlanSidePane } from "./plan-pane.tsx";
import { planPlugin } from "./plugin.ts";

export { PlanIcon } from "./icon.tsx";
export { PlanChecklistView, PlanSidePane, PlanStatusGlyph } from "./plan-pane.tsx";

export const OpenPlanPaneCommand: Command = {
	id: planPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: PlanIcon,
};

export const OpenPlanSettingsCommand: Command = {
	id: planPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: SettingsIcon,
};

// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(PlanPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const ids = unprotectedSidePaneIds(
			tabs.area,
			closableSidePaneIds(tabs.views, PlanPane.part),
			PlanPane.part,
			() => session,
		);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

function PlanSessionCommands({ open }: SideCommandsProps<ConversationKey | undefined>) {
	useCommand(OpenPlanPaneCommand, () => open(undefined));
	return null;
}

function makePlanSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: PlanPane,
		title: messages.message("paneTitle"),
		icon: PlanIcon,
		route: planPaneRoute,
		component: PlanSidePane,
		tabName: PaneCloseWatcher,
		keepMounted: true, // A background tab keeps its local draft and source history.

		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: PlanSessionCommands } : {}),
	});
}

const PLAN_MENU_PARTS: readonly SessionPart[] = [makePlanSidePart(true)];
const PLAN_HIDDEN_PARTS: readonly SessionPart[] = [makePlanSidePart(false)];
const CURRENT_PREFS = ["current"] as const;

export default defineFacet((host, self) => {
	self.contribute(Translations, messages.translations);

	// Keep `PlanContextEntry` invisible in the chat transcript while preserving its model-context contribution.
	entryRenderer(self, PlanContextEntry, () => null);

	let setMenuInParts: ((inMenu: boolean) => void) | undefined;
	contribute(host, planPlugin.id("session-parts"), (contribSelf) => {
		let currentInMenu = true;
		const partsCell = contribSelf.writable<readonly SessionPart[]>(PLAN_MENU_PARTS);
		setMenuInParts = (inMenu) => {
			if (currentInMenu === inMenu) return;
			currentInMenu = inMenu;
			partsCell.set(inMenu ? PLAN_MENU_PARTS : PLAN_HIDDEN_PARTS);
		};
		contribSelf.contribute(SessionParts, partsCell);
	});

	const handleMenuChange = (on: boolean) => setMenuInParts?.(on);
	const PlanPageHold = () => <PlanPreferenceFollower onChange={handleMenuChange} />;
	pageHold(self, PlanPageHold);

	command(self, OpenPlanSettingsCommand);
	command(self, OpenPlanPaneCommand);

	preferenceSection(self, {
		name: "plan",
		title: messages.message("sectionTitle"),
		icon: PlanIcon,
		component: PlanPreferencesSection,
	});
});

function PlanPreferenceFollower({ onChange }: { readonly onChange: (enabled: boolean) => void }) {
	const me = useMe();
	const hold = useHeld(MyPreferences, { key: PlanPanePreference.name }, CURRENT_PREFS);
	const enabled =
		hold.kind === "ready"
			? readPreferenceValue(PlanPanePreference, hold.held.data.current)
			: PlanPanePreference.default;

	useLayoutEffect(() => {
		onChange(enabled);
	}, [enabled, onChange]);

	const signedIn = me?.kind === "person";
	useCommand(OpenPlanSettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["plan"]) : undefined);
	return null;
}

function PlanPreferencesSection() {
	const { t } = useMessages(messages);
	const [enabled, setEnabled] = usePreference(PlanPanePreference);
	const action = useAction();

	return (
		<div data-plan-settings="">
			<Stack gap="medium">
				<RowNote>{t("sectionLead")}</RowNote>
				<RowList>
					<CheckRow
						checked={enabled}
						data={{ "data-plan-pane-checkbox": "" }}
						description={t("planPaneDescription")}
						disabled={action.pending}
						label={t("planPaneLabel")}
						onChange={(next) => void action.run((ctx) => setEnabled(next, ctx))}
					/>
				</RowList>
				<ErrorLine text={action.error} />
			</Stack>
		</div>
	);
}
