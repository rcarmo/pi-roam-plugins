// Interactive CodeMirror 6 + Shiki / Markdown file editor (`FileViewers` `Edit` + `~side/rcarmo.editor.pane`),
// with debounced workspace file typeahead, PiClaw-style cursor-aware Live Preview, YAML syntax-highlighted
// frontmatter in Edit mode, prettified bold-field-name frontmatter in View mode, and inline Live / View / Wrap / Vim toggles.

import { githubTags, type UrlTransform } from "@earendil-works/elanor-markdown/core";
import {
	Markdown,
	type MarkdownComponents,
	type MarkdownImageProps,
	type MarkdownLinkProps,
	markdownComponents,
} from "@earendil-works/elanor-markdown/react";
import { Button, EmptyState } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	isFullPath,
	lastName,
	PI_WORKSPACE,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	codeLanguage,
	ErrorLine,
	type Held,
	NotAvailable,
	RowNote,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { FilePane, FilesPane, type FileViewerProps } from "@earendil-works/pi-roam/v1/web/files";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SidePartProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { WorkspacePathFinder } from "../../shared/workspace-finder/path-typeahead.tsx";
import { type CodeMirrorHandle, CodeMirrorShikiSurface } from "./cm-surface.tsx";
import {
	decodeSentinelImagePath,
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
	encodeSentinelImagePath,
	extractMachineFromAddress,
	findHeadingElementByAnchor,
	isMarkdownLanguage,
	LruQueryCache,
	normalizeEditorLanguage,
	parseMarkdownFrontmatter,
	parseMarkdownLinkTarget,
	resolveRelativeMarkdownImagePath,
} from "./contract.ts";
import { EditorPane, editorPaneKey } from "./contract.web.ts";
import styles from "./editor.module.css";
import { FrontmatterProperties } from "./frontmatter-dom.tsx";
import { messages } from "./messages.ts";

import { mayShareExcerpt } from "./share-context.ts";

export { FrontmatterProperties } from "./frontmatter-dom.tsx";

const CURRENT = ["current"] as const;
const EMPTY_READ = [] as const;

const DefaultMarkdownImage = markdownComponents.image;
const DefaultMarkdownLink = markdownComponents.link;

interface MarkdownWorkspaceContextValue {
	readonly filePath: string;
	readonly workspace: WorkspaceId;
	readonly machine: MachineId | undefined;
	readonly folder: string | undefined;
	readonly client: Held<typeof EditorService, typeof EMPTY_READ>["plain"] | undefined;
	readonly navigateRelativeLink: (rawHref: string, modKey: boolean, originEl: HTMLElement | null) => void;
}

const MarkdownWorkspaceContext = createContext<MarkdownWorkspaceContextValue | null>(null);
const sharedMarkdownAssetCache = new LruQueryCache<EditorMarkdownAsset>(32, 30_000);
const inFlightMarkdownAssets = new Map<string, Promise<EditorMarkdownAsset>>();

function base64ToUint8Array(base64: string): Uint8Array {
	if (typeof Buffer !== "undefined") {
		return new Uint8Array(Buffer.from(base64, "base64"));
	}
	const raw = atob(base64);
	const out = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
	return out;
}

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

function WorkspaceMarkdownImage(props: MarkdownImageProps) {
	const ctx = useContext(MarkdownWorkspaceContext);
	const resolvedPath = decodeSentinelImagePath(props.src);
	const [blobUrl, setBlobUrl] = useState<string>();

	useEffect(() => {
		if (!resolvedPath || !ctx?.client) {
			setBlobUrl(undefined);
			return;
		}
		let cancelled = false;
		let createdUrl: string | undefined;
		const cacheKey = `${ctx.workspace}\0${ctx.machine ?? ""}\0${resolvedPath}`;
		const cached = sharedMarkdownAssetCache.get(cacheKey);
		const assetPromise = cached
			? Promise.resolve(cached)
			: (inFlightMarkdownAssets.get(cacheKey) ??
				(() => {
					const p = ctx.client
						.readMarkdownAsset(
							{
								workspace: ctx.workspace,
								...(ctx.machine !== undefined ? { machine: ctx.machine } : {}),
								...(ctx.folder !== undefined ? { folder: ctx.folder } : {}),
								path: resolvedPath,
							},
							BACKGROUND_CONTEXT,
						)
						.then((res) => {
							sharedMarkdownAssetCache.set(cacheKey, res);
							return res;
						})
						.finally(() => {
							inFlightMarkdownAssets.delete(cacheKey);
						});
					inFlightMarkdownAssets.set(cacheKey, p);
					return p;
				})());

		void assetPromise
			.then((asset) => {
				if (cancelled) return;
				const bytes = base64ToUint8Array(asset.base64);
				createdUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: asset.mime }));
				setBlobUrl(createdUrl);
			})
			.catch(() => {
				if (!cancelled) setBlobUrl(undefined);
			});
		return () => {
			cancelled = true;
			if (createdUrl) URL.revokeObjectURL(createdUrl);
		};
	}, [resolvedPath, ctx?.client, ctx?.workspace, ctx?.machine, ctx?.folder]);

	if (!resolvedPath) {
		return <CaptionedMarkdownImage {...props} />;
	}
	if (!blobUrl) {
		return (
			<span data-editor-pending-image={resolvedPath} role="img">
				{props.alt}
			</span>
		);
	}
	return (
		<span data-editor-resolved-image={resolvedPath} style={{ display: "contents" }}>
			<CaptionedMarkdownImage {...props} src={blobUrl as typeof props.src} />
		</span>
	);
}

function WorkspaceMarkdownLink(props: MarkdownLinkProps) {
	const ctx = useContext(MarkdownWorkspaceContext);
	if (props.target.kind === "web" || !ctx) {
		return <DefaultMarkdownLink {...props} />;
	}
	const rawTarget = props.target.raw;
	const parsed = parseMarkdownLinkTarget(ctx.filePath, rawTarget);
	if (!parsed) {
		return <>{props.children}</>;
	}
	if (parsed.kind === "external") {
		return <DefaultMarkdownLink {...props} target={{ kind: "web", href: parsed.href as never }} />;
	}
	if (parsed.kind === "anchor") {
		return (
			<a
				className={styles.localMarkdownLink}
				data-editor-anchor-link={parsed.fragment}
				href={`#${parsed.fragment}`}
				onClick={(e) => {
					e.preventDefault();
					ctx.navigateRelativeLink(rawTarget, e.metaKey || e.ctrlKey, e.currentTarget);
				}}
				title={props.title ?? undefined}
			>
				{props.children}
			</a>
		);
	}
	return (
		<a
			className={styles.localMarkdownLink}
			data-editor-local-line={parsed.line !== undefined ? String(parsed.line) : undefined}
			data-editor-local-link={parsed.path}
			href={rawTarget}
			onClick={(e) => {
				e.preventDefault();
				ctx.navigateRelativeLink(rawTarget, e.metaKey || e.ctrlKey, e.currentTarget);
			}}
			title={props.title ?? parsed.path}
		>
			{props.children}
		</a>
	);
}

const EDITOR_MARKDOWN_COMPONENTS: Partial<MarkdownComponents> = {
	image: WorkspaceMarkdownImage,
	link: WorkspaceMarkdownLink,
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
 * `FileViewer` implementation (`rcarmo.editor.edit`) mounted inside Pi Roam's `FilePane`
 * and reused inside `EditorSidePane`.
 */
export function EditorFileViewer({
	file,
	onStatus,
	line,
	explicitMachine,
	explicitFolder,
	initialPreview = false,
	onNavigateWorkspaceFile,
	onDraftChange,
	sendTarget,
	closeKey,
}: FileViewerProps & {
	readonly explicitMachine?: MachineId | undefined;
	readonly explicitFolder?: string | undefined;
	readonly initialPreview?: boolean | undefined;
	readonly closeKey?: string | undefined;
	readonly sendTarget?: SendTarget | undefined;
	readonly onDraftChange?: (blocked: boolean) => void;
	readonly onNavigateWorkspaceFile?: (targetPath: string, resolvedMachine?: MachineId, targetLine?: number) => void;
}) {
	const rootRef = useRef<HTMLDivElement>(null);
	const prefs = useEditorPreferences();
	const side = useSessionSide();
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
	const [markdownPreview, setMarkdownPreview] = useState(initialPreview);
	const [ambientWorkspace, setAmbientWorkspace] = useState<WorkspaceId | undefined>(undefined);
	const cmHandleRef = useRef<CodeMirrorHandle>(null);

	useEffect(() => {
		setAmbientWorkspace(resolveAmbientSessionWorkspace(rootRef.current));
	}, []);

	const effectiveFilePath = loaded?.path ?? file.path;

	const markdownUrlTransform: UrlTransform = useCallback(
		(url, kind, defaultUrl) => {
			if (kind !== "image" || defaultUrl !== null) return defaultUrl;
			const rel = resolveRelativeMarkdownImagePath(effectiveFilePath, url);
			return rel ? encodeSentinelImagePath(rel) : null;
		},
		[effectiveFilePath],
	);

	const navigateRelativeLink = useCallback(
		(rawHref: string, modKey: boolean, originEl: HTMLElement | null) => {
			const parsed = parseMarkdownLinkTarget(effectiveFilePath, rawHref);
			if (!parsed) return;
			if (parsed.kind === "external") {
				window.open(parsed.href, "_blank", "noopener,noreferrer");
				return;
			}
			if (parsed.kind === "anchor") {
				const scope =
					originEl?.closest<HTMLElement>("[data-editor-markdown-preview]") ??
					rootRef.current?.querySelector<HTMLElement>("[data-editor-markdown-preview]");
				if (scope) {
					const heading = findHeadingElementByAnchor(scope, parsed.fragment);
					heading?.scrollIntoView({ behavior: "smooth", block: "start" });
				}
				return;
			}

			const workspace = resolveAmbientSessionWorkspace(rootRef.current);
			const fallbackMachine =
				loaded?.machine ?? explicitMachine ?? extractMachineFromAddress(window.location.href, effectiveFilePath);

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
		[client, effectiveFilePath, explicitFolder, explicitMachine, loaded?.machine, onNavigateWorkspaceFile, side],
	);

	useEffect(() => {
		const el = rootRef.current;
		if (!el) return;
		const onCustomLink = (ev: Event) => {
			const custom = ev as CustomEvent<{ rawUrl?: string; modKey?: boolean }>;
			if (custom.detail?.rawUrl) {
				navigateRelativeLink(custom.detail.rawUrl, custom.detail.modKey === true, el);
			}
		};
		el.addEventListener("rcarmo-editor-link", onCustomLink);
		return () => el.removeEventListener("rcarmo-editor-link", onCustomLink);
	}, [navigateRelativeLink]);

	const mdWorkspaceCtx = useMemo<MarkdownWorkspaceContextValue>(
		() => ({
			filePath: effectiveFilePath,
			workspace: ambientWorkspace ?? PI_WORKSPACE,
			machine:
				loaded?.machine && loaded.machine !== ("fallback" as MachineId)
					? loaded.machine
					: (explicitMachine ??
						(typeof window !== "undefined"
							? extractMachineFromAddress(window.location.href, effectiveFilePath)
							: undefined)),
			folder: explicitFolder,
			client: ambientWorkspace ? client : undefined,
			navigateRelativeLink,
		}),
		[
			ambientWorkspace,
			client,
			effectiveFilePath,
			explicitFolder,
			explicitMachine,
			loaded?.machine,
			navigateRelativeLink,
		],
	);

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
	const shown = usePaneShown();
	usePaneCloseProtection(EditorPane.part, closeKey, dirty || busy);
	useLayoutEffect(() => onDraftChange?.(dirty || busy), [busy, dirty, onDraftChange]);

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
		[busy, client, conflict, dirty, draft, loaded],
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

							{sendTarget && (
								<SendToAgent
									compact
									disabled={!shown}
									t={t}
									source={t("paneTitle")}
									target={sendTarget}
									context={() => {
										const fileRef = t("shareFile", file.path);
										if (markdownPreview || (isMd && prefs.livePreview)) return fileRef;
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
							<MarkdownWorkspaceContext.Provider value={mdWorkspaceCtx}>
								<div
									className={styles.previewContent}
									data-editor-markdown-preview=""
									data-editor-prose={prefs.proseFont}
									ref={(region) => {
										// Files can keep this viewer mounted but hidden while another one shows.
										region?.toggleAttribute(
											"data-selectable",
											Boolean(draft.trim()) && region.closest("[hidden]") === null,
										);
									}}
								>
									{parsedFrontmatter && parsedFrontmatter.entries.length > 0 ? (
										<FrontmatterProperties frontmatter={parsedFrontmatter} />
									) : null}
									<Markdown
										allowedTags={githubTags}
										components={EDITOR_MARKDOWN_COMPONENTS}
										text={parsedFrontmatter ? parsedFrontmatter.body : draft}
										urlTransform={markdownUrlTransform}
									/>
								</div>
							</MarkdownWorkspaceContext.Provider>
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

/**
 * Companion splittable **Editor** side-pane (`~side/rcarmo.editor.pane[/<machine>/<path…>]`)
 * featuring workspace fuzzy file typeahead and full support for extensionless files.
 */
export function EditorSidePane({ session, conversation, route }: SidePartProps<EditorSpot | undefined>) {
	const { t } = useMessages(messages);
	const hold = useHeld(EditorService, {}, EMPTY_READ);
	const client = hold.kind === "ready" ? hold.held.plain : undefined;
	const side = useSessionSide();
	const convLoc = useConversationLocation(session, conversation);
	const sessionMachine = convLoc.kind === "ready" ? (convLoc.chosen?.machine ?? undefined) : undefined;
	const sessionFolder = convLoc.kind === "ready" ? (convLoc.chosen?.folder ?? undefined) : undefined;

	const [pathInput, setPathInput] = useState(route.value?.path ?? "");
	const [localSpot, setLocalSpot] = useState<{
		path: string;
		machine?: MachineId | undefined;
		line?: number | undefined;
	}>();
	const [loadErr, setLoadErr] = useState<string>();
	const draftBlocked = useRef(false);
	const opening = useRef(0);
	const onDraftChange = useCallback((blocked: boolean) => {
		draftBlocked.current = blocked;
	}, []);
	const onStatus = useCallback((status: Parameters<FileViewerProps["onStatus"]>[0]) => {
		setLoadErr(status.kind === "failed" ? status.text : undefined);
	}, []);
	const active = localSpot ?? route.value;
	const activePath = active?.path;
	const effectiveMachine = active?.machine ?? sessionMachine;
	const effectiveFolder = effectiveMachine === sessionMachine ? sessionFolder : undefined;

	useEffect(() => {
		setPathInput(route.value?.path ?? "");
		setLocalSpot(undefined);
		return () => {
			opening.current++;
		};
	}, [route.value]);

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

	function openFile(path: string, machine = effectiveMachine, line?: number) {
		const request = ++opening.current;
		if (!side) {
			if (draftBlocked.current) {
				setLoadErr(t("discardBeforeOpen"));
				return;
			}
			setLoadErr(undefined);
			setPathInput(path);
			setLocalSpot({ path, machine, line });
			return;
		}
		const spotLine = line === undefined ? {} : { line };
		setLoadErr(undefined);
		if (machine && isFullPath(path)) {
			side.open(EditorPane, { machine, path, ...spotLine });
			return;
		}
		void client
			?.resolveMarkdownTarget(
				{
					workspace: session,
					...(machine !== undefined ? { machine } : {}),
					...(effectiveFolder !== undefined && machine === effectiveMachine ? { folder: effectiveFolder } : {}),
					path,
				},
				BACKGROUND_CONTEXT,
			)
			.then(
				(resolved) => {
					if (request !== opening.current) return;
					if (resolved.kind !== "file") setLoadErr(t("missingFile"));
					else side.open(EditorPane, { machine: resolved.machine, path: resolved.resolvedPath, ...spotLine });
				},
				(err) => {
					if (request === opening.current) setLoadErr(err instanceof Error ? err.message : String(err));
				},
			);
	}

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

	return (
		<section
			aria-label={t("paneTitle")}
			className={styles.view}
			data-coding-session={session as SessionId}
			data-editor-pane="ready"
		>
			<WorkspacePathFinder
				findFiles={hold.held.plain.findFiles}
				folder={effectiveFolder}
				machine={effectiveMachine}
				noMatchesLabel={t("typeaheadNoMatches")}
				openLabel={t("openFileButton")}
				placeholder={t("pathPlaceholder")}
				onChange={setPathInput}
				onOpenFile={openFile}
				value={pathInput}
				workspace={session}
			/>

			<ErrorLine text={loadErr} />

			{syntheticFile ? (
				<EditorFileViewer
					explicitFolder={effectiveFolder}
					explicitMachine={effectiveMachine}
					file={syntheticFile}
					key={`${effectiveMachine ?? "auto"}:${activePath}`}
					line={active?.line}
					closeKey={editorPaneKey(route.value)}
					onDraftChange={onDraftChange}
					onNavigateWorkspaceFile={openFile}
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

/**
 * `FileViewer` implementation (`rcarmo.editor.markdown`) opening `.md` / `.mdx` directly
 * in rendered Workspace Markdown with relative link & relative image resolution.
 */
export function EditorMarkdownFileViewer(props: FileViewerProps) {
	return <EditorFileViewer {...props} initialPreview={true} />;
}
