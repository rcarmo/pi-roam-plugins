// Interactive CodeMirror 6 + Shiki / Markdown file editor (`FileViewers` `Edit` + `~side/rcarmo.editor.pane`),
// with debounced workspace file typeahead, PiClaw-style cursor-aware Live Preview, YAML syntax-highlighted
// frontmatter in Source and typed properties in Live preview.

import { Button, Chip, EmptyState, SegmentedControl, Stack } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	type Context,
	lastName,
	type SessionId,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CodeIcon,
	codeLanguage,
	EditIcon,
	ErrorLine,
	NotAvailable,
	RowNote,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type SessionTabs, useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { FilePane, FilesPane, type FileViewerProps } from "@earendil-works/pi-roam/v1/web/files";
import { type PaneId, usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SidePartProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type DocumentPaneBinding, DocumentThingEditor } from "../../shared/document-editor/document.web.tsx";
import type { DocumentProviderProps } from "../../shared/document-editor/registration.web.tsx";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { applyFrontmatterEdit, type FrontmatterEdit } from "../../shared/markdown-properties/frontmatter-edit.ts";
import {
	EditableFrontmatterProperties,
	type PropertyInput,
} from "../../shared/markdown-properties/frontmatter-properties.tsx";
import propertyStyles from "../../shared/markdown-properties/properties.module.css";
import { EditorTools } from "../../shared/markdown-source/editor-tools.tsx";
import { mayShareExcerpt } from "../../shared/markdown-source/share-context.ts";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { ThingEditorPicker } from "../../shared/thing-editor/picker.web.tsx";
import { isThingSpot } from "../../shared/thing-editor/target.ts";
import {
	useWorkspaceMachinePicker,
	WorkspaceMachinePicker,
} from "../../shared/workspace-finder/machine-picker.web.tsx";
import { WorkspacePathFinder } from "../../shared/workspace-finder/path-typeahead.tsx";
import { type CodeMirrorHandle, CodeMirrorShikiSurface } from "./cm-surface.tsx";
import {
	type EditorFileSnapshot,
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorLivePreviewPreference,
	type EditorMarkdownAsset,
	EditorProseFontPreference,
	EditorService,
	type EditorSpot,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
	isMarkdownLanguage,
	LruQueryCache,
	normalizeEditorLanguage,
	parseMarkdownFrontmatter,
	parseMarkdownLinkTarget,
	resolveRelativeMarkdownImagePath,
} from "./contract.ts";
import { EditorPane, type EditorPaneSpot, editorPaneKey, editorPaneRoute, filePaneTarget } from "./contract.web.ts";
import { useCopilot } from "./copilot.web.tsx";
import styles from "./editor.module.css";
import { messages } from "./messages.ts";
import { saveInParts } from "./save-parts.ts";

export { FrontmatterProperties } from "../../shared/markdown-properties/frontmatter-dom.tsx";

const CURRENT = ["current"] as const;
const EMPTY_READ = [] as const;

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
}

export function useEditorPreferences(): ResolvedEditorPrefs {
	const [vimPref, setVimPref] = usePreference(EditorVimPreference);
	const [wrapPref, setWrapPref] = usePreference(EditorLineWrapPreference);
	const [livePref] = usePreference(EditorLivePreviewPreference);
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
	};
}

interface RemoteConflictState {
	readonly remoteContent: string;
	readonly remoteSha256: string;
	readonly remoteMtimeMs: number;
}

type MarkdownMode = "source" | "live";

interface PendingProperty {
	readonly input: PropertyInput;
	readonly target: string;
	readonly snapshot: EditorFileSnapshot;
	readonly source: string;
	readonly epoch: number;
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
	onNavigateWorkspaceFile,
	onGuardChange,
	sendTarget,
	closeKey,
}: FileViewerProps & {
	readonly explicitMachine?: MachineId | undefined;
	readonly explicitFolder?: string | undefined;
	readonly closeKey?: string | undefined;
	readonly sendTarget?: SendTarget | undefined;
	readonly onGuardChange?: (guard: (() => boolean) | undefined) => void;
	readonly onNavigateWorkspaceFile?: (targetPath: string, resolvedMachine?: MachineId, targetLine?: number) => void;
}) {
	const rootRef = useRef<HTMLDivElement>(null);
	const { t } = useMessages(messages);
	const prefs = useEditorPreferences();
	const side = useSessionSide();
	const svcHold = useHeld(EditorService, {}, EMPTY_READ);
	const client = svcHold.kind === "ready" ? svcHold.held.plain : undefined;

	const [fileWorkspace, setFileWorkspace] = useState<WorkspaceId>();
	const [loaded, setLoaded] = useState<EditorFileSnapshot | null>(null);
	const [draft, setDraft] = useState("");
	const [loadedTarget, setLoadedTarget] = useState<string>();
	const target = JSON.stringify([file.path, explicitMachine, explicitFolder]);
	const [pending, setPending] = useState<PendingProperty | null>(null);
	const [propertyError, setPropertyError] = useState<string>();
	const [propertyBoundary, setPropertyBoundary] = useState<string>();
	const draftProtection = useRef<"property" | "dirty" | "saving" | null>(null);
	const [docEpoch, setDocEpoch] = useState(1);
	const [cursor, setCursor] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
	const [conflict, setConflict] = useState<RemoteConflictState | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const [justSaved, setJustSaved] = useState(false);
	// A pane's mode is local. Changing it must not dismiss a form in another pane.
	const [chosenMode, setChosenMode] = useState<MarkdownMode>();
	const mode = chosenMode ?? (prefs.livePreview && !line ? "live" : "source");
	const cmHandleRef = useRef<CodeMirrorHandle>(null);
	const effectiveFilePath = loaded?.path ?? file.path;
	// Keep local image reads scoped to the current file, machine and service lease.
	const loadImage = useMemo(() => {
		const cache = new LruQueryCache<EditorMarkdownAsset>(32, 30_000);
		const requests = new Map<string, Promise<EditorMarkdownAsset>>();
		return async (url: string) => {
			const path = resolveRelativeMarkdownImagePath(effectiveFilePath, url);
			if (!client || !path || !loaded?.machine || !fileWorkspace) return null;
			const workspace = fileWorkspace;
			const key = `${workspace}\0${path}`;
			const cached = cache.get(key);
			if (cached) return cached;
			let request = requests.get(key);
			if (!request) {
				request = client
					.readMarkdownAsset(
						{
							workspace,
							machine: loaded.machine,
							...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
							path,
						},
						BACKGROUND_CONTEXT,
					)
					.then((asset) => {
						cache.set(key, asset);
						return asset;
					})
					.finally(() => requests.delete(key));
				requests.set(key, request);
			}
			return request;
		};
	}, [client, effectiveFilePath, loaded?.machine, explicitFolder, fileWorkspace]);

	const warnPending = useCallback(() => {
		setPropertyBoundary(t("frontmatterFinishFirst"));
		const form = rootRef.current?.querySelector("[data-editor-frontmatter-pending]");
		if (!form?.contains(document.activeElement)) {
			form
				?.querySelector<HTMLElement>(
					"input:not([type=hidden]), [data-editor-frontmatter-check], [data-editor-frontmatter-cancel]",
				)
				?.focus();
		}
	}, [t]);

	const refuseReplacingFile = useCallback(() => {
		switch (draftProtection.current) {
			case "property":
				warnPending();
				return true;
			case "saving":
				setError(t("finishSaveBeforeOpen"));
				return true;
			case "dirty":
				setError(t("discardBeforeOpen"));
				return true;
			default:
				return false;
		}
	}, [t, warnPending]);

	const navigateRelativeLink = useCallback(
		(rawHref: string, modKey: boolean) => {
			const parsed = parseMarkdownLinkTarget(effectiveFilePath, rawHref);
			if (!parsed) return;
			if (parsed.kind === "external") {
				window.open(parsed.href, "_blank", "noopener,noreferrer");
				return;
			}
			if (parsed.kind === "anchor") {
				cmHandleRef.current?.jumpToHeading(parsed.fragment);
				return;
			}
			const root = rootRef.current;
			if (!root) return;
			// In Files, a foreground pending tab can replace the current pending tab.
			const mayReplace = side !== undefined && !modKey && !onNavigateWorkspaceFile && parsed.line === undefined;
			if (mayReplace && refuseReplacingFile()) return;

			if (!fileWorkspace) return;
			const workspace = fileWorkspace;
			const fallbackMachine = loaded?.machine ?? explicitMachine;

			void (async () => {
				try {
					const resolved = client
						? await client.resolveMarkdownTarget(
								{
									workspace,
									...(fallbackMachine && fallbackMachine !== ("fallback" as MachineId)
										? { machine: fallbackMachine }
										: {}),
									...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
									path: parsed.path,
								},
								BACKGROUND_CONTEXT,
							)
						: {
								machine: (fallbackMachine ?? ("fallback" as MachineId)) as MachineId,
								resolvedPath: parsed.path,
								kind: "file" as const,
							};

					if (rootRef.current !== root) return;

					if (resolved.kind === "directory") {
						side?.open(
							FilesPane,
							{ spot: { machine: resolved.machine, path: resolved.resolvedPath } },
							modKey ? { focus: false } : undefined,
						);
						return;
					}

					if (onNavigateWorkspaceFile && !modKey) {
						onNavigateWorkspaceFile(resolved.resolvedPath, resolved.machine, parsed.line);
						return;
					}

					if (parsed.line !== undefined) {
						side?.open(
							EditorPane,
							{ machine: resolved.machine, path: resolved.resolvedPath, line: parsed.line },
							modKey ? { focus: false } : undefined,
						);
						return;
					}

					// Edits or a save may have started while resolving the target.
					if (mayReplace && refuseReplacingFile()) return;
					if (mayReplace) setError(undefined);
					side?.open(
						FilePane,
						{ machine: resolved.machine, path: resolved.resolvedPath },
						modKey ? { focus: false } : { pending: true },
					);
				} catch (err) {
					setError(err instanceof Error ? err.message : String(err));
				}
			})();
		},
		[
			client,
			fileWorkspace,
			effectiveFilePath,
			explicitFolder,
			explicitMachine,
			loaded?.machine,
			onNavigateWorkspaceFile,
			refuseReplacingFile,
			side,
		],
	);

	useEffect(() => {
		const el = rootRef.current;
		if (!el) return;
		const onCustomLink = (ev: Event) => {
			const custom = ev as CustomEvent<{ rawUrl?: string; modKey?: boolean }>;
			if (custom.detail?.rawUrl) {
				navigateRelativeLink(custom.detail.rawUrl, custom.detail.modKey === true);
			}
		};
		el.addEventListener("rcarmo-editor-link", onCustomLink);
		return () => el.removeEventListener("rcarmo-editor-link", onCustomLink);
	}, [navigateRelativeLink]);

	const blockedTarget =
		loadedTarget !== undefined && loadedTarget !== target && (pending !== null || busy || draft !== loaded?.content);
	useEffect(() => {
		if (blockedTarget || svcHold.kind === "loading" || draftProtection.current) return;
		let cancelled = false;
		onStatus({ kind: "loading" });

		const canLoad = () => {
			if (cancelled) return false;
			if (!draftProtection.current) return true;
			onStatus({ kind: "shown" });
			return false;
		};

		const load = async () => {
			const binding = sendTarget?.session
				? { workspace: sendTarget.session, machine: explicitMachine }
				: filePaneTarget(rootRef.current, file.path);
			if (client && binding) {
				const { workspace, machine: targetMachine } = binding;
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
					if (!canLoad()) return;
					if (targetMachine && snap.machine !== targetMachine) throw new Error("File machine changed");
					setLoadedTarget(target);
					setFileWorkspace(workspace);
					setLoaded(snap);
					setDraft(snap.content);
					setConflict(null);
					setError(undefined);
					setDocEpoch((n) => n + 1);
					onStatus({ kind: "shown" });
					return;
				} catch (err) {
					if (!canLoad()) return;
					const fallbackText = await file.text(BACKGROUND_CONTEXT).catch(() => undefined);
					if (!canLoad()) return;
					if (fallbackText !== undefined) {
						setLoadedTarget(target);
						setFileWorkspace(targetMachine ? workspace : undefined);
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
				if (!canLoad()) return;
				if (text === undefined) {
					onStatus({ kind: "failed", text: "File cannot be displayed as UTF-8 text." });
					return;
				}
				setLoadedTarget(target);
				setFileWorkspace(undefined);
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
				if (canLoad()) {
					onStatus({ kind: "failed", text: err instanceof Error ? err.message : String(err) });
				}
			}
		};

		void load();
		return () => {
			cancelled = true;
		};
	}, [
		client,
		explicitFolder,
		explicitMachine,
		file,
		onStatus,
		svcHold.kind,
		target,
		blockedTarget,
		sendTarget?.session,
	]);

	const dirty = loaded !== null && draft !== loaded.content;
	const shown = usePaneShown();
	const protection = pending ? "property" : busy ? "saving" : dirty ? "dirty" : null;
	const blocked = protection !== null;
	usePaneCloseProtection(EditorPane.part, closeKey, blocked);
	useLayoutEffect(() => {
		draftProtection.current = protection;
		onGuardChange?.(blocked ? refuseReplacingFile : undefined);
		return () => onGuardChange?.(undefined);
	}, [blocked, onGuardChange, protection, refuseReplacingFile]);

	const refusePending = useCallback(() => {
		if (!pending) return false;
		warnPending();
		return true;
	}, [pending, warnPending]);

	const cancelProperty = () => {
		setPending(null);
		setPropertyError(undefined);
		setPropertyBoundary(undefined);
	};

	const applyProperty = (edit: FrontmatterEdit | null): boolean => {
		if (
			!pending ||
			!client ||
			!loaded?.writable ||
			busy ||
			pending.target !== target ||
			loadedTarget !== target ||
			pending.snapshot !== loaded ||
			pending.source !== draft ||
			pending.epoch !== docEpoch
		) {
			setPropertyError(t("frontmatterStale"));
			return false;
		}
		if (edit) {
			const result = applyFrontmatterEdit(draft, edit);
			if (!result.ok) {
				setPropertyError(
					result.reason === "duplicate-key"
						? t("frontmatterDuplicateKey", edit.type === "rename" ? edit.newKey : edit.key)
						: result.reason === "invalid-key"
							? t("frontmatterInvalidKey")
							: result.reason === "number-type"
								? t("frontmatterNumberType")
								: t("frontmatterInvalidValue"),
				);
				return false;
			}
			if (result.markdown !== draft) {
				cmHandleRef.current?.replaceDocument(result.markdown);
				setDraft(result.markdown);
				setJustSaved(false);
			}
		}
		cancelProperty();
		return true;
	};

	const saveBuffer = useCallback(
		async (force = false) => {
			if (refusePending()) return;
			if (!client || !loaded || !loaded.writable || busy || !fileWorkspace) return;
			// A table input or undo may dispatch immediately before Mod+S, ahead of React's draft render.
			const content = cmHandleRef.current?.documentText() ?? draft;
			if (content === loaded.content && !force) return;
			setBusy(true);
			setError(undefined);
			try {
				const workspace = fileWorkspace;
				const res = await saveInParts(
					client,
					{
						workspace,
						machine: loaded.machine,
						path: loaded.path,
						content,
						expectedSha256: force && conflict ? conflict.remoteSha256 : loaded.sha256,
						expectedMtimeMs: force && conflict ? conflict.remoteMtimeMs : loaded.mtimeMs,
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
					content,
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
		[busy, client, conflict, draft, loaded, refusePending, fileWorkspace],
	);

	const handleReloadRemote = () => {
		if (refusePending() || !loaded || !conflict || busy) return;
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
		if (refusePending() || !loaded || busy) return;
		setDraft(loaded.content);
		setConflict(null);
		cmHandleRef.current?.replaceDocument(loaded.content);
	};

	const language = normalizeEditorLanguage(file.name, codeLanguage(file.name));
	const isMd = isMarkdownLanguage(language);
	const live = isMd && mode === "live";
	const copilot = useCopilot(
		loaded,
		fileWorkspace,
		language,
		Boolean(client) && shown && !live && loadedTarget === target,
	);
	const hasFence = isMd && /^\s*(?:---|\+\+\+|%(?:YAML|TAG))/.test(draft);
	const parsedFrontmatter = useMemo(
		() => (hasFence && live ? parseMarkdownFrontmatter(draft) : null),
		[draft, hasFence, live],
	);

	const properties =
		loaded && live ? (
			<EditableFrontmatterProperties
				t={t}
				errors={[propertyError, propertyBoundary].filter((text): text is string => text !== undefined)}
				markdown={hasFence ? (parsedFrontmatter?.rawBlock ?? draft) : ""}
				onApply={applyProperty}
				onBegin={(input) => {
					if (!pending && client && loaded.writable && !busy && loadedTarget === target) {
						setChosenMode(mode);
						setPending({ input, target, snapshot: loaded, source: draft, epoch: docEpoch });
					}
				}}
				onCancel={cancelProperty}
				onInput={(input) => {
					setPending((current) => current && { ...current, input });
					setPropertyError(undefined);
					setPropertyBoundary(undefined);
				}}
				onInvalid={() => setPropertyError(t("frontmatterInvalidNative"))}
				parsed={parsedFrontmatter}
				pending={pending?.input ?? null}
				writable={Boolean(client) && loaded.writable && !busy && loadedTarget === target}
			/>
		) : null;

	const statusBar = loaded && (
		<Stack direction="row" align="center" wrap="wrap" gap="small" className={isMd ? styles.footer : styles.fileInfo}>
			<Stack direction="row" gap="small" align="center" wrap="wrap" className={styles.metaCluster}>
				{!isMd && (
					<Chip.Root density="compact" variant="soft" data-editor-lang="">
						<Chip.Label>{language ?? "text"}</Chip.Label>
					</Chip.Root>
				)}
				<span className={styles.cursorPos} data-editor-cursor="">
					Ln {cursor.line}, Col {cursor.col}
				</span>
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
			</Stack>
			<EditorTools
				owner="editor"
				t={t}
				lineWrap={prefs.lineWrap}
				vimMode={prefs.vimMode}
				toggleWrap={prefs.toggleWrap}
				toggleVim={prefs.toggleVim}
				onFind={() => cmHandleRef.current?.openFind()}
			/>
		</Stack>
	);

	return (
		<div
			className={styles.view}
			data-editor-viewer={file.path}
			onKeyDownCapture={(event) => {
				if (
					(event.ctrlKey || event.metaKey) &&
					!event.altKey &&
					event.key.toLowerCase() === "s" &&
					(pending ||
						event.nativeEvent
							.composedPath()
							.some((el) => el instanceof HTMLElement && el.hasAttribute("data-table-editor")))
				) {
					event.preventDefault();
					event.stopPropagation();
					void saveBuffer(false);
				}
			}}
			ref={rootRef}
		>
			{loaded ? (
				<>
					<header className={styles.bar} data-editor-bar="">
						{isMd && (
							<SegmentedControl.Root<MarkdownMode>
								aria-label={t("markdownMode")}
								data-editor-modes=""
								density="compact"
								value={[mode]}
								onValueChange={([next]) => {
									if (next && next !== mode && !refusePending()) setChosenMode(next);
								}}
							>
								<SegmentedControl.Item value="source" data-editor-mode="source">
									<CodeIcon size={14} /> {t("sourceMode")}
								</SegmentedControl.Item>
								<SegmentedControl.Item value="live" data-editor-mode="live">
									<EditIcon size={14} /> {t("liveMode")}
								</SegmentedControl.Item>
							</SegmentedControl.Root>
						)}
						{!isMd && statusBar}
						{copilot.controls}
						<Stack direction="row" gap="xSmall" align="center" wrap="wrap" className={styles.headTools}>
							{sendTarget && (
								<SendToAgent
									compact
									disabled={!shown}
									t={t}
									source={t("paneTitle")}
									target={sendTarget}
									context={() => {
										const fileRef = t("shareFile", file.path);
										const selected = cmHandleRef.current?.selectedExcerpt();
										if (
											!selected ||
											!mayShareExcerpt(loaded.path, selected.text) ||
											!mayShareExcerpt(file.path, selected.text)
										)
											return fileRef;
										return [
											fileRef,
											dirty ? t("shareDraft") : null,
											t("shareSelected", selected.firstLine, selected.lastLine),
											selected.text,
											selected.truncated ? t("shareTruncated") : null,
										]
											.filter((line) => line !== null)
											.join("\n");
									}}
								/>
							)}

							{loaded.writable && (dirty || pending) ? (
								<span data-editor-revert="" style={{ display: "contents" }}>
									<Button
										className={styles.action}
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
										className={styles.action}
										density="compact"
										pending={busy}
										disabled={!dirty && !pending && conflict === null}
										hierarchy={dirty ? "primary" : "secondary"}
										onClick={() => void saveBuffer(false)}
									>
										{t("saveButton")}
									</Button>
								</span>
							) : null}
						</Stack>
					</header>

					<ErrorLine text={error ?? (blockedTarget ? t("discardBeforeOpen") : undefined)} />

					{conflict ? (
						<div className={styles.conflictBanner} data-editor-conflict="" role="alert">
							<span>{t("statusConflict")}</span>
							<div className={styles.conflictActions}>
								<span data-editor-reload-disk="" style={{ display: "contents" }}>
									<Button
										className={styles.action}
										density="compact"
										disabled={busy}
										hierarchy="secondary"
										onClick={handleReloadRemote}
									>
										{t("reloadDiskButton")}
									</Button>
								</span>
								<span data-editor-overwrite="" style={{ display: "contents" }}>
									<Button
										className={styles.action}
										density="compact"
										disabled={busy}
										onClick={() => void saveBuffer(true)}
									>
										{t("overwriteButton")}
									</Button>
								</span>
							</div>
						</div>
					) : null}

					{live && (
						<div className={propertyStyles.liveProperties} data-editor-live-properties="">
							{properties}
						</div>
					)}
					<div className={styles.buffer}>
						<CodeMirrorShikiSurface
							copilot={copilot.extension}
							askedLine={line}
							className={styles.cmHost}
							fontSize={prefs.fontSize}
							handleRef={cmHandleRef}
							initialValue={draft}
							label={file.name}
							language={language}
							lineWrap={prefs.lineWrap}
							livePreview={live}
							loadImage={loadImage}
							propertyLines={live ? (parsedFrontmatter?.endLine ?? 0) : 0}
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
							writable={loaded.writable && !busy && !pending}
						/>
					</div>
					{isMd && statusBar}
				</>
			) : null}
		</div>
	);
}

// A file can arrive as a segmented address or a single encoded agent spot. Compare
// decoded routes (including machine and line), never just a filename or tab title.
function editorTabs(tabs: SessionTabs, spot: EditorPaneSpot | undefined) {
	if (!spot)
		return tabs.views
			.filter((view) => view.closable && view.pane === `side:${EditorPane.part}`)
			.map((view) => view.pane);
	const key = editorPaneKey(spot);
	return closableSidePaneIds(tabs.views, EditorPane.part, (piece) => {
		const parsed = editorPaneRoute.parse(piece);
		return !!parsed && editorPaneKey(parsed.value) === key;
	});
}

/**
 * Companion splittable **Editor** side-pane (`~side/rcarmo.editor.pane[/<machine>/<path…>]`)
 * featuring workspace fuzzy file typeahead and full support for extensionless files.
 */
const NO_DOCUMENT_IMAGE = async () => null;
const NOTHING = () => {};
const NO_DOCUMENT_COPILOT = [] as const;

export function EditorDocumentEditor(
	props: DocumentProviderProps & { readonly pane?: DocumentPaneBinding | undefined },
) {
	const { t } = useMessages(messages);
	const prefs = useEditorPreferences();
	return (
		<DocumentThingEditor
			{...props}
			t={t}
			fontSize={prefs.fontSize}
			defaultMode={prefs.livePreview ? "live" : "source"}
			renderSurface={(surface) => (
				<CodeMirrorShikiSurface
					collab={surface.binding}
					copilot={NO_DOCUMENT_COPILOT}
					initialValue={surface.initialValue}
					valueRevision={0}
					language="markdown"
					label={surface.label}
					writable={surface.writable}
					vimMode={prefs.vimMode}
					livePreview={surface.live}
					loadImage={NO_DOCUMENT_IMAGE}
					propertyLines={surface.propertyLines}
					proseFont={prefs.proseFont}
					fontSize={prefs.fontSize}
					tabSize={prefs.tabSize}
					showWhitespace={prefs.showWhitespace}
					lineWrap={prefs.lineWrap}
					onChange={NOTHING}
					onSaveShortcut={surface.flush}
				/>
			)}
		/>
	);
}

export function EditorSidePane({ session, conversation, route }: SidePartProps<EditorPaneSpot | undefined>) {
	const { t } = useMessages(messages);
	const hold = useHeld(EditorService, {}, EMPTY_READ);
	const client = hold.kind === "ready" ? hold.held.plain : undefined;
	const tabs = useSessionTabs();
	const side = useSessionSide();
	const convLoc = useConversationLocation(session, conversation);
	const sessionMachine = convLoc.kind === "ready" ? (convLoc.chosen?.machine ?? undefined) : undefined;
	const sessionFolder = convLoc.kind === "ready" ? (convLoc.chosen?.folder ?? undefined) : undefined;

	const routeFile = isThingSpot(route.value) ? undefined : route.value;
	const routePath = routeFile?.path;
	const routeMachine = routeFile?.machine;
	const routeLine = routeFile?.line;
	const routeKey = editorPaneKey(route.value);
	const [pathInput, setPathInput] = useState(routePath ?? "");
	const [localSpot, setLocalSpot] = useState<EditorPaneSpot>();
	const [checkedFile, setCheckedFile] = useState<{ key: string; spot: EditorSpot }>();
	const [loadErr, setLoadErr] = useState<string>();
	const [loadingFile, setLoadingFile] = useState(false);
	const guard = useRef<(() => boolean) | undefined>(undefined);
	const replacing = useRef<{ from: PaneId; to: EditorPaneSpot } | null>(null);
	const onGuardChange = useCallback((next: (() => boolean) | undefined) => {
		guard.current = next;
	}, []);
	// With tabs: "each", even route.replace changes the address but keeps the old tab.
	// Retire only this clean tab once the host confirms the requested destination.
	useEffect(() => {
		const move = replacing.current;
		if (!tabs || !move || tabs.shown === move.from) return;
		replacing.current = null;
		if (!guard.current?.() && editorTabs(tabs, move.to).includes(tabs.shown)) tabs.close([move.from]);
	}, [tabs]);
	const onStatus = useCallback((status: Parameters<FileViewerProps["onStatus"]>[0]) => {
		setLoadingFile(status.kind === "loading");
		setLoadErr(status.kind === "failed" ? status.text : undefined);
	}, []);
	const openSpot = localSpot ?? route.value;
	const activeDocument = isThingSpot<typeof DocumentKind>(openSpot) ? openSpot : undefined;
	const localFile = isThingSpot(localSpot) ? undefined : localSpot;
	const canonical = checkedFile?.key === routeKey ? checkedFile.spot : undefined;
	const active = activeDocument ? undefined : (localFile ?? canonical ?? routeFile);
	const effectiveMachine = active?.machine ?? sessionMachine;
	const effectiveFolder = effectiveMachine === sessionMachine ? sessionFolder : undefined;
	const routeFolder = routeMachine === sessionMachine ? sessionFolder : undefined;
	const picker = useWorkspaceMachinePicker(session, effectiveMachine);
	const finderFolder = picker.machine === sessionMachine ? sessionFolder : undefined;

	useEffect(() => {
		void routeKey;
		setPathInput(routePath ?? "");
		setLocalSpot(undefined);
		setLoadErr(undefined);
	}, [routePath, routeKey]);

	const resolveAt = useCallback(
		async (path: string, context: Context, machine: MachineId | undefined, folder: string | undefined) => {
			if (!client) return;
			setLoadErr(undefined);
			try {
				const target = await client.resolveMarkdownTarget(
					{
						workspace: session,
						...(machine !== undefined ? { machine } : {}),
						...(folder !== undefined ? { folder } : {}),
						path,
					},
					context,
				);
				if (context.abortSignal?.aborted) return;
				if (target.kind === "missing") {
					setLoadErr(t("missingFile"));
					return;
				}
				return { kind: target.kind, machine: target.machine, path: target.resolvedPath };
			} catch (err) {
				if (!context.abortSignal?.aborted) setLoadErr(err instanceof Error ? err.message : String(err));
			}
		},
		[client, session, t],
	);
	const resolvePath = useCallback(
		(path: string, context: Context) => resolveAt(path, context, picker.machine, finderFolder),
		[finderFolder, picker.machine, resolveAt],
	);

	// Restored and agent-opened tabs bypass the picker. Check the target before
	// mounting the reader, without moving focus or listing a folder in the background.
	useEffect(() => {
		if (!client || !routePath || !routeMachine || localSpot) return;
		const controller = new AbortController();
		setLoadingFile(true);
		void resolveAt(routePath, withAbortSignal(controller.signal, BACKGROUND_CONTEXT), routeMachine, routeFolder).then(
			(target) => {
				if (controller.signal.aborted) return;
				setLoadingFile(false);
				if (target?.kind === "file")
					setCheckedFile({ key: routeKey, spot: { machine: target.machine, path: target.path, line: routeLine } });
				if (target?.kind === "directory") {
					const directory = target.path.endsWith("/") ? target.path : `${target.path}/`;
					setPathInput((current) => (current === routePath ? directory : current));
				}
			},
		);
		return () => controller.abort();
	}, [routePath, routeMachine, routeFolder, routeKey, routeLine, localSpot, client, resolveAt]);

	const activePath = activeDocument ? undefined : (localFile?.path ?? canonical?.path);
	const syntheticFile = useMemo(() => {
		if (activePath === undefined || !client) return undefined;
		return {
			name: lastName(activePath) || activePath,
			path: activePath,
			size: 0,
			text: async () => {
				const snap = await client.readFile(
					{
						workspace: session,
						...(effectiveMachine !== undefined ? { machine: effectiveMachine } : {}),
						...(effectiveFolder !== undefined ? { folder: effectiveFolder } : {}),
						path: activePath,
					},
					BACKGROUND_CONTEXT,
				);
				return snap.content;
			},
			url: async () => "",
			page: async () => "",
		};
	}, [activePath, client, effectiveFolder, effectiveMachine, session]);

	const replaceTarget = useCallback(
		(spot: EditorPaneSpot) => {
			if (guard.current?.()) return;
			setLoadErr(undefined);
			setPathInput(isThingSpot(spot) ? "" : spot.path);
			if (!side || !tabs) {
				setLocalSpot(spot);
				return;
			}
			const sources = editorTabs(tabs, route.value);
			// Never guess which tab to retire if an address has two different encodings.
			const from = sources.length === 1 ? sources[0] : undefined;
			if (!from) return;
			if (editorPaneKey(route.value) === editorPaneKey(spot)) {
				if (!isThingSpot(spot)) setCheckedFile({ key: routeKey, spot });
				return;
			}
			replacing.current = { from, to: spot };
			const existing = editorTabs(tabs, spot)[0];
			if (existing) tabs.show(existing);
			else route.replace(spot);
		},
		[route, routeKey, side, tabs],
	);

	useEffect(() => {
		// A saved name or non-canonical path can still be read through the server’s verified binding.
		// Normalise the tab only if the existing dirty guard lets this clean tab be replaced.
		if (!canonical || localSpot || (canonical.machine === routeMachine && canonical.path === routePath)) return;
		replaceTarget(canonical);
	}, [canonical, localSpot, replaceTarget, routeMachine, routePath]);

	function replaceFile(path: string, machine = effectiveMachine, line?: number) {
		if (machine) replaceTarget({ machine, path, line });
	}

	if (!activeDocument && hold.kind === "loading") {
		return (
			<div className={styles.view} data-editor-pane="loading">
				<LoadingStatus label={t("loading")} />
			</div>
		);
	}
	if (!activeDocument && hold.kind === "unavailable") {
		return (
			<div className={styles.view} data-editor-pane="unavailable">
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (!activeDocument && hold.kind === "failed") {
		return (
			<div className={styles.view} data-editor-pane="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return (
		<section
			aria-label={t("paneTitle")}
			className={styles.view}
			data-coding-session={session as SessionId}
			data-editor-pane="ready"
		>
			<ThingEditorPicker
				kind={DocumentKind}
				workspace={session}
				value={activeDocument?.thing}
				input={{}}
				labels={{
					pick: t("documentPick"),
					empty: t("documentEmpty"),
					make: t("documentMake"),
					name: t("documentName"),
				}}
				canSwitch={() => !guard.current?.()}
				onPick={replaceTarget}
			/>
			{!activeDocument && hold.kind === "ready" && (
				<>
					<WorkspaceMachinePicker
						picker={picker}
						sessionMachine={sessionMachine}
						label={t("fileMachine")}
						onChange={() => {
							setPathInput("");
							setLoadErr(undefined);
						}}
					/>
					<WorkspacePathFinder
						resolvePath={resolvePath}
						findFiles={hold.held.plain.findFiles}
						folder={finderFolder}
						machine={picker.machine}
						folderLabel={t("typeaheadFolder")}
						noMatchesLabel={t("typeaheadNoMatches")}
						openLabel={t("openFileButton")}
						placeholder={t("pathPlaceholder")}
						onChange={setPathInput}
						onOpenFile={(path, machine) => replaceFile(path, machine ?? picker.machine)}
						value={pathInput}
						workspace={session}
					/>
				</>
			)}

			<ErrorLine text={loadErr} />
			<LoadingStatus label={loadingFile ? t("loading") : undefined} />

			{activeDocument ? (
				<EditorDocumentEditor
					key={activeDocument.thing}
					workspace={session}
					thing={activeDocument.thing}
					pane={{
						part: EditorPane.part,
						key: editorPaneKey(route.value),
						sendTarget: { session, conversation },
						onGuardChange,
					}}
				/>
			) : syntheticFile ? (
				<EditorFileViewer
					explicitFolder={effectiveFolder}
					explicitMachine={effectiveMachine}
					file={syntheticFile}
					key={`${effectiveMachine ?? "auto"}:${activePath}`}
					line={active?.line}
					closeKey={editorPaneKey(route.value)}
					onGuardChange={onGuardChange}
					onNavigateWorkspaceFile={replaceFile}
					onStatus={onStatus}
					sendTarget={{ session, conversation }}
				/>
			) : (
				<EmptyState.Root data-editor-empty="">
					<EmptyState.Body>
						<EmptyState.Copy>
							<EmptyState.Description>{t("emptyPane")}</EmptyState.Description>
						</EmptyState.Copy>
					</EmptyState.Body>
				</EmptyState.Root>
			)}
		</section>
	);
}
