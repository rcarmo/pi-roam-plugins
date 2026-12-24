// Web facet for `rcarmo.editor`: contributes the CodeMirror 6 + Shiki `Edit` viewer to `pi.files`
// (`FileViewers`), registers the companion splittable `Editor` side-pane (`~side/rcarmo.editor.pane`),
// syncs font size, line wrapping, and rendered prose typeface across View/Edit/Source, and exposes
// `Your preferences -> Editor`.

import "./editor-host.css";
import { Dropdown, SegmentedControl, Stack } from "@earendil-works/elanor-react";
import { contribute, defineFacet, lastName, Translations } from "@earendil-works/pi-roam/v1";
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
	useHeld,
	useMe,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { type FileViewer, fileViewer } from "@earendil-works/pi-roam/v1/web/files";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useMemo } from "react";
import {
	EDITOR_FILE_EXTENSIONS,
	type EditorFontSize,
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorPanePreference,
	type EditorProseFont,
	EditorProseFontPreference,
	type EditorSpot,
	type EditorTabSize,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
} from "./contract.ts";
import { EditorPane, editorPaneRoute } from "./contract.web.ts";
import { EditorFileViewer, EditorSidePane } from "./editor-view.tsx";
import { EditorIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { editorPlugin } from "./plugin.ts";

export { EditorFileViewer, EditorSidePane } from "./editor-view.tsx";
export { EditorIcon } from "./icon.tsx";

const CURRENT = ["current"] as const;

export const EDITOR_FILE_VIEWER: FileViewer = {
	viewer: editorPlugin.id("edit"),
	title: messages.message("viewerEdit"),
	extensions: EDITOR_FILE_EXTENSIONS,
	holds: "text",
	component: EditorFileViewer,
};

export const OpenEditorPaneCommand: Command = {
	id: editorPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: EditorIcon,
};

export const OpenEditorSettingsCommand: Command = {
	id: editorPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: EditorIcon,
};

function EditorSessionCommands({ open }: SideCommandsProps<EditorSpot | undefined>) {
	useCommand(OpenEditorPaneCommand, () => open(undefined));
	return null;
}

function makeEditorSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: EditorPane,
		title: messages.message("paneTitle"),
		icon: EditorIcon,
		component: EditorSidePane,
		route: editorPaneRoute,
		tabs: "each",
		tabTitle: (spot) => (spot ? lastName(spot.path) || spot.path : undefined),
		keepMounted: false,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: EditorSessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makeEditorSidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeEditorSidePart(false)];

export default defineFacet((host, self) => {
	fileViewer(self, EDITOR_FILE_VIEWER);

	let setMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, editorPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuVisible = (inMenu) => partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const Hold = () => <EditorHold onMenuChange={(inMenu) => setMenuVisible?.(inMenu)} />;

	self.contribute(Translations, messages.translations);
	pageHold(self, Hold);
	command(self, OpenEditorPaneCommand);
	command(self, OpenEditorSettingsCommand);
	preferenceSection(self, {
		name: "editor",
		title: messages.message("sectionTitle"),
		icon: EditorIcon,
		component: EditorPreferenceSection,
	});
});

function EditorHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const me = useMe();
	const paneHold = useHeld(MyPreferences, { key: EditorPanePreference.name }, CURRENT);
	const fontHold = useHeld(MyPreferences, { key: EditorFontSizePreference.name }, CURRENT);
	const wrapHold = useHeld(MyPreferences, { key: EditorLineWrapPreference.name }, CURRENT);
	const proseHold = useHeld(MyPreferences, { key: EditorProseFontPreference.name }, CURRENT);

	const enabled =
		paneHold.kind === "ready"
			? readPreferenceValue(EditorPanePreference, paneHold.held.data.current)
			: EditorPanePreference.default;
	const fontSize =
		fontHold.kind === "ready"
			? readPreferenceValue(EditorFontSizePreference, fontHold.held.data.current)
			: EditorFontSizePreference.default;
	const lineWrap =
		wrapHold.kind === "ready"
			? readPreferenceValue(EditorLineWrapPreference, wrapHold.held.data.current)
			: EditorLineWrapPreference.default;
	const proseFont =
		proseHold.kind === "ready"
			? readPreferenceValue(EditorProseFontPreference, proseHold.held.data.current)
			: EditorProseFontPreference.default;

	useLayoutEffect(() => {
		onMenuChange(enabled);
	}, [enabled, onMenuChange]);

	// Keep View (`[data-files-markdown]` & `[data-editor-markdown-preview]`), Edit, and Source
	// (`[data-files-numbered]`) synchronized to the same font size, line wrap, and prose typeface!
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.style.setProperty("--editor-font-size", `${fontSize}px`);
		root.dataset.editorLineWrap = lineWrap ? "true" : "false";
		root.dataset.editorProseFont = proseFont;
	}, [fontSize, lineWrap, proseFont]);

	const signedIn = me?.kind === "person";
	useCommand(OpenEditorSettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["editor"]) : undefined);
	return null;
}

const FONT_SIZES: readonly EditorFontSize[] = [12, 13, 14, 16, 18];
const TAB_SIZES: readonly EditorTabSize[] = [2, 4, 8];

function EditorPreferenceSection() {
	const { t } = useMessages(messages);
	const [paneEnabled, setPaneEnabled] = usePreference(EditorPanePreference);
	const [vimEnabled, setVimEnabled] = usePreference(EditorVimPreference);
	const [fontSize, setFontSize] = usePreference(EditorFontSizePreference);
	const [proseFont, setProseFont] = usePreference(EditorProseFontPreference);
	const [tabSize, setTabSize] = usePreference(EditorTabSizePreference);
	const [whitespace, setWhitespace] = usePreference(EditorWhitespacePreference);
	const [lineWrap, setLineWrap] = usePreference(EditorLineWrapPreference);
	const action = useAction();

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
			data-editor-settings=""
			gap="small"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={paneEnabled}
					data={{ "data-editor-pane-checkbox": "" }}
					description={t("enablePaneDescription")}
					disabled={action.pending}
					label={t("enablePaneLabel")}
					onChange={(next) => void action.run((ctx) => setPaneEnabled(next, ctx))}
				/>
				<CheckRow
					checked={vimEnabled}
					data={{ "data-editor-vim-checkbox": "" }}
					description={t("vimModeDescription")}
					disabled={action.pending}
					label={t("vimModeLabel")}
					onChange={(next) => void action.run((ctx) => setVimEnabled(next, ctx))}
				/>
				<CheckRow
					checked={whitespace}
					data={{ "data-editor-whitespace-checkbox": "" }}
					description={t("whitespaceDescription")}
					disabled={action.pending}
					label={t("whitespaceLabel")}
					onChange={(next) => void action.run((ctx) => setWhitespace(next, ctx))}
				/>
				<CheckRow
					checked={lineWrap}
					data={{ "data-editor-wrap-checkbox": "" }}
					description={t("lineWrapDescription")}
					disabled={action.pending}
					label={t("lineWrapLabel")}
					onChange={(next) => void action.run((ctx) => setLineWrap(next, ctx))}
				/>
				<ValueRow
					label={t("proseFontLabel")}
					value={
						<Dropdown.Root<EditorProseFont>
							disabled={action.pending}
							items={proseFontItems}
							onValueChange={(next) => {
								if (next === "sans" || next === "serif") {
									void action.run((ctx) => setProseFont(next, ctx));
								}
							}}
							value={proseFont}
						>
							<Dropdown.Trigger
								aria-label={t("proseFontLabel")}
								data-editor-prose-font-trigger=""
								density="compact"
							>
								<Dropdown.Value />
								<Dropdown.Icon />
							</Dropdown.Trigger>
							<Dropdown.Portal>
								<Dropdown.Positioner sideOffset={4}>
									<Dropdown.Popup>
										<Dropdown.List>
											{proseFontItems.map((item) => (
												<Dropdown.Item
													data-editor-prose-font-item={item.value}
													key={item.value}
													value={item.value}
												>
													<Dropdown.ItemText>{item.label}</Dropdown.ItemText>
													<Dropdown.ItemIndicator />
												</Dropdown.Item>
											))}
										</Dropdown.List>
									</Dropdown.Popup>
								</Dropdown.Positioner>
							</Dropdown.Portal>
						</Dropdown.Root>
					}
				/>
				<ValueRow
					label={t("fontSizeLabel")}
					value={
						<SegmentedControl.Root<string>
							aria-label={t("fontSizeLabel")}
							density="compact"
							onValueChange={([val]) => {
								const numVal = Number(val) as EditorFontSize;
								if (FONT_SIZES.includes(numVal)) {
									void action.run((ctx) => setFontSize(numVal, ctx));
								}
							}}
							value={[String(fontSize)]}
						>
							{FONT_SIZES.map((sz) => (
								<SegmentedControl.Item data-editor-font-size={sz} key={sz} value={String(sz)}>
									{sz}px
								</SegmentedControl.Item>
							))}
						</SegmentedControl.Root>
					}
				/>
				<ValueRow
					label={t("tabSizeLabel")}
					value={
						<SegmentedControl.Root<string>
							aria-label={t("tabSizeLabel")}
							density="compact"
							onValueChange={([val]) => {
								const numVal = Number(val) as EditorTabSize;
								if (TAB_SIZES.includes(numVal)) {
									void action.run((ctx) => setTabSize(numVal, ctx));
								}
							}}
							value={[String(tabSize)]}
						>
							{TAB_SIZES.map((sz) => (
								<SegmentedControl.Item data-editor-tab-size={sz} key={sz} value={String(sz)}>
									{sz}
								</SegmentedControl.Item>
							))}
						</SegmentedControl.Root>
					}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</Stack>
	);
}
