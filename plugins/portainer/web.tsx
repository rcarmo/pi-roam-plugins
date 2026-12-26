// Web facet for `rcarmo.portainer`:
// - Registers `EndpointKind` (`rcarmo.portainer.endpoint`) Make, Settings, Status, and Dashboard View via `thingPage`.
// - Contributes the session `Portainer` side-pane (`~side/rcarmo.portainer.pane`), gated by `PortainerPanePreference`.
// - Contributes `Your preferences -> Portainer` (`PortainerPreferenceSection`) and `Cmd+K` commands.

import { SegmentedControl, Stack } from "@earendil-works/elanor-react";
import {
	contribute,
	defineFacet,
	PI_WORKSPACE,
	type SessionId,
	Translations,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CheckRow,
	type Command,
	command,
	ErrorLine,
	PickRow,
	pageHold,
	RowHeading,
	RowList,
	RowNote,
	thingPage,
	useAction,
	useCommand,
	useEvents,
	useHeld,
	useLinks,
	useMe,
	useMessages,
	useThings,
	useWorkspace,
	ValueRow,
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
import { RefreshMinutesField } from "../../shared/resource-dashboard/refresh-field.tsx";
import {
	EndpointKind,
	EndpointView,
	PortainerAutoRefreshPreference,
	type PortainerContainerFilter,
	PortainerDefaultFilterPreference,
	PortainerPaneClose,
	PortainerPanePreference,
	PortainerRefreshMinutesPreference,
	PortainerRefreshScalePreference,
} from "./contract.ts";
import { PortainerPane, portainerPaneRoute } from "./contract.web.ts";
import { PortainerIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { portainerPlugin } from "./plugin.ts";
import {
	PortainerEndpointMake,
	PortainerEndpointSettings,
	PortainerEndpointStatus,
	PortainerEndpointView,
	PortainerSidePane,
	SUMMARY_READ,
} from "./portainer-views.tsx";

export { PortainerIcon } from "./icon.tsx";
export {
	PortainerEndpointDashboard,
	PortainerEndpointMake,
	PortainerEndpointSettings,
	PortainerEndpointStatus,
	PortainerEndpointView,
	PortainerSidePane,
} from "./portainer-views.tsx";

const CURRENT = ["current"] as const;
const WORKSPACE_INFO = ["info"] as const;
const CLOSE_READ = [] as const;
const handledCloseByArea = new WeakMap<object, { id: number; at: number }>();

export const OpenPortainerPaneCommand: Command = {
	id: portainerPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: PortainerIcon,
};

export const OpenPortainerSettingsCommand: Command = {
	id: portainerPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: PortainerIcon,
};

// Tab-name reporters stay subscribed for background tabs as well as the visible one.
export function PortainerPaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(PortainerPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, ({ value, at }) => {
		if (!tabs) return;
		const last = handledCloseByArea.get(tabs.area);
		if (last?.id === value.id && last.at === at) return;
		handledCloseByArea.set(tabs.area, { id: value.id, at });
		const ids = closableSidePaneIds(tabs.views, PortainerPane.part);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

function PortainerSessionCommands({ open }: SideCommandsProps<ConversationKey | undefined>) {
	useCommand(OpenPortainerPaneCommand, () => open(undefined));
	return null;
}

function makePortainerSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: PortainerPane,
		title: messages.message("paneTitle"),
		icon: PortainerIcon,
		component: PortainerSidePane,
		tabName: PortainerPaneCloseWatcher,
		route: portainerPaneRoute,
		keepMounted: false,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: PortainerSessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makePortainerSidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makePortainerSidePart(false)];

export default defineFacet((host, self) => {
	thingPage(self, EndpointKind, {
		title: messages.message("kindTitle"),
		icon: PortainerIcon,
		configuration: true,
		views: [
			{
				id: EndpointView,
				title: messages.message("viewTitle"),
				area: "main",
				component: PortainerEndpointView,
				read: SUMMARY_READ,
			},
		],
		make: { component: PortainerEndpointMake },
		settings: { component: PortainerEndpointSettings, read: SUMMARY_READ },
		status: { component: PortainerEndpointStatus, read: SUMMARY_READ },
	});

	let setMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, portainerPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuVisible = (inMenu) => partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const Hold = () => <PortainerHold onMenuChange={(inMenu) => setMenuVisible?.(inMenu)} />;

	self.contribute(Translations, messages.translations);
	pageHold(self, Hold);
	command(self, OpenPortainerPaneCommand);
	command(self, OpenPortainerSettingsCommand);
	preferenceSection(self, {
		name: "portainer",
		title: messages.message("sectionTitle"),
		icon: PortainerIcon,
		component: PortainerPreferenceSection,
	});
});

function PortainerHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const me = useMe();
	const prefHold = useHeld(MyPreferences, { key: PortainerPanePreference.name }, CURRENT);
	const enabled =
		prefHold.kind === "ready"
			? readPreferenceValue(PortainerPanePreference, prefHold.held.data.current)
			: PortainerPanePreference.default;

	useLayoutEffect(() => {
		onMenuChange(enabled);
	}, [enabled, onMenuChange]);

	const signedIn = me?.kind === "person";
	useCommand(OpenPortainerSettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["portainer"]) : undefined);
	return null;
}

function GlobalEndpointsList({ piWorkspace }: { readonly piWorkspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const endpoints = useThings(piWorkspace, { kind: EndpointKind });
	const piSettingsHref = links.href({ kind: "workspace", workspace: piWorkspace }, { kind: "settings" });

	return (
		<Stack gap="small">
			<RowHeading>{t("endpointsHeading")}</RowHeading>
			{endpoints.kind === "ready" && endpoints.rows.length > 0 ? (
				<RowList data={{ "data-portainer-global-endpoints": "" }}>
					{endpoints.rows.map((row) => (
						<ValueRow
							data={{ "data-portainer-global-endpoint": row.thing }}
							href={links.href(
								{ kind: "thing", workspace: piWorkspace, thing: row.thing },
								{ kind: "settings" },
							)}
							key={row.thing}
							label={row.name}
							value={row.ticks.includes("edit") ? t("tickEdit") : t("tickUse")}
						/>
					))}
					<ValueRow
						data={{ "data-portainer-open-pi-settings": "" }}
						href={piSettingsHref}
						label={t("openGlobalSettings")}
						value=""
					/>
				</RowList>
			) : (
				<>
					<RowNote>{t("noGlobalEndpoints")}</RowNote>
					<RowList>
						<ValueRow
							data={{ "data-portainer-open-pi-settings": "" }}
							href={piSettingsHref}
							label={t("openGlobalSettings")}
							value=""
						/>
					</RowList>
				</>
			)}
		</Stack>
	);
}

export function PortainerPreferenceSection() {
	const { t } = useMessages(messages);
	const [refreshMinutes, setRefreshMinutes] = usePreference(PortainerRefreshMinutesPreference);
	const minutesAction = useAction();
	const [autoRefresh, setAutoRefresh] = usePreference(PortainerAutoRefreshPreference);
	const refreshAction = useAction();
	const [scale, setScale] = usePreference(PortainerRefreshScalePreference);
	const scaleAction = useAction();
	const [paneEnabled, setPaneEnabled] = usePreference(PortainerPanePreference);
	const [defaultFilter, setDefaultFilter] = usePreference(PortainerDefaultFilterPreference);
	const paneAction = useAction();
	const filterAction = useAction();

	const piHold = useWorkspace(PI_WORKSPACE, WORKSPACE_INFO);
	const piInfo = piHold.kind === "ready" ? piHold.held.data.info : undefined;

	const filterOptions: readonly { value: PortainerContainerFilter; label: string }[] = [
		{ value: "all", label: t("filterAll") },
		{ value: "running", label: t("filterRunning") },
		{ value: "standalone", label: t("filterStandalone") },
	];

	return (
		<Stack
			data-portainer-preferences=""
			gap="medium"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={paneEnabled}
					data={{ "data-portainer-pane-checkbox": "" }}
					description={t("enablePaneDescription")}
					disabled={paneAction.pending}
					label={t("enablePaneLabel")}
					onChange={(next) => void paneAction.run((ctx) => setPaneEnabled(next, ctx))}
				/>
				<CheckRow
					checked={autoRefresh}
					data={{ "data-portainer-auto-refresh": "" }}
					description={t("autoRefreshDescription")}
					disabled={refreshAction.pending}
					label={t("autoRefreshLabel")}
					onChange={(next) => void refreshAction.run((ctx) => setAutoRefresh(next, ctx))}
				/>
				<PickRow
					label={t("refreshScale")}
					value={scale}
					pending={scaleAction.pending}
					presentation="dropdown"
					options={
						[
							{ value: "hour", label: t("refreshScaleHour") },
							{ value: "day", label: t("refreshScaleDay") },
							{ value: "week", label: t("refreshScaleWeek") },
						] as const
					}
					onPick={(next) => void scaleAction.run((ctx) => setScale(next, ctx))}
				/>
				<ValueRow
					data={{ "data-portainer-filter-pick": defaultFilter }}
					label={t("defaultFilterLabel")}
					value={
						<SegmentedControl.Root<PortainerContainerFilter>
							aria-label={t("defaultFilterLabel")}
							density="compact"
							disabled={filterAction.pending}
							onValueChange={([next]) => {
								if (next) void filterAction.run((ctx) => setDefaultFilter(next, ctx));
							}}
							value={[defaultFilter]}
						>
							{filterOptions.map(({ value, label }) => (
								<SegmentedControl.Item data-portainer-pref-filter={value} key={value} value={value}>
									{label}
								</SegmentedControl.Item>
							))}
						</SegmentedControl.Root>
					}
				/>
			</RowList>
			<RefreshMinutesField
				value={refreshMinutes}
				label={t("refreshMinutesLabel")}
				description={t("refreshMinutesDescription")}
				invalidMessage={t("refreshMinutesInvalid")}
				pending={minutesAction.pending}
				disabled={!autoRefresh}
				save={(value) => minutesAction.run((ctx) => setRefreshMinutes(value, ctx))}
			/>
			<ErrorLine
				text={
					paneAction.error ?? refreshAction.error ?? minutesAction.error ?? scaleAction.error ?? filterAction.error
				}
			/>
			{piInfo?.present === true ? <GlobalEndpointsList piWorkspace={piInfo.workspace} /> : null}
		</Stack>
	);
}
