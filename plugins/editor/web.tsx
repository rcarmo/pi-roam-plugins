// Web facet for `rcarmo.editor`: contributes the CodeMirror 6 + Shiki `Edit` viewer to `pi.files`
// (`FileViewers`), registers the companion splittable `Editor` side-pane (`~side/rcarmo.editor.pane`),
// syncs `14px` font size, line wrapping, and prose typeface across View/Edit/Source, prettifies
// Obsidian-style frontmatter in `pi.files.markdown` View (including multi-line YAML lists via
// `EditorService.readFile` + DOM reconstruction), highlights YAML frontmatter in `pi.files.text`
// Source via `CSS.highlights`, and exposes `Your preferences -> Editor`.

import "./editor-host.css";
import { Dropdown, SegmentedControl, Stack } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	contribute,
	defineFacet,
	lastName,
	PI_WORKSPACE,
	type SessionId,
	Translations,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CheckRow,
	type Command,
	command,
	ErrorLine,
	type Held,
	pageHold,
	RowList,
	RowNote,
	useAction,
	useCommand,
	useEvents,
	useHeld,
	useMe,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { type FileViewer, fileViewer } from "@earendil-works/pi-roam/v1/web/files";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
	EDITOR_FILE_EXTENSIONS,
	type EditorFontSize,
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorLivePreviewPreference,
	EditorPaneClose,
	EditorPanePreference,
	type EditorProseFont,
	EditorProseFontPreference,
	EditorService,
	type EditorSpot,
	type EditorTabSize,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
	extractMachineFromAddress,
	type FrontmatterTokenRole,
	findHeadingElementByAnchor,
	type ParsedFrontmatter,
	parseMarkdownFrontmatter,
	tokenizeFrontmatterSpans,
} from "./contract.ts";
import { EditorPane, editorPaneRoute } from "./contract.web.ts";
import { EditorFileViewer, EditorMarkdownFileViewer, EditorSidePane } from "./editor-view.tsx";
import { buildFrontmatterDomElement } from "./frontmatter-dom.tsx";
import { EditorIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { editorPlugin } from "./plugin.ts";

export { EditorFileViewer, EditorMarkdownFileViewer, EditorSidePane } from "./editor-view.tsx";
export { EditorIcon } from "./icon.tsx";

const CURRENT = ["current"] as const;
const EMPTY_READ = [] as const;
// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;
const handledByArea = new WeakMap<object, { id: number; at: number }>();

function matchesCloseTarget(piece: readonly string[], target: string): boolean {
	return editorPaneRoute.parse(piece)?.value?.path === target;
}

export function EditorPaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(EditorPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, ({ value, at }) => {
		if (!tabs) return;
		const prefix = `side:${EditorPane.part}`;
		// Several tabs can subscribe to the same event; move the area just once.
		const handled = handledByArea.get(tabs.area);
		if (handled?.id === value.id && handled.at === at) return;
		handledByArea.set(tabs.area, { id: value.id, at });
		const ids = tabs.views
			.filter(({ pane, closable }) => {
				if (!closable || (pane !== prefix && !pane.startsWith(`${prefix}/`))) return false;
				if (value.target === undefined) return true;
				if (pane === prefix) return false;
				try {
					return matchesCloseTarget(
						pane
							.slice(prefix.length + 1)
							.split("/")
							.map(decodeURIComponent),
						value.target,
					);
				} catch {
					return false;
				}
			})
			.map((view) => view.pane);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

export const EDITOR_FILE_VIEWER: FileViewer = {
	viewer: editorPlugin.id("edit"),
	title: messages.message("viewerEdit"),
	extensions: EDITOR_FILE_EXTENSIONS,
	holds: "text",
	component: EditorFileViewer,
};

export const EDITOR_MARKDOWN_VIEWER: FileViewer = {
	viewer: editorPlugin.id("markdown"),
	title: messages.message("viewerMarkdown"),
	extensions: ["md", "markdown", "mdown", "mkd", "mdx"],
	holds: "text",
	component: EditorMarkdownFileViewer,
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
		tabName: EditorPaneCloseWatcher,
		route: editorPaneRoute,
		tabs: "each",
		tabTitle: (spot) => (spot ? lastName(spot.path) || spot.path : undefined),

		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: EditorSessionCommands } : {}),
	});
}

const MENU_PARTS: readonly SessionPart[] = [makeEditorSidePart(true)];
const HIDDEN_PARTS: readonly SessionPart[] = [makeEditorSidePart(false)];

export default defineFacet((host, self) => {
	fileViewer(self, EDITOR_MARKDOWN_VIEWER);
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

function isSeparatorEl(el: Element | null | undefined): boolean {
	if (!el) return false;
	return el.tagName === "HR" || el.getAttribute("role") === "separator";
}

const HEADING_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);

/**
 * Detects raw CommonMark-misparsed YAML frontmatter at the top of a `pi.files.markdown` `<Prose>`
 * container — handling BOTH:
 * 1. Scalar-only Setext H2 (`<hr/separator> + <h2>key: val...</h2>`)
 * 2. Multi-block YAML with indented lists / paragraphs (`<hr/separator> + <p>/<ul>... + <hr/separator>`).
 */
function findRawFrontmatterNodes(prose: Element): { elements: Element[]; reconstructedYaml: string } | null {
	const children = Array.from(prose.children);
	if (children.length < 2 || !isSeparatorEl(children[0])) return null;

	const second = children[1]!;
	// Case 1: Setext H2 (`---\ntitle: ...\ndate: ...\n---`)
	if (second.tagName === "H2") {
		const rawText = second.textContent ?? "";
		if (/^[A-Za-z0-9_.-]+\s*:/.test(rawText.trim())) {
			return {
				elements: [children[0]!, second],
				reconstructedYaml: `---\n${rawText}\n---`,
			};
		}
		return null;
	}

	// Case 2: Multi-block YAML (`---\ntitle: ...\ntags:\n  - a\n  - b\n---`)
	let closeIdx = -1;
	const yamlLines: string[] = ["---"];
	const scanLimit = Math.min(children.length, 16);
	for (let i = 1; i < scanLimit; i += 1) {
		const el = children[i]!;
		if (isSeparatorEl(el)) {
			closeIdx = i;
			break;
		}
		if (HEADING_TAGS.has(el.tagName)) {
			return null;
		}
		if (el.tagName === "UL" || el.tagName === "OL") {
			for (const li of el.querySelectorAll(":scope > li")) {
				yamlLines.push(`  - ${(li.textContent ?? "").trim()}`);
			}
		} else {
			yamlLines.push((el.textContent ?? "").trim());
		}
	}

	if (closeIdx < 2) return null;
	yamlLines.push("---");
	const joined = yamlLines.join("\n");
	if (!/^[A-Za-z0-9_.-]+\s*:/m.test(joined)) return null;

	return {
		elements: children.slice(0, closeIdx + 1),
		reconstructedYaml: joined,
	};
}

type EditorPlainClient = Held<typeof EditorService, typeof EMPTY_READ>["plain"];
const diskFrontmatterCache = new Map<string, ParsedFrontmatter | null>();
const diskFrontmatterInFlight = new Set<string>();

export function enhanceBuiltInMarkdownFrontmatter(doc: Document, client?: EditorPlainClient | undefined): void {
	for (const container of doc.querySelectorAll<HTMLElement>("[data-files-markdown]")) {
		const prose = Array.from(container.children).find((el) => !el.hasAttribute("data-editor-frontmatter"));
		if (!prose) continue;

		const rawFm = findRawFrontmatterNodes(prose);
		if (!rawFm) continue;

		// Hide all raw CommonMark frontmatter fragments (`<hr>`, `<p>`, `<ul>`, `<h2>`) without removing React nodes!
		for (const el of rawFm.elements) {
			el.setAttribute("data-editor-raw-fm-part", "");
		}
		const firstBodyEl = rawFm.elements[rawFm.elements.length - 1]?.nextElementSibling;
		if (firstBodyEl) {
			firstBodyEl.setAttribute("data-editor-raw-fm-after", "");
		}

		const sheet = container.closest<HTMLElement>("[data-files-file]");
		const filePath = sheet?.dataset.filesFile;
		const workspace =
			(container.closest<HTMLElement>("[data-coding-session]")?.dataset.codingSession?.trim() as
				| WorkspaceId
				| undefined) ?? PI_WORKSPACE;
		const machine = filePath ? extractMachineFromAddress(doc.location?.href ?? "", filePath) : undefined;
		const cacheKey = filePath ? `${workspace}\0${machine ?? ""}\0${filePath}` : "";

		// Use exact disk-parsed frontmatter if cached, else synchronous DOM-reconstructed YAML!
		const exactCached = cacheKey ? diskFrontmatterCache.get(cacheKey) : undefined;
		const parsed = exactCached ?? parseMarkdownFrontmatter(rawFm.reconstructedYaml);

		if (parsed && parsed.entries.length > 0) {
			const sig = JSON.stringify(parsed.entries);
			if (container.dataset.fmSig !== sig || !container.querySelector(":scope > [data-editor-frontmatter]")) {
				container.querySelector(":scope > [data-editor-frontmatter]")?.remove();
				container.prepend(buildFrontmatterDomElement(doc, parsed));
				container.dataset.fmSig = sig;
			}
		}

		// Fetch lossless raw UTF-8 frontmatter from `EditorService.readFile` once per file so multi-line
		// scalar fields collapsed inside CommonMark `<h2>`/`<p>` are recovered with 100% fidelity!
		if (
			client &&
			filePath &&
			cacheKey &&
			!diskFrontmatterCache.has(cacheKey) &&
			!diskFrontmatterInFlight.has(cacheKey)
		) {
			diskFrontmatterInFlight.add(cacheKey);
			void client
				.readFile(
					{
						workspace,
						...(machine !== undefined ? { machine } : {}),
						path: filePath,
					},
					BACKGROUND_CONTEXT,
				)
				.then((snap) => {
					const diskParsed = parseMarkdownFrontmatter(snap.content);
					diskFrontmatterCache.set(cacheKey, diskParsed);
					if (diskParsed && diskParsed.entries.length > 0 && container.isConnected) {
						const nextSig = JSON.stringify(diskParsed.entries);
						if (container.dataset.fmSig !== nextSig) {
							container.querySelector(":scope > [data-editor-frontmatter]")?.remove();
							container.prepend(buildFrontmatterDomElement(doc, diskParsed));
							container.dataset.fmSig = nextSig;
						}
					}
				})
				.catch(() => {
					diskFrontmatterCache.set(cacheKey, null);
				})
				.finally(() => {
					diskFrontmatterInFlight.delete(cacheKey);
				});
		}
	}
}

const HIGHLIGHT_NAMES: Readonly<Record<FrontmatterTokenRole, string>> = {
	variable: "rcarmo-fm-variable",
	punctuation: "rcarmo-fm-punctuation",
	string: "rcarmo-fm-string",
	number: "rcarmo-fm-number",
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
 * Applies zero-DOM-mutation `CSS.highlights` Shiki-YAML syntax highlighting to leading frontmatter
 * inside `pi.files.text` (`Source` view).
 */
function syncSourceFrontmatterHighlights(doc: Document): void {
	const cssAny = globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined;
	const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
	if (!cssAny?.highlights || typeof HighlightCtor !== "function") return;

	const buckets: Record<FrontmatterTokenRole, Range[]> = {
		variable: [],
		punctuation: [],
		string: [],
		number: [],
		comment: [],
	};

	for (const pre of doc.querySelectorAll<HTMLElement>('[data-files-shown="pi.files.text"] [data-files-text]')) {
		const { text, nodes } = collectTextNodes(pre, 4096);
		if (!text.startsWith("---") && !text.startsWith("+++")) continue;
		const tokenized = tokenizeFrontmatterSpans(text);
		if (!tokenized) continue;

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
	const svcHold = useHeld(EditorService, {}, EMPTY_READ);
	const client = svcHold.kind === "ready" ? svcHold.held.plain : undefined;
	const clientRef = useRef<EditorPlainClient | undefined>(undefined);
	clientRef.current = client;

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

	useEffect(() => {
		let raf = 0;
		const runSync = () => {
			raf = 0;
			enhanceBuiltInMarkdownFrontmatter(document, client);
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
		const onDocClick = (ev: MouseEvent) => {
			const target = ev.target as Element | null;
			const anchor = target?.closest<HTMLAnchorElement>("[data-files-markdown] a[href^='#']");
			if (!anchor) return;
			const rawHref = anchor.getAttribute("href") ?? "";
			const frag = rawHref.slice(1).trim();
			const mdRoot = anchor.closest<HTMLElement>("[data-files-markdown]");
			if (!frag || !mdRoot) return;
			const heading = findHeadingElementByAnchor(mdRoot, frag);
			if (heading) {
				ev.preventDefault();
				heading.scrollIntoView({ behavior: "smooth", block: "start" });
			}
		};
		document.addEventListener("click", onDocClick);
		return () => {
			document.removeEventListener("click", onDocClick);
			observer.disconnect();
			if (raf !== 0) window.cancelAnimationFrame(raf);
		};
	}, [client]);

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
