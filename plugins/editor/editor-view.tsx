// Interactive CodeMirror 6 + Shiki / Markdown file editor (`FileViewers` `Edit` + `~side/rcarmo.editor.pane`),
// with debounced workspace file typeahead, PiClaw-style cursor-aware Live Preview, YAML syntax-highlighted
// frontmatter in Edit mode, prettified bold-field-name frontmatter in View mode, and inline Live / View / Wrap / Vim toggles.

import { githubTags } from "@earendil-works/elanor-markdown/core";
import {
	Markdown,
	type MarkdownComponents,
	type MarkdownImageProps,
	markdownComponents,
} from "@earendil-works/elanor-markdown/react";
import { Button } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	lastName,
	PI_WORKSPACE,
	type SessionId,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	codeLanguage,
	DescriptionIcon,
	ErrorLine,
	FolderIcon,
	type Held,
	NotAvailable,
	RowNote,
	SearchIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { FileViewerProps } from "@earendil-works/pi-roam/v1/web/files";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { type CodeMirrorHandle, CodeMirrorShikiSurface } from "./cm-surface.tsx";
import {
	type EditorFileSnapshot,
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorLivePreviewPreference,
	EditorProseFontPreference,
	EditorService,
	type EditorSpot,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
	extractMachineFromAddress,
	isMarkdownLanguage,
	LruQueryCache,
	narrowCachedCandidates,
	normalizeEditorLanguage,
	type ParsedFrontmatter,
	parseMarkdownFrontmatter,
	splitHighlightedLabel,
	TYPEAHEAD_DEBOUNCE_MS,
	TYPEAHEAD_LIMIT_DEFAULT,
	type TypeaheadCandidate,
} from "./contract.ts";
import styles from "./editor.module.css";
import { messages } from "./messages.ts";

const CURRENT = ["current"] as const;
const EMPTY_READ = [] as const;

const DefaultMarkdownImage = markdownComponents.image;

function CaptionedMarkdownImage(props: MarkdownImageProps) {
	if (props.inLink || !props.title) {
		return <DefaultMarkdownImage {...props} />;
	}
	return (
		<span className={styles.captionedImageWrap} data-editor-figure="">
			<DefaultMarkdownImage {...props} />
			<span data-editor-caption="">{props.title}</span>
		</span>
	);
}

const EDITOR_MARKDOWN_COMPONENTS: Partial<MarkdownComponents> = {
	image: CaptionedMarkdownImage,
};

export interface ResolvedEditorPrefs {
	readonly vimMode: boolean;
	readonly livePreview: boolean;
	readonly fontSize: (typeof EditorFontSizePreference)["default"];
	readonly proseFont: (typeof EditorProseFontPreference)["default"];
	readonly tabSize: (typeof EditorTabSizePreference)["default"];
	readonly showWhitespace: boolean;
	readonly lineWrap: boolean;
	readonly toggleVim: () => void;
	readonly toggleWrap: () => void;
	readonly toggleLivePreview: () => void;
}

export function useEditorPreferences(): ResolvedEditorPrefs {
	const [vimPref, setVimPref] = usePreference(EditorVimPreference);
	const [wrapPref, setWrapPref] = usePreference(EditorLineWrapPreference);
	const [livePref, setLivePref] = usePreference(EditorLivePreviewPreference);
	const fontHold = useHeld(MyPreferences, { key: EditorFontSizePreference.name }, CURRENT);
	const proseHold = useHeld(MyPreferences, { key: EditorProseFontPreference.name }, CURRENT);
	const tabHold = useHeld(MyPreferences, { key: EditorTabSizePreference.name }, CURRENT);
	const wsHold = useHeld(MyPreferences, { key: EditorWhitespacePreference.name }, CURRENT);
	const toggleAction = useAction();

	const toggleVim = useCallback(() => {
		void toggleAction.run((ctx) => setVimPref(!vimPref, ctx));
	}, [setVimPref, toggleAction, vimPref]);

	const toggleWrap = useCallback(() => {
		void toggleAction.run((ctx) => setWrapPref(!wrapPref, ctx));
	}, [setWrapPref, toggleAction, wrapPref]);

	const toggleLivePreview = useCallback(() => {
		void toggleAction.run((ctx) => setLivePref(!livePref, ctx));
	}, [livePref, setLivePref, toggleAction]);

	return {
		vimMode: vimPref,
		livePreview: livePref,
		lineWrap: wrapPref,
		fontSize:
			fontHold.kind === "ready"
				? readPreferenceValue(EditorFontSizePreference, fontHold.held.data.current)
				: EditorFontSizePreference.default,
		proseFont:
			proseHold.kind === "ready"
				? readPreferenceValue(EditorProseFontPreference, proseHold.held.data.current)
				: EditorProseFontPreference.default,
		tabSize:
			tabHold.kind === "ready"
				? readPreferenceValue(EditorTabSizePreference, tabHold.held.data.current)
				: EditorTabSizePreference.default,
		showWhitespace:
			wsHold.kind === "ready"
				? readPreferenceValue(EditorWhitespacePreference, wsHold.held.data.current)
				: EditorWhitespacePreference.default,
		toggleVim,
		toggleWrap,
		toggleLivePreview,
	};
}

function resolveAmbientSessionWorkspace(el: HTMLElement | null): WorkspaceId {
	const sessionStr =
		el?.closest<HTMLElement>("[data-coding-session]")?.dataset.codingSession?.trim() ??
		document.querySelector<HTMLElement>("[data-coding-session]")?.dataset.codingSession?.trim();
	return (sessionStr as WorkspaceId | undefined) ?? PI_WORKSPACE;
}

interface RemoteConflictState {
	readonly remoteContent: string;
	readonly remoteSha256: string;
	readonly remoteMtimeMs: number;
}

/**
 * Prettified Obsidian-style frontmatter rendered in View mode:
 * Elanor horizontal lines and bold field names (no box).
 */
export function FrontmatterProperties({ frontmatter }: { readonly frontmatter: ParsedFrontmatter }) {
	if (frontmatter.entries.length === 0) return null;

	return (
		<div data-editor-frontmatter={frontmatter.format}>
			<dl data-editor-frontmatter-fields="">
				{frontmatter.entries.map((entry) => (
					<div data-editor-frontmatter-row="" key={entry.key}>
						<dt data-editor-frontmatter-key="">{entry.key}</dt>
						<dd data-editor-frontmatter-value="">
							{Array.isArray(entry.value) ? (
								<span data-editor-frontmatter-list="">
									{entry.value.map((item) => (
										<span data-editor-frontmatter-tag="" key={item}>
											{item}
										</span>
									))}
								</span>
							) : (
								String(entry.value) || "—"
							)}
						</dd>
					</div>
				))}
			</dl>
		</div>
	);
}

/**
 * `FileViewer` implementation (`rcarmo.editor.edit`) mounted inside Pi Roam's `FilePane`
 * and reused inside `EditorSidePane`.
 */
export function EditorFileViewer({
	file,
	onStatus,
	line,
	explicitMachine,
	explicitFolder,
}: FileViewerProps & {
	readonly explicitMachine?: MachineId | undefined;
	readonly explicitFolder?: string | undefined;
}) {
	const rootRef = useRef<HTMLDivElement>(null);
	const prefs = useEditorPreferences();
	const svcHold = useHeld(EditorService, {}, EMPTY_READ);
	const client = svcHold.kind === "ready" ? svcHold.held.plain : undefined;

	const [loaded, setLoaded] = useState<EditorFileSnapshot | null>(null);
	const [draft, setDraft] = useState("");
	const [docEpoch, setDocEpoch] = useState(1);
	const [cursor, setCursor] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
	const [conflict, setConflict] = useState<RemoteConflictState | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const [justSaved, setJustSaved] = useState(false);
	const [markdownPreview, setMarkdownPreview] = useState(false);
	const cmHandleRef = useRef<CodeMirrorHandle>(null);

	useEffect(() => {
		if (svcHold.kind === "loading") return;
		let cancelled = false;
		onStatus({ kind: "loading" });

		const load = async () => {
			const workspace = resolveAmbientSessionWorkspace(rootRef.current);
			const targetMachine = explicitMachine ?? extractMachineFromAddress(window.location.href, file.path);

			if (client) {
				try {
					const snap = await client.readFile(
						{
							workspace,
							...(targetMachine !== undefined ? { machine: targetMachine } : {}),
							...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
							path: file.path,
						},
						BACKGROUND_CONTEXT,
					);
					if (cancelled) return;
					setLoaded(snap);
					setDraft(snap.content);
					setConflict(null);
					setError(undefined);
					setDocEpoch((n) => n + 1);
					onStatus({ kind: "shown" });
					return;
				} catch (err) {
					if (cancelled) return;
					const fallbackText = await file.text(BACKGROUND_CONTEXT).catch(() => undefined);
					if (cancelled) return;
					if (fallbackText !== undefined) {
						setLoaded({
							machine: targetMachine ?? ("fallback" as MachineId),
							path: file.path,
							content: fallbackText,
							size: file.size,
							mtimeMs: 0,
							sha256: "readonly",
							writable: false,
						});
						setDraft(fallbackText);
						setDocEpoch((n) => n + 1);
						onStatus({ kind: "shown" });
						return;
					}
					onStatus({
						kind: "failed",
						text: err instanceof Error ? err.message : String(err),
					});
					return;
				}
			}

			try {
				const text = await file.text(BACKGROUND_CONTEXT);
				if (cancelled) return;
				if (text === undefined) {
					onStatus({ kind: "failed", text: "File cannot be displayed as UTF-8 text." });
					return;
				}
				setLoaded({
					machine: "readonly" as MachineId,
					path: file.path,
					content: text,
					size: file.size,
					mtimeMs: 0,
					sha256: "readonly",
					writable: false,
				});
				setDraft(text);
				setDocEpoch((n) => n + 1);
				onStatus({ kind: "shown" });
			} catch (err) {
				if (!cancelled) {
					onStatus({ kind: "failed", text: err instanceof Error ? err.message : String(err) });
				}
			}
		};

		void load();
		return () => {
			cancelled = true;
		};
	}, [client, explicitFolder, explicitMachine, file, onStatus, svcHold.kind]);

	const dirty = loaded !== null && draft !== loaded.content;

	const saveBuffer = useCallback(
		async (force = false) => {
			if (!client || !loaded || !loaded.writable || busy) return;
			if (!dirty && !force) return;
			setBusy(true);
			setError(undefined);
			try {
				const workspace = resolveAmbientSessionWorkspace(rootRef.current);
				const res = await client.saveFile(
					{
						workspace,
						machine: loaded.machine,
						path: loaded.path,
						content: draft,
						expectedSha256: loaded.sha256,
						expectedMtimeMs: loaded.mtimeMs,
						...(force ? { force: true } : {}),
					},
					BACKGROUND_CONTEXT,
				);
				if (!res.ok) {
					setConflict({
						remoteContent: res.remoteContent,
						remoteSha256: res.remoteSha256,
						remoteMtimeMs: res.remoteMtimeMs,
					});
					return;
				}
				setConflict(null);
				setLoaded({
					...loaded,
					content: draft,
					size: res.size,
					mtimeMs: res.mtimeMs,
					sha256: res.sha256,
				});
				setJustSaved(true);
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				setBusy(false);
			}
		},
		[busy, client, dirty, draft, loaded],
	);

	const handleReloadRemote = () => {
		if (!loaded || !conflict) return;
		const nextSnap: EditorFileSnapshot = {
			...loaded,
			content: conflict.remoteContent,
			sha256: conflict.remoteSha256,
			mtimeMs: conflict.remoteMtimeMs,
			size: new TextEncoder().encode(conflict.remoteContent).byteLength,
		};
		setLoaded(nextSnap);
		setDraft(conflict.remoteContent);
		setConflict(null);
		cmHandleRef.current?.replaceDocument(conflict.remoteContent);
	};

	const handleRevert = () => {
		if (!loaded) return;
		setDraft(loaded.content);
		setConflict(null);
		cmHandleRef.current?.replaceDocument(loaded.content);
	};

	const { t } = useMessages(messages);
	const language = normalizeEditorLanguage(file.name, codeLanguage(file.name));
	const isMd = isMarkdownLanguage(language);
	const parsedFrontmatter = useMemo(() => (isMd ? parseMarkdownFrontmatter(draft) : null), [draft, isMd]);

	return (
		<div className={styles.view} data-editor-viewer={file.path} ref={rootRef}>
			{loaded ? (
				<>
					<header className={styles.bar} data-editor-bar="">
						<div className={styles.metaCluster}>
							<span className={styles.langBadge} data-editor-lang="">
								{language ?? "text"}
							</span>
							{!markdownPreview ? (
								<span className={styles.cursorPos} data-editor-cursor="">
									Ln {cursor.line}, Col {cursor.col}
								</span>
							) : null}
							<output
								className={
									!loaded.writable
										? styles.stateText
										: dirty
											? `${styles.stateText} ${styles.stateDirty}`
											: justSaved
												? `${styles.stateText} ${styles.stateSaved}`
												: styles.stateText
								}
								data-editor-status={!loaded.writable ? "readonly" : dirty ? "dirty" : "clean"}
							>
								{!loaded.writable
									? t("statusReadOnly")
									: dirty
										? t("statusModified")
										: justSaved
											? t("statusSaved")
											: ""}
							</output>
						</div>

						<div className={styles.headTools}>
							{isMd && !markdownPreview ? (
								<button
									aria-pressed={prefs.livePreview}
									className={styles.modeToggle}
									data-editor-toggle-live=""
									onClick={prefs.toggleLivePreview}
									title={t("liveToggleTitle")}
									type="button"
								>
									{t("liveToggleLabel")}
								</button>
							) : null}
							{isMd ? (
								<button
									aria-pressed={markdownPreview}
									className={styles.modeToggle}
									data-editor-toggle-preview=""
									onClick={() => setMarkdownPreview((v) => !v)}
									title={t("previewToggleTitle")}
									type="button"
								>
									{t("previewToggleLabel")}
								</button>
							) : null}
							<button
								aria-pressed={prefs.lineWrap}
								className={styles.modeToggle}
								data-editor-toggle-wrap=""
								onClick={prefs.toggleWrap}
								title={t("wrapToggleTitle")}
								type="button"
							>
								{t("wrapToggleLabel")}
							</button>
							<button
								aria-pressed={prefs.vimMode}
								className={styles.modeToggle}
								data-editor-toggle-vim=""
								data-editor-vim-badge={prefs.vimMode ? "" : undefined}
								onClick={prefs.toggleVim}
								title={t("vimToggleTitle")}
								type="button"
							>
								{t("vimToggleLabel")}
							</button>

							<span aria-hidden="true" className={styles.dividerDot} />

							{!markdownPreview ? (
								<span data-editor-find="" style={{ display: "contents" }}>
									<Button
										className={styles.quiet}
										density="compact"
										hierarchy="tertiary"
										onClick={() => cmHandleRef.current?.openFind()}
									>
										{t("searchButton")}
									</Button>
								</span>
							) : null}

							{loaded.writable && dirty ? (
								<span data-editor-revert="" style={{ display: "contents" }}>
									<Button
										className={styles.quiet}
										density="compact"
										disabled={busy}
										hierarchy="tertiary"
										onClick={handleRevert}
									>
										{t("revertButton")}
									</Button>
								</span>
							) : null}

							{loaded.writable ? (
								<span data-editor-save="" style={{ display: "contents" }}>
									<Button
										density="compact"
										disabled={busy || (!dirty && conflict === null)}
										hierarchy={dirty ? "primary" : "secondary"}
										onClick={() => void saveBuffer(false)}
									>
										{t("saveButton")}
									</Button>
								</span>
							) : null}
						</div>
					</header>

					<ErrorLine text={error} />

					{conflict ? (
						<div className={styles.conflictBanner} data-editor-conflict="" role="alert">
							<span>{t("statusConflict")}</span>
							<div className={styles.conflictActions}>
								<span data-editor-reload-disk="" style={{ display: "contents" }}>
									<Button density="compact" disabled={busy} hierarchy="secondary" onClick={handleReloadRemote}>
										{t("reloadDiskButton")}
									</Button>
								</span>
								<span data-editor-overwrite="" style={{ display: "contents" }}>
									<Button density="compact" disabled={busy} onClick={() => void saveBuffer(true)}>
										{t("overwriteButton")}
									</Button>
								</span>
							</div>
						</div>
					) : null}

					{isMd && markdownPreview ? (
						<div className={styles.previewScroller}>
							<div data-editor-markdown-preview="" data-editor-prose={prefs.proseFont}>
								{parsedFrontmatter && parsedFrontmatter.entries.length > 0 ? (
									<FrontmatterProperties frontmatter={parsedFrontmatter} />
								) : null}
								<Markdown
									allowedTags={githubTags}
									components={EDITOR_MARKDOWN_COMPONENTS}
									text={parsedFrontmatter ? parsedFrontmatter.body : draft}
								/>
							</div>
						</div>
					) : (
						<CodeMirrorShikiSurface
							askedLine={line}
							className={styles.cmHost}
							fontSize={prefs.fontSize}
							handleRef={cmHandleRef}
							initialValue={draft}
							label={file.name}
							language={language}
							lineWrap={prefs.lineWrap}
							livePreview={prefs.livePreview}
							onChange={(next) => {
								setDraft(next);
								if (justSaved) setJustSaved(false);
							}}
							onCursorChange={setCursor}
							onSaveShortcut={() => void saveBuffer(false)}
							proseFont={prefs.proseFont}
							showWhitespace={prefs.showWhitespace}
							tabSize={prefs.tabSize}
							valueRevision={docEpoch}
							vimMode={prefs.vimMode}
							writable={loaded.writable && !busy}
						/>
					)}
				</>
			) : null}
		</div>
	);
}

// Shared per-page LRU query cache for instant 0ms backspace & re-focus responses.
const sharedTypeaheadCache = new LruQueryCache<readonly TypeaheadCandidate[]>();

/**
 * Debounced (`140 ms`), LRU-cached, `AbortController`-fenced workspace file typeahead combobox.
 */
function EditorPathTypeahead({
	client,
	workspace,
	machine,
	folder,
	value,
	onChange,
	onOpenFile,
}: {
	readonly client: Held<typeof EditorService, typeof EMPTY_READ>["plain"];
	readonly workspace: WorkspaceId;
	readonly machine: MachineId | undefined;
	readonly folder: string | undefined;
	readonly value: string;
	readonly onChange: (next: string) => void;
	readonly onOpenFile: (path: string, resolvedMachine?: MachineId) => void;
}) {
	const { t } = useMessages(messages);
	const listboxId = useId();
	const [open, setOpen] = useState(false);
	const [items, setItems] = useState<readonly TypeaheadCandidate[]>([]);
	const [activeIndex, setActiveIndex] = useState(0);
	const [resolvedMachine, setResolvedMachine] = useState<MachineId | undefined>(machine);
	const latestCandidatesRef = useRef<readonly TypeaheadCandidate[]>([]);
	const seqRef = useRef(0);
	const abortRef = useRef<AbortController | null>(null);
	const timerRef = useRef<number | null>(null);
	const containerRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (machine !== undefined) setResolvedMachine(machine);
	}, [machine]);

	const cancelPending = useCallback(() => {
		if (timerRef.current !== null) {
			window.clearTimeout(timerRef.current);
			timerRef.current = null;
		}
		if (abortRef.current !== null) {
			abortRef.current.abort();
			abortRef.current = null;
		}
	}, []);

	const executeSearch = useCallback(
		(query: string, immediate: boolean) => {
			cancelPending();
			const normalizedQuery = query.trim();
			const cacheKey = `${workspace}\0${machine ?? ""}\0${folder ?? ""}\0${normalizedQuery}`;

			const cached = sharedTypeaheadCache.get(cacheKey);
			if (cached !== undefined) {
				latestCandidatesRef.current = cached;
				setItems(cached);
				setActiveIndex(0);
				return;
			}

			if (!immediate && latestCandidatesRef.current.length > 0 && normalizedQuery.length > 0) {
				const narrowed = narrowCachedCandidates(latestCandidatesRef.current, normalizedQuery);
				if (narrowed.length > 0) {
					setItems(narrowed);
					setActiveIndex(0);
				}
			}

			const seq = ++seqRef.current;
			const runRpc = async () => {
				timerRef.current = null;
				const controller = new AbortController();
				abortRef.current = controller;
				try {
					const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
					const res = await client.findFiles(
						{
							workspace,
							...(machine !== undefined ? { machine } : {}),
							...(folder !== undefined ? { folder } : {}),
							query: normalizedQuery,
							limit: TYPEAHEAD_LIMIT_DEFAULT,
						},
						ctx,
					);
					if (controller.signal.aborted || seq !== seqRef.current) return;
					setResolvedMachine(res.machine);
					sharedTypeaheadCache.set(cacheKey, res.items);
					latestCandidatesRef.current = res.items;
					setItems(res.items);
					setActiveIndex(0);
				} catch {
					// Ignore aborted or unconfigured workspace lookups.
				}
			};

			if (immediate) {
				void runRpc();
			} else {
				timerRef.current = window.setTimeout(() => {
					void runRpc();
				}, TYPEAHEAD_DEBOUNCE_MS);
			}
		},
		[cancelPending, client, folder, machine, workspace],
	);

	useEffect(() => () => cancelPending(), [cancelPending]);

	const chooseCandidate = (candidate: TypeaheadCandidate) => {
		if (candidate.kind === "directory") {
			const nextDir = candidate.displayPath.endsWith("/") ? candidate.displayPath : `${candidate.displayPath}/`;
			onChange(nextDir);
			setOpen(true);
			executeSearch(nextDir, true);
			return;
		}
		onChange(candidate.displayPath);
		setOpen(false);
		cancelPending();
		onOpenFile(candidate.path, resolvedMachine);
	};

	const handleInputChange = (nextVal: string) => {
		onChange(nextVal);
		setOpen(true);
		executeSearch(nextVal, nextVal.endsWith("/"));
	};

	const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Escape") {
			if (open) {
				e.preventDefault();
				setOpen(false);
				cancelPending();
			}
			return;
		}
		if (e.key === "ArrowDown") {
			e.preventDefault();
			if (!open) {
				setOpen(true);
				executeSearch(value, true);
				return;
			}
			if (items.length > 0) {
				setActiveIndex((idx) => (idx + 1) % items.length);
			}
			return;
		}
		if (e.key === "ArrowUp") {
			e.preventDefault();
			if (open && items.length > 0) {
				setActiveIndex((idx) => (idx - 1 + items.length) % items.length);
			}
			return;
		}
		if (e.key === "Tab" && open && items.length > 0) {
			const picked = items[activeIndex];
			if (picked) {
				e.preventDefault();
				const nextText =
					picked.kind === "directory" && !picked.displayPath.endsWith("/")
						? `${picked.displayPath}/`
						: picked.displayPath;
				onChange(nextText);
				if (picked.kind === "directory") {
					executeSearch(nextText, true);
				}
			}
			return;
		}
		if (e.key === "Enter" && open && items.length > 0) {
			const picked = items[activeIndex];
			if (picked && (picked.displayPath === value.trim() || value.trim() !== picked.path)) {
				e.preventDefault();
				chooseCandidate(picked);
			}
		}
	};

	const handleSubmit = (e: FormEvent) => {
		e.preventDefault();
		const trimmed = value.trim();
		if (!trimmed) return;
		setOpen(false);
		cancelPending();
		onOpenFile(trimmed, resolvedMachine);
	};

	return (
		<div className={styles.typeaheadWrap} ref={containerRef}>
			<form className={styles.pathBar} onSubmit={handleSubmit}>
				<div className={styles.inputShell}>
					<span aria-hidden="true" className={styles.inputIcon}>
						<SearchIcon />
					</span>
					<input
						aria-activedescendant={open && items[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined}
						aria-autocomplete="list"
						aria-controls={open ? listboxId : undefined}
						aria-expanded={open}
						autoComplete="off"
						className={styles.pathInput}
						data-editor-path-input=""
						onBlur={(e) => {
							if (!containerRef.current?.contains(e.relatedTarget as Node | null)) {
								setOpen(false);
							}
						}}
						onChange={(e) => handleInputChange(e.target.value)}
						onFocus={() => {
							setOpen(true);
							executeSearch(value, true);
						}}
						onKeyDown={handleKeyDown}
						placeholder={t("pathPlaceholder")}
						role="combobox"
						spellCheck={false}
						value={value}
					/>
				</div>
				<span data-editor-open-btn="" style={{ display: "contents" }}>
					<Button density="compact" disabled={!value.trim()} hierarchy="secondary" type="submit">
						{t("openFileButton")}
					</Button>
				</span>
			</form>

			{open && (items.length > 0 || value.trim().length > 0) ? (
				<div className={styles.dropdown} data-editor-typeahead-list="" id={listboxId} role="listbox" tabIndex={-1}>
					{items.length === 0 ? (
						<div className={styles.dropdownEmpty}>{t("typeaheadNoMatches")}</div>
					) : (
						items.map((item, idx) => {
							const active = idx === activeIndex;
							const segments = splitHighlightedLabel(item.displayPath, item.marks);
							return (
								<div
									aria-selected={active}
									className={active ? `${styles.option} ${styles.optionActive}` : styles.option}
									data-editor-typeahead-item={item.displayPath}
									id={`${listboxId}-opt-${idx}`}
									key={item.path}
									onMouseDown={(e) => {
										e.preventDefault();
										chooseCandidate(item);
									}}
									onMouseEnter={() => setActiveIndex(idx)}
									role="option"
									tabIndex={-1}
								>
									<span
										aria-hidden="true"
										className={
											item.kind === "directory"
												? `${styles.optionIcon} ${styles.optionFolderIcon}`
												: styles.optionIcon
										}
									>
										{item.kind === "directory" ? <FolderIcon /> : <DescriptionIcon />}
									</span>
									<span className={styles.optionLabel}>
										{segments.map((seg) =>
											seg.highlighted ? (
												<mark className={styles.matchMark} key={seg.start}>
													{seg.text}
												</mark>
											) : (
												<span key={seg.start}>{seg.text}</span>
											),
										)}
									</span>
									{item.kind === "directory" ? <span className={styles.optionMeta}>folder</span> : null}
								</div>
							);
						})
					)}
				</div>
			) : null}
		</div>
	);
}

/**
 * Companion splittable **Editor** side-pane (`~side/rcarmo.editor.pane[/<machine>/<path…>]`)
 * featuring workspace fuzzy file typeahead and full support for extensionless files.
 */
export function EditorSidePane({ session, conversation, route }: SidePartProps<EditorSpot | undefined>) {
	const { t } = useMessages(messages);
	const hold = useHeld(EditorService, {}, EMPTY_READ);
	const convLoc = useConversationLocation(session, conversation);
	const sessionMachine = convLoc.kind === "ready" ? (convLoc.chosen?.machine ?? undefined) : undefined;
	const sessionFolder = convLoc.kind === "ready" ? (convLoc.chosen?.folder ?? undefined) : undefined;

	const [pathInput, setPathInput] = useState(route.value?.path ?? "");
	const [activePath, setActivePath] = useState<string | undefined>(route.value?.path);
	const [activeMachine, setActiveMachine] = useState<MachineId | undefined>(route.value?.machine);
	const [askedLine, setAskedLine] = useState<number | undefined>(route.value?.line);
	const [loadErr, setLoadErr] = useState<string | undefined>(undefined);

	useEffect(() => {
		if (route.value) {
			setPathInput(route.value.path);
			setActivePath(route.value.path);
			setActiveMachine(route.value.machine);
			setAskedLine(route.value.line);
		}
	}, [route.value]);

	if (hold.kind === "loading") {
		return (
			<div className={styles.view} data-editor-pane="loading">
				<RowNote>{t("loading")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.view} data-editor-pane="unavailable">
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.view} data-editor-pane="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	const client = hold.held.plain;
	const effectiveMachine = activeMachine ?? sessionMachine;

	const syntheticFile =
		activePath !== undefined
			? {
					name: lastName(activePath) || activePath,
					path: activePath,
					size: 0,
					text: async () => {
						const snap = await client.readFile(
							{
								workspace: session,
								...(effectiveMachine !== undefined ? { machine: effectiveMachine } : {}),
								...(sessionFolder !== undefined ? { folder: sessionFolder } : {}),
								path: activePath,
							},
							BACKGROUND_CONTEXT,
						);
						return snap.content;
					},
					url: async () => "",
					page: async () => "",
				}
			: undefined;

	return (
		<section
			aria-label={t("paneTitle")}
			className={styles.view}
			data-coding-session={session as SessionId}
			data-editor-pane="ready"
		>
			<EditorPathTypeahead
				client={client}
				folder={sessionFolder}
				machine={effectiveMachine}
				onChange={setPathInput}
				onOpenFile={(targetPath, resolvedMach) => {
					setLoadErr(undefined);
					if (resolvedMach) setActiveMachine(resolvedMach);
					setActivePath(targetPath);
				}}
				value={pathInput}
				workspace={session}
			/>

			<ErrorLine text={loadErr} />

			{syntheticFile ? (
				<EditorFileViewer
					explicitFolder={sessionFolder}
					explicitMachine={effectiveMachine}
					file={syntheticFile}
					key={`${effectiveMachine ?? "auto"}:${activePath}`}
					line={askedLine}
					onStatus={(st) => {
						if (st.kind === "failed") setLoadErr(st.text);
						else setLoadErr(undefined);
					}}
				/>
			) : (
				<p className={styles.empty} data-editor-empty="">
					{t("emptyPane")}
				</p>
			)}
		</section>
	);
}
