// Web facet for `rcarmo.proxmox`:
// - Registers `ClusterKind` (`rcarmo.proxmox.cluster`) Make, Settings, Status, and Dashboard View via `thingPage`.
// - Contributes the session `Proxmox` side-pane (`~side/rcarmo.proxmox.pane`), gated by `ProxmoxPanePreference`.
// - Contributes `Your preferences -> Proxmox` (`ProxmoxPreferenceSection`) and `Cmd+K` commands.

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
	ClusterKind,
	ClusterView,
	ProxmoxAutoRefreshPreference,
	ProxmoxDefaultTimeframePreference,
	ProxmoxPaneClose,
	ProxmoxPanePreference,
	ProxmoxRefreshMinutesPreference,
	type ProxmoxTimeframe,
} from "./contract.ts";
import { ProxmoxPane, proxmoxPaneRoute } from "./contract.web.ts";
import { ProxmoxIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { proxmoxPlugin } from "./plugin.ts";
import {
	ProxmoxClusterMake,
	ProxmoxClusterSettings,
	ProxmoxClusterStatus,
	ProxmoxClusterView,
	ProxmoxSidePane,
	SUMMARY_READ,
} from "./proxmox-views.tsx";

export { ProxmoxIcon } from "./icon.tsx";
export {
	ProxmoxClusterDashboard,
	ProxmoxClusterMake,
	ProxmoxClusterSettings,
	ProxmoxClusterStatus,
	ProxmoxClusterView,
	ProxmoxSidePane,
} from "./proxmox-views.tsx";

const CURRENT = ["current"] as const;
const WORKSPACE_INFO = ["info"] as const;
const CLOSE_READ = [] as const;
const handledCloseByArea = new WeakMap<object, { id: number; at: number }>();

export const OpenProxmoxPaneCommand: Command = {
	id: proxmoxPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: ProxmoxIcon,
};

export const OpenProxmoxSettingsCommand: Command = {
	id: proxmoxPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: ProxmoxIcon,
};

// Tab-name reporters stay subscribed for background tabs as well as the visible one.
export function ProxmoxPaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(ProxmoxPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, ({ value, at }) => {
		if (!tabs) return;
		const last = handledCloseByArea.get(tabs.area);
		if (last?.id === value.id && last.at === at) return;
		handledCloseByArea.set(tabs.area, { id: value.id, at });
		const ids = closableSidePaneIds(tabs.views, ProxmoxPane.part);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

function ProxmoxSessionCommands({ open }: SideCommandsProps<ConversationKey | undefined>) {
	useCommand(OpenProxmoxPaneCommand, () => open(undefined));
	return null;
}

function makeProxmoxSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: ProxmoxPane,
		title: messages.message("paneTitle"),
		icon: ProxmoxIcon,
		component: ProxmoxSidePane,
		tabName: ProxmoxPaneCloseWatcher,
		route: proxmoxPaneRoute,
		keepMounted: false,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: ProxmoxSessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makeProxmoxSidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeProxmoxSidePart(false)];

export default defineFacet((host, self) => {
	thingPage(self, ClusterKind, {
		title: messages.message("kindTitle"),
		icon: ProxmoxIcon,
		configuration: true,
		views: [
			{
				id: ClusterView,
				title: messages.message("viewTitle"),
				area: "main",
				component: ProxmoxClusterView,
				read: SUMMARY_READ,
			},
		],
		make: { component: ProxmoxClusterMake },
		settings: { component: ProxmoxClusterSettings, read: SUMMARY_READ },
		status: { component: ProxmoxClusterStatus, read: SUMMARY_READ },
	});

	let setMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, proxmoxPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuVisible = (inMenu) => partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const Hold = () => <ProxmoxHold onMenuChange={(inMenu) => setMenuVisible?.(inMenu)} />;

	self.contribute(Translations, messages.translations);
	pageHold(self, Hold);
	command(self, OpenProxmoxPaneCommand);
	command(self, OpenProxmoxSettingsCommand);
	preferenceSection(self, {
		name: "proxmox",
		title: messages.message("sectionTitle"),
		icon: ProxmoxIcon,
		component: ProxmoxPreferenceSection,
	});
});

function ProxmoxHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const me = useMe();
	const prefHold = useHeld(MyPreferences, { key: ProxmoxPanePreference.name }, CURRENT);
	const enabled =
		prefHold.kind === "ready"
			? readPreferenceValue(ProxmoxPanePreference, prefHold.held.data.current)
			: ProxmoxPanePreference.default;

	useLayoutEffect(() => {
		onMenuChange(enabled);
	}, [enabled, onMenuChange]);

	const signedIn = me?.kind === "person";
	useCommand(OpenProxmoxSettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["proxmox"]) : undefined);
	return null;
}

function GlobalClustersList({ piWorkspace }: { readonly piWorkspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const clusters = useThings(piWorkspace, { kind: ClusterKind });
	const piSettingsHref = links.href({ kind: "workspace", workspace: piWorkspace }, { kind: "settings" });

	return (
		<Stack gap="small">
			<RowHeading>{t("clustersHeading")}</RowHeading>
			{clusters.kind === "ready" && clusters.rows.length > 0 ? (
				<RowList data={{ "data-proxmox-global-clusters": "" }}>
					{clusters.rows.map((row) => (
						<ValueRow
							data={{ "data-proxmox-global-cluster": row.thing }}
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
						data={{ "data-proxmox-open-pi-settings": "" }}
						href={piSettingsHref}
						label={t("openGlobalSettings")}
						value=""
					/>
				</RowList>
			) : (
				<>
					<RowNote>{t("noGlobalClusters")}</RowNote>
					<RowList>
						<ValueRow
							data={{ "data-proxmox-open-pi-settings": "" }}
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

export function ProxmoxPreferenceSection() {
	const { t } = useMessages(messages);
	const [refreshMinutes, setRefreshMinutes] = usePreference(ProxmoxRefreshMinutesPreference);
	const minutesAction = useAction();
	const [autoRefresh, setAutoRefresh] = usePreference(ProxmoxAutoRefreshPreference);
	const refreshAction = useAction();
	const [paneEnabled, setPaneEnabled] = usePreference(ProxmoxPanePreference);
	const [defaultTimeframe, setDefaultTimeframe] = usePreference(ProxmoxDefaultTimeframePreference);
	const paneAction = useAction();
	const tfAction = useAction();

	const piHold = useWorkspace(PI_WORKSPACE, WORKSPACE_INFO);
	const piInfo = piHold.kind === "ready" ? piHold.held.data.info : undefined;

	const timeframeOptions: readonly { value: ProxmoxTimeframe; label: string }[] = [
		{ value: "hour", label: t("timeframeHour") },
		{ value: "day", label: t("timeframeDay") },
		{ value: "week", label: t("timeframeWeek") },
	];

	return (
		<Stack
			data-proxmox-preferences=""
			gap="medium"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={paneEnabled}
					data={{ "data-proxmox-pane-checkbox": "" }}
					description={t("enablePaneDescription")}
					disabled={paneAction.pending}
					label={t("enablePaneLabel")}
					onChange={(next) => void paneAction.run((ctx) => setPaneEnabled(next, ctx))}
				/>
				<CheckRow
					checked={autoRefresh}
					data={{ "data-proxmox-auto-refresh": "" }}
					description={t("autoRefreshDescription")}
					disabled={refreshAction.pending}
					label={t("autoRefreshLabel")}
					onChange={(next) => void refreshAction.run((ctx) => setAutoRefresh(next, ctx))}
				/>
				<ValueRow
					data={{ "data-proxmox-timeframe-pick": defaultTimeframe }}
					label={t("defaultTimeframeLabel")}
					value={
						<SegmentedControl.Root<ProxmoxTimeframe>
							aria-label={t("defaultTimeframeLabel")}
							density="compact"
							disabled={tfAction.pending}
							onValueChange={([next]) => {
								if (next) void tfAction.run((ctx) => setDefaultTimeframe(next, ctx));
							}}
							value={[defaultTimeframe]}
						>
							{timeframeOptions.map(({ value, label }) => (
								<SegmentedControl.Item data-proxmox-pref-tf={value} key={value} value={value}>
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
			<ErrorLine text={paneAction.error ?? refreshAction.error ?? minutesAction.error ?? tfAction.error} />
			{piInfo?.present === true ? <GlobalClustersList piWorkspace={piInfo.workspace} /> : null}
		</Stack>
	);
}
