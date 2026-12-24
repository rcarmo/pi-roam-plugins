// Web facet for `rcarmo.notify`: registers the read-only Notify viewer side-pane (`~side/rcarmo.notify.pane`),
// `Your preferences -> Notify` (all channel, trigger, Markdown-stripping, and quiet-hour settings + Test Notification),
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
import { NotifyPaneClose, NotifyPanePreference } from "./contract.ts";
import { NotifyPane, notifyPaneRoute } from "./contract.web.ts";
import { NotifyIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { NotifySettingsPanel, NotifySidePane } from "./notify-pane.tsx";
import { notifyPlugin } from "./plugin.ts";

export { NotifyIcon } from "./icon.tsx";
export { NotifySettingsPanel, NotifySidePane, NotifyViewerPanel } from "./notify-pane.tsx";

const CURRENT = ["current"] as const;
// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(NotifyPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const prefix = `side:${NotifyPane.part}`;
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

export const OpenNotifyPaneCommand: Command = {
	id: notifyPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: NotifyIcon,
};

export const OpenNotifySettingsCommand: Command = {
	id: notifyPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: NotifyIcon,
};

function NotifySessionCommands({ open }: SideCommandsProps<ConversationKey | undefined>) {
	useCommand(OpenNotifyPaneCommand, () => open(undefined));
	return null;
}

function makeNotifySidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: NotifyPane,
		title: messages.message("paneTitle"),
		icon: NotifyIcon,
		component: NotifySidePane,
		tabName: PaneCloseWatcher,
		route: notifyPaneRoute,
		keepMounted: false,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: NotifySessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makeNotifySidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeNotifySidePart(false)];

export default defineFacet((host, self) => {
	let setMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, notifyPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuVisible = (inMenu) => partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const Hold = () => <NotifyHold onMenuChange={(inMenu) => setMenuVisible?.(inMenu)} />;

	self.contribute(Translations, messages.translations);
	pageHold(self, Hold);
	command(self, OpenNotifyPaneCommand);
	command(self, OpenNotifySettingsCommand);
	preferenceSection(self, {
		name: "notify",
		title: messages.message("sectionTitle"),
		icon: NotifyIcon,
		component: NotifyPreferenceSection,
	});
});

function NotifyHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const me = useMe();
	const prefHold = useHeld(MyPreferences, { key: NotifyPanePreference.name }, CURRENT);
	const enabled =
		prefHold.kind === "ready"
			? readPreferenceValue(NotifyPanePreference, prefHold.held.data.current)
			: NotifyPanePreference.default;

	useLayoutEffect(() => {
		onMenuChange(enabled);
	}, [enabled, onMenuChange]);

	const signedIn = me?.kind === "person";
	useCommand(OpenNotifySettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["notify"]) : undefined);
	return null;
}

function NotifyPreferenceSection() {
	const { t } = useMessages(messages);
	const [enabled, setEnabled] = usePreference(NotifyPanePreference);
	const action = useAction();

	return (
		<Stack
			data-notify-settings=""
			gap="medium"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={enabled}
					data={{ "data-notify-pane-checkbox": "" }}
					description={t("enablePaneDescription")}
					disabled={action.pending}
					label={t("enablePaneLabel")}
					onChange={(next) => void action.run((ctx) => setEnabled(next, ctx))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
			<NotifySettingsPanel />
		</Stack>
	);
}
