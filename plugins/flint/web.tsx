// Web facet for `rcarmo.flint`: Markdown file viewer, splittable vault-note
// side pane, commands and personal preferences.

import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import {
	DocumentViewPreferenceRow,
	documentViewProvider,
	registerDocumentViews,
} from "../../shared/document-editor/registration.web.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import { ThingEditorTabName } from "../../shared/thing-editor/picker.web.tsx";
import { isThingSpot } from "../../shared/thing-editor/target.ts";
import "./files-host.css";
import { Button, SegmentedControl, Stack } from "@earendil-works/elanor-react";
import {
	contribute,
	defineFacet,
	lastName,
	PI_WORKSPACE,
	Translations,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CheckRow,
	type Command,
	command,
	ErrorLine,
	InputRow,
	PickRow,
	pageHold,
	RowList,
	RowNote,
	useAction,
	useCommand,
	useEvents,
	useHeld,
	useMe,
	useMessages,
	usePageView,
	useSheet,
	useWorkspace,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { type FileViewer, FolderPicker, fileViewer } from "@earendil-works/pi-roam/v1/web/files";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	type SideTabNameProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useMemo, useState } from "react";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { unprotectedSidePaneIds } from "../../shared/pane-close/protection.ts";
import {
	FLINT_FILE_EXTENSIONS,
	FLINT_FONT_SIZES,
	FlintAttachmentFolderPreference,
	FlintAutosavePreference,
	FlintCalloutsPreference,
	FlintDefaultModePreference,
	type FlintFontSize,
	FlintFontSizePreference,
	FlintLineWrapPreference,
	type FlintMode,
	FlintPaneClose,
	FlintPanePreference,
	type FlintProseFont,
	FlintProseFontPreference,
	FlintReadableLinePreference,
	FlintTemplateFolderPreference,
	FlintTrashPreference,
	FlintUpdateLinksPreference,
	FlintVaultPreference,
	FlintVimPreference,
	FlintWikilinksPreference,
} from "./contract.ts";
import {
	FlintGraphPane,
	FlintPane,
	type FlintPaneSpot,
	flintGraphCloseTabs,
	flintGraphRoute,
	flintPaneKey,
	flintPaneRoute,
} from "./contract.web.ts";
import { FlintDocumentEditor, FlintFileViewer, FlintSidePane } from "./flint-view.tsx";
import { FlintGraphClose } from "./graph-contract.ts";
import { graphMessages } from "./graph-messages.ts";
import { FlintGraphSidePane } from "./graph-pane.tsx";
import { FlintIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { flintPlugin } from "./plugin.ts";

export { FlintFileViewer, FlintSidePane } from "./flint-view.tsx";
export { FlintIcon } from "./icon.tsx";

const CURRENT = ["current"] as const;
const CLOSE_READ = [] as const;
const handledByArea = new WeakMap<object, { id: number; at: number }>();

function matchesCloseTarget(
	piece: readonly string[],
	target: string | undefined,
	document: string | undefined,
): boolean {
	const spot = flintPaneRoute.parse(piece)?.value;
	return isThingSpot(spot) ? spot.thing === document : target !== undefined && spot?.path === target;
}

export function FlintPaneCloseWatcher({
	session,
	value: spot,
	onName,
}: Pick<SideTabNameProps<FlintPaneSpot | undefined>, "session"> &
	Partial<SideTabNameProps<FlintPaneSpot | undefined>>) {
	const { t } = useMessages(messages);
	const tabs = useSessionTabs();
	const hold = useHeld(FlintPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, ({ value, at }) => {
		if (!tabs) return;
		const handled = handledByArea.get(tabs.area);
		if (handled?.id === value.id && handled.at === at) return;
		handledByArea.set(tabs.area, { id: value.id, at });
		const { target, document } = value;
		const ids = closableSidePaneIds(
			tabs.views,
			FlintPane.part,
			target === undefined && document === undefined
				? undefined
				: (piece) => matchesCloseTarget(piece, target, document),
		);
		const clean = unprotectedSidePaneIds(tabs.area, ids, FlintPane.part, (piece) => {
			const parsed = flintPaneRoute.parse(piece);
			return parsed && flintPaneKey(parsed.value);
		});
		if (clean.length > 0) tabs.close(clean);
	});
	return onName && isThingSpot(spot) ? (
		<ThingEditorTabName workspace={session} spot={spot} onName={onName} fallback={t("documentName")} />
	) : null;
}

export const FLINT_FILE_VIEWER: FileViewer = {
	viewer: flintPlugin.id("flint"),
	title: messages.message("viewerEdit"),
	extensions: FLINT_FILE_EXTENSIONS,
	holds: "text",
	component: FlintFileViewer,
};

export const OpenFlintPaneCommand: Command = {
	id: flintPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: FlintIcon,
};

export const OpenFlintSettingsCommand: Command = {
	id: flintPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: FlintIcon,
};

function FlintSessionCommands({ open }: SideCommandsProps<FlintPaneSpot | undefined>) {
	useCommand(OpenFlintPaneCommand, () => open(undefined));
	return null;
}

function makeFlintSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: FlintPane,
		title: messages.message("paneTitle"),
		icon: FlintIcon,
		component: FlintSidePane,
		tabName: FlintPaneCloseWatcher,
		route: flintPaneRoute,
		tabs: "each",
		keepMounted: true,
		tabTitle: (spot) => (spot && !isThingSpot(spot) ? lastName(spot.path) || spot.path : undefined),
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: FlintSessionCommands } : {}),
	});
}

const graphHandled = new WeakMap<object, { id: number; at: number }>();
function FlintGraphTab({ session, onName }: SideTabNameProps<undefined>) {
	const { t } = useMessages(graphMessages);
	const title = t("graph");
	useLayoutEffect(() => {
		onName(title);
	}, [onName, title]);
	const tabs = useSessionTabs();
	const hold = useHeld(FlintGraphClose, tabs ? { session } : undefined, CLOSE_READ);
	useEvents(hold.kind === "ready" ? hold.held.can.read?.requested : undefined, ({ value, at }) => {
		if (!tabs) return;
		const previous = graphHandled.get(tabs.area);
		if (previous?.id === value.id && previous.at === at) return;
		graphHandled.set(tabs.area, { id: value.id, at });
		const ids = flintGraphCloseTabs(tabs.views);
		if (ids.length) tabs.close(ids);
	});
	return null;
}
const OpenFlintGraph: Command = {
	id: flintPlugin.id("open-graph"),
	title: graphMessages.message("openGraph"),
	icon: FlintIcon,
};
function GraphCommands({ open }: SideCommandsProps<undefined>) {
	useCommand(OpenFlintGraph, () => open(undefined));
	return null;
}
const makeGraphSidePart = (inMenu: boolean) =>
	sidePart({
		token: FlintGraphPane,
		title: graphMessages.message("graph"),
		icon: FlintIcon,
		component: FlintGraphSidePane,
		tabName: FlintGraphTab,
		route: flintGraphRoute,
		tabs: "one",
		keepMounted: true,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: GraphCommands } : {}),
	});
const MENU_PARTS: readonly SessionPart[] = [makeFlintSidePart(true), makeGraphSidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeFlintSidePart(false), makeGraphSidePart(false)];

export default defineFacet((host, self) => {
	fileViewer(self, FLINT_FILE_VIEWER);
	const { contribute: contributeViews, Election } = registerDocumentViews("flint");
	contribute(host, flintPlugin.id("document-views"), contributeViews);

	let setMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, flintPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuVisible = (inMenu) => partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const Hold = () => (
		<>
			<Election />
			<FlintHold onMenuChange={(inMenu) => setMenuVisible?.(inMenu)} />
		</>
	);

	self.contribute(Translations, [...messages.translations, ...graphMessages.translations]);
	pageHold(self, Hold);
	command(self, OpenFlintPaneCommand);
	command(self, OpenFlintGraph);
	command(self, OpenFlintSettingsCommand);
	preferenceSection(self, {
		name: "flint",
		title: messages.message("sectionTitle"),
		icon: FlintIcon,
		component: documentViewProvider(FlintPreferenceSection, "flint", FlintDocumentEditor),
	});
});

function FlintHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const me = useMe();
	const paneHold = useHeld(MyPreferences, { key: FlintPanePreference.name }, CURRENT);
	const enabled =
		paneHold.kind === "ready"
			? readPreferenceValue(FlintPanePreference, paneHold.held.data.current)
			: FlintPanePreference.default;
	useLayoutEffect(() => {
		onMenuChange(enabled);
	}, [enabled, onMenuChange]);
	const signedIn = me?.kind === "person";
	useCommand(OpenFlintSettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["flint"]) : undefined);
	return null;
}

const INFO = ["info"] as const;
function VaultPreference() {
	const page = usePageView();
	const root = useWorkspace(PI_WORKSPACE, INFO);
	const active = page.kind === "app" || page.kind === "target" ? page.target?.workspace : undefined;
	const pi = root.kind === "ready" ? root.held.data.info.workspace : undefined;
	const workspace = active ?? pi;
	return workspace ? <VaultPicker key={workspace} workspace={workspace} /> : null;
}
function VaultPicker({ workspace }: { readonly workspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const machines = useMachines(workspace);
	const [vault, setVault] = usePreference(FlintVaultPreference);
	const [chosen, setChosen] = useState<MachineId>();
	const choices =
		machines.kind === "ready"
			? machines.rows
					.filter((row) => row.access === "use" && row.status !== "unavailable")
					.map(({ machine, name }) => ({ value: machine, label: name }))
			: [];
	const machine = chosen ?? (vault ? vault.machine : choices[0]?.value);
	const selected = choices.find((item) => item.value === machine);
	const action = useAction();
	const sheet = useSheet();
	return (
		<Stack gap="small" data-flint-vault="">
			<RowNote>{t("vaultHelp")}</RowNote>
			<RowList>
				<ValueRow
					label={t("vaultLabel")}
					value={
						vault
							? `${choices.find((item) => item.value === vault.machine)?.label ?? vault.machine}: ${vault.folder}`
							: t("resetVault")
					}
				/>
				<ValueRow
					label={t("vaultMachine")}
					value={
						<TargetPicker
							items={choices}
							label={t("vaultMachine")}
							placeholder={t("selectMachine")}
							value={selected?.value ?? null}
							disabled={action.pending || !choices.length}
							onChange={setChosen}
						/>
					}
				/>
			</RowList>
			<Stack direction="row" wrap="wrap" gap="small">
				<Button
					data-flint-select-vault=""
					density="compact"
					disabled={!selected}
					pending={action.pending}
					onClick={() => sheet.open("vault")}
				>
					{t("selectVault")}
				</Button>
				{vault && (
					<Button
						density="compact"
						hierarchy="tertiary"
						disabled={action.pending}
						onClick={() => void action.run((ctx) => setVault(false, ctx))}
					>
						{t("resetVault")}
					</Button>
				)}
			</Stack>
			{selected && sheet.isOpen("vault") && (
				<FolderPicker
					workspace={workspace}
					machine={selected.value}
					{...(vault && vault.machine === selected.value ? { start: vault.folder } : {})}
					onClose={sheet.close}
					onPick={(folder) => {
						sheet.close();
						void action.run((ctx) => setVault({ machine: selected.value, folder }, ctx));
					}}
				/>
			)}
			<ErrorLine
				text={action.error ?? (machines.kind !== "loading" && !selected ? t("vaultUnavailable") : undefined)}
			/>
		</Stack>
	);
}
function FlintPreferenceSection() {
	const { t } = useMessages(messages);
	const [paneEnabled, setPaneEnabled] = usePreference(FlintPanePreference);
	const [defaultMode, setDefaultMode] = usePreference(FlintDefaultModePreference);
	const [autosave, setAutosave] = usePreference(FlintAutosavePreference);
	const [vimEnabled, setVimEnabled] = usePreference(FlintVimPreference);
	const [fontSize, setFontSize] = usePreference(FlintFontSizePreference);
	const [proseFont, setProseFont] = usePreference(FlintProseFontPreference);
	const [lineWrap, setLineWrap] = usePreference(FlintLineWrapPreference);
	const [readableLine, setReadableLine] = usePreference(FlintReadableLinePreference);
	const [wikilinks, setWikilinks] = usePreference(FlintWikilinksPreference);
	const [attachmentFolder, setAttachmentFolder] = usePreference(FlintAttachmentFolderPreference);
	const [attachmentDraft, setAttachmentDraft] = useState(attachmentFolder);
	const [templateFolder, setTemplateFolder] = usePreference(FlintTemplateFolderPreference);
	const [templateDraft, setTemplateDraft] = useState(templateFolder);
	const [trashMode, setTrashMode] = usePreference(FlintTrashPreference);
	const [updateLinks, setUpdateLinks] = usePreference(FlintUpdateLinksPreference);
	const [callouts, setCallouts] = usePreference(FlintCalloutsPreference);
	const [calloutsDraft, setCalloutsDraft] = useState(callouts);
	const action = useAction();

	const modeItems = useMemo(
		() =>
			[
				{ value: "live" as const, label: t("liveMode") },
				{ value: "source" as const, label: t("sourceMode") },
				{ value: "reading" as const, label: t("readingMode") },
			] as const,
		[t],
	);
	const proseFontItems = useMemo(
		() =>
			[
				{ value: "sans" as const, label: t("proseFontSans") },
				{ value: "serif" as const, label: t("proseFontSerif") },
			] as const,
		[t],
	);

	return (
		<Stack
			data-flint-settings=""
			gap="small"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<VaultPreference />
			<RowList>
				<DocumentViewPreferenceRow
					label={t("documentViewLabel")}
					auto={t("documentViewAuto")}
					builtin={t("documentViewBuiltin")}
					editor={t("documentViewEditor")}
					flint={t("documentViewFlint")}
				/>
				<CheckRow
					checked={paneEnabled}
					data={{ "data-flint-pane-checkbox": "" }}
					description={t("enablePaneDescription")}
					disabled={action.pending}
					label={t("enablePaneLabel")}
					onChange={(next) => void action.run((ctx) => setPaneEnabled(next, ctx))}
				/>
				<PickRow<FlintMode>
					description={t("defaultModeDescription")}
					label={t("defaultModeLabel")}
					onPick={(next) => void action.run((ctx) => setDefaultMode(next, ctx))}
					options={modeItems}
					pending={action.pending}
					presentation="dropdown"
					value={defaultMode}
				/>
				<CheckRow
					checked={autosave}
					data={{ "data-flint-autosave-checkbox": "" }}
					description={t("autosaveDescription")}
					disabled={action.pending}
					label={t("autosaveLabel")}
					onChange={(next) => void action.run((ctx) => setAutosave(next, ctx))}
				/>
				<CheckRow
					checked={wikilinks}
					data={{ "data-flint-wikilinks-checkbox": "" }}
					description={t("wikilinksDescription")}
					disabled={action.pending}
					label={t("wikilinksLabel")}
					onChange={(next) => void action.run((ctx) => setWikilinks(next, ctx))}
				/>
				<CheckRow
					checked={readableLine}
					data={{ "data-flint-readable-checkbox": "" }}
					description={t("readableLineDescription")}
					disabled={action.pending}
					label={t("readableLineLabel")}
					onChange={(next) => void action.run((ctx) => setReadableLine(next, ctx))}
				/>
				<CheckRow
					checked={lineWrap}
					data={{ "data-flint-wrap-checkbox": "" }}
					description={t("lineWrapDescription")}
					disabled={action.pending}
					label={t("lineWrapLabel")}
					onChange={(next) => void action.run((ctx) => setLineWrap(next, ctx))}
				/>
				<CheckRow
					checked={vimEnabled}
					data={{ "data-flint-vim-checkbox": "" }}
					description={t("vimModeDescription")}
					disabled={action.pending}
					label={t("vimModeLabel")}
					onChange={(next) => void action.run((ctx) => setVimEnabled(next, ctx))}
				/>
				<PickRow<FlintProseFont>
					label={t("proseFontLabel")}
					onPick={(next) => void action.run((ctx) => setProseFont(next, ctx))}
					options={proseFontItems}
					pending={action.pending}
					presentation="dropdown"
					value={proseFont}
				/>
				<ValueRow
					label={t("fontSizeLabel")}
					value={
						<SegmentedControl.Root<string>
							aria-label={t("fontSizeLabel")}
							density="compact"
							onValueChange={([val]) => {
								const numVal = Number(val) as FlintFontSize;
								if (FLINT_FONT_SIZES.includes(numVal)) {
									void action.run((ctx) => setFontSize(numVal, ctx));
								}
							}}
							value={[String(fontSize)]}
						>
							{FLINT_FONT_SIZES.map((sz) => (
								<SegmentedControl.Item data-flint-font-size={sz} key={sz} value={String(sz)}>
									{sz}px
								</SegmentedControl.Item>
							))}
						</SegmentedControl.Root>
					}
				/>
				<InputRow
					description={t("attachmentFolderDescription")}
					label={t("attachmentFolderLabel")}
					onChange={setAttachmentDraft}
					onSubmit={() => {
						if (attachmentDraft !== attachmentFolder) {
							void action.run((ctx) => setAttachmentFolder(attachmentDraft.trim(), ctx));
						}
					}}
					value={attachmentDraft}
				/>
				<InputRow
					description={t("templateFolderDescription")}
					label={t("templateFolderLabel")}
					onChange={setTemplateDraft}
					onSubmit={() => {
						if (templateDraft !== templateFolder) {
							void action.run((ctx) => setTemplateFolder(templateDraft.trim(), ctx));
						}
					}}
					value={templateDraft}
				/>
				<CheckRow
					checked={updateLinks}
					description={t("updateLinksDescription")}
					disabled={action.pending}
					label={t("updateLinksLabel")}
					onChange={(next) => void action.run((ctx) => setUpdateLinks(next, ctx))}
				/>
				<PickRow<"trash" | "permanent">
					description={t("trashDescription")}
					label={t("trashLabel")}
					onPick={(next) => void action.run((ctx) => setTrashMode(next, ctx))}
					options={[
						{ value: "trash" as const, label: t("trashOption") },
						{ value: "permanent" as const, label: t("permanentOption") },
					]}
					pending={action.pending}
					presentation="dropdown"
					value={trashMode}
				/>
				<InputRow
					description={t("calloutsDescription")}
					label={t("calloutsLabel")}
					onChange={setCalloutsDraft}
					onSubmit={() => {
						if (calloutsDraft !== callouts) {
							void action.run((ctx) => setCallouts(calloutsDraft.trim(), ctx));
						}
					}}
					value={calloutsDraft}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</Stack>
	);
}
