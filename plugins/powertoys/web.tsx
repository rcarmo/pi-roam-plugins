// Web facet for `rcarmo.powertoys`: mounts the compose-box thumb dragger, solo Invite-chip filter,
// contextual browser-title follower, and splittable Timing waterfall pane (`SessionParts`),
// and exposes `Your preferences -> PowerToys`.

import "./powertoys.css";
import { Stack } from "@earendil-works/elanor-react";
import { contribute, defineFacet, Pi, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CheckRow,
	type Command,
	Components,
	command,
	componentOf,
	ErrorLine,
	pageHold,
	RowList,
	RowNote,
	useAction,
	useCommand,
	useHeld,
	useLocate,
	useMe,
	useMessages,
	useNames,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { SessionHere } from "@earendil-works/pi-roam/v1/web/coding";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { markOf } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	ComposerResizePreference,
	FocusTitlePreference,
	HideInvitePreference,
	SystemMetersPreference,
	TimingPanePreference,
} from "./contract.ts";
import { TimingPane, timingPaneRoute } from "./contract.web.ts";
import { PowertoysIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { SystemMetersDockController } from "./meters-dock.tsx";
import { powertoysPlugin } from "./plugin.ts";
import { mountComposerResizeController } from "./resize.ts";
import { PowertoysSessionHere } from "./session-here.tsx";
import { TimingSidePane, TimingWaterfallIcon } from "./timing-pane.tsx";
import { formatFocusDocumentTitle, readMountedSessionId, type SessionTitleFacts } from "./title.ts";

export { SystemMetersDockController, SystemMetersPopoverContent, SystemMetersRailSection } from "./meters-dock.tsx";
export { TimingSidePane, TimingWaterfallIcon } from "./timing-pane.tsx";

const CURRENT = ["current"] as const;
const SESSION_FIELDS = ["info", "activity"] as const;
const NO_MARKS = {} as const;

export const OpenPowertoysCommand: Command = {
	id: powertoysPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: PowertoysIcon,
};

export const OpenTimingCommand: Command = {
	id: powertoysPlugin.id("open-timing"),
	title: messages.message("commandOpenTiming"),
	icon: TimingWaterfallIcon,
};

function TimingSessionCommands({ open }: SideCommandsProps<ConversationKey | undefined>) {
	useCommand(OpenTimingCommand, () => open(undefined));
	return null;
}

function makeTimingSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: TimingPane,
		title: messages.message("timingPaneTitle"),
		icon: TimingWaterfallIcon,
		component: TimingSidePane,
		route: timingPaneRoute,
		keepMounted: true,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: TimingSessionCommands } : {}),
	});
}

const TIMING_MENU_PARTS: readonly SessionPart[] = [makeTimingSidePart(true)];
const TIMING_HIDDEN_PARTS: readonly SessionPart[] = [makeTimingSidePart(false)];

export default defineFacet((host, self) => {
	let setTimingMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, powertoysPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(TIMING_MENU_PARTS);
		setTimingMenuVisible = (inMenu) => partsCell.set(inMenu ? TIMING_MENU_PARTS : TIMING_HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const PowertoysPageHold = () => <PowertoysHold onTimingMenuChange={(inMenu) => setTimingMenuVisible?.(inMenu)} />;

	self.contribute(Translations, messages.translations);
	self.contribute(Components, [componentOf(SessionHere, PowertoysSessionHere, { replaces: true })]);
	pageHold(self, PowertoysPageHold);
	command(self, OpenPowertoysCommand);
	command(self, OpenTimingCommand);
	preferenceSection(self, {
		name: "powertoys",
		title: messages.message("sectionTitle"),
		icon: PowertoysIcon,
		component: PowertoysPreferenceSection,
	});
});

export function PowertoysHold({ onTimingMenuChange }: { readonly onTimingMenuChange?: (inMenu: boolean) => void }) {
	const me = useMe();
	const timingPaneHold = useHeld(MyPreferences, { key: TimingPanePreference.name }, CURRENT);
	const systemMetersHold = useHeld(MyPreferences, { key: SystemMetersPreference.name }, CURRENT);
	const resizeHold = useHeld(MyPreferences, { key: ComposerResizePreference.name }, CURRENT);
	const hideInviteHold = useHeld(MyPreferences, { key: HideInvitePreference.name }, CURRENT);
	const focusTitleHold = useHeld(MyPreferences, { key: FocusTitlePreference.name }, CURRENT);

	const timingPaneEnabled =
		timingPaneHold.kind === "ready"
			? readPreferenceValue(TimingPanePreference, timingPaneHold.held.data.current)
			: TimingPanePreference.default;
	const systemMetersEnabled =
		systemMetersHold.kind === "ready"
			? readPreferenceValue(SystemMetersPreference, systemMetersHold.held.data.current)
			: SystemMetersPreference.default;
	const resizeEnabled =
		resizeHold.kind === "ready"
			? readPreferenceValue(ComposerResizePreference, resizeHold.held.data.current)
			: ComposerResizePreference.default;
	const hideInviteEnabled =
		hideInviteHold.kind === "ready"
			? readPreferenceValue(HideInvitePreference, hideInviteHold.held.data.current)
			: HideInvitePreference.default;
	const focusTitleEnabled =
		focusTitleHold.kind === "ready"
			? readPreferenceValue(FocusTitlePreference, focusTitleHold.held.data.current)
			: FocusTitlePreference.default;

	const { t } = useMessages(messages);
	const label = t("handleLabel");
	const hint = t("handleHint");

	useLayoutEffect(() => {
		onTimingMenuChange?.(timingPaneEnabled);
	}, [onTimingMenuChange, timingPaneEnabled]);

	useEffect(() => {
		if (!resizeEnabled) return;
		return mountComposerResizeController(document.body, { label, hint });
	}, [resizeEnabled, label, hint]);

	useLayoutEffect(() => {
		const root = document.documentElement;
		if (hideInviteEnabled) root.dataset.powertoysHideInvite = "";
		else delete root.dataset.powertoysHideInvite;
		return () => {
			delete root.dataset.powertoysHideInvite;
		};
	}, [hideInviteEnabled]);

	const signedIn = me?.kind === "person";
	const isOwner = me?.kind === "person" && me.owner;
	useCommand(OpenPowertoysCommand, signedIn ? () => openModalRoute(MeModalRoute, ["powertoys"]) : undefined);

	return (
		<>
			{focusTitleEnabled ? <FocusTitleFollower /> : null}
			{isOwner && systemMetersEnabled ? <SystemMetersDockController /> : null}
		</>
	);
}

function FocusTitleFollower() {
	const { t } = useMessages(messages);
	const originalTitle = useRef<string | null>(null);
	const [sessionId, setSessionId] = useState<string | undefined>(() => readMountedSessionId(document));
	const factsRef = useRef<SessionTitleFacts | undefined>(undefined);
	const labelsRef = useRef({
		defaultPane: t("defaultPaneTitle"),
		inbox: t("inboxScreenTitle"),
		newSession: t("newSessionScreenTitle"),
	});
	labelsRef.current = {
		defaultPane: t("defaultPaneTitle"),
		inbox: t("inboxScreenTitle"),
		newSession: t("newSessionScreenTitle"),
	};

	const syncNow = useCallback(() => {
		if (originalTitle.current === null) {
			originalTitle.current = document.title;
		}
		const foundSession = readMountedSessionId(document);
		setSessionId((prev) => (prev === foundSession ? prev : foundSession));
		const nextTitle = formatFocusDocumentTitle(document, foundSession !== undefined ? factsRef.current : undefined, {
			appTitle: originalTitle.current,
			...labelsRef.current,
		});
		if (nextTitle !== "" && document.title !== nextTitle) {
			document.title = nextTitle;
		}
	}, []);

	const handleFacts = useCallback(
		(next: SessionTitleFacts | undefined) => {
			factsRef.current = next;
			syncNow();
		},
		[syncNow],
	);

	useLayoutEffect(() => {
		syncNow();
	}, [syncNow]);

	useEffect(() => {
		const abort = new AbortController();
		const { signal } = abort;
		let queued = false;
		const schedule = () => {
			if (queued || signal.aborted) return;
			queued = true;
			queueMicrotask(() => {
				queued = false;
				if (signal.aborted) return;
				syncNow();
			});
		};

		const observer = new MutationObserver(schedule);
		observer.observe(document.body, {
			childList: true,
			subtree: true,
			characterData: true,
			attributes: true,
			attributeFilter: [
				"data-focused",
				"data-active",
				"data-coding-session",
				"data-coding-title-mark",
				"aria-selected",
			],
		});

		window.addEventListener("popstate", schedule, { signal });
		document.addEventListener("focusin", schedule, { signal });
		document.addEventListener("click", schedule, { signal });

		const nav = (window as unknown as { navigation?: EventTarget }).navigation;
		nav?.addEventListener("currententrychange", schedule, { signal });

		return () => {
			observer.disconnect();
			abort.abort();
			if (originalTitle.current !== null) {
				document.title = originalTitle.current;
			}
		};
	}, [syncNow]);

	return sessionId === undefined ? null : (
		<SessionFactsProbe key={sessionId} onFacts={handleFacts} session={sessionId as SessionId} />
	);
}

function SessionFactsProbe({
	session,
	onFacts,
}: {
	readonly session: SessionId;
	readonly onFacts: (facts: SessionTitleFacts | undefined) => void;
}) {
	const held = useWorkspace(session, SESSION_FIELDS);
	const located = useLocate({ kind: "workspace", workspace: session });
	const names = useNames();

	const name = held.kind === "ready" ? held.held.data.info.name : "";
	const status =
		held.kind === "ready"
			? markOf({
					attention: held.held.data.activity.attention,
					summary: held.held.data.activity.summary,
					marks: NO_MARKS,
				})
			: undefined;

	let place: string | undefined;
	if (located.kind === "ready") {
		const parent = located.path.at(located.placement === "workspace" ? -2 : -1);
		place = parent === undefined || parent.kind === Pi.name ? undefined : names.place(parent.kind, parent.name);
	}

	useLayoutEffect(() => {
		onFacts(name === "" ? undefined : { name, place, status });
		return () => onFacts(undefined);
	}, [name, place, status, onFacts]);

	return null;
}

function PowertoysPreferenceSection() {
	const { t } = useMessages(messages);
	const [timingPaneEnabled, setTimingPaneEnabled] = usePreference(TimingPanePreference);
	const [systemMetersEnabled, setSystemMetersEnabled] = usePreference(SystemMetersPreference);
	const [resizeEnabled, setResizeEnabled] = usePreference(ComposerResizePreference);
	const [hideInviteEnabled, setHideInviteEnabled] = usePreference(HideInvitePreference);
	const [focusTitleEnabled, setFocusTitleEnabled] = usePreference(FocusTitlePreference);
	const timingPaneAction = useAction();
	const systemMetersAction = useAction();
	const resizeAction = useAction();
	const hideInviteAction = useAction();
	const focusTitleAction = useAction();
	return (
		<Stack
			data-powertoys-settings=""
			gap="small"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={timingPaneEnabled}
					data={{ "data-powertoys-timing-pane-checkbox": "" }}
					description={t("timingPaneDescription")}
					disabled={timingPaneAction.pending}
					label={t("timingPaneLabel")}
					onChange={(next) => void timingPaneAction.run((ctx) => setTimingPaneEnabled(next, ctx))}
				/>
				<CheckRow
					checked={systemMetersEnabled}
					data={{ "data-powertoys-system-meters-checkbox": "" }}
					description={t("systemMetersDescription")}
					disabled={systemMetersAction.pending}
					label={t("systemMetersLabel")}
					onChange={(next) => void systemMetersAction.run((ctx) => setSystemMetersEnabled(next, ctx))}
				/>
				<CheckRow
					checked={resizeEnabled}
					data={{ "data-powertoys-composer-resize-checkbox": "" }}
					description={t("composerResizeDescription")}
					disabled={resizeAction.pending}
					label={t("composerResizeLabel")}
					onChange={(next) => void resizeAction.run((ctx) => setResizeEnabled(next, ctx))}
				/>
				<CheckRow
					checked={hideInviteEnabled}
					data={{ "data-powertoys-hide-invite-checkbox": "" }}
					description={t("hideInviteDescription")}
					disabled={hideInviteAction.pending}
					label={t("hideInviteLabel")}
					onChange={(next) => void hideInviteAction.run((ctx) => setHideInviteEnabled(next, ctx))}
				/>
				<CheckRow
					checked={focusTitleEnabled}
					data={{ "data-powertoys-focus-title-checkbox": "" }}
					description={t("focusTitleDescription")}
					disabled={focusTitleAction.pending}
					label={t("focusTitleLabel")}
					onChange={(next) => void focusTitleAction.run((ctx) => setFocusTitleEnabled(next, ctx))}
				/>
			</RowList>
			<ErrorLine
				text={
					timingPaneAction.error ??
					systemMetersAction.error ??
					resizeAction.error ??
					hideInviteAction.error ??
					focusTitleAction.error
				}
			/>
		</Stack>
	);
}
