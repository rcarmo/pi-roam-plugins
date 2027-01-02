// Web facet for `rcarmo.powertoys`: mounts compose-box thumb dragger, solo Invite-chip filter,
// contextual browser-title follower, System sidebar meters, native Cmd+K dock/pane commands,
// and Timing waterfall pane (`SessionParts`), and exposes `Your preferences -> PowerToys`.

import "./powertoys.css";
import { Stack } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	contribute,
	defineFacet,
	Pi,
	type SessionId,
	Translations,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, Machines } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CheckRow,
	type Command,
	Components,
	command,
	componentOf,
	DockToRightIcon,
	ErrorLine,
	PageConnection,
	pageHold,
	RowList,
	RowNote,
	thingPage,
	useAction,
	useCommand,
	useErrorText,
	useHeld,
	useHeldEach,
	useLocate,
	useMe,
	useMessages,
	useNames,
	useRegistry,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { SessionHere } from "@earendil-works/pi-roam/v1/web/coding";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { ModelChoices, ModelCommands, ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import { markOf } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	ComposerFooterView,
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActiveAgentsController } from "./active-agents-footer.tsx";
import {
	ActiveAgentsPreference,
	ComposerResizePreference,
	FocusTitlePreference,
	HandoffRequestPreference,
	HideInvitePreference,
	HorizontalTerminalTabsPreference,
	IPadScribblePreference,
	LinkPreviewsPreference,
	LocalImagesPreference,
	MachineLocationIconPreference,
	PaneControlsPreference,
	PowertoysSettingsKind,
	PowertoysTerminalUpload,
	QuestionReminderPreference,
	SystemMetersPreference,
	TerminalDropPastePreference,
	TimingPanePreference,
	VoiceDictationPreference,
} from "./contract.ts";
import { TimingPane, timingPaneRoute } from "./contract.web.ts";
import { contributeHandoffRequest } from "./handoff-request.tsx";
import { PowertoysIcon } from "./icon.tsx";
import { LinkPreviews } from "./link-previews.tsx";
import { messages } from "./messages.ts";
import { SystemMetersDockController } from "./meters-dock.tsx";
import { PowertoysModelCommands } from "./model-commands.tsx";
import { ModelAllowlistSection, PowertoysModelChoices, PowertoysModelPicker } from "./model-picker.tsx";
import { mountPaneControlsController } from "./pane-controls.ts";
import { powertoysPlugin } from "./plugin.ts";
import { contributeQuestionReminder } from "./question-reminder.tsx";
import { PowertoysComposerFooter } from "./remote-location.tsx";
import { mountComposerResizeController } from "./resize.ts";
import { isIPadWebKit, mountScribbleWorkaround } from "./scribble.ts";
import { PowertoysSessionHere } from "./session-here.tsx";
import {
	mountTerminalDropPasteController,
	soleTerminalUploadMachine,
	watchTerminalUploadSessions,
} from "./terminal-upload.ts";
import { CloseTimingCommand, TimingSidePane, TimingWaterfallIcon } from "./timing-pane.tsx";
import {
	followDocumentTitle,
	formatFocusDocumentTitle,
	observeTitleMutations,
	readMountedSessionId,
	type SessionTitleFacts,
} from "./title.ts";
import { contributeDictation } from "./voice/contribution.tsx";
import { messages as voiceMessages } from "./voice/messages.ts";

export { SystemMetersDockController, SystemMetersPopoverContent, SystemMetersRailSection } from "./meters-dock.tsx";
export { CloseTimingCommand, TimingSidePane, TimingWaterfallIcon } from "./timing-pane.tsx";

const CURRENT = ["current"] as const;
const SESSION_FIELDS = ["info", "activity"] as const;
const NO_MARKS = {} as const;
const SUBSCRIPTIONS_RAIL_PREF_KEY = "rcarmo.subscriptions.rail-panel";
const EMPTY_READ = [] as const;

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

export const ShowSystemMetersCommand: Command = {
	id: powertoysPlugin.id("show-system-meters"),
	title: messages.message("commandShowSystemMeters"),
	icon: PowertoysIcon,
};

export const HideSystemMetersCommand: Command = {
	id: powertoysPlugin.id("hide-system-meters"),
	title: messages.message("commandHideSystemMeters"),
	icon: PowertoysIcon,
};

export const ShowSubscriptionsDockCommand: Command = {
	id: powertoysPlugin.id("show-subscriptions-dock"),
	title: messages.message("commandShowSubscriptionsDock"),
	icon: DockToRightIcon,
};

export const HideSubscriptionsDockCommand: Command = {
	id: powertoysPlugin.id("hide-subscriptions-dock"),
	title: messages.message("commandHideSubscriptionsDock"),
	icon: DockToRightIcon,
};

function TimingSessionCommands({
	open,
	inMenu,
}: SideCommandsProps<ConversationKey | undefined> & { readonly inMenu: boolean }) {
	useCommand(OpenTimingCommand, inMenu ? () => open(undefined) : undefined);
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
		commands: (props) => <TimingSessionCommands {...props} inMenu={inMenu} />,
	});
}

export default defineFacet((host, self) => {
	let setTimingMenuVisibility: ((inMenu: boolean) => void) | undefined;
	contribute(host, powertoysPlugin.id("session-parts"), (contribSelf) => {
		let curTiming = false;
		const partsCell = contribSelf.writable<readonly SessionPart[]>([makeTimingSidePart(false)]);
		setTimingMenuVisibility = (inMenu) => {
			if (curTiming === inMenu) return;
			curTiming = inMenu;
			partsCell.set([makeTimingSidePart(inMenu)]);
		};
		contribSelf.contribute(SessionParts, partsCell);
	});

	const PowertoysPageHold = () => <PowertoysHold onTimingMenuChange={(inMenu) => setTimingMenuVisibility?.(inMenu)} />;

	self.contribute(Translations, [...messages.translations, ...voiceMessages.translations]);
	self.contribute(Components, [
		componentOf(SessionHere, PowertoysSessionHere, { replaces: true }),
		componentOf(ModelPicker, PowertoysModelPicker, { replaces: true }),
		componentOf(ModelChoices, PowertoysModelChoices, { replaces: true }),
		componentOf(ModelCommands, PowertoysModelCommands, { replaces: true }),
		componentOf(ComposerFooterView, PowertoysComposerFooter, { replaces: true }),
	]);
	pageHold(self, PowertoysPageHold);
	contributeQuestionReminder(host, self);
	// Keep dictation ahead of handoff when the composer puts extra phone controls in More.
	contributeDictation(host, self);
	contributeHandoffRequest(host, self);
	for (const each of [
		OpenPowertoysCommand,
		OpenTimingCommand,
		CloseTimingCommand,
		ShowSystemMetersCommand,
		HideSystemMetersCommand,
		ShowSubscriptionsDockCommand,
		HideSubscriptionsDockCommand,
	]) {
		command(self, each);
	}
	thingPage(self, PowertoysSettingsKind, {
		title: messages.message("sectionTitle"),
		icon: PowertoysIcon,
		views: [],
		configuration: true,
		settings: { component: PowertoysPreferenceSection },
	});
	preferenceSection(self, {
		name: "powertoys",
		title: messages.message("sectionTitle"),
		icon: PowertoysIcon,
		component: PowertoysPreferenceSection,
	});
});

export function PowertoysHold({ onTimingMenuChange }: { readonly onTimingMenuChange?: (inMenu: boolean) => void }) {
	const me = useMe();
	const signedIn = me?.kind === "person";
	const isOwner = me?.kind === "person" && me.owner;

	const timingPaneHold = useHeld(MyPreferences, { key: TimingPanePreference.name }, CURRENT);
	const systemMetersHold = useHeld(MyPreferences, { key: SystemMetersPreference.name }, CURRENT);
	const resizeHold = useHeld(MyPreferences, { key: ComposerResizePreference.name }, CURRENT);
	const hideInviteHold = useHeld(MyPreferences, { key: HideInvitePreference.name }, CURRENT);
	const focusTitleHold = useHeld(MyPreferences, { key: FocusTitlePreference.name }, CURRENT);
	const subRailHold = useHeld(MyPreferences, isOwner ? { key: SUBSCRIPTIONS_RAIL_PREF_KEY } : undefined, CURRENT);
	const paneControlsHold = useHeld(MyPreferences, { key: PaneControlsPreference.name }, CURRENT);
	const termDropHold = useHeld(MyPreferences, { key: TerminalDropPastePreference.name }, CURRENT);

	const horizontalTabs = useHeld(MyPreferences, { key: HorizontalTerminalTabsPreference.name }, CURRENT);
	const horizontalTabsEnabled =
		horizontalTabs.kind === "ready" &&
		readPreferenceValue(HorizontalTerminalTabsPreference, horizontalTabs.held.data.current);
	useLayoutEffect(() => {
		if (!horizontalTabsEnabled) return;
		const root = document.documentElement;
		root.setAttribute("data-powertoys-horizontal-terminal-tabs", "");
		return () => root.removeAttribute("data-powertoys-horizontal-terminal-tabs");
	}, [horizontalTabsEnabled]);

	const timingPaneEnabled =
		timingPaneHold.kind === "ready" && readPreferenceValue(TimingPanePreference, timingPaneHold.held.data.current);
	const systemMetersEnabled =
		systemMetersHold.kind === "ready" &&
		readPreferenceValue(SystemMetersPreference, systemMetersHold.held.data.current);
	const resizeEnabled =
		resizeHold.kind === "ready" && readPreferenceValue(ComposerResizePreference, resizeHold.held.data.current);
	const hideInviteEnabled =
		hideInviteHold.kind === "ready" && readPreferenceValue(HideInvitePreference, hideInviteHold.held.data.current);
	const focusTitleEnabled =
		focusTitleHold.kind === "ready" && readPreferenceValue(FocusTitlePreference, focusTitleHold.held.data.current);
	const paneControlsEnabled =
		paneControlsHold.kind === "ready" &&
		readPreferenceValue(PaneControlsPreference, paneControlsHold.held.data.current);
	const termDropEnabled =
		termDropHold.kind === "ready" && readPreferenceValue(TerminalDropPastePreference, termDropHold.held.data.current);

	const metersReady = isOwner && systemMetersHold.kind === "ready";
	const metersAction = useAction(systemMetersHold.kind === "ready" ? systemMetersHold.held : undefined);
	const setMeters = (next: boolean) =>
		metersReady
			? () => metersAction.run((ctx) => systemMetersHold.held.plain.set({ version: 1, value: next }, ctx))
			: undefined;

	const subscriptionsDeclared = isOwner && subRailHold.kind === "ready" && subRailHold.held.data.current.version === 1;
	const subscriptionsRailEnabled =
		subscriptionsDeclared && typeof subRailHold.held.data.current.value === "boolean"
			? subRailHold.held.data.current.value
			: true;
	const subAction = useAction(subRailHold.kind === "ready" ? subRailHold.held : undefined);
	const setSubscriptionsDock = (next: boolean) =>
		subscriptionsDeclared
			? () => subAction.run((ctx) => subRailHold.held.plain.set({ version: 1, value: next }, ctx))
			: undefined;

	const { t } = useMessages(messages);
	const label = t("handleLabel");
	const hint = t("handleHint");

	useLayoutEffect(() => {
		onTimingMenuChange?.(timingPaneEnabled);
	}, [onTimingMenuChange, timingPaneEnabled]);

	const zoomPaneLabel = t("paneZoomLabel");
	const restorePaneLabel = t("paneRestoreLabel");
	const restoreBadgeLabel = t("paneRestoreBadge");
	const splitRightLabel = t("paneSplitRightLabel");
	const splitDownLabel = t("paneSplitDownLabel");
	const moveLeftLabel = t("paneMoveLeftLabel");
	const moveRightLabel = t("paneMoveRightLabel");
	const moveUpLabel = t("paneMoveUpLabel");
	const moveDownLabel = t("paneMoveDownLabel");

	useEffect(() => {
		if (!resizeEnabled) return;
		return mountComposerResizeController(document.body, { label, hint });
	}, [resizeEnabled, label, hint]);

	useEffect(() => {
		if (!paneControlsEnabled) return;
		return mountPaneControlsController(document.body, {
			zoomPane: zoomPaneLabel,
			restorePane: restorePaneLabel,
			restoreBadge: restoreBadgeLabel,
			splitRight: splitRightLabel,
			splitDown: splitDownLabel,
			moveLeft: moveLeftLabel,
			moveRight: moveRightLabel,
			moveUp: moveUpLabel,
			moveDown: moveDownLabel,
		});
	}, [
		paneControlsEnabled,
		zoomPaneLabel,
		restorePaneLabel,
		restoreBadgeLabel,
		splitRightLabel,
		splitDownLabel,
		moveLeftLabel,
		moveRightLabel,
		moveUpLabel,
		moveDownLabel,
	]);

	useLayoutEffect(() => {
		const root = document.documentElement;
		if (hideInviteEnabled) root.dataset.powertoysHideInvite = "";
		else delete root.dataset.powertoysHideInvite;
		return () => {
			delete root.dataset.powertoysHideInvite;
		};
	}, [hideInviteEnabled]);

	useCommand(OpenPowertoysCommand, signedIn ? () => openModalRoute(MeModalRoute, ["powertoys"]) : undefined);
	useCommand(ShowSystemMetersCommand, !systemMetersEnabled ? setMeters(true) : undefined);
	useCommand(HideSystemMetersCommand, systemMetersEnabled ? setMeters(false) : undefined);
	useCommand(ShowSubscriptionsDockCommand, !subscriptionsRailEnabled ? setSubscriptionsDock(true) : undefined);
	useCommand(HideSubscriptionsDockCommand, subscriptionsRailEnabled ? setSubscriptionsDock(false) : undefined);

	return (
		<>
			{termDropEnabled && signedIn ? <TerminalUploadController /> : null}
			{focusTitleEnabled ? <FocusTitleFollower /> : null}
			{me?.kind === "person" ? <ScribbleController key={me.person} /> : null}
			{signedIn ? <LinkPreviews owner={isOwner} /> : null}
			{signedIn ? <ActiveAgentsController /> : null}
			{isOwner && systemMetersEnabled ? <SystemMetersDockController /> : null}
		</>
	);
}

function ScribbleController() {
	const preference = useHeld(MyPreferences, { key: IPadScribblePreference.name }, CURRENT);
	const enabled =
		preference.kind === "ready" && readPreferenceValue(IPadScribblePreference, preference.held.data.current);
	useLayoutEffect(() => {
		if (enabled && isIPadWebKit(navigator)) return mountScribbleWorkaround(document);
	}, [enabled]);
	return null;
}

const MACHINE_ROWS = ["machines"] as const;

function TerminalUploadController() {
	const { t } = useMessages(messages);
	const errorText = useErrorText();
	const upload = useHeld(PowertoysTerminalUpload, {}, EMPTY_READ);
	const client = upload.kind === "ready" ? upload.held.plain : undefined;
	const connection = useRegistry(PageConnection);
	const [sessions, setSessions] = useState<SessionId[]>([]);
	const machines = useHeldEach(
		Machines,
		sessions.map((workspace) => ({ workspace })),
		MACHINE_ROWS,
	);
	const targets = useRef(new Map<SessionId, MachineId>());
	useLayoutEffect(() => {
		const next = new Map<SessionId, MachineId>();
		if (connection === "connected") {
			for (const [i, session] of sessions.entries()) {
				const hold = machines[i];
				const machine = hold?.kind === "ready" && soleTerminalUploadMachine(hold.held.data.machines.rows);
				if (machine) next.set(session, machine);
			}
		}
		targets.current = next;
	}, [sessions, machines, connection]);
	useEffect(() => watchTerminalUploadSessions(document.body, setSessions), []);
	const unknownTarget = t("terminalUploadUnknownTarget");
	const inactiveTarget = t("terminalUploadInactiveTarget");
	const targetChanged = t("terminalUploadTargetChanged");
	useLayoutEffect(
		() =>
			mountTerminalDropPasteController(
				document.body,
				{
					upload: (args) => {
						if (!client) throw new Error(unknownTarget);
						return client.uploadFiles(
							{ session: args.session, machine: args.machine, files: [...args.files] },
							BACKGROUND_CONTEXT,
						);
					},
				},
				{
					machineFor: (session) => (client ? targets.current.get(session) : undefined),
					unknownTarget,
					inactiveTarget,
					targetChanged,
					errorText,
				},
			),
		[client, errorText, inactiveTarget, targetChanged, unknownTarget],
	);
	return null;
}

function FocusTitleFollower() {
	const { t } = useMessages(messages);
	const originalTitle = useRef<string | null>(null);
	const [sessionId, setSessionId] = useState<string | undefined>(undefined);
	const factsRef = useRef<SessionTitleFacts | undefined>(undefined);
	const frameRef = useRef(0);
	const timerRef = useRef<number | undefined>(undefined);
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
		// Ignore late session-probe cleanup after this hold has handed over the title.
		if (originalTitle.current === null) return;
		const foundSession = readMountedSessionId(document);
		setSessionId((prev) => (prev === foundSession ? prev : foundSession));
		const nextTitle = formatFocusDocumentTitle(document, foundSession !== undefined ? factsRef.current : undefined, {
			appTitle: originalTitle.current,
			...labelsRef.current,
			workingFrame: frameRef.current,
		});
		const domStatus = document
			.querySelector<HTMLElement>("[data-coding-title-mark]")
			?.dataset.codingTitleMark?.trim();
		const status = (foundSession !== undefined ? factsRef.current?.status : undefined) ?? domStatus;
		const working = status === "working" && /[\u2800-\u28ff]/u.test(nextTitle);
		if (working && timerRef.current === undefined) {
			timerRef.current = window.setTimeout(() => {
				timerRef.current = undefined;
				frameRef.current++;
				syncNow();
			}, 500);
		} else if (!working && timerRef.current !== undefined) {
			window.clearTimeout(timerRef.current);
			timerRef.current = undefined;
			frameRef.current = 0;
		}
		if (document.title !== nextTitle) {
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

	useLayoutEffect(
		() =>
			followDocumentTitle(document, (original) => {
				originalTitle.current = original;
				syncNow();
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

				const observer = observeTitleMutations(document.body, schedule);

				window.addEventListener("popstate", schedule, { signal });
				document.addEventListener("focusin", schedule, { signal });
				document.addEventListener("click", schedule, { signal });

				const nav = (window as unknown as { navigation?: EventTarget }).navigation;
				nav?.addEventListener("currententrychange", schedule, { signal });

				return () => {
					observer.disconnect();
					abort.abort();
					window.clearTimeout(timerRef.current);
					timerRef.current = undefined;
					frameRef.current = 0;
					originalTitle.current = null;
				};
			}),
		[syncNow],
	);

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
	const { t: voice } = useMessages(voiceMessages);
	const me = useMe();
	const [linkPreviewsEnabled, setLinkPreviewsEnabled] = usePreference(LinkPreviewsPreference);
	const linkPreviewsAction = useAction();
	const [localImages, setLocalImages] = usePreference(LocalImagesPreference);
	const localImagesAction = useAction();
	const [timingPaneEnabled, setTimingPaneEnabled] = usePreference(TimingPanePreference);
	const [systemMetersEnabled, setSystemMetersEnabled] = usePreference(SystemMetersPreference);
	const [activeAgentsEnabled, setActiveAgentsEnabled] = usePreference(ActiveAgentsPreference);
	const activeAgentsAction = useAction();
	const [questionReminderEnabled, setQuestionReminderEnabled] = usePreference(QuestionReminderPreference);
	const questionReminderAction = useAction();
	const [handoffRequestEnabled, setHandoffRequestEnabled] = usePreference(HandoffRequestPreference);
	const handoffRequestAction = useAction();
	const [resizeEnabled, setResizeEnabled] = usePreference(ComposerResizePreference);
	const [dictationEnabled, setDictationEnabled] = usePreference(VoiceDictationPreference);
	const [scribbleEnabled, setScribbleEnabled] = usePreference(IPadScribblePreference);
	const [hideInviteEnabled, setHideInviteEnabled] = usePreference(HideInvitePreference);
	const [focusTitleEnabled, setFocusTitleEnabled] = usePreference(FocusTitlePreference);
	const [paneControlsEnabled, setPaneControlsEnabled] = usePreference(PaneControlsPreference);
	const [termDropEnabled, setTermDropEnabled] = usePreference(TerminalDropPastePreference);
	const [machineLocationIconEnabled, setMachineLocationIconEnabled] = usePreference(MachineLocationIconPreference);

	const [horizontalTabs, setHorizontalTabs] = usePreference(HorizontalTerminalTabsPreference);
	const horizontalTabsAction = useAction();

	const timingPaneAction = useAction();
	const systemMetersAction = useAction();
	const resizeAction = useAction();
	const dictationAction = useAction();
	const scribbleAction = useAction();
	const hideInviteAction = useAction();
	const focusTitleAction = useAction();
	const paneControlsAction = useAction();
	const termDropAction = useAction();
	const machineLocationIconAction = useAction();

	const activeError =
		linkPreviewsAction.error ??
		localImagesAction.error ??
		timingPaneAction.error ??
		systemMetersAction.error ??
		activeAgentsAction.error ??
		questionReminderAction.error ??
		handoffRequestAction.error ??
		resizeAction.error ??
		dictationAction.error ??
		scribbleAction.error ??
		hideInviteAction.error ??
		focusTitleAction.error ??
		paneControlsAction.error ??
		termDropAction.error ??
		machineLocationIconAction.error ??
		horizontalTabsAction.error;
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
					checked={activeAgentsEnabled}
					data={{ "data-powertoys-active-agents-checkbox": "" }}
					description={t("activeAgentsDescription")}
					disabled={activeAgentsAction.pending}
					label={t("activeAgentsLabel")}
					onChange={(next) => void activeAgentsAction.run((ctx) => setActiveAgentsEnabled(next, ctx))}
				/>
				<CheckRow
					checked={questionReminderEnabled}
					data={{ "data-powertoys-question-reminder-checkbox": "" }}
					description={t("questionReminderDescription")}
					disabled={questionReminderAction.pending}
					label={t("questionReminderLabel")}
					onChange={(next) => void questionReminderAction.run((ctx) => setQuestionReminderEnabled(next, ctx))}
				/>
				<CheckRow
					checked={handoffRequestEnabled}
					description={t("handoffRequestDescription")}
					disabled={handoffRequestAction.pending}
					label={t("handoffRequestLabel")}
					onChange={(next) => void handoffRequestAction.run((ctx) => setHandoffRequestEnabled(next, ctx))}
				/>
				{me?.kind === "person" && me.owner ? (
					<CheckRow
						checked={linkPreviewsEnabled}
						data={{ "data-powertoys-link-previews-checkbox": "" }}
						description={t("linkPreviewsDescription")}
						disabled={linkPreviewsAction.pending}
						label={t("linkPreviewsLabel")}
						onChange={(next) => void linkPreviewsAction.run((ctx) => setLinkPreviewsEnabled(next, ctx))}
					/>
				) : null}
				<CheckRow
					checked={localImages}
					data={{ "data-powertoys-local-images-checkbox": "" }}
					description={t("localImagesDescription")}
					disabled={localImagesAction.pending}
					label={t("localImagesLabel")}
					onChange={(next) => void localImagesAction.run((ctx) => setLocalImages(next, ctx))}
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
					checked={dictationEnabled}
					description={voice("settingDescription")}
					disabled={dictationAction.pending}
					label={voice("setting")}
					onChange={(next) => void dictationAction.run((ctx) => setDictationEnabled(next, ctx))}
				/>
				<CheckRow
					checked={scribbleEnabled}
					description={t("scribbleDescription")}
					disabled={scribbleAction.pending}
					label={t("scribbleLabel")}
					onChange={(next) => void scribbleAction.run((ctx) => setScribbleEnabled(next, ctx))}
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
				<CheckRow
					checked={paneControlsEnabled}
					data={{ "data-powertoys-pane-controls-checkbox": "" }}
					description={t("paneControlsDescription")}
					disabled={paneControlsAction.pending}
					label={t("paneControlsLabel")}
					onChange={(next) => void paneControlsAction.run((ctx) => setPaneControlsEnabled(next, ctx))}
				/>
				<CheckRow
					checked={termDropEnabled}
					data={{ "data-powertoys-terminal-drop-checkbox": "" }}
					description={t("terminalDropPasteDescription")}
					disabled={termDropAction.pending}
					label={t("terminalDropPasteLabel")}
					onChange={(next) => void termDropAction.run((ctx) => setTermDropEnabled(next, ctx))}
				/>
				<CheckRow
					checked={machineLocationIconEnabled}
					data={{ "data-powertoys-machine-icon-checkbox": "" }}
					description={t("machineLocationIconDescription")}
					disabled={machineLocationIconAction.pending}
					label={t("machineLocationIconLabel")}
					onChange={(next) =>
						void machineLocationIconAction.run((ctx) => setMachineLocationIconEnabled(next, ctx))
					}
				/>
				<CheckRow
					checked={horizontalTabs}
					data={{ "data-powertoys-horizontal-terminal-tabs-checkbox": "" }}
					description={t("horizontalTerminalTabsDescription")}
					disabled={horizontalTabsAction.pending}
					label={t("horizontalTerminalTabsLabel")}
					onChange={(next) => void horizontalTabsAction.run((ctx) => setHorizontalTabs(next, ctx))}
				/>
			</RowList>
			<ErrorLine text={activeError} />
			<ModelAllowlistSection />
		</Stack>
	);
}
