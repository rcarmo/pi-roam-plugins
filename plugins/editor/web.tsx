// Web facet for `rcarmo.editor`: contributes the CodeMirror 6 + Shiki `Edit` viewer to `pi.files`
// (`FileViewers`), registers the companion splittable `Editor` side-pane (`~side/rcarmo.editor.pane`),
// syncs font size, line wrapping, and prose typeface across View/Edit/Source, prettifies frontmatter
// in `pi.files.markdown` View, highlights YAML frontmatter in `pi.files.text` Source via `CSS.highlights`,
// and exposes `Your preferences -> Editor`.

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
import { useEffect, useLayoutEffect, useMemo } from "react";
import {
	EDITOR_FILE_EXTENSIONS,
	type EditorFontSize,
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorLivePreviewPreference,
	EditorPanePreference,
	type EditorProseFont,
	EditorProseFontPreference,
	type EditorSpot,
	type EditorTabSize,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
	type FrontmatterTokenRole,
	parseMarkdownFrontmatter,
	tokenizeFrontmatterSpans,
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

/**
 * Builds prettified Obsidian-style `<div data-editor-frontmatter>` DOM (bold field names + Elanor lines)
 * for `pi.files.markdown` containers where CommonMark rendered raw `---` frontmatter as Setext `<h2>`.
 * Never mutates React's `<Prose>` child subtree.
 */
function enhanceBuiltInMarkdownFrontmatter(doc: Document): void {
	for (const container of doc.querySelectorAll<HTMLElement>("[data-files-markdown]")) {
		const prose = Array.from(container.children).find((el) => !el.hasAttribute("data-editor-frontmatter"));
		if (!prose) continue;
		const first = prose.firstElementChild;
		const second = first?.nextElementSibling;
		const isSep =
			first !== null &&
			first !== undefined &&
			(first.tagName === "HR" || first.getAttribute("role") === "separator");
		const isH2 = second?.tagName === "H2";
		if (!isSep || !isH2) continue;

		const rawText = second.textContent ?? "";
		if (!/^[A-Za-z0-9_.-]+\s*:/.test(rawText.trim())) continue;

		const parsed = parseMarkdownFrontmatter(`---\n${rawText}\n---`);
		if (!parsed || parsed.entries.length === 0) continue;

		const sig = rawText;
		if (container.dataset.fmSig === sig && container.querySelector(":scope > [data-editor-frontmatter]")) {
			continue;
		}
		container.querySelector(":scope > [data-editor-frontmatter]")?.remove();

		const fmRoot = doc.createElement("div");
		fmRoot.setAttribute("data-editor-frontmatter", "yaml");
		const dl = doc.createElement("dl");
		dl.setAttribute("data-editor-frontmatter-fields", "");
		for (const entry of parsed.entries) {
			const row = doc.createElement("div");
			row.setAttribute("data-editor-frontmatter-row", "");
			const dt = doc.createElement("dt");
			dt.setAttribute("data-editor-frontmatter-key", "");
			dt.textContent = entry.key;
			const dd = doc.createElement("dd");
			dd.setAttribute("data-editor-frontmatter-value", "");
			if (Array.isArray(entry.value)) {
				const list = doc.createElement("span");
				list.setAttribute("data-editor-frontmatter-list", "");
				for (const item of entry.value) {
					const tag = doc.createElement("span");
					tag.setAttribute("data-editor-frontmatter-tag", "");
					tag.textContent = item;
					list.appendChild(tag);
				}
				dd.appendChild(list);
			} else {
				dd.textContent = String(entry.value) || "—";
			}
			row.append(dt, dd);
			dl.appendChild(row);
		}
		fmRoot.appendChild(dl);
		container.prepend(fmRoot);
		container.dataset.fmEnhanced = "true";
		container.dataset.fmSig = sig;
	}
}

const HIGHLIGHT_NAMES: Readonly<Record<FrontmatterTokenRole, string>> = {
	keyword: "rcarmo-fm-keyword",
	punctuation: "rcarmo-fm-punctuation",
	string: "rcarmo-fm-string",
	number: "rcarmo-fm-number",
	type: "rcarmo-fm-type",
	comment: "rcarmo-fm-comment",
};

interface TextNodeEntry {
	readonly node: Text;
	readonly start: number;
	readonly end: number;
}

function collectTextNodes(root: Node, maxChars: number): { text: string; nodes: TextNodeEntry[] } {
	const nodes: TextNodeEntry[] = [];
	let text = "";
	const walker = root.ownerDocument?.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	if (!walker) return { text, nodes };
	let n = walker.nextNode();
	while (n && text.length < maxChars) {
		const tNode = n as Text;
		const val = tNode.nodeValue ?? "";
		if (val.length > 0) {
			const start = text.length;
			text += val;
			nodes.push({ node: tNode, start, end: text.length });
		}
		n = walker.nextNode();
	}
	return { text, nodes };
}

function makeDomRange(doc: Document, nodes: readonly TextNodeEntry[], absStart: number, absEnd: number): Range | null {
	if (absEnd <= absStart || nodes.length === 0) return null;
	let startEntry: TextNodeEntry | undefined;
	let endEntry: TextNodeEntry | undefined;
	for (const entry of nodes) {
		if (!startEntry && absStart >= entry.start && absStart < entry.end) startEntry = entry;
		if (absEnd > entry.start && absEnd <= entry.end) {
			endEntry = entry;
			break;
		}
	}
	if (!startEntry || !endEntry) return null;
	const range = doc.createRange();
	range.setStart(startEntry.node, absStart - startEntry.start);
	range.setEnd(endEntry.node, absEnd - endEntry.start);
	return range;
}

/**
 * Applies zero-DOM-mutation `CSS.highlights` YAML syntax highlighting to leading frontmatter
 * inside `pi.files.text` (`Source` view).
 */
function syncSourceFrontmatterHighlights(doc: Document): void {
	const cssAny = globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined;
	const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
	if (!cssAny?.highlights || typeof HighlightCtor !== "function") return;

	const buckets: Record<FrontmatterTokenRole, Range[]> = {
		keyword: [],
		punctuation: [],
		string: [],
		number: [],
		type: [],
		comment: [],
	};

	for (const pre of doc.querySelectorAll<HTMLElement>('[data-files-shown="pi.files.text"] [data-files-text]')) {
		const { text, nodes } = collectTextNodes(pre, 4096);
		if (!text.startsWith("---") && !text.startsWith("+++")) continue;
		const tokenized = tokenizeFrontmatterSpans(text);
		if (!tokenized) continue;

		// Map 1-based lines to absolute character offsets in `text`
		const lineStarts: number[] = [0];
		for (let i = 0; i < text.length && lineStarts.length <= tokenized.endLine; i += 1) {
			if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
		}

		for (const span of tokenized.spans) {
			const lineBase = lineStarts[span.line - 1];
			if (lineBase === undefined) continue;
			const r = makeDomRange(doc, nodes, lineBase + span.startCol, lineBase + span.endCol);
			if (r) buckets[span.role].push(r);
		}
	}

	for (const role of Object.keys(HIGHLIGHT_NAMES) as FrontmatterTokenRole[]) {
		const name = HIGHLIGHT_NAMES[role];
		const ranges = buckets[role];
		if (ranges.length > 0) {
			cssAny.highlights.set(name, new HighlightCtor(...ranges));
		} else {
			cssAny.highlights.delete(name);
		}
	}
}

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

	useLayoutEffect(() => {
		const root = document.documentElement;
		root.style.setProperty("--editor-font-size", `${fontSize}px`);
		root.dataset.editorLineWrap = lineWrap ? "true" : "false";
		root.dataset.editorProseFont = proseFont;
	}, [fontSize, lineWrap, proseFont]);

	// Keep `pi.files.markdown` (prettified bold-field frontmatter) and `pi.files.text`
	// (`CSS.highlights` YAML syntax highlighting) synchronized whenever File panes update!
	useEffect(() => {
		let raf = 0;
		const runSync = () => {
			raf = 0;
			enhanceBuiltInMarkdownFrontmatter(document);
			syncSourceFrontmatterHighlights(document);
		};
		const schedule = () => {
			if (raf === 0) raf = window.requestAnimationFrame(runSync);
		};
		runSync();
		const observer = new MutationObserver(schedule);
		observer.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["data-files-shown", "data-code-look"],
		});
		return () => {
			observer.disconnect();
			if (raf !== 0) window.cancelAnimationFrame(raf);
		};
	}, []);

	const signedIn = me?.kind === "person";
	useCommand(OpenEditorSettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["editor"]) : undefined);
	return null;
}

const FONT_SIZES: readonly EditorFontSize[] = [12, 13, 14, 15, 16, 18];
const TAB_SIZES: readonly EditorTabSize[] = [2, 4, 8];

function EditorPreferenceSection() {
	const { t } = useMessages(messages);
	const [paneEnabled, setPaneEnabled] = usePreference(EditorPanePreference);
	const [livePreview, setLivePreview] = usePreference(EditorLivePreviewPreference);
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
					checked={livePreview}
					data={{ "data-editor-live-preview-checkbox": "" }}
					description={t("livePreviewDescription")}
					disabled={action.pending}
					label={t("livePreviewLabel")}
					onChange={(next) => void action.run((ctx) => setLivePreview(next, ctx))}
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
