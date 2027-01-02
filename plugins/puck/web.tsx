import { Button, SegmentedControl, Stack } from "@earendil-works/elanor-react";
import {
	defineFacet,
	forbidden,
	lastName,
	parentPath,
	type SessionId,
	Translations,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckRow,
	command,
	ErrorLine,
	Recommended,
	type ThingViewProps,
	thingPage,
	useAction,
	useEvents,
	useHeld,
	useMessages,
	useTargetNames,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { useConversationLocation, useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { SessionParts, type SidePartProps, sidePart, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useMemo, useRef, useState } from "react";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { unprotectedSidePaneIds } from "../../shared/pane-close/protection.ts";
import { useSessionThingTab } from "../../shared/pane-close/use-session-thing-tab.ts";
import type { SendTarget } from "../../shared/send-to-agent/send-to-agent.tsx";
import { ThingEditorPicker, ThingEditorTabName } from "../../shared/thing-editor/picker.web.tsx";
import {
	useWorkspaceMachinePicker,
	WorkspaceMachinePicker,
} from "../../shared/workspace-finder/machine-picker.web.tsx";
import { workspaceMachinePath } from "../../shared/workspace-finder/machine-target.ts";
import { WorkspacePathFinder } from "../../shared/workspace-finder/path-typeahead.tsx";
import { puckCommands } from "./commands.web.ts";
import {
	Canvas,
	CanvasClose,
	type CanvasId,
	CanvasView,
	FileService,
	PaneClose,
	PuckTools,
	SWITCHES,
} from "./contract.ts";
import { PuckPane, route } from "./contract.web.ts";
import { type CopySource, DesignEditor, type DesignIO } from "./editor.web.tsx";
import { PuckIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { EXTENSION, emptyDesign, encode } from "./model.ts";
import styles from "./puck.module.css";
import { identity, type Spot } from "./spot.ts";

const READ = [] as const;
const CONTENT = ["content"] as const;
const observed = new WeakMap<object, { id: number; at: number }>();
function TabName({
	session,
	value,
	onName,
}: {
	session: SessionId;
	value?: Spot;
	onName: (name: string | undefined) => void;
}) {
	const tabs = useSessionTabs();
	const close = useHeld(PaneClose, tabs ? { session } : undefined, READ);
	useEvents(close.kind === "ready" ? close.held.can.read?.requested : undefined, ({ value, at }) => {
		if (!tabs) return;
		const event = observed.get(tabs.area);
		if (event?.id === value.id && event.at === at) return;
		observed.set(tabs.area, { id: value.id, at });
		const matching = closableSidePaneIds(
			tabs.views,
			PuckPane.part,
			value.canvas || value.file
				? (piece) => {
						const spot = route.parse(piece)?.value;
						if (value.canvas) return spot?.kind === "thing" && spot.thing === value.canvas;
						return (
							value.file !== undefined &&
							spot?.kind === "file" &&
							spot.path === value.file.path &&
							spot.machine === value.file.machine
						);
					}
				: undefined,
		);
		const safe = unprotectedSidePaneIds(tabs.area, matching, PuckPane.part, (piece) => {
			const parsed = route.parse(piece);
			return parsed && identity(parsed.value);
		});
		if (safe.length) tabs.close(safe);
	});
	return value?.kind === "thing" ? (
		<ThingEditorTabName workspace={session} spot={value} onName={onName} fallback="Design canvas" />
	) : null;
}

function FilePicker({
	session,
	from,
	spot,
	onOpen,
	copy,
}: {
	session: SessionId;
	from: { machine: MachineId; folder: string } | undefined;
	spot?: Extract<Spot, { kind: "file" }>;
	onOpen: (spot: Spot) => void;
	copy?: CopySource;
}) {
	const { t } = useMessages(messages);
	const picker = useWorkspaceMachinePicker(session, spot?.machine ?? from?.machine);
	const [input, setInput] = useState(spot ? lastName(spot.path) : "");
	const selectedFolder = spot && picker.machine === spot.machine ? parentPath(spot.path) : undefined;
	const base = selectedFolder && spot ? { machine: spot.machine, folder: selectedFolder } : from;
	const held = useHeld(FileService, { session }, READ);
	const service = held.kind === "ready" ? held.held.plain : undefined;
	const action = useAction(service);
	const latest = useRef({ input, machine: picker.machine, from: base, copy });
	latest.current = { input, machine: picker.machine, from: base, copy };
	const ready = Boolean(service && picker.machine && input.trim());
	async function open(path: string, requested?: MachineId, create = false, asCopy = false) {
		const captured = latest.current;
		const machine = requested ?? captured.machine;
		if (!service || !machine || !path.trim()) return;
		const fullPath = workspaceMachinePath(path.trim(), machine, captured.from);
		const chosen = await action.run(async (ctx) => {
			if (!create) return service.read({ machine, path: fullPath, tool: "open" }, ctx);
			const source = captured.copy;
			if (asCopy && !source) throw forbidden("Open a readable design before saving a copy.");
			if (source && asCopy && (await source.read(ctx)).snapshot.revision !== source.savedRevision)
				throw forbidden("The saved source changed. Review it before saving a copy.");
			const name = lastName(fullPath).replace(/\.puck\.json$/i, "");
			return service.create(
				{ machine, path: fullPath, content: asCopy && source ? source.content : encode(emptyDesign(name)) },
				ctx,
			);
		});
		if (
			chosen.kind === "done" &&
			latest.current.input === captured.input &&
			latest.current.machine === captured.machine
		) {
			// The original kept tab still edits its own target, not the destination it just opened.
			setInput(spot ? lastName(spot.path) : "");
			onOpen({ kind: "file", machine: chosen.value.machine, path: chosen.value.path });
		}
	}
	return (
		<div className={styles.fileHeader}>
			<Stack direction="row" gap="xSmall" align="center" wrap="wrap">
				<WorkspaceMachinePicker
					picker={picker}
					sessionMachine={from?.machine}
					label={t("machine")}
					onChange={() => {}}
				/>
				<div className={styles.path}>
					<WorkspacePathFinder
						workspace={session}
						machine={picker.machine}
						folder={base?.machine === picker.machine ? base?.folder : undefined}
						value={input}
						inputLabel={selectedFolder ? t("fileInFolder", selectedFolder) : t("path")}
						placeholder={`design${EXTENSION}`}
						openLabel={t("open")}
						folderLabel={t("folder")}
						noMatchesLabel={t("noMatches")}
						findFiles={service && ((args, ctx) => service.findFiles(args, ctx))}
						onChange={setInput}
						onOpenFile={(path, machine) => void open(path, machine)}
						submitPending={action.pending}
					/>
				</div>
				<Button
					density="compact"
					hierarchy="secondary"
					disabled={!ready || action.pending}
					onClick={() => void open(input, undefined, true, Boolean(copy))}
				>
					{copy ? t("saveAs") : t("newFile")}
				</Button>
			</Stack>
			<ErrorLine text={action.error} />
		</div>
	);
}

function PickerHeader({
	session,
	from,
	spot,
	open,
	copy,
}: {
	session: SessionId;
	from?: { machine: MachineId; folder: string };
	spot?: Spot;
	open: (spot: Spot) => void;
	copy?: CopySource;
}) {
	const { t } = useMessages(messages);
	const [mode, setMode] = useState<"files" | "canvases">(spot?.kind === "file" ? "files" : "canvases");
	return (
		<div className={styles.pickerHeader}>
			<SegmentedControl.Root
				aria-label={t("designSource")}
				density="compact"
				value={[mode]}
				onValueChange={([next]) => {
					if (next === "files" || next === "canvases") setMode(next);
				}}
			>
				<SegmentedControl.Item value="canvases">{t("canvases")}</SegmentedControl.Item>
				<SegmentedControl.Item value="files">{t("files")}</SegmentedControl.Item>
			</SegmentedControl.Root>
			{mode === "files" ? (
				<FilePicker
					key={spot?.kind === "file" ? identity(spot) : "no-file"}
					session={session}
					from={from}
					spot={spot?.kind === "file" ? spot : undefined}
					onOpen={open}
					copy={copy}
				/>
			) : (
				<div className={styles.fileHeader}>
					<ThingEditorPicker
						kind={Canvas}
						workspace={session}
						value={spot?.kind === "thing" ? spot.thing : undefined}
						labels={{ pick: t("pickCanvas"), empty: t("noCanvas"), make: t("newCanvas"), name: t("canvas") }}
						input={{}}
						canSwitch={() => true}
						onPick={open}
					/>
				</div>
			)}
		</div>
	);
}

function FileEditor({
	spot,
	session,
	sendTarget,
	header,
}: {
	spot: Extract<Spot, { kind: "file" }>;
	session: SessionId;
	sendTarget: SendTarget;
	header: (copy?: CopySource) => React.ReactNode;
}) {
	const held = useHeld(FileService, { session }, READ);
	const service = useRef(held.kind === "ready" ? held.held.plain : undefined);
	service.current = held.kind === "ready" ? held.held.plain : undefined;
	const { path, machine } = spot;
	const io = useMemo<DesignIO>(
		() => ({
			read: async (ctx) => {
				if (!service.current) throw forbidden("The workspace file service is unavailable.");
				return service.current.read({ path, machine }, ctx);
			},
			save: (content, expectedRevision, ctx) => {
				if (!service.current) throw forbidden("The workspace file service is unavailable.");
				return service.current.save({ path, machine, content, expectedRevision }, ctx);
			},
		}),
		[path, machine],
	);
	return (
		<DesignEditor
			spot={spot}
			closeKey={identity(spot)}
			io={io}
			sendTarget={sendTarget}
			header={header}
			connected={held.kind === "ready"}
			unavailable={held.kind === "failed"}
		/>
	);
}

function ThingEditor({
	spot,
	workspace,
	sendTarget,
	header,
	inSide,
}: {
	spot: Extract<Spot, { kind: "thing" }>;
	workspace: WorkspaceId;
	sendTarget?: SendTarget;
	header?: (copy?: CopySource) => React.ReactNode;
	inSide?: boolean;
}) {
	const held = useHeld(Canvas.contract, { workspace, thing: spot.thing }, CONTENT);
	const access = useRef(held.kind === "ready" ? held.held.can : undefined);
	access.current = held.kind === "ready" ? held.held.can : undefined;
	const tab = useSessionThingTab(workspace, spot.thing);
	const close = useHeld(CanvasClose, !inSide && tab ? { session: tab.session } : undefined, READ);
	const dirty = useRef<() => boolean>(() => false);
	const guard = useCallback((current: () => boolean) => {
		dirty.current = current;
	}, []);
	useEvents(close.kind === "ready" ? close.held.can.read?.requested : undefined, ({ value }) => {
		if (tab && value.thing === spot.thing && !dirty.current()) tab.tabs.close([tab.pane]);
	});
	const io = useMemo<DesignIO>(
		() => ({
			read: async (ctx) => {
				if (!access.current?.read) throw forbidden("Canvas Read is required.");
				return {
					snapshot: await access.current.read.readContent({}, ctx),
					writable: Boolean(access.current?.write),
				};
			},
			save: (content, expectedRevision, ctx) => {
				if (!access.current?.write) throw forbidden("Canvas Write is required.");
				return access.current.write.save({ content, expectedRevision }, ctx);
			},
		}),
		[],
	);
	return (
		<DesignEditor
			spot={spot}
			closeKey={inSide ? identity(spot) : undefined}
			mainGuard={guard}
			io={io}
			live={held.kind === "ready" ? held.held.data.content : undefined}
			connected={Boolean(access.current?.read)}
			unavailable={held.kind !== "loading" && !access.current?.read}
			sendTarget={sendTarget}
			header={header}
		/>
	);
}

function Side({ session, conversation, route: at }: SidePartProps<Spot | undefined>) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const spot = at.value;
	const location = useConversationLocation(session, conversation);
	const from = location.kind === "ready" ? (location.chosen ?? undefined) : undefined;
	const open = (next: Spot) => {
		if (side) side.open(PuckPane, next);
		else if (!spot) at.go(next);
	};
	const header = (copy?: CopySource) => (
		<PickerHeader key={identity(spot)} session={session} from={from} spot={spot} open={open} copy={copy} />
	);
	if (!spot)
		return (
			<section className={styles.surface}>
				{header()}
				<p className={styles.placeholder}>{t("pickDesign")}</p>
			</section>
		);
	const sendTarget = { session, conversation };
	return spot.kind === "file" ? (
		<FileEditor key={identity(spot)} spot={spot} session={session} sendTarget={sendTarget} header={header} />
	) : (
		<ThingEditor
			key={identity(spot)}
			spot={spot}
			workspace={session}
			sendTarget={sendTarget}
			header={header}
			inSide
		/>
	);
}

function SessionCanvas({ workspace, thing, session }: { workspace: WorkspaceId; thing: CanvasId; session: SessionId }) {
	const side = useSessionSide();
	const main = useMainConversation(session);
	const conversation = main.kind === "ready" ? main.main : undefined;
	const spot: Extract<Spot, { kind: "thing" }> = { kind: "thing", thing };
	return (
		<ThingEditor
			key={thing}
			spot={spot}
			workspace={workspace}
			sendTarget={conversation ? { session, conversation } : undefined}
			header={(copy) => (
				<PickerHeader session={session} spot={spot} open={(next) => side?.open(PuckPane, next)} copy={copy} />
			)}
		/>
	);
}
function Screen({ workspace, thing }: ThingViewProps<typeof Canvas, typeof CONTENT>) {
	const tab = useSessionThingTab(workspace, thing);
	const { things } = useTargetNames({ things: [thing], at: workspace });
	return tab ? (
		<SessionCanvas workspace={workspace} thing={thing} session={tab.session} />
	) : (
		<ThingEditor
			key={thing}
			spot={{ kind: "thing", thing }}
			workspace={workspace}
			header={() => (
				<div className={styles.fileHeader}>
					<span>{things.get(thing)?.name}</span>
				</div>
			)}
		/>
	);
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	for (const binding of Object.values(puckCommands)) command(self, binding);
	switchesPage(self, PuckTools, {
		makeRow: CheckRow,
		title: messages.message("toolsTitle"),
		icon: PuckIcon,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		switches: SWITCHES,
		labels: {
			open: { label: messages.message("switchOpen") },
			close: { label: messages.message("switchClose") },
			inspect: { label: messages.message("switchInspect") },
			render: { label: messages.message("switchRender") },
			change: { label: messages.message("switchChange") },
			export: { label: messages.message("switchExport") },
		},
	});
	thingPage(self, Canvas, {
		title: messages.message("canvas"),
		icon: PuckIcon,
		views: [
			{
				id: CanvasView,
				area: "main",
				title: messages.message("canvas"),
				component: Screen,
				read: CONTENT,
				keepMounted: true,
			},
		],
	});
	thingMention(self, Canvas, { title: messages.message("canvas"), icon: PuckIcon });
	self.contribute(Recommended, [
		{ place: SessionWorkspace, kinds: [Canvas] },
		{ place: Project, kinds: [Canvas] },
	]);
	self.contribute(SessionParts, [
		sidePart({
			token: PuckPane,
			title: messages.message("puck"),
			icon: PuckIcon,
			component: Side,
			route,
			tabName: TabName,
			opens: "menu",
			tabs: "each",
			keepMounted: true,
			tabTitle: (spot) => (spot?.kind === "file" ? lastName(spot.path) : undefined),
		}),
	]);
});
