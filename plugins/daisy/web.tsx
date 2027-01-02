// Web facet for `rcarmo.daisy`: the Daisy session side pane (machine picker, scan
// controls and sunburst), commands and personal preferences.

import { Button, EmptyState, Stack } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	type Context,
	callerKeyOf,
	contribute,
	defineFacet,
	type PersonId,
	type SessionId,
	Translations,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CheckRow,
	type Command,
	command,
	ErrorLine,
	FolderOpenIcon,
	type Held,
	NotAvailable,
	PickRow,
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
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { FilesPane } from "@earendil-works/pi-roam/v1/web/files";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	type SidePartProps,
	sidePart,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	Fragment,
	type KeyboardEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { keepDraft } from "../../shared/draft-keys/draft-keys.ts";
import { FolderTerminalAction } from "../../shared/folder-terminal.web.ts";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { unprotectedSidePaneIds, usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { cursorColor } from "../../shared/presence-cursor/presence-cursor.tsx";
import { formatBinaryBytes } from "../../shared/resource-dashboard/byte-readings.ts";
import { DashboardAction } from "../../shared/resource-dashboard/dashboard-action.tsx";
import { Freshness } from "../../shared/resource-dashboard/freshness.tsx";
import { RefreshAction } from "../../shared/resource-dashboard/refresh-action.tsx";
import { MAX_PANE_SNAPSHOT, type SendTarget, usePaneSend } from "../../shared/send-to-agent/send-to-agent.tsx";
import { resolveZoomPath, Sunburst, type SunburstNode } from "../../shared/sunburst/sunburst.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import {
	DaisyAdmin,
	DaisyDepthPreference,
	DaisyLivePreference,
	DaisyPaneClose,
	DaisyPanePreference,
	DaisyPollPreference,
	DaisySession,
	type DaisyShared,
	type DaisyTarget,
	flatToTree,
	formatBytes,
	largestEntries,
	messages,
	type ScanResult,
	segmentInfos,
	type TreeNode,
} from "./contract.ts";
import { DaisyPane } from "./contract.web.ts";
import styles from "./daisy.module.css";
import { FolderEntries } from "./folder-entries.tsx";
import { DaisyIcon } from "./icon.tsx";
import { SCAN_WARNINGS, scanRootInput } from "./model.ts";
import { daisyPlugin } from "./plugin.ts";
import { DaisyScanSetup, DEPTH_OPTIONS, type TargetInput } from "./scan-setup.tsx";
import { watchKey } from "./updates.ts";

const POLL_OPTIONS = [
	["0", "pollOff"],
	["15", "poll15"],
	["30", "poll30"],
	["60", "poll60"],
	["120", "poll120"],
	["300", "poll300"],
] as const;

export { DaisyIcon } from "./icon.tsx";

const PROGRESS_READ = ["progress"] as const;
const SHARED_READ = ["shared"] as const;
const CURRENT_PREFS = ["current"] as const;
const CLOSE_READ = [] as const;

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(DaisyPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const ids = unprotectedSidePaneIds(
			tabs.area,
			closableSidePaneIds(tabs.views, DaisyPane.part),
			DaisyPane.part,
			() => session,
		);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

export const OpenDaisyPaneCommand: Command = {
	id: daisyPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: DaisyIcon,
};

export const OpenDaisySettingsCommand: Command = {
	id: daisyPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: SettingsIcon,
};

function DaisySessionCommands({ open }: SideCommandsProps<undefined>) {
	useCommand(OpenDaisyPaneCommand, () => open());
	return null;
}

function makeDaisySidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: DaisyPane,
		title: messages.message("paneTitle"),
		icon: DaisyIcon,
		component: DaisySidePane,
		tabName: PaneCloseWatcher,
		route: { parse: () => ({ value: undefined, inner: [] }), format: () => [] },
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: DaisySessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makeDaisySidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeDaisySidePart(false)];

export default defineFacet((host, self) => {
	self.contribute(Translations, messages.translations);

	let setMenuInParts: ((inMenu: boolean) => void) | undefined;
	contribute(host, daisyPlugin.id("session-parts"), (contribSelf) => {
		let currentInMenu = true;
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuInParts = (inMenu) => {
			if (currentInMenu === inMenu) return;
			currentInMenu = inMenu;
			partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		};
		contribSelf.contribute(SessionParts, partsCell);
	});

	const handleMenuChange = (on: boolean) => setMenuInParts?.(on);
	const DaisyPageHold = () => <DaisyPreferenceFollower onChange={handleMenuChange} />;
	pageHold(self, DaisyPageHold);

	command(self, OpenDaisyPaneCommand);
	command(self, OpenDaisySettingsCommand);

	preferenceSection(self, {
		name: "daisy",
		title: messages.message("sectionTitle"),
		icon: DaisyIcon,
		component: DaisyPreferenceSection,
	});
});

function DaisyPreferenceFollower({ onChange }: { readonly onChange: (enabled: boolean) => void }) {
	const hold = useHeld(MyPreferences, { key: DaisyPanePreference.name }, CURRENT_PREFS);
	let enabled = DaisyPanePreference.default;
	if (hold.kind === "ready" && hold.held.data.current != null) {
		enabled = readPreferenceValue(DaisyPanePreference, hold.held.data.current);
	}
	useLayoutEffect(() => {
		onChange(enabled);
	}, [enabled, onChange]);
	useCommand(OpenDaisySettingsCommand, () => openModalRoute(MeModalRoute, ["daisy"]));
	return null;
}

// All valid saved depths stay selectable, including values supplied outside the UI.

function DaisyPreferenceSection() {
	const { t } = useMessages(messages);
	const [enabled, setEnabled] = usePreference(DaisyPanePreference);
	const [depth, setDepth] = usePreference(DaisyDepthPreference);
	const [poll, setPoll] = usePreference(DaisyPollPreference);
	const [live, setLive] = usePreference(DaisyLivePreference);
	const action = useAction();
	return (
		<div data-daisy-settings="">
			<Stack gap="medium">
				<RowNote>{t("sectionLead")}</RowNote>
				<RowList>
					<CheckRow
						checked={live}
						data={{ "data-daisy-live-checkbox": "" }}
						description={t("liveDescription")}
						disabled={action.pending}
						label={t("liveLabel")}
						onChange={(next) => void action.run((ctx) => setLive(next, ctx))}
					/>
					<CheckRow
						checked={enabled}
						data={{ "data-daisy-pane-checkbox": "" }}
						description={t("paneDescription")}
						disabled={action.pending}
						label={t("paneLabel")}
						onChange={(next) => void action.run((ctx) => setEnabled(next, ctx))}
					/>
					<PickRow
						description={t("defaultDepthDescription")}
						label={t("defaultDepthLabel")}
						onPick={(next) => void action.run((ctx) => setDepth(Number(next), ctx))}
						options={DEPTH_OPTIONS}
						pending={action.pending}
						presentation="dropdown"
						value={String(depth)}
					/>
					<PickRow
						description={t("pollDescription")}
						label={t("pollLabel")}
						onPick={(next) => void action.run((ctx) => setPoll(Number(next), ctx))}
						options={POLL_OPTIONS.map(([value, key]) => ({ value, label: t(key) }))}
						pending={action.pending}
						presentation="dropdown"
						value={String(poll)}
					/>
				</RowList>
				<ErrorLine text={action.error} />
			</Stack>
		</div>
	);
}

type DaisyClient = Held<typeof DaisyAdmin, typeof PROGRESS_READ>["plain"];

export function DaisySidePane(props: Partial<SidePartProps<undefined>> & { readonly session: SessionId }) {
	const me = useMe();
	const hold = useHeld(DaisyAdmin, {}, PROGRESS_READ);
	const sessionHold = useHeld(DaisySession, { session: props.session }, SHARED_READ);
	if (hold.kind !== "ready") return <DaisyPaneStatus status={hold} loading="loadingDaisy" />;
	if (!me || me.kind !== "person") {
		return <DaisyPaneStatus status={{ kind: me ? "unavailable" : "loading" }} loading="loadingDaisy" />;
	}
	return (
		<DaisyPaneView
			key={JSON.stringify([props.session, me.person])}
			session={props.session}
			viewer={me.person}
			client={hold.held.plain}
			progress={hold.held.data.progress}
			shared={sessionHold.kind === "ready" ? sessionHold.held.data.shared : undefined}
			sessionClient={sessionHold.kind === "ready" ? sessionHold.held.plain : undefined}
			sendTarget={props.conversation ? { session: props.session, conversation: props.conversation } : undefined}
		/>
	);
}

function DaisyPaneStatus({
	status,
	loading,
}: {
	readonly status:
		| { readonly kind: "loading" | "empty" }
		| { readonly kind: "failed"; readonly error: string }
		| { readonly kind: "unavailable"; readonly why?: string | undefined };
	readonly loading: "loadingDaisy" | "loadingMachines";
}) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.pane} data-daisy-pane={status.kind}>
			<div className={styles.paneInner}>
				{status.kind === "loading" ? (
					<LoadingStatus label={t(loading)} />
				) : status.kind === "failed" ? (
					<ErrorLine text={status.error} />
				) : status.kind === "unavailable" ? (
					<>
						<NotAvailable />
						{status.why ? <RowNote>{status.why}</RowNote> : null}
					</>
				) : (
					<EmptyState.Root>
						<EmptyState.Body>
							<EmptyState.Copy>
								<EmptyState.Description>{t("noMachines")}</EmptyState.Description>
							</EmptyState.Copy>
						</EmptyState.Body>
					</EmptyState.Root>
				)}
			</div>
		</div>
	);
}

const MACHINE_KIND_LABELS = new Map<string, "kindThisDevice" | "kindSsh" | "kindRadius" | "kindHydra">([
	["pi.environments.this-device", "kindThisDevice"],
	["pi.ssh.host", "kindSsh"],
	["pi.radius.machine", "kindRadius"],
	["rcarmo.hydra.machine", "kindHydra"],
] as const);

function toSunburst(node: TreeNode): SunburstNode {
	return {
		name: node.name,
		size: node.size,
		kind: node.kind,
		id: node.path,
		children: node.children.map(toSunburst),
	};
}

type DaisySessionClient = Held<typeof DaisySession, typeof SHARED_READ>["plain"];
type ScanSource = {
	readonly client: DaisyClient;
	readonly session: SessionId;
	readonly machine: MachineId;
	readonly key: string;
};
type ShowShare = (text: string, segmentId?: string) => ReactNode;
const NO_ZOOM: readonly string[] = [];

const DEFAULT_TARGET: TargetInput = {
	root: "~",
	ignoreDefaults: true,
	extraIgnores: "",
	oneFileSystem: false,
	gitignore: false,
	includePiFiles: false,
};
function scanOptions(input: TargetInput, defaultDepth: number) {
	return {
		root: scanRootInput(input.root) || "~",
		depth: input.depth ?? defaultDepth,
		ignoreDefaults: input.ignoreDefaults,
		extraIgnores: input.extraIgnores
			.split(",")
			.map((pattern) => pattern.trim())
			.filter(Boolean)
			.slice(0, 50),
		oneFileSystem: input.oneFileSystem,
		gitignore: input.gitignore,
		includePiFiles: input.includePiFiles,
	};
}

// Resolve the same scan ancestry for toolbar actions, the visible path and the Send guard.
export function inspectedTarget(result: ScanResult, zoomPath: readonly string[]) {
	const { nodes, root } = result;
	let parent = 0;
	for (const id of zoomPath) {
		const next = nodes.findIndex(
			(node) => node.path === id && node.parent === parent && node.depth === nodes[parent]!.depth + 1,
		);
		if (next < 0) break;
		parent = next;
	}
	const node = nodes[parent];
	const folder = (node?.kind === "dir" ? node.path : node && nodes[node.parent]?.path) ?? root;
	const segmentId = node?.path ?? root;
	const grouped = node?.kind === "other";
	return { folder, segmentId, grouped, path: grouped ? folder : segmentId };
}

export function DaisyFolderActions({
	session,
	machine,
	folder,
}: {
	session: SessionId;
	machine: MachineId;
	folder: string;
}) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	if (!side) return null;
	return (
		<>
			<DashboardAction
				label={t("openFolderInFiles", folder)}
				onClick={() => side.open(FilesPane, { spot: { machine, path: folder } })}
			>
				<FolderOpenIcon />
			</DashboardAction>
			<FolderTerminalAction session={session} machine={machine} folder={folder} />
		</>
	);
}

export function DaisyPaneView({
	session,
	viewer,
	client,
	progress,
	shared,
	sessionClient,
	sendTarget,
}: {
	readonly session: SessionId;
	readonly viewer: PersonId;
	readonly client: DaisyClient;
	readonly progress: { readonly active: readonly { scanId: string; phase: string; entries: number }[] };
	readonly shared?: DaisyShared | undefined;
	readonly sessionClient?: DaisySessionClient | undefined;
	readonly sendTarget?: SendTarget | undefined;
}) {
	const { t } = useMessages(messages);
	const machines = useMachines(session);
	const [defaultDepth] = usePreference(DaisyDepthPreference);
	const [pollSeconds] = usePreference(DaisyPollPreference);
	const [live] = usePreference(DaisyLivePreference);
	const [kinds, setKinds] = useState<ReadonlyMap<string, DaisyTarget>>(new Map());
	const [machine, setMachine] = useState<string>();
	const [committedTarget, setCommittedTarget] = useState(DEFAULT_TARGET);
	const [draft, setDraft] = useState<TargetInput>();
	const fields = draft ?? committedTarget;
	const [requestedScan, setRequestedScan] = useState<{ from: ScanSource; key: string }>();
	const setup = usePopup();
	const presentAction = useAction(sessionClient);
	const cancelAction = useAction(client);
	usePaneCloseProtection(DaisyPane.part, session, draft !== undefined || presentAction.pending);
	const [cancelledAttempt, setCancelledAttempt] = useState<{ source: ScanSource; scanId: string }>();
	const [retained, setRetained] = useState<{ source: ScanSource; result: ScanResult }>();
	const [failure, setFailure] = useState<{ source: ScanSource; message: string }>();
	const [pending, setPending] = useState<{ source: ScanSource; scanId: string }>();
	const [hovered, setHovered] = useState<{ source: ScanSource; node: SunburstNode | null }>();
	const [selection, setSelection] = useState<{
		session: SessionId;
		key: string;
		path: string | null;
		zoom: readonly string[];
	}>();
	const [following, setFollowing] = useState(true);
	const [queuedZoom, setQueuedZoom] = useState<{
		source: ScanSource;
		path: string | null;
		zoom: readonly string[];
	}>();
	const [visible, setVisible] = useState(true);
	const scanSeq = useRef(0);
	const tab = useMemo(() => uuidv7(), []);
	const adoptedRevision = useRef(0);
	const autoScanned = useRef<ScanSource>(undefined);
	const inFlight = useRef<{ source: ScanSource; scanId: string }>(undefined);
	const currentSource = useRef<ScanSource>(undefined);
	const currentSessionClient = useRef<DaisySessionClient>(undefined);

	const rows = machines.kind === "ready" ? machines.rows : [];
	const selected = rows.find((row) => row.machine === machine);
	const selectedMachine = selected?.machine;
	const selectedAccess = selected?.access;
	const canUse = selectedAccess === "use";
	const options = useMemo(() => scanOptions(committedTarget, defaultDepth), [committedTarget, defaultDepth]);
	const {
		root: rawRoot,
		depth: effectiveDepth,
		ignoreDefaults,
		extraIgnores: extraList,
		oneFileSystem,
		gitignore,
		includePiFiles,
	} = options;
	const viewKey = selectedMachine ? watchKey(selectedMachine, rawRoot, options) : "";
	// Use a new identity on every visit, including A → B → A. A previous visit's reply is not a cache.
	const source = useMemo<ScanSource | undefined>(
		() => (canUse && selectedMachine ? { client, session, machine: selectedMachine, key: viewKey } : undefined),
		[client, session, canUse, selectedMachine, viewKey],
	);
	const result = source && retained?.source === source ? retained.result : undefined;
	const error = source && failure?.source === source ? failure.message : undefined;
	const scanning = source && pending?.source === source ? pending.scanId : undefined;
	const currentSelection =
		source && selection?.session === session && selection.key === viewKey ? selection : undefined;
	const selectedPath = currentSelection?.path ?? null;
	const zoomPath = currentSelection?.zoom ?? NO_ZOOM;
	const hover = source && hovered?.source === source ? hovered.node : null;

	useLayoutEffect(() => {
		currentSource.current = source;
		return () => {
			currentSource.current = undefined;
		};
	}, [source]);

	useEffect(() => {
		setRetained((before) => (before?.source === source ? before : undefined));
		setFailure((before) => (before?.source === source ? before : undefined));
		setPending((before) => (before?.source === source ? before : undefined));
		setCancelledAttempt((before) => (before?.source === source ? before : undefined));
		setHovered((before) => (before?.source === source ? before : undefined));
		setSelection((before) =>
			source && before?.session === session && before.key === source.key ? before : undefined,
		);
	}, [source, session]);

	const firstMachine = rows[0]?.machine;
	useEffect(() => {
		// Pick a default once. If it disappears, don't apply its path to another machine.
		if (machine === undefined && firstMachine) setMachine(firstMachine);
	}, [machine, firstMachine]);

	const resetTargetOptions = useCallback(() => {
		setCommittedTarget(DEFAULT_TARGET);
		setDraft(undefined);
	}, []);
	useLayoutEffect(() => {
		if (!canUse) resetTargetOptions();
	}, [canUse, resetTargetOptions]);
	useLayoutEffect(() => {
		currentSessionClient.current = sessionClient;
		return () => {
			currentSessionClient.current = undefined;
		};
	}, [sessionClient]);

	useEffect(() => {
		let liveFlag = true;
		client
			.targets({ workspace: session }, BACKGROUND_CONTEXT)
			.then((targets) => {
				if (liveFlag) setKinds(new Map(targets.map((target) => [target.machine, target])));
			})
			.catch(() => {});
		return () => {
			liveFlag = false;
		};
	}, [client, session]);

	useEffect(() => {
		const onVisibility = () => setVisible(document.visibilityState === "visible");
		onVisibility();
		document.addEventListener("visibilitychange", onVisibility);
		return () => document.removeEventListener("visibilitychange", onVisibility);
	}, []);

	// A dirty target stays with its original machine. Defer the whole peer view until the
	// draft is applied or discarded; never mix a draft path with a peer's machine/options.
	useEffect(() => {
		const view = shared?.view;
		if (
			!following ||
			draft ||
			presentAction.pending ||
			!view ||
			view.revision <= adoptedRevision.current ||
			machines.kind !== "ready" ||
			!machines.rows.some((row) => row.machine === view.machine && row.access === "use")
		)
			return;
		adoptedRevision.current = view.revision;
		setMachine(view.machine);
		setCommittedTarget({ ...view, extraIgnores: view.extraIgnores.join(", ") });
		setSelection({
			session,
			key: watchKey(view.machine, view.root, view),
			path: view.selectedPath,
			zoom: view.zoomPath,
		});
	}, [shared?.view, following, machines, session, draft, presentAction.pending]);

	const changeFollowing = (next: boolean) => {
		if (presentAction.pending) return;
		if (next) adoptedRevision.current = 0;
		setFollowing(next);
	};
	const editTarget = (patch: Partial<TargetInput>) => {
		if (!source || presentAction.pending) return;
		setDraft((before) => {
			const next = { ...(before ?? committedTarget), ...patch };
			return next.root === committedTarget.root &&
				(next.depth ?? defaultDepth) === effectiveDepth &&
				next.ignoreDefaults === ignoreDefaults &&
				next.extraIgnores === committedTarget.extraIgnores &&
				next.oneFileSystem === oneFileSystem &&
				next.gitignore === gitignore &&
				next.includePiFiles === includePiFiles
				? undefined
				: next;
		});
	};

	const present = useCallback(
		(next: ReturnType<typeof scanOptions>, path: string | null, zoom: readonly string[], apply?: () => void) => {
			if (!source || currentSource.current !== source || presentAction.pending) return;
			if (!following || !sessionClient) {
				apply?.();
				return;
			}
			const view = shared?.view;
			const sameView =
				view &&
				view.revision >= adoptedRevision.current &&
				watchKey(view.machine, view.root, view) === watchKey(source.machine, next.root, next) &&
				view.selectedPath === path &&
				JSON.stringify(view.zoomPath) === JSON.stringify(zoom);
			void presentAction.run(async (ctx) => {
				if (!sameView) {
					let reply: Awaited<ReturnType<DaisySessionClient["setView"]>>;
					try {
						reply = await sessionClient.setView(
							{
								...next,
								machine: source.machine,
								zoomPath: [...zoom],
								selectedPath: path,
								revision: Math.max(view?.revision ?? 0, adoptedRevision.current),
							},
							ctx,
						);
					} catch {
						throw new Error(t("presentRefused"));
					}
					if (currentSource.current !== source || currentSessionClient.current !== sessionClient) return;
					if (!reply.applied) {
						// Navigation already happened locally. A conflicting echo must not
						// undo it on the next render. Later peer revisions still follow.
						if (!apply) adoptedRevision.current = Math.max(adoptedRevision.current, reply.revision);
						throw new Error(t("presentStale"));
					}
					adoptedRevision.current = Math.max(adoptedRevision.current, reply.revision);
				} else {
					adoptedRevision.current = Math.max(adoptedRevision.current, view.revision);
				}
				apply?.();
			});
		},
		[following, presentAction, sessionClient, shared?.view, source, t],
	);
	const commitTarget = () => {
		if (!source || scanning) return;
		const nextOptions = scanOptions(fields, defaultDepth);
		const key = watchKey(source.machine, nextOptions.root, nextOptions);
		const same = key === source.key;
		present(nextOptions, same ? selectedPath : null, same ? zoomPath : NO_ZOOM, () => {
			setCommittedTarget(fields);
			setDraft(undefined);
			if (!same) setSelection(undefined);
			if (setup.open) setup.onOpenChange(false);
			setRequestedScan({ from: source, key });
		});
	};
	const onTargetKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (keepDraft(event.nativeEvent) || event.repeat) return;
		if (event.key === "Enter") {
			event.preventDefault();
			commitTarget();
		} else if (event.key === "Escape" && draft && !presentAction.pending) {
			event.stopPropagation();
			setDraft(undefined);
		}
	};
	const selectSegment = (path: string | null, zoom: readonly string[]) => {
		if (!source || currentSource.current !== source) return;
		// Render the local zoom in this input commit so the chart can hand off keyboard focus.
		// Sharing that view is separate: a refused update is reported without undoing local navigation.
		setSelection({ session, key: source.key, path, zoom });
		if (!draft && following && sessionClient) {
			if (presentAction.pending) setQueuedZoom({ source, path, zoom });
			else present(options, path, zoom);
		}
	};
	// Keep the chart responsive while a shared write is out. Present only the latest
	// local zoom afterwards, and never carry it to another target or out of Follow.
	useEffect(() => {
		if (!queuedZoom || presentAction.pending) return;
		setQueuedZoom(undefined);
		if (queuedZoom.source === source && following && !draft) {
			present(options, queuedZoom.path, queuedZoom.zoom);
		}
	}, [queuedZoom, presentAction.pending, source, following, draft, options, present]);

	// Presence + update lease: heartbeat while open; hidden panes lapse server-side.
	useEffect(() => {
		if (!sessionClient) return;
		const look = () => {
			void sessionClient
				.look(
					{
						tab,
						machine: source?.machine ?? "",
						root: source ? rawRoot : "",
						depth: effectiveDepth,
						ignoreDefaults,
						extraIgnores: source ? extraList : [],
						oneFileSystem,
						gitignore,
						includePiFiles,
						zoomPath: [...zoomPath],
						selectedPath,
						hoverPath: hover?.id ?? null,
						following,
						visible,
						live,
						pollSeconds,
					},
					BACKGROUND_CONTEXT,
				)
				.catch(() => {});
		};
		const debounce = setTimeout(look, 250);
		const heartbeat = setInterval(look, 10_000);
		return () => {
			clearTimeout(debounce);
			clearInterval(heartbeat);
		};
	}, [
		sessionClient,
		source,
		tab,
		rawRoot,
		effectiveDepth,
		ignoreDefaults,
		extraList,
		oneFileSystem,
		gitignore,
		includePiFiles,
		zoomPath,
		selectedPath,
		hover,
		following,
		visible,
		live,
		pollSeconds,
	]);

	useEffect(
		() => () => {
			void sessionClient?.leave({ tab }, BACKGROUND_CONTEXT).catch(() => {});
		},
		[sessionClient, tab],
	);

	const keepResult = useCallback((forSource: ScanSource, next: ScanResult) => {
		if (currentSource.current !== forSource || next.machine !== forSource.machine) return;
		setRetained((before) =>
			before?.source === forSource && before.result.scannedAt > next.scannedAt
				? before
				: { source: forSource, result: next },
		);
	}, []);

	// A shared update belongs only to its original workspace, raw root and scan options.
	const snapshot = shared?.snapshot;
	const snapshotId =
		snapshot?.requestKey === source?.key && snapshot?.machine === source?.machine ? snapshot?.scanId : undefined;
	const currentSharedId = useRef<string>(undefined);
	useLayoutEffect(() => {
		currentSharedId.current = snapshotId;
	}, [snapshotId]);
	useEffect(() => {
		if (!source || !snapshotId || result?.scanId === snapshotId) return;
		let active = true;
		void client
			.result({ workspace: source.session, machine: source.machine, scanId: snapshotId }, BACKGROUND_CONTEXT)
			.then((next) => {
				if (active && currentSharedId.current === snapshotId && next?.scanId === snapshotId)
					keepResult(source, next);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [snapshotId, source, result?.scanId, client, keepResult]);

	const runScan = useCallback(async () => {
		if (!source || currentSource.current !== source || inFlight.current?.source === source) return;
		const scanId = `pane-${tab}-${++scanSeq.current}`;
		const attempt = { source, scanId };
		inFlight.current = attempt;
		setPending(attempt);
		setFailure(undefined);
		try {
			const next = await client.scan(
				{
					scanId,
					workspace: source.session,
					machine: source.machine,
					root: rawRoot,
					depth: effectiveDepth,
					ignoreDefaults,
					extraIgnores: extraList,
					oneFileSystem,
					gitignore,
					includePiFiles,
				},
				BACKGROUND_CONTEXT,
			);
			if (currentSource.current === source && next.machine === source.machine) {
				keepResult(source, next);
			}
		} catch (err) {
			if (currentSource.current === source) {
				setFailure({ source, message: err instanceof Error ? err.message : t("scanFailed") });
			}
		} finally {
			if (inFlight.current === attempt) inFlight.current = undefined;
			setPending((before) => (before === attempt ? undefined : before));
		}
	}, [
		client,
		source,
		tab,
		rawRoot,
		effectiveDepth,
		ignoreDefaults,
		extraList,
		oneFileSystem,
		gitignore,
		includePiFiles,
		keepResult,
		t,
	]);

	// Run only after the committed source (and its access check) reaches the page.
	useEffect(() => {
		if (!requestedScan) return;
		setRequestedScan(undefined);
		if (
			source?.client === requestedScan.from.client &&
			source.session === requestedScan.from.session &&
			source.key === requestedScan.key
		) {
			autoScanned.current = source;
			void runScan();
		}
	}, [requestedScan, source, runScan]);

	// Live panes scan once per visit; the server watcher/poller keeps it fresh after.
	useEffect(() => {
		if (!live || !visible || !source || scanning || result || autoScanned.current === source) return;
		const timer = setTimeout(() => {
			autoScanned.current = source;
			void runScan();
		}, 600);
		return () => clearTimeout(timer);
	}, [live, visible, source, scanning, result, runScan]);

	const cancel = () => {
		if (!scanning || !source || currentSource.current !== source || cancelAction.pending) return;
		setCancelledAttempt({ source, scanId: scanning });
		void cancelAction.run(async (ctx) => {
			// This can be a join. Only ever send our own request ID, not another scan's ID.
			let cancelled = false;
			try {
				({ cancelled } = await client.cancel(
					{ workspace: source.session, machine: source.machine, scanId: scanning },
					ctx,
				));
			} catch {
				// A transport or access failure is a refusal, not confirmation of cancellation.
			}
			if (!cancelled) throw new Error(t("cancelRefused"));
		});
	};
	const cancelError =
		source && cancelledAttempt?.source === source && (!scanning || cancelledAttempt.scanId === scanning)
			? cancelAction.error
			: undefined;

	const send = usePaneSend(sendTarget);
	const resolvedRoot = result?.root;
	const target = useMemo(() => result && inspectedTarget(result, zoomPath), [result, zoomPath]);
	const inspectedId = target?.segmentId;
	// A newer snapshot from the same source can redraw the chart. The popup owns the
	// reviewed text, note and retry ID; its captured guard still checks the exact opened ID.
	const shareBinding = useMemo(
		() => ({ source, sessionClient, resolvedRoot, inspectedId, key: uuidv7() }),
		[source, sessionClient, resolvedRoot, inspectedId],
	);
	const currentShare = useRef<typeof shareBinding>(undefined);
	useLayoutEffect(() => {
		currentShare.current = shareBinding;
		return () => {
			currentShare.current = undefined;
		};
	}, [shareBinding]);
	const showShare: ShowShare = (text, segmentId) => {
		if (!result || !source) return null;
		if (segmentId !== undefined && text.length > MAX_PANE_SNAPSHOT) return <RowNote>{t("sharePathTooLong")}</RowNote>;
		const stillCurrent = () =>
			currentSource.current === source &&
			currentShare.current === shareBinding &&
			(segmentId === undefined || shareBinding.inspectedId === segmentId);
		const authorize = async (ctx: Context) => {
			if (!stillCurrent()) return false;
			const target = segmentId ?? result.root;
			const check = await client.segment(
				{
					workspace: source.session,
					machine: source.machine,
					scanId: result.scanId,
					segmentId: target,
					limit: 1,
				},
				ctx,
			);
			return (
				stillCurrent() &&
				check?.scanId === result.scanId &&
				check.machine === source.machine &&
				check.root === result.root &&
				check.segment.id === target
			);
		};
		return (
			<Fragment key={`${shareBinding.key}:${segmentId === undefined ? "summary" : "segment"}`}>
				{send({
					source: t("paneTitle"),
					t: segmentId === undefined ? t : (key) => (key === "paneSendTitle" ? t("sharePathLabel") : t(key)),
					context: () => (stillCurrent() ? text : null),
					captureOnPointerDown: false,
					compact: true,
					guard: { authorize, denied: t("shareUnavailable") },
				})}
			</Fragment>
		);
	};
	const activeHere = progress.active.find((scan) => scan.scanId === scanning);
	const peers = (shared?.here ?? []).filter(
		(row) => row.tab !== tab && (row.by.kind !== "person" || row.by.person !== viewer),
	);
	const peerSegments = peers
		.filter((row) => source && row.selectedPath && row.machine === source.machine && row.root === rawRoot)
		.map((row) => ({ id: row.selectedPath!, color: cursorColor(callerKeyOf(row.by)) }));
	const sharedView = shared?.view;
	const inSharedView =
		source &&
		sharedView?.machine === source.machine &&
		watchKey(sharedView.machine, sharedView.root, sharedView) === source.key;

	if (machines.kind !== "ready") return <DaisyPaneStatus status={machines} loading="loadingMachines" />;
	if (rows.length === 0) return <DaisyPaneStatus status={{ kind: "empty" }} loading="loadingMachines" />;

	const machineItems = rows.map((row) => {
		const kind = MACHINE_KIND_LABELS.get(kinds.get(row.machine)?.kind ?? "");
		const label = kind ? t(kind) : undefined;
		return {
			value: row.machine,
			label: label && label !== row.name ? t("machineWithKind", row.name, label) : row.name,
		};
	});
	const freshnessLabel = !live
		? t("liveOff")
		: inSharedView && shared?.watching
			? t("liveWatching")
			: pollSeconds > 0
				? t("livePolling", pollSeconds)
				: t("liveOn");

	const sharedUpdating = Boolean(inSharedView && shared?.updating);
	const sharedScanError = inSharedView ? shared?.lastError : undefined;

	const scanLabel = t(result ? "rescanAction" : "scanAction");
	const status = (
		<>
			{selected && !canUse ? (
				<RowNote>{selected.access === "read" ? t("accessRead") : t("accessNone")}</RowNote>
			) : null}
			{selected?.status === "unavailable" ? (
				<RowNote>{canUse ? t("statusUnavailableRetry") : t("statusUnavailable")}</RowNote>
			) : null}
			<LoadingStatus label={presentAction.pending ? t("presentPending") : undefined} />
			<ErrorLine text={canUse && following && !(setup.open && draft) ? presentAction.error : undefined} />
		</>
	);
	const scanStatus = (
		<div className={styles.scanStatus} data-daisy-scan-status="">
			<LoadingStatus
				label={
					scanning
						? `${t("scanning", rawRoot)}${activeHere ? ` ${t("scanEntries", activeHere.entries)}` : ""}`
						: sharedUpdating
							? t("updatingLabel")
							: undefined
				}
			/>
			{scanning ? (
				<Button
					data-daisy-cancel=""
					density="compact"
					hierarchy="tertiary"
					pending={cancelAction.pending}
					onClick={cancel}
				>
					{t(cancelAction.pending ? "cancelPending" : "cancelAction")}
				</Button>
			) : null}
			<ErrorLine text={sharedScanError ?? undefined} />
			<ErrorLine text={error ?? undefined} />
			<ErrorLine text={cancelError} />
		</div>
	);

	return (
		<section aria-label={t("paneTitle")} className={styles.pane} data-daisy-pane="ready">
			<header className={styles.bar} data-daisy-toolbar="">
				<TargetPicker
					disabled={presentAction.pending}
					items={machineItems}
					label={t("machineLabel")}
					placeholder={t("chooseMachine")}
					value={selected?.machine ?? null}
					onChange={(next) => {
						if (presentAction.pending) return;
						setMachine(next);
						resetTargetOptions();
						setSelection(undefined);
					}}
				/>
				<div className={styles.barTools}>
					{source && target ? (
						<DaisyFolderActions session={session} machine={source.machine} folder={target.folder} />
					) : null}
					<RefreshAction
						label={scanLabel}
						focusableWhenDisabled={canUse}
						onClick={commitTarget}
						busy={Boolean(scanning)}
						showProgress={Boolean(scanning) || sharedUpdating}
						disabled={!canUse || presentAction.pending}
					/>
					<DaisyScanSetup
						popup={setup}
						session={session}
						machine={selected?.machine}
						canUse={canUse}
						fields={fields}
						defaultDepth={defaultDepth}
						dirty={draft !== undefined}
						applying={presentAction.pending}
						error={presentAction.error}
						scanning={Boolean(scanning)}
						following={Boolean(sessionClient) && following}
						canFollow={Boolean(sessionClient)}
						onFollow={changeFollowing}
						onEdit={editTarget}
						onApply={commitTarget}
						onFieldKeyDown={onTargetKeyDown}
					/>
				</div>
				{(scanning || sharedUpdating || sharedScanError || error || cancelError) && scanStatus}
			</header>

			<div className={styles.paneInner}>
				{source && result && target ? (
					<DaisyResultView
						result={result}
						stale={Boolean(error || sharedScanError)}
						hover={hover}
						onHover={(node) => setHovered({ source, node })}
						zoomPath={zoomPath}
						selectedPath={selectedPath}
						peerSegments={peerSegments}
						showShare={showShare}
						onSelectSegment={selectSegment}
						status={status}
						freshness={freshnessLabel}
						target={target}
						pathTerminal={
							<FolderTerminalAction session={session} machine={source.machine} folder={target.folder} />
						}
					/>
				) : (
					<div className={styles.details}>
						{status}
						{canUse && !scanning && !error && !sharedUpdating && !sharedScanError ? (
							<RowNote>{t("emptyResult")}</RowNote>
						) : null}
					</div>
				)}
			</div>
		</section>
	);
}

export function DaisyResultView({
	result,
	stale,
	hover,
	onHover,
	zoomPath = [],
	selectedPath,
	peerSegments = [],
	showShare,
	onSelectSegment,
	status,
	freshness,
	pathTerminal,
	target = inspectedTarget(result, zoomPath),
}: {
	readonly result: ScanResult;
	readonly stale?: boolean;
	readonly hover?: SunburstNode | null;
	readonly onHover?: (node: SunburstNode | null) => void;
	readonly zoomPath?: readonly string[];
	readonly selectedPath?: string | null;
	readonly peerSegments?: readonly { readonly id: string; readonly color: string }[];
	readonly showShare?: ShowShare;
	readonly onSelectSegment?: (path: string | null, zoomPath: readonly string[]) => void;
	readonly status?: ReactNode;
	readonly freshness?: string;
	readonly target?: ReturnType<typeof inspectedTarget>;
	readonly pathTerminal?: ReactNode;
}) {
	const { t } = useMessages(messages);
	const chart = useMemo(() => {
		const tree = flatToTree(result.nodes);
		return tree ? toSunburst(tree) : undefined;
	}, [result.nodes]);
	const deltas = useMemo(
		() => new Map(result.changed.map(({ path, deltaBytes }) => [path, deltaBytes])),
		[result.changed],
	);
	const infos = useMemo(() => segmentInfos(result.nodes), [result.nodes]);
	const largest = useMemo(
		() =>
			largestEntries(result.nodes, 5)
				.map((node) => `${node.path} (${formatBytes(node.size)})`)
				.join(", "),
		[result.nodes],
	);
	const zoom = useMemo(() => (chart ? resolveZoomPath(chart, zoomPath) : []), [chart, zoomPath]);
	const chartRoot = zoom.at(-1) ?? chart;
	const segmentLabel = useCallback(
		(node: SunburstNode, fraction: number) => {
			const delta = node.id ? deltas.get(node.id) : undefined;
			const label = t(
				"segmentLabel",
				node.name,
				formatBytes(node.size),
				`${Math.round(fraction * 1000) / 10}%`,
				chartRoot?.id ?? chartRoot?.name ?? result.root,
			);
			return `${label}${delta ? `, ${t("deltaLabel", `${delta >= 0 ? "+" : "−"}${formatBytes(Math.abs(delta))}`)}` : ""} — ${node.id ?? node.name}`;
		},
		[chartRoot, deltas, result.root, t],
	);
	if (!chart || !chartRoot) return null;
	const partial = result.nodes[0]?.partial || (result.method === "du" && result.skipped > 0);
	const selected = selectedPath ? infos.get(selectedPath) : undefined;
	const usedPercent =
		result.capacityBytes && result.freeBytes !== null
			? Math.max(0, Math.min(100, (1 - result.freeBytes / result.capacityBytes) * 100))
			: null;
	const hasWarning = (warning: string) => result.warnings.includes(warning);
	const warnPartial = partial && !hasWarning(SCAN_WARNINGS.duPartial);
	const warnLimited =
		result.truncated &&
		!hasWarning(SCAN_WARNINGS.duLimited) &&
		!hasWarning(SCAN_WARNINGS.duFoldersOnly) &&
		!hasWarning(SCAN_WARNINGS.duUntyped) &&
		!hasWarning(SCAN_WARNINGS.duAmbiguous) &&
		!hasWarning(SCAN_WARNINGS.walkLimited);
	const warnings = [
		...new Set(result.warnings.filter((warning) => warning !== SCAN_WARNINGS.walkSkipped || result.skipped === 0)),
		...(warnPartial ? [t("partialLabel")] : []),
		...(warnLimited ? [t("truncatedLabel")] : []),
		...(result.skipped > 0
			? [t(hasWarning(SCAN_WARNINGS.walkSkipped) ? "walkSkippedLabel" : "skippedLabel", result.skipped)]
			: []),
	];
	return (
		<div className={styles.result} data-daisy-result="">
			<div className={styles.chartColumn}>
				<Sunburst
					root={chart}
					maxDepth={result.depth}
					onHover={onHover}
					zoomPath={zoomPath}
					selectedId={selectedPath ?? undefined}
					highlightedIds={result.changed.map((change) => change.path)}
					peerSegments={peerSegments}
					onSelect={(node, path) => {
						const ids = path.map((step) => step.id ?? step.name);
						onSelectSegment?.(ids.length === 0 ? null : (node.id ?? null), ids);
					}}
					labels={{
						chart: t("chartLabel", result.root),
						summary: t("chartSummary", formatBytes(result.totalBytes)),
						hint: t("chartHint"),
						root: t("scanRoot"),
						zoomOut: (parent) => t("zoomOut", parent),
						segment: segmentLabel,
						formatSize: formatBytes,
					}}
				/>
				<section className={styles.detailGroup} aria-label={t("currentFolder")}>
					<div className={styles.pathTools}>
						<div className={styles.pathRow} data-daisy-current-path="">
							{pathTerminal}
							{showShare?.(
								t(
									"sharePath",
									result.machineName,
									JSON.stringify({
										machine: result.machine,
										path: target.path,
										scanId: result.scanId,
										segmentId: target.segmentId,
									}),
									target.grouped,
								),
								target.segmentId,
							)}
							<bdi className={styles.selection} data-selectable="">
								{target.path}
							</bdi>
						</div>
						{onSelectSegment && (
							<FolderEntries result={result} root={chart} zoom={zoom} select={onSelectSegment} />
						)}
					</div>
					{selected && selected.path === target.segmentId ? (
						<p className={styles.meta}>
							{target.grouped ? t("groupedSize", selected.sizeLabel) : selected.sizeLabel} ·{" "}
							{t("measuredShare", `${selected.shareRootPercent}%`)}
						</p>
					) : null}
					<p className={styles.hoverDetail} aria-live="polite" title={hover?.id ?? hover?.name}>
						{hover && hover.id !== selectedPath
							? t("hoverDetail", hover.id ?? hover.name, formatBytes(hover.size))
							: null}
					</p>
				</section>
			</div>
			<aside className={styles.details} aria-label={t("scanDetails")}>
				<section className={styles.detailGroup}>
					<div className={styles.detailHeader}>
						<h2 className={styles.heading}>{t("scanDetails")}</h2>
						{showShare?.(
							t(
								"sendSummary",
								result.machineName,
								result.root,
								formatBytes(result.totalBytes),
								result.method === "du" ? t("methodDu") : t("methodWalk"),
								largest,
							),
						)}
					</div>
					{status}
					<p className={styles.meta}>{t("totalLabel", formatBytes(result.totalBytes))}</p>
					<Freshness at={Date.parse(result.scannedAt)} label={(age) => t("scannedAtLabel", age)} />
					<p className={styles.meta}>
						{result.method === "du" ? t("methodDu") : t("methodWalk")} ·{" "}
						{t(
							result.trigger === "watch"
								? "triggerWatch"
								: result.trigger === "poll"
									? "triggerPoll"
									: "triggerManual",
						)}
					</p>
					{freshness ? <p className={styles.meta}>{freshness}</p> : null}
					{usedPercent !== null && result.capacityBytes && result.freeBytes !== null ? (
						<div className={styles.capacity}>
							<p className={styles.meta}>
								{t(
									"capacityLabel",
									formatBinaryBytes(result.freeBytes),
									formatBinaryBytes(result.capacityBytes),
								)}
							</p>
							<div className={styles.capacityBar} aria-hidden="true">
								<div className={styles.capacityUsed} style={{ inlineSize: `${usedPercent}%` }} />
							</div>
						</div>
					) : null}
					{result.changedCount > 0 ? (
						<p className={styles.meta}>
							{t(
								"changedLabel",
								result.changedCount,
								`${result.totalDeltaBytes >= 0 ? "+" : "−"}${formatBytes(Math.abs(result.totalDeltaBytes))}`,
							)}
						</p>
					) : null}
					{stale ? <p className={styles.meta}>{t("staleLabel")}</p> : null}
					{warnings.length ? (
						<ul className={styles.warnings}>
							{warnings.map((warning) => (
								<li key={warning}>{warning}</li>
							))}
						</ul>
					) : null}
				</section>
			</aside>
		</div>
	);
}
