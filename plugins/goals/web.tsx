// Web facet for `rcarmo.goals`: registers the splittable session Goals side-pane
// (`~side/rcarmo.goals.pane`), `Your preferences -> Goals`, and `Cmd+K` commands.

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
import { GoalsPaneClose, GoalsPanePreference } from "./contract.ts";
import { GoalsPane, goalsPaneRoute } from "./contract.web.ts";
import { GoalsSettingsPanel, GoalsSidePane } from "./goals-pane.tsx";
import { GoalsIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { goalsPlugin } from "./plugin.ts";

export { GoalsSettingsPanel, GoalsSidePane } from "./goals-pane.tsx";
export { GoalsIcon } from "./icon.tsx";

const CURRENT = ["current"] as const;
// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(GoalsPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const ids = closableSidePaneIds(tabs.views, GoalsPane.part);
		const clean = unprotectedSidePaneIds(tabs.area, ids, GoalsPane.part, (piece) => {
			const parsed = goalsPaneRoute.parse(piece);
			return parsed && (parsed.value ?? "");
		});
		if (clean.length > 0) tabs.close(clean);
	});
	return null;
}

export const OpenGoalsPaneCommand: Command = {
	id: goalsPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: GoalsIcon,
};

export const OpenGoalsSettingsCommand: Command = {
	id: goalsPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: GoalsIcon,
};

function GoalsSessionCommands({ open }: SideCommandsProps<ConversationKey | undefined>) {
	useCommand(OpenGoalsPaneCommand, () => open(undefined));
	return null;
}

function makeGoalsSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: GoalsPane,
		title: messages.message("paneTitle"),
		icon: GoalsIcon,
		component: GoalsSidePane,
		tabName: PaneCloseWatcher,
		route: goalsPaneRoute,
		keepMounted: true,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: GoalsSessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makeGoalsSidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeGoalsSidePart(false)];

export default defineFacet((host, self) => {
	let setMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, goalsPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuVisible = (inMenu) => partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const Hold = () => <GoalsHold onMenuChange={(inMenu) => setMenuVisible?.(inMenu)} />;

	self.contribute(Translations, messages.translations);
	pageHold(self, Hold);
	command(self, OpenGoalsPaneCommand);
	command(self, OpenGoalsSettingsCommand);
	preferenceSection(self, {
		name: "goals",
		title: messages.message("sectionTitle"),
		icon: GoalsIcon,
		component: GoalsPreferenceSection,
	});
});

function GoalsHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const me = useMe();
	const prefHold = useHeld(MyPreferences, { key: GoalsPanePreference.name }, CURRENT);
	const enabled =
		prefHold.kind === "ready"
			? readPreferenceValue(GoalsPanePreference, prefHold.held.data.current)
			: GoalsPanePreference.default;

	useLayoutEffect(() => {
		onMenuChange(enabled);
	}, [enabled, onMenuChange]);

	const signedIn = me?.kind === "person";
	useCommand(OpenGoalsSettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["goals"]) : undefined);
	return null;
}

function GoalsPreferenceSection() {
	const { t } = useMessages(messages);
	const [enabled, setEnabled] = usePreference(GoalsPanePreference);
	const action = useAction();

	return (
		<Stack
			data-goals-settings=""
			gap="medium"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={enabled}
					data={{ "data-goals-pane-checkbox": "" }}
					description={t("enablePaneDescription")}
					disabled={action.pending}
					label={t("enablePaneLabel")}
					onChange={(next) => void action.run((ctx) => setEnabled(next, ctx))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
			<GoalsSettingsPanel />
		</Stack>
	);
}
