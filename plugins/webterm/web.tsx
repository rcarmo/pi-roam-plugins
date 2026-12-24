// Web facet for `rcarmo.webterm`:
// - Registers the splittable `Webterm` session side-pane (`~side/rcarmo.webterm.pane`, `placement: "below"`).
// - Registers command-palette actions (open, new, search, prompt navigation, text/HTML/VT export).
// - Exposes `Your preferences -> Webterm` (font size, Canvas 2D vs WebGPU renderer, row-local RTL/BiDi).

import "./webterm.css";
import { Dropdown, SegmentedControl, Stack } from "@earendil-works/elanor-react";
import { contribute, defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import {
	CheckRow,
	command,
	ErrorLine,
	pageHold,
	RowList,
	RowNote,
	useAction,
	useCommand,
	useEvents,
	useHeld,
	useMessages,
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
import { useEffect, useMemo } from "react";
import {
	WebtermBidiPreference,
	type WebtermFontSize,
	WebtermFontSizePreference,
	WebtermPaneClose,
	WebtermPanePreference,
	type WebtermRenderer,
	WebtermRendererPreference,
} from "./contract.ts";
import { WebtermPane, webtermRoute } from "./contract.web.ts";
import { WebtermIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { webtermPlugin } from "./plugin.ts";
import {
	CloseWebtermTerminalCommand,
	ExportWebtermHtmlCommand,
	ExportWebtermTextCommand,
	ExportWebtermVtCommand,
	FindInWebtermCommand,
	NewWebtermCommand,
	NextWebtermPromptCommand,
	OpenWebtermPaneCommand,
	OpenWebtermSettingsCommand,
	PrevWebtermPromptCommand,
	UploadWebtermFilesCommand,
} from "./webterm-commands.ts";
import { WebtermSidePane } from "./webterm-view.tsx";

export { WebtermIcon } from "./icon.tsx";
export { WebtermSidePane } from "./webterm-view.tsx";

// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(WebtermPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const prefix = `side:${WebtermPane.part}`;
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

function WebtermSessionCommands({ open }: SideCommandsProps<string | undefined>) {
	useCommand(OpenWebtermPaneCommand, () => open(undefined));
	return null;
}

function makeWebtermSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: WebtermPane,
		title: messages.message("paneTitle"),
		icon: WebtermIcon,
		component: WebtermSidePane,
		tabName: PaneCloseWatcher,
		route: webtermRoute,
		placement: "below",
		keepMounted: true,
		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: WebtermSessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makeWebtermSidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeWebtermSidePart(false)];

export default defineFacet((host, self) => {
	let setMenuVisible: ((inMenu: boolean) => void) | undefined;
	contribute(host, webtermPlugin.id("session-parts"), (contribSelf) => {
		const partsCell = contribSelf.writable<readonly SessionPart[]>(MENU_PARTS);
		setMenuVisible = (inMenu) => partsCell.set(inMenu ? MENU_PARTS : HIDDEN_PARTS);
		contribSelf.contribute(SessionParts, partsCell);
	});

	const Hold = () => <WebtermHold onMenuChange={(inMenu) => setMenuVisible?.(inMenu)} />;

	self.contribute(Translations, messages.translations);
	pageHold(self, Hold);
	for (const cmd of [
		OpenWebtermPaneCommand,
		NewWebtermCommand,
		FindInWebtermCommand,
		PrevWebtermPromptCommand,
		NextWebtermPromptCommand,
		ExportWebtermTextCommand,
		ExportWebtermHtmlCommand,
		ExportWebtermVtCommand,
		CloseWebtermTerminalCommand,
		UploadWebtermFilesCommand,
		OpenWebtermSettingsCommand,
	]) {
		command(self, cmd);
	}
	preferenceSection(self, {
		name: "webterm",
		title: messages.message("sectionTitle"),
		icon: WebtermIcon,
		component: WebtermPreferenceSection,
	});
});

function WebtermHold({ onMenuChange }: { readonly onMenuChange: (inMenu: boolean) => void }) {
	const [inMenu] = usePreference(WebtermPanePreference);

	useEffect(() => {
		onMenuChange(inMenu);
	}, [inMenu, onMenuChange]);

	useCommand(OpenWebtermSettingsCommand, () => openModalRoute(MeModalRoute, ["webterm"]));
	return null;
}

const FONT_SIZES: readonly WebtermFontSize[] = [12, 13, 14, 15, 16, 18];

function WebtermPreferenceSection() {
	const { t } = useMessages(messages);
	const action = useAction();
	const [paneEnabled, setPaneEnabled] = usePreference(WebtermPanePreference);
	const [fontSize, setFontSize] = usePreference(WebtermFontSizePreference);
	const [renderer, setRenderer] = usePreference(WebtermRendererPreference);
	const [bidi, setBidi] = usePreference(WebtermBidiPreference);

	const rendererItems = useMemo(
		() =>
			[
				{ value: "canvas" as const, label: t("prefRendererCanvas") },
				{ value: "webgpu" as const, label: t("prefRendererWebgpu") },
			] as const,
		[t],
	);

	return (
		<Stack
			data-webterm-settings=""
			gap="small"
			style={{ paddingBlockStart: "var(--semantic-dimension-space-padding-medium)" }}
		>
			<RowNote>{t("sectionLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={paneEnabled}
					description={t("prefPaneNote")}
					disabled={action.pending}
					label={t("prefPaneLabel")}
					onChange={(next) => void action.run((ctx) => setPaneEnabled(next, ctx))}
				/>
				<ValueRow
					label={t("prefFontSizeLabel")}
					value={
						<SegmentedControl.Root<string>
							aria-label={t("prefFontSizeLabel")}
							density="compact"
							onValueChange={([val]) => {
								const numVal = Number(val) as WebtermFontSize;
								if (FONT_SIZES.includes(numVal)) {
									void action.run((ctx) => setFontSize(numVal, ctx));
								}
							}}
							value={[String(fontSize)]}
						>
							{FONT_SIZES.map((sz) => (
								<SegmentedControl.Item key={sz} value={String(sz)}>
									{sz}px
								</SegmentedControl.Item>
							))}
						</SegmentedControl.Root>
					}
				/>
				<ValueRow
					label={t("prefRendererLabel")}
					value={
						<Dropdown.Root<WebtermRenderer>
							disabled={action.pending}
							items={rendererItems}
							onValueChange={(next) => {
								if (next === "canvas" || next === "webgpu") {
									void action.run((ctx) => setRenderer(next, ctx));
								}
							}}
							value={renderer}
						>
							<Dropdown.Trigger aria-label={t("prefRendererLabel")} density="compact">
								<Dropdown.Value />
								<Dropdown.Icon />
							</Dropdown.Trigger>
							<Dropdown.Portal>
								<Dropdown.Positioner sideOffset={4}>
									<Dropdown.Popup>
										<Dropdown.List>
											{rendererItems.map((item) => (
												<Dropdown.Item key={item.value} value={item.value}>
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
				<CheckRow
					checked={bidi}
					description={t("prefBidiNote")}
					disabled={action.pending}
					label={t("prefBidiLabel")}
					onChange={(next) => void action.run((ctx) => setBidi(next, ctx))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</Stack>
	);
}
