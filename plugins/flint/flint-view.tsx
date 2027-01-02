// Flint note viewer + side pane: Obsidian-style live preview / source /
// reading modes over one raw-Markdown buffer, typed properties, outline,
// backlinks, vault search, image insert/crop and hash-checked autosave.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, EmptyState, IconButton, Input, Stack } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	type Context,
	lastName,
	PI_WORKSPACE,
	pathBelow,
	resolvedPath,
	type SessionId,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	AddIcon,
	CalendarMonthIcon,
	CheckIcon,
	CloseSmallIcon,
	DescriptionIcon,
	ErrorLine,
	FolderOpenIcon,
	type Held,
	ImageIcon,
	LinkIcon,
	Menu,
	MoreHorizIcon,
	NotAvailable,
	RowNote,
	SearchIcon,
	SettingsIcon,
	useAction,
	useHeld,
	useMessages,
	usePageSlot,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { type SessionTabs, useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import {
	FilePane,
	FilePicker,
	FilesPane,
	type FileViewerProps,
	FolderPicker,
} from "@earendil-works/pi-roam/v1/web/files";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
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
import { filePaneTarget } from "../../shared/workspace-finder/file-pane-target.web.ts";
import {
	useWorkspaceMachinePicker,
	WorkspaceMachinePicker,
} from "../../shared/workspace-finder/machine-picker.web.tsx";
import { WorkspacePathFinder } from "../../shared/workspace-finder/path-typeahead.tsx";
import { type FlintHandle, type FlintImageInsertion, FlintSurface } from "./cm-surface.tsx";
import { collectTags } from "./commands.ts";
import {
	type FlintAsset,
	FlintAttachmentFolderPreference,
	FlintAutosavePreference,
	FlintCalloutsPreference,
	FlintDefaultModePreference,
	FlintFontSizePreference,
	FlintLineWrapPreference,
	type FlintMode,
	type FlintNoteSnapshot,
	FlintProseFontPreference,
	FlintReadableLinePreference,
	FlintService,
	type FlintSpot,
	FlintTemplateFolderPreference,
	FlintTrashPreference,
	FlintUpdateLinksPreference,
	FlintVaultPreference,
	FlintVimPreference,
	FlintWikilinksPreference,
	LruQueryCache,
	parseMarkdownFrontmatter,
	parseMarkdownLinkTarget,
	resolveRelativeMarkdownImagePath,
	slugifyMarkdownHeading,
} from "./contract.ts";
import {
	FlintGraphPane,
	FlintPane,
	type FlintPaneSpot,
	flintPaneKey,
	flintPaneRoute,
	LocalGraphStartSlot,
} from "./contract.web.ts";
import styles from "./flint.module.css";
import type { FlintImageEditRequest, FlintLivePreviewHandlers } from "./live-preview.ts";
import { messages as graphMessages, messages } from "./messages.ts";
import {
	attachmentFileName,
	clampCrop,
	countWords,
	dominantLineEnding,
	extractOutline,
	folderOf,
	fromBufferText,
	type LineEnding,
	noteTitleFromPath,
	relativePathFrom,
	toBufferText,
	uniqueFileName,
} from "./note-model.ts";
import {
	footnoteDefinitions,
	kindToObsidianType,
	obsidianTypeToKind,
	parseCustomCallouts,
	renderTemplate,
	sanitiseCssClasses,
	sliceTransclusion,
} from "./obsidian-model.ts";
import {
	isImageTarget,
	parseFootnoteRefs,
	parseImageAltSize,
	parseWikilinks,
	type Wikilink,
	withImageSize,
} from "./obsidian-syntax.ts";
import { toReadingMarkdown } from "./reading.ts";

const CURRENT = ["current"] as const;
// Vault images/links are not web URLs: route them through a same-site path the
// reading components decode, instead of letting the Markdown safety layer drop them.
const flintUrlTransform = (url: string, kind: "link" | "image", defaultUrl: string | null): string | null => {
	if (defaultUrl) return defaultUrl;
	if (kind === "image") return `/flint-asset/${encodeURIComponent(url)}`;
	return null; // local links keep their raw target for the link component
};
const EMPTY_READ = [] as const;

export interface ResolvedFlintPrefs {
	readonly vimMode: boolean;
	readonly autosave: boolean;
	readonly defaultMode: FlintMode;
	readonly fontSize: (typeof FlintFontSizePreference)["default"];
	readonly proseFont: (typeof FlintProseFontPreference)["default"];
	readonly lineWrap: boolean;
	readonly readableLine: boolean;
	readonly wikilinks: boolean;
	readonly attachmentFolder: string;
	readonly templateFolder: string;
	readonly trashMode: "trash" | "permanent";
	readonly updateLinks: boolean;
	readonly customCallouts: ReturnType<typeof parseCustomCallouts>;
	readonly toggleVim: () => void;
	readonly toggleWrap: () => void;
}

export function useFlintPreferences(): ResolvedFlintPrefs {
	const [vimPref, setVimPref] = usePreference(FlintVimPreference);
	const [wrapPref, setWrapPref] = usePreference(FlintLineWrapPreference);
	const [autosave] = usePreference(FlintAutosavePreference);
	const [defaultMode] = usePreference(FlintDefaultModePreference);
	const [readableLine] = usePreference(FlintReadableLinePreference);
	const [wikilinks] = usePreference(FlintWikilinksPreference);
	const [attachmentFolder] = usePreference(FlintAttachmentFolderPreference);
	const [templateFolder] = usePreference(FlintTemplateFolderPreference);
	const [trashMode] = usePreference(FlintTrashPreference);
	const [updateLinks] = usePreference(FlintUpdateLinksPreference);
	const [calloutsJson] = usePreference(FlintCalloutsPreference);
	const fontHold = useHeld(MyPreferences, { key: FlintFontSizePreference.name }, CURRENT);
	const proseHold = useHeld(MyPreferences, { key: FlintProseFontPreference.name }, CURRENT);
	const toggleAction = useAction();
	const toggleVim = useCallback(() => {
		void toggleAction.run((ctx) => setVimPref(!vimPref, ctx));
	}, [setVimPref, toggleAction, vimPref]);
	const toggleWrap = useCallback(() => {
		void toggleAction.run((ctx) => setWrapPref(!wrapPref, ctx));
	}, [setWrapPref, toggleAction, wrapPref]);
	return {
		vimMode: vimPref,
		autosave,
		defaultMode,
		lineWrap: wrapPref,
		readableLine,
		wikilinks,
		attachmentFolder,
		templateFolder,
		trashMode,
		updateLinks,
		customCallouts: useMemo(() => parseCustomCallouts(calloutsJson), [calloutsJson]),
		fontSize:
			fontHold.kind === "ready"
				? readPreferenceValue(FlintFontSizePreference, fontHold.held.data.current)
				: FlintFontSizePreference.default,
		proseFont:
			proseHold.kind === "ready"
				? readPreferenceValue(FlintProseFontPreference, proseHold.held.data.current)
				: FlintProseFontPreference.default,
		toggleVim,
		toggleWrap,
	};
}

interface RemoteConflictState {
	readonly remoteContent: string;
	readonly remoteSha256: string;
	readonly remoteMtimeMs: number;
	readonly ending: LineEnding;
}

interface PendingProperty {
	readonly input: PropertyInput;
	readonly target: string;
	readonly snapshot: FlintNoteSnapshot;
	readonly source: string;
	readonly epoch: number;
}

type Panel = "none" | "outline" | "backlinks" | "search";

function fileToBase64(file: Blob): Promise<string> {
	return file.arrayBuffer().then((buffer) => {
		const bytes = new Uint8Array(buffer);
		let binary = "";
		for (let i = 0; i < bytes.length; i += 0x8000) {
			binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		}
		return btoa(binary);
	});
}

// Standalone Files and other machines may open notes outside this conversation.
function indexFolderFor(path: string | undefined, conversationFolder: string | undefined) {
	if (!path || (conversationFolder && pathBelow(conversationFolder, path) !== undefined)) return conversationFolder;
	return folderOf(path) || undefined;
}

export function FlintFileViewer({
	file,
	onStatus,
	line,
	explicitMachine,
	explicitFolder: requestedFolder,
	onNavigateWorkspaceFile,
	onGuardChange,
	sendTarget,
	closeKey,
	vaultTools,
	vaultMenu,
}: FileViewerProps & {
	readonly explicitMachine?: MachineId | undefined;
	readonly explicitFolder?: string | undefined;
	readonly vaultMenu?: React.ReactNode;
	readonly vaultTools?: React.ReactNode;
	readonly closeKey?: string | undefined;
	readonly sendTarget?: SendTarget | undefined;
	readonly onGuardChange?: (guard: (() => boolean) | undefined) => void;
	readonly onNavigateWorkspaceFile?: (targetPath: string, resolvedMachine?: MachineId, targetLine?: number) => void;
}) {
	const rootRef = useRef<HTMLDivElement>(null);
	const propertiesRef = useRef<HTMLDivElement>(null);
	const { t } = useMessages(messages);
	const prefs = useFlintPreferences();
	const side = useSessionSide();
	const svcHold = useHeld(FlintService, {}, EMPTY_READ);
	const client = svcHold.kind === "ready" ? svcHold.held.plain : undefined;

	const [loaded, setLoaded] = useState<FlintNoteSnapshot | null>(null);
	const [ending, setEnding] = useState<LineEnding>("\n");
	const [draft, setDraft] = useState("");
	const [dirtyImmediate, setDirtyImmediate] = useState(false);
	const [loadedTarget, setLoadedTarget] = useState<string>();
	const target = JSON.stringify([file.path, explicitMachine, requestedFolder]);
	const vaultHold = useHeld(MyPreferences, { key: FlintVaultPreference.name }, CURRENT);
	const preference =
		vaultHold.kind === "ready" ? readPreferenceValue(FlintVaultPreference, vaultHold.held.data.current) : undefined;
	const configured =
		preference &&
		loaded &&
		preference.machine === loaded.machine &&
		pathBelow(preference.folder, loaded.path) !== undefined
			? preference
			: undefined;
	const exactFolder = configured !== undefined;
	const indexFolder = configured?.folder ?? indexFolderFor(loaded?.path, requestedFolder);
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
	const [chosenMode, setChosenMode] = useState<{ active: FlintMode; editing: Exclude<FlintMode, "reading"> }>();
	const mode = chosenMode?.active ?? (line ? "source" : prefs.defaultMode);
	const editingMode = mode === "reading" ? (chosenMode?.editing ?? "live") : mode;
	const readerRef = useRef<HTMLDivElement>(null);
	const modeFocus = useRef<"reading" | "editor" | "find" | null>(null);
	const [panel, setPanel] = useState<Panel>("none");
	const [backlinks, setBacklinks] = useState<{ path: string; line: number; snippet: string }[] | null>(null);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchHits, setSearchHits] = useState<{ path: string; line: number; snippet: string }[] | null>(null);
	const [missingLink, setMissingLink] = useState<Wikilink | null>(null);
	// An acknowledged write cannot be undone by closing its dialog or moving to a different note.
	const assetTarget = useMemo(
		() => ({ target, docEpoch, indexFolder, exactFolder }),
		[target, docEpoch, indexFolder, exactFolder],
	);
	const assetTargetRef = useRef<typeof assetTarget | null>(null);
	const assetTransfer = useRef<object | null>(null);
	const [assetBusy, setAssetBusy] = useState(false);
	const [crop, setCrop] = useState<{ request: FlintImageEditRequest; target: typeof assetTarget } | null>(null);
	const cropRequest = crop?.target === assetTarget ? crop.request : undefined;
	const cmHandleRef = useRef<FlintHandle>(null);
	const imageInputRef = useRef<HTMLInputElement>(null);
	const pickerInsertion = useRef<{ target: typeof assetTarget; insertion: FlintImageInsertion } | null>(null);
	const bindImageInput = useCallback((input: HTMLInputElement | null) => {
		imageInputRef.current = input;
		if (!input) return;
		const cancel = () => {
			pickerInsertion.current = null;
		};
		input.addEventListener("cancel", cancel);
		return () => {
			input.removeEventListener("cancel", cancel);
			imageInputRef.current = null;
			cancel();
		};
	}, []);
	const [manage, setManage] = useState(false);
	const [imageRevision, setImageRevision] = useState(0);
	const [indexRevision, setIndexRevision] = useState(0);
	const vaultKey = JSON.stringify([loaded?.machine, loaded?.path, indexFolder, exactFolder]);
	const [vaultResult, setVault] = useState<{ key: string; info: VaultInfo } | null>(null);
	const vault = vaultResult?.key === vaultKey ? vaultResult.info : null;
	const { t: graphText } = useMessages(graphMessages);
	const [, setLocalGraph] = usePageSlot(LocalGraphStartSlot, side?.area ?? "");
	const openLocalGraph = () => {
		if (!side || !vault || !loaded) return;
		const relative = pathBelow(vault.root, loaded.path);
		if (!relative?.length) return;
		setLocalGraph({ machine: loaded.machine, folder: vault.root, path: relative.join("/") });
		side.open(FlintGraphPane, undefined);
	};
	const explicitFolder = vault?.root ?? indexFolder;
	const [backlinksTruncated, setBacklinksTruncated] = useState(false);
	const draftRef = useRef("");
	draftRef.current = draft;
	const effectiveFilePath = loaded?.path ?? file.path;
	const [fileWorkspace, setFileWorkspace] = useState<WorkspaceId>();
	const workspace = useCallback(
		() => sendTarget?.session ?? fileWorkspace ?? PI_WORKSPACE,
		[fileWorkspace, sendTarget?.session],
	);

	useLayoutEffect(() => {
		assetTargetRef.current = assetTarget;
		return () => {
			assetTargetRef.current = null;
			pickerInsertion.current = null;
		};
	}, [assetTarget]);

	const runAssetTransfer = useCallback(
		async (action: (isCurrent: () => boolean) => Promise<void>) => {
			if (
				assetTransfer.current ||
				assetTargetRef.current !== assetTarget ||
				loadedTarget !== target ||
				draftProtection.current === "property"
			)
				return;
			const transfer = {};
			assetTransfer.current = transfer;
			setAssetBusy(true);
			const isCurrent = () => assetTransfer.current === transfer && assetTargetRef.current === assetTarget;
			try {
				await action(isCurrent);
			} finally {
				assetTransfer.current = null;
				setAssetBusy(false);
			}
		},
		[assetTarget, loadedTarget, target],
	);

	const loadAssetByPath = useCallback(
		async (path: string): Promise<FlintAsset | null> => {
			if (!client || !loaded?.machine) return null;
			return client.readAsset(
				{
					workspace: workspace(),
					machine: loaded.machine,
					...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
					path,
				},
				BACKGROUND_CONTEXT,
			);
		},
		[client, loaded?.machine, explicitFolder, workspace],
	);

	const loadImage = useMemo(() => {
		// Advancing this generation also changes ImageWidget equality. Late reads from
		// the previous generation can only fill its retired cache.
		void imageRevision;
		const cache = new LruQueryCache<FlintAsset>(32, 30_000);
		const requests = new Map<string, Promise<FlintAsset | null>>();
		return async (url: string) => {
			if (!client || !loaded?.machine) return null;
			const key = `${effectiveFilePath}\0${url}`;
			const cached = cache.get(key);
			if (cached) return cached;
			let request = requests.get(key);
			if (!request) {
				request = (async () => {
					const relative = resolveRelativeMarkdownImagePath(effectiveFilePath, url);
					if (relative) {
						const asset = await loadAssetByPath(relative).catch(() => null);
						if (asset) return asset;
					}
					// Obsidian resolves bare attachment names anywhere in the vault.
					const resolved = await client
						.resolveWikilink(
							{
								exactFolder,
								workspace: workspace(),
								machine: loaded.machine,
								...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
								note: url,
							},
							BACKGROUND_CONTEXT,
						)
						.catch(() => null);
					if (!resolved || resolved.kind !== "file") return null;
					return loadAssetByPath(resolved.resolvedPath).catch(() => null);
				})()
					.then((asset) => {
						if (asset) cache.set(key, asset);
						return asset;
					})
					.finally(() => requests.delete(key));
				requests.set(key, request);
			}
			return request;
		};
	}, [
		client,
		effectiveFilePath,
		loaded?.machine,
		explicitFolder,
		loadAssetByPath,
		workspace,
		imageRevision,
		exactFolder,
	]);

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
		if (assetTransfer.current) {
			setError(t("finishImageBeforeOpen"));
			return true;
		}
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

	const openResolved = useCallback(
		(path: string, machine: MachineId, targetLine: number | undefined, modKey: boolean) => {
			if (!modKey && assetTransfer.current && refuseReplacingFile()) return;
			if (onNavigateWorkspaceFile && !modKey) {
				onNavigateWorkspaceFile(path, machine, targetLine);
				return;
			}
			side?.open(FlintPane, { machine, path, line: targetLine }, modKey ? { focus: false } : { pending: true });
		},
		[onNavigateWorkspaceFile, refuseReplacingFile, side],
	);

	const navigateWikilink = useCallback(
		(link: Wikilink, modKey: boolean) => {
			if (!client || !loaded?.machine) return;
			if (!link.note) {
				if (link.heading) cmHandleRef.current?.jumpToHeading(link.heading);
				return;
			}
			if (!modKey && !onNavigateWorkspaceFile && refuseReplacingFile()) return;
			void (async () => {
				try {
					const resolved = await client.resolveWikilink(
						{
							exactFolder,
							workspace: workspace(),
							machine: loaded.machine,
							...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
							note: link.note,
						},
						BACKGROUND_CONTEXT,
					);
					if (resolved.kind === "missing") {
						setMissingLink(link);
						return;
					}
					if (resolved.kind === "directory") {
						side?.open(FilesPane, { spot: { machine: resolved.machine, path: resolved.resolvedPath } });
						return;
					}
					let targetLine: number | undefined;
					if (link.heading) {
						const snap = await client
							.readNote(
								{ workspace: workspace(), machine: resolved.machine, path: resolved.resolvedPath },
								BACKGROUND_CONTEXT,
							)
							.catch(() => null);
						if (snap) {
							const slug = slugifyMarkdownHeading(link.heading);
							targetLine = extractOutline(snap.content).find(
								(h) => slugifyMarkdownHeading(h.text) === slug,
							)?.line;
						}
					}
					if (resolved.resolvedPath === effectiveFilePath && targetLine) {
						cmHandleRef.current?.jumpToLine(targetLine);
						return;
					}
					openResolved(resolved.resolvedPath, resolved.machine, targetLine, modKey);
				} catch (err) {
					setError(err instanceof Error ? err.message : String(err));
				}
			})();
		},
		[
			client,
			loaded?.machine,
			explicitFolder,
			exactFolder,
			workspace,
			refuseReplacingFile,
			onNavigateWorkspaceFile,
			side,
			openResolved,
			effectiveFilePath,
		],
	);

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
			if (!client) return;
			if (!modKey && !onNavigateWorkspaceFile && refuseReplacingFile()) return;
			void (async () => {
				try {
					const resolved = await client.resolveTarget(
						{
							workspace: workspace(),
							...(loaded?.machine ? { machine: loaded.machine } : {}),
							...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
							path: parsed.path,
						},
						BACKGROUND_CONTEXT,
					);
					if (resolved.kind === "directory") {
						side?.open(FilesPane, { spot: { machine: resolved.machine, path: resolved.resolvedPath } });
						return;
					}
					if (/\.(?:md|markdown|mdx)$/i.test(resolved.resolvedPath)) {
						openResolved(resolved.resolvedPath, resolved.machine, parsed.line, modKey);
					} else {
						side?.open(
							FilePane,
							{ machine: resolved.machine, path: resolved.resolvedPath },
							modKey ? { focus: false } : { pending: true },
						);
					}
				} catch (err) {
					setError(err instanceof Error ? err.message : String(err));
				}
			})();
		},
		[
			client,
			effectiveFilePath,
			explicitFolder,
			loaded?.machine,
			workspace,
			refuseReplacingFile,
			onNavigateWorkspaceFile,
			side,
			openResolved,
		],
	);

	useEffect(() => {
		const el = rootRef.current;
		if (!el) return;
		const onCustomLink = (ev: Event) => {
			const custom = ev as CustomEvent<{ rawUrl?: string; modKey?: boolean }>;
			if (custom.detail?.rawUrl) navigateRelativeLink(custom.detail.rawUrl, custom.detail.modKey === true);
		};
		el.addEventListener("rcarmo-flint-link", onCustomLink);
		return () => el.removeEventListener("rcarmo-flint-link", onCustomLink);
	}, [navigateRelativeLink]);

	const handlers: FlintLivePreviewHandlers = useMemo(
		() => ({
			onWikilink: navigateWikilink,
			onTag: (tag) => {
				setPanel("search");
				setSearchQuery(`#${tag}`);
			},
			onImageEdit: (request) => {
				if (
					!assetTransfer.current &&
					draftProtection.current !== "saving" &&
					draftProtection.current !== "property"
				)
					setCrop({ request, target: assetTarget });
			},
			customCallouts: prefs.customCallouts,
			footnoteText: (id) => footnoteDefinitions(draftRef.current).get(id)?.text ?? null,
			onFootnote: (id, fromDefinition) => {
				const text = draftRef.current;
				if (fromDefinition) {
					const ref = parseFootnoteRefs(text).find((candidate) => !candidate.definition && candidate.id === id);
					if (ref) {
						const line = text.slice(0, ref.from).split("\n").length;
						cmHandleRef.current?.jumpToLine(line);
					}
				} else {
					const definition = footnoteDefinitions(text).get(id);
					if (definition) cmHandleRef.current?.jumpToLine(definition.line);
				}
			},
			loadEmbed: async (link, chain) => {
				if (!client || !loaded?.machine) return null;
				if (chain.length >= 3) {
					return { title: link.display, markdown: "_Embed depth limit reached._", path: "" };
				}
				const resolved = await client.resolveWikilink(
					{
						exactFolder,
						workspace: workspace(),
						machine: loaded.machine,
						...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
						note: link.note,
					},
					BACKGROUND_CONTEXT,
				);
				if (resolved.kind !== "file") return null;
				if (chain.includes(resolved.resolvedPath) || resolved.resolvedPath === effectiveFilePath) {
					return {
						title: noteTitleFromPath(resolved.resolvedPath),
						markdown: "_Circular embed._",
						path: resolved.resolvedPath,
					};
				}
				const snap = await client.readNote(
					{ workspace: workspace(), machine: resolved.machine, path: resolved.resolvedPath },
					BACKGROUND_CONTEXT,
				);
				const slice = sliceTransclusion(toBufferText(snap.content), {
					heading: link.heading,
					blockId: link.blockId,
				});
				return {
					title: noteTitleFromPath(resolved.resolvedPath),
					markdown: slice.found ? slice.markdown : "_Embedded section not found._",
					path: resolved.resolvedPath,
				};
			},
		}),
		[
			navigateWikilink,
			client,
			loaded?.machine,
			explicitFolder,
			exactFolder,
			workspace,
			prefs.customCallouts,
			effectiveFilePath,
			assetTarget,
		],
	);

	const snapshotRef = useRef(loaded);
	snapshotRef.current = loaded;
	const blockedTarget =
		loadedTarget !== undefined &&
		loadedTarget !== target &&
		(pending !== null || busy || assetBusy || dirtyImmediate || draft !== loaded?.content);
	useEffect(() => {
		if (blockedTarget || svcHold.kind === "loading" || draftProtection.current || assetTransfer.current) return;
		let cancelled = false;
		if (!snapshotRef.current) onStatus({ kind: "loading" });
		const canLoad = () => {
			if (cancelled) return false;
			if (!draftProtection.current && !assetTransfer.current) return true;
			onStatus({ kind: "shown" });
			return false;
		};
		const load = async () => {
			const binding = explicitMachine
				? {
						machine: explicitMachine,
						workspace:
							sendTarget?.session ??
							(rootRef.current?.closest<HTMLElement>("[data-coding-session]")?.dataset.codingSession as
								| WorkspaceId
								| undefined),
					}
				: filePaneTarget(rootRef.current, file.path);
			if (client && binding?.workspace) {
				try {
					const snap = await client.readNote(
						{
							workspace: binding.workspace,
							machine: binding.machine,
							...(requestedFolder !== undefined ? { folder: requestedFolder } : {}),
							path: file.path,
						},
						BACKGROUND_CONTEXT,
					);
					if (!canLoad()) return;
					if (snap.machine !== binding.machine) throw new Error(t("vaultUnavailable"));
					setFileWorkspace(binding.workspace);
					// Files can publish another handle after our own write. Never reseed a
					// mounted editor for the same revision: it owns selection, scroll and undo.
					const previous = snapshotRef.current;
					if (
						previous?.machine === snap.machine &&
						previous.path === snap.path &&
						previous.sha256 === snap.sha256
					) {
						if (previous.writable !== snap.writable) setLoaded({ ...previous, writable: snap.writable });
						setLoadedTarget(target);
						onStatus({ kind: "shown" });
						return;
					}
					setEnding(dominantLineEnding(snap.content));
					const buffer = toBufferText(snap.content);
					setLoadedTarget(target);
					setLoaded({ ...snap, content: buffer });
					setDraft(buffer);
					setDirtyImmediate(false);
					setConflict(null);
					setError(undefined);
					setDocEpoch((n) => n + 1);
					onStatus({ kind: "shown" });
					return;
				} catch (err) {
					if (!canLoad()) return;
					onStatus({ kind: "failed", text: err instanceof Error ? err.message : String(err) });
					return;
				}
			}
			try {
				const text = await file.text(BACKGROUND_CONTEXT);
				if (!canLoad()) return;
				if (text === undefined) {
					onStatus({ kind: "failed", text: "Note cannot be displayed as UTF-8 text." });
					return;
				}
				setEnding(dominantLineEnding(text));
				const buffer = toBufferText(text);
				setLoadedTarget(target);
				setLoaded({
					machine: "readonly" as MachineId,
					path: file.path,
					content: buffer,
					size: file.size,
					mtimeMs: 0,
					sha256: "readonly",
					writable: false,
				});
				setDraft(buffer);
				setDirtyImmediate(false);
				setDocEpoch((n) => n + 1);
				onStatus({ kind: "shown" });
			} catch (err) {
				if (canLoad()) onStatus({ kind: "failed", text: err instanceof Error ? err.message : String(err) });
			}
		};
		void load();
		return () => {
			cancelled = true;
		};
	}, [
		client,
		requestedFolder,
		explicitMachine,
		file,
		onStatus,
		svcHold.kind,
		target,
		blockedTarget,
		sendTarget?.session,
		t,
	]);

	// Vault index (#353): completion notes/aliases, tags, property registry.
	useEffect(() => {
		void indexRevision;
		setVault(null);
		if (!client || !loaded?.machine || !fileWorkspace) return;
		let cancelled = false;
		void client
			.vaultIndex(
				{
					workspace: workspace(),
					machine: loaded.machine,
					...(indexFolder !== undefined ? { folder: indexFolder } : {}),
					notePath: effectiveFilePath,
					exactFolder,
				},
				BACKGROUND_CONTEXT,
			)
			.then((index) => {
				if (cancelled || index.machine !== loaded.machine) return;
				setVault({ key: vaultKey, info: index });
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [
		client,
		loaded?.machine,
		indexFolder,
		workspace,
		effectiveFilePath,
		indexRevision,
		fileWorkspace,
		exactFolder,
		vaultKey,
	]);

	const dirty = loaded !== null && (draft !== loaded.content || dirtyImmediate);
	const shown = usePaneShown();
	const protection = pending ? "property" : busy ? "saving" : dirty ? "dirty" : null;
	const blocked = protection !== null || assetBusy;
	usePaneCloseProtection(FlintPane.part, closeKey, blocked);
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

	const chooseMode = (next: FlintMode) => {
		if (next === "reading") setDraft(cmHandleRef.current?.documentText() ?? draftRef.current);
		setChosenMode({ active: next, editing: next === "reading" ? editingMode : next });
	};

	const openFind = () => {
		if (mode !== "reading") {
			cmHandleRef.current?.openFind();
		} else if (!refusePending() && !assetTransfer.current) {
			modeFocus.current = "find";
			chooseMode("source");
		}
	};

	useLayoutEffect(() => {
		if (mode === "reading") {
			if (modeFocus.current === "reading") readerRef.current?.focus({ preventScroll: true });
		} else if (modeFocus.current === "find") cmHandleRef.current?.openFind();
		else if (modeFocus.current === "editor") cmHandleRef.current?.focus();
		modeFocus.current = null;
	}, [mode]);

	const cancelProperty = () => {
		setPending(null);
		setPropertyError(undefined);
		setPropertyBoundary(undefined);
	};

	const applyPropertyEdit = useCallback(
		(edit: FrontmatterEdit): boolean => {
			const current = cmHandleRef.current?.documentText() ?? draft;
			const result = applyFrontmatterEdit(current, edit);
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
			if (result.markdown !== current) {
				cmHandleRef.current?.replaceDocument(result.markdown);
				setDraft(result.markdown);
				setDirtyImmediate(true);
				setJustSaved(false);
			}
			return true;
		},
		[draft, t],
	);

	const applyProperty = (edit: FrontmatterEdit | null): boolean => {
		if (
			!pending ||
			!client ||
			!loaded?.writable ||
			busy ||
			pending.target !== target ||
			loadedTarget !== target ||
			pending.snapshot !== loaded ||
			pending.epoch !== docEpoch
		) {
			setPropertyError(t("frontmatterStale"));
			return false;
		}
		if ((cmHandleRef.current?.documentText() ?? draft) !== pending.source) {
			setPropertyError(t("frontmatterStale"));
			return false;
		}
		if (edit && !applyPropertyEdit(edit)) return false;
		cancelProperty();
		return true;
	};

	const saveBuffer = useCallback(
		async (force = false) => {
			if (refusePending()) return;
			if (!client || !loaded || !loaded.writable || busy || assetTransfer.current) return;
			const content = cmHandleRef.current?.documentText() ?? draft;
			if (content === loaded.content && !force) {
				setDirtyImmediate(false);
				return;
			}
			setBusy(true);
			setError(undefined);
			try {
				const res = await client.saveNote(
					{
						workspace: workspace(),
						machine: loaded.machine,
						path: loaded.path,
						content: fromBufferText(content, ending),
						expectedSha256: force && conflict ? conflict.remoteSha256 : loaded.sha256,
					},
					BACKGROUND_CONTEXT,
				);
				if (!res.ok) {
					setConflict({
						remoteContent: toBufferText(res.remoteContent),
						remoteSha256: res.remoteSha256,
						remoteMtimeMs: res.remoteMtimeMs,
						ending: dominantLineEnding(res.remoteContent),
					});
					return;
				}
				setConflict(null);
				setLoaded({ ...loaded, content, size: res.size, mtimeMs: res.mtimeMs, sha256: res.sha256 });
				const current = cmHandleRef.current?.documentText() ?? draftRef.current;
				if (current === content) {
					setDraft(content);
					setDirtyImmediate(false);
					setJustSaved(true);
				} else {
					// Typed during the save: keep the newer draft, still dirty.
					setDraft(current);
					setDirtyImmediate(true);
				}
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				setBusy(false);
			}
		},
		[busy, client, conflict, draft, loaded, refusePending, workspace, ending],
	);

	// Autosave: Obsidian writes continuously; Flint debounces and the server
	// still refuses to overwrite a changed file.
	useEffect(() => {
		void draft;
		if (!prefs.autosave || !dirty || !loaded?.writable || pending || conflict || busy || assetBusy) return;
		const timer = setTimeout(() => void saveBuffer(false), 1500);
		return () => clearTimeout(timer);
	}, [prefs.autosave, dirty, draft, loaded?.writable, pending, conflict, busy, assetBusy, saveBuffer]);

	const handleReloadRemote = () => {
		if (refusePending() || !loaded || !conflict || busy || assetTransfer.current) return;
		setEnding(conflict.ending);
		setLoaded({
			...loaded,
			content: conflict.remoteContent,
			sha256: conflict.remoteSha256,
			mtimeMs: conflict.remoteMtimeMs,
			size: new TextEncoder().encode(conflict.remoteContent).byteLength,
		});
		setDraft(conflict.remoteContent);
		setDirtyImmediate(false);
		setConflict(null);
		cmHandleRef.current?.replaceDocument(conflict.remoteContent);
	};

	const handleRevert = () => {
		if (refusePending() || !loaded || busy || assetTransfer.current) return;
		setDraft(loaded.content);
		setDirtyImmediate(false);
		setConflict(null);
		cmHandleRef.current?.replaceDocument(loaded.content);
	};

	const insertImageFiles = useCallback(
		async (files: readonly File[], insertion: FlintImageInsertion | undefined) => {
			if (assetTransfer.current) {
				setError(t("imageTransferInProgress"));
				return;
			}
			if (
				!client ||
				!loaded?.writable ||
				!loaded.machine ||
				mode === "reading" ||
				pending ||
				cropRequest ||
				loadedTarget !== target ||
				!insertion?.isCurrent()
			) {
				setError(t("imageNotSaved"));
				return;
			}
			await runAssetTransfer(async (isCurrent) => {
				setError(undefined);
				let inserted = 0;
				try {
					const noteFolder = folderOf(effectiveFilePath);
					const sub = prefs.attachmentFolder.trim().replace(/^\/+|\/+$/g, "");
					const destFolder = sub ? `${noteFolder}/${sub}` : noteFolder;
					const existing = await client
						.listFolder(
							{ workspace: workspace(), machine: loaded.machine, path: destFolder || "." },
							BACKGROUND_CONTEXT,
						)
						.catch(() => null);
					const taken = new Set(existing?.entries.map((e) => e.name) ?? []);
					for (const file of files) {
						const base64 = await fileToBase64(file);
						if (!isCurrent()) return;
						if (!insertion.isCurrent()) {
							setError(inserted ? t("noMoreImagesSaved") : t("imageNotSaved"));
							return;
						}
						const name = uniqueFileName(attachmentFileName(file.name, new Date()), taken);
						taken.add(name);
						const path = destFolder ? `${destFolder}/${name}` : name;
						const written = await client.writeAsset(
							{
								workspace: workspace(),
								machine: loaded.machine,
								path,
								folder: explicitFolder ?? noteFolder,
								exactFolder,
								base64,
							},
							BACKGROUND_CONTEXT,
						);
						if (!isCurrent()) return;
						const insert = prefs.wikilinks
							? `![[${sub ? `${sub}/` : ""}${name}]]\n`
							: `![${name.replace(/\.[^.]+$/, "")}](${encodeURI(sub ? `${sub}/${name}` : name)})\n`;
						setIndexRevision((n) => n + 1);
						if (!insertion.insert(insert)) {
							setError(t("imageSavedNotInserted", written.path));
							return;
						}
						inserted++;
					}
				} catch (err) {
					if (!isCurrent()) return;
					const message = err instanceof Error ? err.message : String(err);
					setError(inserted > 0 ? `${inserted} image(s) inserted; then: ${message}` : message);
				}
			});
		},
		[
			client,
			loaded,
			effectiveFilePath,
			explicitFolder,
			exactFolder,
			prefs.attachmentFolder,
			prefs.wikilinks,
			workspace,
			mode,
			pending,
			cropRequest,
			loadedTarget,
			target,
			t,
			runAssetTransfer,
		],
	);

	const createMissingNote = useCallback(async () => {
		if (!client || !loaded?.machine || !missingLink) return;
		try {
			const name = /\.[A-Za-z0-9]{1,8}$/.test(missingLink.note) ? missingLink.note : `${missingLink.note}.md`;
			const snap = await client.createNote(
				{
					exactFolder,
					workspace: workspace(),
					machine: loaded.machine,
					...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
					path: name,
					content: `# ${noteTitleFromPath(name)}\n`,
				},
				BACKGROUND_CONTEXT,
			);
			setMissingLink(null);
			openResolved(snap.path, snap.machine, undefined, false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [client, loaded?.machine, missingLink, explicitFolder, exactFolder, workspace, openResolved]);

	useEffect(() => {
		if (panel !== "backlinks" || !client || !loaded?.machine) return;
		let cancelled = false;
		setBacklinks(null);
		void client
			.backlinks(
				{
					exactFolder,
					workspace: workspace(),
					machine: loaded.machine,
					...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
					path: effectiveFilePath,
					limit: 200,
				},
				BACKGROUND_CONTEXT,
			)
			.then((res) => {
				if (!cancelled) {
					setBacklinks(res.hits);
					setBacklinksTruncated(res.truncated);
				}
			})
			.catch(() => {
				if (!cancelled) setBacklinks([]);
			});
		return () => {
			cancelled = true;
		};
	}, [panel, client, loaded?.machine, explicitFolder, exactFolder, workspace, effectiveFilePath]);

	useEffect(() => {
		if (panel !== "search" || !client || !loaded?.machine || searchQuery.trim().length < 2) return;
		let cancelled = false;
		const timer = setTimeout(() => {
			void client
				.searchNotes(
					{
						exactFolder,
						workspace: workspace(),
						machine: loaded.machine,
						...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
						query: searchQuery.trim(),
						limit: 100,
					},
					BACKGROUND_CONTEXT,
				)
				.then((res) => {
					if (!cancelled) setSearchHits(res.hits);
				})
				.catch(() => {
					if (!cancelled) setSearchHits([]);
				});
		}, 300);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [panel, searchQuery, client, loaded?.machine, explicitFolder, exactFolder, workspace]);

	const live = editingMode === "live";
	const hasFence = /^\s*(?:---|\+\+\+|%(?:YAML|TAG))/.test(draft);
	const parsedFrontmatter = useMemo(
		() => (hasFence && mode !== "source" ? parseMarkdownFrontmatter(draft) : null),
		[draft, hasFence, mode],
	);
	const outline = useMemo(() => (panel === "outline" ? extractOutline(draft) : []), [panel, draft]);
	const counts = useMemo(() => countWords(draft), [draft]);

	const registryKinds = useMemo(() => {
		const kinds: Record<string, ReturnType<typeof obsidianTypeToKind>> = {};
		for (const { key, kind } of vault?.inferredTypes ?? []) {
			if (
				kind === "text" ||
				kind === "number" ||
				kind === "checkbox" ||
				kind === "date" ||
				kind === "datetime" ||
				kind === "tags" ||
				kind === "list" ||
				kind === "link"
			)
				kinds[key] = kind;
		}
		for (const { key, type } of vault?.propertyTypes ?? []) kinds[key] = obsidianTypeToKind(type);
		return kinds;
	}, [vault]);
	const cssClasses = useMemo(() => {
		const entry = parsedFrontmatter?.entries.find(
			(candidate) => candidate.key === "cssclasses" || candidate.key === "cssclass",
		);
		const values = entry ? (Array.isArray(entry.value) ? entry.value : [entry.value]) : [];
		return sanitiseCssClasses(values);
	}, [parsedFrontmatter]);

	const properties =
		loaded && mode !== "source" ? (
			<EditableFrontmatterProperties
				t={t}
				errors={[propertyError, propertyBoundary].filter((text): text is string => text !== undefined)}
				markdown={hasFence ? (parsedFrontmatter?.rawBlock ?? draft) : ""}
				onApply={applyProperty}
				onBegin={(input) => {
					if (
						!pending &&
						client &&
						loaded.writable &&
						!busy &&
						!assetTransfer.current &&
						loadedTarget === target
					) {
						chooseMode(mode);
						setPending({
							input,
							target,
							snapshot: loaded,
							source: cmHandleRef.current?.documentText() ?? draft,
							epoch: docEpoch,
						});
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
				registryKinds={registryKinds}
				renderActions={(entry) => (
					<Menu.Root>
						<Menu.Trigger
							render={
								<IconButton
									density="compact"
									hierarchy="tertiary"
									disabled={busy}
									aria-label={t("propertyActions", entry.key)}
									className={styles.propertyActions}
								/>
							}
						>
							<MoreHorizIcon />
						</Menu.Trigger>
						<Menu.Portal>
							<Menu.Positioner align="end">
								<Menu.Popup>
									{([-1, 1] as const).map((direction) => (
										<Menu.Item
											key={direction}
											onClick={() => {
												if (!pending && !busy && !assetTransfer.current)
													applyPropertyEdit({ type: "move", key: entry.key, direction });
											}}
										>
											{direction === -1 ? t("moveUp") : t("moveDown")}
										</Menu.Item>
									))}
									<Menu.Group>
										<Menu.GroupLabel>{t("frontmatterPropertyType")}</Menu.GroupLabel>
										{(
											[
												["text", "frontmatterTypeText"],
												["number", "frontmatterTypeNumber"],
												["checkbox", "frontmatterTypeCheckbox"],
												["date", "frontmatterTypeDate"],
												["datetime", "frontmatterTypeDatetime"],
												["tags", "frontmatterTypeTags"],
												["list", "frontmatterTypeList"],
											] as const
										).map(([kind, label]) => (
											<Menu.Item
												key={kind}
												role="menuitemradio"
												aria-checked={entry.kind === kind}
												icon={entry.kind === kind ? <CheckIcon /> : <span />}
												onClick={() => {
													const key = entry.key;
													if (
														!client ||
														!loaded.writable ||
														busy ||
														pending ||
														kind === entry.kind ||
														!applyPropertyEdit({ type: "convert", key, kind })
													)
														return;
													const type = kindToObsidianType(key, kind);
													if (!type) return;
													void client
														.setPropertyType(
															{
																exactFolder,
																workspace: workspace(),
																machine: loaded.machine,
																...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
																key,
																type,
															},
															BACKGROUND_CONTEXT,
														)
														.then((res) => {
															if (!res.ok) setError(t("propertyTypeNotPersisted", res.error ?? ""));
															else setIndexRevision((n) => n + 1);
														})
														.catch((err) => setError(err instanceof Error ? err.message : String(err)));
												}}
											>
												{t(label)}
											</Menu.Item>
										))}
									</Menu.Group>
								</Menu.Popup>
							</Menu.Positioner>
						</Menu.Portal>
					</Menu.Root>
				)}
				disabled={busy}
				pending={pending?.input ?? null}
				writable={Boolean(client) && loaded.writable && loadedTarget === target}
			/>
		) : null;

	const statusBar = loaded && (
		<Stack direction="row" align="center" wrap="wrap" gap="small" className={styles.footer}>
			<Stack direction="row" gap="small" align="center" wrap="wrap" className={styles.metaCluster}>
				<span className={styles.cursorPos} data-flint-cursor="">
					{t("cursorPosition", cursor.line, cursor.col)}
				</span>
				<span className={styles.cursorPos} data-flint-word-count="">
					{t("wordCount", counts.words)} · {t("characterCount", counts.characters)}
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
					data-flint-status={!loaded.writable ? "readonly" : dirty ? "dirty" : "clean"}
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
				owner="flint"
				t={t}
				lineWrap={prefs.lineWrap}
				vimMode={prefs.vimMode}
				toggleWrap={prefs.toggleWrap}
				toggleVim={prefs.toggleVim}
				findLabel={mode === "reading" ? t("findInSource") : undefined}
				onFind={openFind}
			/>
		</Stack>
	);

	// Reading-mode transclusion: expand note embeds (depth/cycle protected)
	// into the Markdown handed to the host renderer.
	const [readingText, setReadingText] = useState<string | null>(null);
	useEffect(() => {
		if (mode !== "reading" || !client || !loaded?.machine) {
			setReadingText(null);
			return;
		}
		let cancelled = false;
		const expand = async (markdown: string, chain: readonly string[], depth: number): Promise<string> => {
			const embeds = parseWikilinks(markdown).filter((link) => link.embed && !isImageTarget(link.note));
			if (embeds.length === 0 || depth >= 3) return markdown;
			let out = markdown;
			// Replace from the end so offsets stay valid.
			for (const link of [...embeds].reverse()) {
				let replacement = `> [!note] [${link.display}](#flint-wiki:${encodeURIComponent(link.target)})`;
				try {
					const resolved = await client.resolveWikilink(
						{
							exactFolder,
							workspace: workspace(),
							machine: loaded.machine,
							...(explicitFolder !== undefined ? { folder: explicitFolder } : {}),
							note: link.note,
						},
						BACKGROUND_CONTEXT,
					);
					if (resolved.kind === "file" && !chain.includes(resolved.resolvedPath)) {
						const snap = await client.readNote(
							{ workspace: workspace(), machine: resolved.machine, path: resolved.resolvedPath },
							BACKGROUND_CONTEXT,
						);
						const slice = sliceTransclusion(toBufferText(snap.content), {
							heading: link.heading,
							blockId: link.blockId,
						});
						if (slice.found) {
							const nested = await expand(slice.markdown, [...chain, resolved.resolvedPath], depth + 1);
							replacement = `> [!note] [${noteTitleFromPath(resolved.resolvedPath)}](#flint-wiki:${encodeURIComponent(link.target)})\n\n${nested}`;
						}
					} else if (resolved.kind === "file") {
						replacement = `> [!warning] Circular embed: ${link.display}`;
					}
				} catch {
					// Keep the link callout fallback.
				}
				out = out.slice(0, link.from) + replacement + out.slice(link.to);
			}
			return out;
		};
		void expand(draft, [effectiveFilePath], 0).then((expanded) => {
			if (!cancelled) setReadingText(expanded);
		});
		return () => {
			cancelled = true;
		};
	}, [mode, draft, client, loaded?.machine, explicitFolder, exactFolder, workspace, effectiveFilePath]);

	const currentHeading = outline.findLast((heading) => heading.line <= cursor.line);
	const sidePanel =
		panel === "none" ? null : (
			<aside className={styles.sidePanel} data-flint-panel={panel}>
				<Stack direction="row" align="center" style={{ justifyContent: "space-between" }}>
					<strong>
						{t(panel === "outline" ? "outlineButton" : panel === "search" ? "searchVault" : "backlinksButton")}
					</strong>
					<IconButton
						aria-label={t("closePanel")}
						density="compact"
						hierarchy="tertiary"
						onClick={() => {
							setPanel("none");
							cmHandleRef.current?.focus();
						}}
					>
						<CloseSmallIcon />
					</IconButton>
				</Stack>
				{vault?.truncated && <RowNote>{t("indexTruncated")}</RowNote>}
				{panel === "outline" &&
					(outline.length === 0 ? (
						<RowNote>{t("outlineEmpty")}</RowNote>
					) : (
						outline.map((heading) => (
							<Button
								key={`${heading.line}-${heading.text}`}
								className={styles.outlineItem}
								aria-label={t("outlineLevel", heading.level, heading.text)}
								aria-current={heading === currentHeading ? "location" : undefined}
								style={{ paddingInlineStart: `${heading.level * 0.55}em` }}
								density="compact"
								hierarchy={heading === currentHeading ? "secondary" : "tertiary"}
								onClick={() => {
									if (refusePending()) return;
									if (mode === "reading") chooseMode(editingMode);
									requestAnimationFrame(() => cmHandleRef.current?.jumpToLine(heading.line));
								}}
								type="button"
							>
								<span className={styles.headingLevel}>H{heading.level}</span>
								<span>{heading.text}</span>
							</Button>
						))
					))}
				{panel === "backlinks" && backlinksTruncated && <RowNote>{t("backlinksTruncated")}</RowNote>}
				{panel === "backlinks" &&
					(backlinks === null ? (
						<RowNote>{t("backlinksLoading")}</RowNote>
					) : backlinks.length === 0 ? (
						<RowNote>{t("backlinksEmpty")}</RowNote>
					) : (
						backlinks.map((hit) => (
							<button
								key={`${hit.path}:${hit.line}`}
								className={styles.searchHit}
								onClick={() => loaded && openResolved(hit.path, loaded.machine, hit.line, false)}
								type="button"
							>
								{noteTitleFromPath(hit.path)}
								<span className={styles.searchSnippet}>{hit.snippet}</span>
							</button>
						))
					))}
				{panel === "search" && (
					<>
						<Input
							aria-label={t("searchVaultPlaceholder")}
							autoComplete="off"
							onValueChange={setSearchQuery}
							placeholder={t("searchVaultPlaceholder")}
							value={searchQuery}
						/>
						{searchHits !== null && searchHits.length === 0 && <RowNote>{t("searchVaultEmpty")}</RowNote>}
						{(searchHits ?? []).map((hit) => (
							<button
								key={`${hit.path}:${hit.line}`}
								className={styles.searchHit}
								onClick={() => loaded && openResolved(hit.path, loaded.machine, hit.line, false)}
								type="button"
							>
								{noteTitleFromPath(hit.path)}
								<span className={styles.searchSnippet}>{hit.snippet}</span>
							</button>
						))}
					</>
				)}
			</aside>
		);

	const tableInsertAvailable = Boolean(
		loaded?.writable &&
			loadedTarget === target &&
			mode !== "reading" &&
			!pending &&
			!busy &&
			!assetBusy &&
			!cropRequest,
	);
	const canInsertTable = useCallback(
		() =>
			tableInsertAvailable &&
			assetTargetRef.current === assetTarget &&
			!assetTransfer.current &&
			!pickerInsertion.current,
		[assetTarget, tableInsertAvailable],
	);

	const commandOptions = useMemo(() => {
		const notes = new Set<string>();
		const headings = new Map<string, readonly string[]>();
		const paths: string[] = [];
		for (const entry of vault?.entries ?? []) {
			const path = relativePathFrom(vault!.root, entry.path).replace(/\.(?:md|markdown|mdx|mdown|mkd)$/i, "");
			paths.push(relativePathFrom(folderOf(effectiveFilePath), entry.path));
			for (const name of [path, ...entry.aliases]) notes.add(name);
			for (const name of [path, entry.title, ...entry.aliases]) headings.set(name.toLowerCase(), entry.headings);
		}
		const attachments = vault?.attachments ?? [];
		const images = attachments
			.filter(isImageTarget)
			.map((path) => relativePathFrom(folderOf(effectiveFilePath), path));
		const links = [...notes];
		const embeds = [...links, ...attachments.map((path) => relativePathFrom(vault!.root, path))];
		return {
			wikilinks: prefs.wikilinks,
			sources: {
				notes: (embed: boolean) => (embed ? embeds : links),
				headings: (note: string) =>
					note
						? (headings.get(note.toLowerCase()) ?? [])
						: extractOutline(cmHandleRef.current?.documentText() ?? draftRef.current).map((h) => h.text),
				files: (image: boolean) =>
					image
						? images
						: [...paths, ...attachments.map((path) => relativePathFrom(folderOf(effectiveFilePath), path))],
				tags: () => [...new Set([...(vault?.tags ?? []), ...collectTags(draftRef.current)])],
			},
			onInsertImage: () => imageInputRef.current?.click(),
		};
	}, [prefs.wikilinks, vault, effectiveFilePath]);
	const readingComponents = useMemo(
		() => ({
			link: ({ children, target }: { children?: React.ReactNode; target?: unknown }) => {
				const raw =
					target && typeof target === "object" && "raw" in target
						? String((target as { raw?: unknown }).raw ?? "")
						: target && typeof target === "object" && "href" in target
							? String((target as { href?: unknown }).href ?? "")
							: "";
				if (raw.startsWith("#flint-wiki:")) {
					const note = decodeURIComponent(raw.slice("#flint-wiki:".length));
					const hash = note.indexOf("#");
					return (
						<a
							href={raw}
							onClick={(event) => {
								event.preventDefault();
								navigateWikilink(
									{
										from: 0,
										to: 0,
										embed: false,
										target: note,
										note: hash >= 0 ? note.slice(0, hash) : note,
										heading: hash >= 0 ? note.slice(hash + 1) : undefined,
										blockId: undefined,
										alias: undefined,
										width: undefined,
										height: undefined,
										display: note,
									},
									event.metaKey || event.ctrlKey,
								);
							}}
						>
							{children}
						</a>
					);
				}
				if (raw.startsWith("#flint-tag:")) {
					return (
						<a
							href={raw}
							onClick={(event) => {
								event.preventDefault();
								setPanel("search");
								setSearchQuery(`#${decodeURIComponent(raw.slice("#flint-tag:".length))}`);
							}}
						>
							{children}
						</a>
					);
				}
				return (
					<a
						href={raw || "#"}
						onClick={(event) => {
							if (/^https?:/i.test(raw)) return;
							event.preventDefault();
							if (raw.startsWith("#")) {
								const slug = slugifyMarkdownHeading(decodeURIComponent(raw.slice(1)));
								const heading = rootRef.current?.querySelectorAll(
									"[data-flint-reading] h1, [data-flint-reading] h2, [data-flint-reading] h3, [data-flint-reading] h4, [data-flint-reading] h5, [data-flint-reading] h6",
								);
								for (const el of heading ?? []) {
									if (slugifyMarkdownHeading(el.textContent ?? "") === slug) {
										el.scrollIntoView({ block: "start" });
										break;
									}
								}
								return;
							}
							navigateRelativeLink(raw, event.metaKey || event.ctrlKey);
						}}
						rel="noopener noreferrer"
						target={/^https?:/i.test(raw) ? "_blank" : undefined}
					>
						{children}
					</a>
				);
			},
			image: ({ alt, src }: { alt: string; src: unknown }) => (
				<ReadingImage alt={alt} loadImage={loadImage} src={String(src)} />
			),
		}),
		[loadImage, navigateRelativeLink, navigateWikilink],
	);

	return (
		<div
			className={styles.view}
			data-flint-viewer={file.path}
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
				if (!event.ctrlKey && !event.metaKey) return;
				if (mode === "reading" && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
					event.preventDefault();
					event.stopPropagation();
					openFind();
				}
				if (event.shiftKey && event.key.toLowerCase() === "e") {
					event.preventDefault();
					if (refusePending() || assetTransfer.current) return;
					const path = event.nativeEvent.composedPath();
					if (mode === "reading" && readerRef.current && path.includes(readerRef.current))
						modeFocus.current = "editor";
					if (
						mode !== "reading" &&
						path.some((el) => el instanceof HTMLElement && el.hasAttribute("data-flint-cm"))
					)
						modeFocus.current = "reading";
					chooseMode(mode === "reading" ? editingMode : "reading");
				}
			}}
			ref={rootRef}
		>
			{loaded ? (
				<div className={styles.noteContents} inert={Boolean(cropRequest)}>
					<header className={styles.bar} data-flint-bar="">
						{vaultTools}
						{!vaultTools && fileWorkspace && side && (
							<FilesButton machine={loaded.machine} path={explicitFolder ?? folderOf(loaded.path)} />
						)}
						<IconButton
							title={t("outlineButton")}
							aria-label={t("outlineButton")}
							aria-pressed={panel === "outline"}
							hierarchy="tertiary"
							density="compact"
							onClick={() => setPanel(panel === "outline" ? "none" : "outline")}
						>
							<DescriptionIcon />
						</IconButton>
						<Stack direction="row" gap="xSmall" align="center" wrap="wrap" className={styles.headTools}>
							<input
								accept="image/*"
								hidden
								multiple
								onClick={(event) => {
									pickerInsertion.current = null;
									const insertion = cmHandleRef.current?.captureImageInsertion();
									if (assetTransfer.current || !insertion || mode === "reading" || cropRequest) {
										event.preventDefault();
										setError(assetTransfer.current ? t("imageTransferInProgress") : t("imageNotSaved"));
										return;
									}
									pickerInsertion.current = { target: assetTarget, insertion };
								}}
								onChange={(event) => {
									const files = [...(event.target.files ?? [])];
									event.target.value = "";
									const picked = pickerInsertion.current;
									pickerInsertion.current = null;
									if (files.length)
										void insertImageFiles(
											files,
											picked?.target === assetTarget ? picked.insertion : undefined,
										);
								}}
								ref={bindImageInput}
								type="file"
							/>
							{sendTarget && (
								<SendToAgent
									compact
									disabled={!shown}
									t={t}
									source={t("paneTitle")}
									target={sendTarget}
									context={() => {
										const fileRef = t("shareFile", file.path);
										if (mode !== "source") return fileRef;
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
							<PreferencesButton />
							<ActionsMenu>
								<Menu.Group>
									<Menu.GroupLabel>{t("markdownMode")}</Menu.GroupLabel>
									{(["live", "source", "reading"] as const).map((next) => (
										<Menu.Item
											key={next}
											data-flint-mode={next}
											role="menuitemradio"
											aria-checked={next === mode}
											icon={next === mode ? <CheckIcon /> : <span />}
											onClick={() => {
												if (!refusePending() && !assetTransfer.current) chooseMode(next);
											}}
										>
											{t(next === "live" ? "liveMode" : next === "source" ? "sourceMode" : "readingMode")}
										</Menu.Item>
									))}
								</Menu.Group>
								<Menu.Separator />
								{(loaded.writable || hasFence) && (
									<Menu.Item
										disabled={busy || !!pending}
										onClick={() => {
											if (mode === "source") chooseMode("live");
											// Let the menu return focus and the Live preview mount first.
											requestAnimationFrame(() => {
												const panel = propertiesRef.current;
												if (!panel) return;
												panel.scrollTop = 0;
												(
													panel.querySelector<HTMLElement>(
														"[data-editor-property-toggle], [data-editor-frontmatter-add]",
													) ?? panel
												).focus();
											});
										}}
									>
										{t("frontmatterLabel")}
									</Menu.Item>
								)}
								<Menu.Item
									icon={<DescriptionIcon />}
									onClick={() => setPanel(panel === "outline" ? "none" : "outline")}
								>
									{t("outlineButton")}
								</Menu.Item>
								<Menu.Item
									icon={<LinkIcon />}
									onClick={() => setPanel(panel === "backlinks" ? "none" : "backlinks")}
								>
									{t("backlinksButton")}
								</Menu.Item>
								<Menu.Item
									icon={<SearchIcon />}
									onClick={() => setPanel(panel === "search" ? "none" : "search")}
								>
									{t("searchVault")}
								</Menu.Item>
								{loaded.writable && mode !== "reading" && (
									<>
										<Menu.Item
											disabled={assetBusy}
											icon={<ImageIcon />}
											onClick={() => imageInputRef.current?.click()}
										>
											{t("insertImageButton")}
										</Menu.Item>
										<Menu.Item
											disabled={!tableInsertAvailable}
											onClick={() => cmHandleRef.current?.insertTable()}
										>
											{t("insertTableButton")}
										</Menu.Item>
									</>
								)}
								{side && vault && <Menu.Item onClick={openLocalGraph}>{graphText("openLocal")}</Menu.Item>}
								{vaultMenu}
								{!vaultTools && loaded.writable && (
									<Menu.Item disabled={!vault} onClick={() => setManage(!manage)}>
										{t("manageFiles")}
									</Menu.Item>
								)}
								{loaded.writable && (
									<>
										<Menu.Separator />
										<Menu.Item
											disabled={busy || assetBusy || (!dirty && !pending && !conflict)}
											onClick={() => void saveBuffer(false)}
										>
											{t("saveButton")}
										</Menu.Item>
										<Menu.Item disabled={busy || assetBusy || (!dirty && !pending)} onClick={handleRevert}>
											{t("revertButton")}
										</Menu.Item>
									</>
								)}
							</ActionsMenu>
						</Stack>
					</header>
					{manage && client && vault && (
						<VaultActions
							key={vault.root}
							client={client}
							currentPath={effectiveFilePath}
							refuseMutation={refuseReplacingFile}
							machine={loaded.machine}
							root={vault.root}
							exactFolder={exactFolder}
							onChanged={(from, to) => {
								setIndexRevision((n) => n + 1);
								if (to && (effectiveFilePath === from || effectiveFilePath.startsWith(`${from}/`)))
									openResolved(to + effectiveFilePath.slice(from.length), loaded.machine, undefined, false);
							}}
							onOpen={(path) => openResolved(path, loaded.machine, undefined, false)}
							trashMode={prefs.trashMode}
							updateLinks={prefs.updateLinks}
							workspace={workspace()}
							onClose={() => setManage(false)}
						/>
					)}
					<ErrorLine text={error ?? (blockedTarget ? t("discardBeforeOpen") : undefined)} />

					{missingLink && (
						<div className={styles.conflictBanner} data-flint-missing-link="" role="alert">
							<span>{t("unresolvedLink", missingLink.note)}</span>
							<div className={styles.conflictActions}>
								<Button density="compact" hierarchy="secondary" onClick={() => setMissingLink(null)}>
									{t("frontmatterCancel")}
								</Button>
								<Button density="compact" onClick={() => void createMissingNote()}>
									{t("createNoteButton")}
								</Button>
							</div>
						</div>
					)}

					{conflict ? (
						<div className={styles.conflictBanner} data-flint-conflict="" role="alert">
							<span>{t("statusConflict")}</span>
							<div className={styles.conflictActions}>
								<Button
									className={styles.action}
									density="compact"
									disabled={busy}
									hierarchy="secondary"
									onClick={handleReloadRemote}
								>
									{t("reloadDiskButton")}
								</Button>
								<Button
									className={styles.action}
									density="compact"
									disabled={busy || assetBusy}
									onClick={() => void saveBuffer(true)}
								>
									{t("overwriteButton")}
								</Button>
							</div>
						</div>
					) : null}

					{mode !== "source" && (
						<div
							className={propertyStyles.liveProperties}
							style={{ "--editor-font-size": `${prefs.fontSize}px` } as React.CSSProperties}
							ref={propertiesRef}
							tabIndex={-1}
							data-flint-live-properties=""
						>
							{properties}
						</div>
					)}
					<div className={styles.workspace}>
						<div className={styles.noteBody}>
							{mode === "reading" && (
								<div
									className={`${prefs.readableLine ? styles.reading : `${styles.reading} ${styles.readingWide}`} ${cssClasses.join(" ")}`}
									data-flint-reading=""
									ref={readerRef}
									tabIndex={-1}
								>
									<Markdown
										components={readingComponents}
										text={toReadingMarkdown(readingText ?? draft)}
										urlTransform={flintUrlTransform}
									/>
								</div>
							)}
							<div className={`${styles.buffer} ${cssClasses.join(" ")}`} inert={mode === "reading"}>
								<FlintSurface
									askedLine={line}
									canInsertTable={canInsertTable}
									className={styles.cmHost}
									commandOptions={commandOptions}
									fontSize={prefs.fontSize}
									handleRef={cmHandleRef}
									handlers={handlers}
									initialValue={draft}
									label={file.name}
									lineWrap={prefs.lineWrap}
									livePreview={live}
									loadImage={loadImage}
									onChange={(next) => {
										setDraft(next);
										if (loaded && next === loaded.content) setDirtyImmediate(false);
										if (justSaved && next !== loaded.content) setJustSaved(false);
									}}
									onCursorChange={setCursor}
									onDirty={() => {
										setDirtyImmediate(true);
										setJustSaved(false);
									}}
									onImageFiles={(files, insertion) => void insertImageFiles(files, insertion)}
									onSaveShortcut={() => void saveBuffer(false)}
									propertyLines={live ? (parsedFrontmatter?.endLine ?? 0) : 0}
									proseFont={prefs.proseFont}
									readableLine={prefs.readableLine}
									valueRevision={docEpoch}
									vimMode={prefs.vimMode}
									writable={loaded.writable && !pending}
								/>
							</div>
						</div>
						{sidePanel}
					</div>
					{statusBar}
				</div>
			) : null}
			{cropRequest && loaded && client && (
				<CropDialog
					busy={assetBusy}
					loadImage={loadImage}
					onCancel={() => {
						if (!assetTransfer.current) setCrop(null);
					}}
					onError={setError}
					onSaved={(nextSource) => {
						const current = cmHandleRef.current?.documentText();
						const matches = current?.slice(cropRequest.from, cropRequest.to) === cropRequest.source;
						setCrop(null);
						if (!matches || current === undefined) return false;
						const next = current.slice(0, cropRequest.from) + nextSource + current.slice(cropRequest.to);
						cmHandleRef.current?.replaceDocument(next);
						setDraft(next);
						if (next !== current) setDirtyImmediate(true);
						return true;
					}}
					request={cropRequest}
					runTransfer={(action) =>
						runAssetTransfer(async (isCurrent) => {
							const source = cmHandleRef.current?.documentText()?.slice(cropRequest.from, cropRequest.to);
							if (source !== cropRequest.source) {
								setCrop(null);
								setError(t("cropSourceChanged"));
								return;
							}
							await action(isCurrent);
						})
					}
					writeAsset={async (path, base64, overwrite, isCurrent) => {
						await client.writeAsset(
							{
								workspace: workspace(),
								machine: loaded.machine,
								folder: explicitFolder ?? folderOf(effectiveFilePath),
								exactFolder,
								path,
								base64,
								overwrite,
							},
							BACKGROUND_CONTEXT,
						);
						if (!isCurrent()) return;
						setImageRevision((n) => n + 1);
						if (!overwrite) setIndexRevision((n) => n + 1);
					}}
					noteFolder={folderOf(effectiveFilePath)}
				/>
			)}
		</div>
	);
}

function ReadingImage({
	alt,
	src,
	loadImage,
}: {
	readonly alt: string;
	readonly src: string;
	readonly loadImage: (url: string) => Promise<FlintAsset | null>;
}) {
	const [blobUrl, setBlobUrl] = useState<string>();
	const decoded = (() => {
		const raw = src.startsWith("/flint-asset/") ? src.slice("/flint-asset/".length) : src;
		try {
			return decodeURIComponent(raw);
		} catch {
			return raw;
		}
	})();
	useEffect(() => {
		let url: string | undefined;
		let cancelled = false;
		void loadImage(decoded).then((asset) => {
			if (!asset || cancelled) return;
			url = URL.createObjectURL(
				new Blob([Uint8Array.from(atob(asset.base64), (c) => c.charCodeAt(0))], { type: asset.mime }),
			);
			setBlobUrl(url);
		});
		return () => {
			cancelled = true;
			if (url) URL.revokeObjectURL(url);
		};
	}, [decoded, loadImage]);
	const { width, alt: cleanAlt } = parseImageAltSize(alt);
	if (!blobUrl) return <span>{cleanAlt || decoded}</span>;
	return <img alt={cleanAlt} src={blobUrl} width={width} />;
}

function CropDialog({
	busy,
	request,
	runTransfer,
	loadImage,
	writeAsset,
	noteFolder,
	onCancel,
	onSaved,
	onError,
}: {
	readonly busy: boolean;
	readonly request: FlintImageEditRequest;
	readonly runTransfer: (action: (isCurrent: () => boolean) => Promise<void>) => Promise<void>;
	readonly loadImage: (url: string) => Promise<FlintAsset | null>;
	readonly writeAsset: (path: string, base64: string, overwrite: boolean, isCurrent: () => boolean) => Promise<void>;
	readonly noteFolder: string;
	readonly onCancel: () => void;
	readonly onSaved: (nextSource: string) => boolean;
	readonly onError: (message: string) => void;
}) {
	const { t } = useMessages(messages);
	const [blobUrl, setBlobUrl] = useState<string>();
	const [assetPath, setAssetPath] = useState<string | null>(null);
	const [box, setBox] = useState({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 });
	const [replace, setReplace] = useState(false);
	const [alt, setAlt] = useState(parseImageAltSize(request.alt).alt);
	const [width, setWidth] = useState(String(parseImageAltSize(request.alt).width ?? ""));
	const cardRef = useRef<HTMLDivElement>(null);
	const imgRef = useRef<HTMLImageElement>(null);
	const dragRef = useRef<{ mode: "move" | "resize"; startX: number; startY: number; box: typeof box } | null>(null);

	useEffect(() => {
		let url: string | undefined;
		let cancelled = false;
		void (async () => {
			const asset = await loadImage(request.url);
			if (cancelled) return;
			setAssetPath(asset?.path ?? null);
			if (asset) {
				url = URL.createObjectURL(
					new Blob([Uint8Array.from(atob(asset.base64), (c) => c.charCodeAt(0))], { type: asset.mime }),
				);
				setBlobUrl(url);
			}
		})();
		return () => {
			cancelled = true;
			if (url) URL.revokeObjectURL(url);
		};
	}, [loadImage, request.url]);

	useLayoutEffect(() => {
		cardRef.current?.focus();
	}, []);

	const apply = () =>
		runTransfer(async (isCurrent) => {
			const img = imgRef.current;
			if (!img || !assetPath) return;
			try {
				const ext = assetPath.split(".").at(-1)?.toLowerCase() ?? "";
				const mime =
					ext === "png"
						? "image/png"
						: ext === "jpg" || ext === "jpeg"
							? "image/jpeg"
							: ext === "webp"
								? "image/webp"
								: null;
				if (!mime) throw new Error(t("cropUnsupported"));
				const rect = clampCrop(
					{
						x: box.x * img.naturalWidth,
						y: box.y * img.naturalHeight,
						width: box.width * img.naturalWidth,
						height: box.height * img.naturalHeight,
					},
					img.naturalWidth,
					img.naturalHeight,
				);
				const canvas = document.createElement("canvas");
				canvas.width = rect.width;
				canvas.height = rect.height;
				const ctx = canvas.getContext("2d");
				if (!ctx) throw new Error("Canvas is unavailable in this browser.");
				ctx.drawImage(img, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
				const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.92));
				if (!blob || blob.type !== mime) throw new Error(t("cropUnsupported"));
				const base64 = await fileToBase64(blob);
				if (!isCurrent()) return;
				const parsedWidth = Number(width);
				const hasWidth = Number.isFinite(parsedWidth) && parsedWidth > 0;
				let nextSource: string;
				if (replace) {
					await writeAsset(assetPath, base64, true, isCurrent);
					nextSource = request.source;
					if (!nextSource.startsWith("![[")) {
						const urlMatch = /\]\(([^)]+)\)$/.exec(nextSource);
						if (urlMatch) nextSource = `![${alt}](${urlMatch[1]})`;
					} else if (alt.trim() && !hasWidth) {
						nextSource = nextSource.replace(/\|[^\]]*\]\]$/, `|${alt}]]`);
						if (!nextSource.includes("|")) nextSource = nextSource.replace(/\]\]$/, `|${alt}]]`);
					}
				} else {
					const name = assetPath.split("/").at(-1) ?? "image.png";
					const dot = name.lastIndexOf(".");
					const stem = dot > 0 ? name.slice(0, dot) : name;
					const suffix = dot > 0 ? name.slice(dot) : ".png";
					const folder = folderOf(assetPath) || noteFolder;
					let croppedPath = "";
					for (let attempt = 0; attempt < 100; attempt++) {
						const croppedName =
							attempt === 0 ? `${stem}-cropped${suffix}` : `${stem}-cropped ${attempt}${suffix}`;
						croppedPath = folder ? `${folder}/${croppedName}` : croppedName;
						if (!isCurrent()) return;
						try {
							await writeAsset(croppedPath, base64, false, isCurrent);
							break;
						} catch (err) {
							if (!/already exists/i.test(err instanceof Error ? err.message : String(err)) || attempt === 99)
								throw err;
						}
					}
					const rel = relativePathFrom(noteFolder, croppedPath);
					if (request.source.startsWith("![[")) {
						const target = rel.startsWith("../") ? (croppedPath.split("/").at(-1) ?? croppedPath) : rel;
						nextSource = alt.trim() && !hasWidth ? `![[${target}|${alt}]]` : `![[${target}]]`;
					} else {
						nextSource = `![${alt}](${encodeURI(rel)})`;
					}
				}
				if (hasWidth) nextSource = withImageSize(nextSource, parsedWidth);
				else if (width.trim() === "") nextSource = withImageSize(nextSource, undefined);
				if (isCurrent() && !onSaved(nextSource)) onError(t("cropSourceChanged"));
			} catch (err) {
				if (isCurrent()) onError(err instanceof Error ? err.message : String(err));
			}
		});

	const onPointer = (mode: "move" | "resize") => (event: React.PointerEvent) => {
		event.preventDefault();
		event.stopPropagation();
		if (busy) return;
		dragRef.current = { mode, startX: event.clientX, startY: event.clientY, box };
		const move = (e: PointerEvent) => {
			const drag = dragRef.current;
			const stage = imgRef.current?.getBoundingClientRect();
			if (!drag || !stage) return;
			const dx = (e.clientX - drag.startX) / stage.width;
			const dy = (e.clientY - drag.startY) / stage.height;
			if (drag.mode === "move") {
				setBox({
					...drag.box,
					x: Math.max(0, Math.min(1 - drag.box.width, drag.box.x + dx)),
					y: Math.max(0, Math.min(1 - drag.box.height, drag.box.y + dy)),
				});
			} else {
				setBox({
					...drag.box,
					width: Math.max(0.05, Math.min(1 - drag.box.x, drag.box.width + dx)),
					height: Math.max(0.05, Math.min(1 - drag.box.y, drag.box.height + dy)),
				});
			}
		};
		const up = () => {
			dragRef.current = null;
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	};

	return (
		<div className={styles.cropBackdrop} data-flint-crop-dialog="">
			<div
				className={styles.cropCard}
				role="dialog"
				aria-label={t("cropTitle")}
				aria-busy={busy}
				ref={cardRef}
				tabIndex={-1}
			>
				<strong>{t("cropTitle")}</strong>
				{blobUrl ? (
					<div className={styles.cropStage}>
						<img alt={alt} ref={imgRef} src={blobUrl} />
						<div
							className={styles.cropBox}
							onPointerDown={onPointer("move")}
							style={{
								left: `${box.x * 100}%`,
								top: `${box.y * 100}%`,
								width: `${box.width * 100}%`,
								height: `${box.height * 100}%`,
							}}
						>
							<span
								onPointerDown={onPointer("resize")}
								style={{
									position: "absolute",
									right: -8,
									bottom: -8,
									width: 16,
									height: 16,
									cursor: "nwse-resize",
									background: "var(--semantic-color-border-information)",
									borderRadius: 3,
								}}
							/>
						</div>
					</div>
				) : (
					<RowNote>{t("loading")}</RowNote>
				)}
				<Stack direction="row" gap="small" align="center" wrap="wrap">
					<Input
						aria-label={t("imageAltLabel")}
						disabled={busy}
						onValueChange={setAlt}
						placeholder={t("imageAltLabel")}
						value={alt}
					/>
					<Input
						aria-label={t("imageWidthLabel")}
						disabled={busy}
						onValueChange={setWidth}
						placeholder={t("imageWidthLabel")}
						value={width}
					/>
					<label>
						<input
							checked={replace}
							disabled={busy}
							onChange={(e) => setReplace(e.target.checked)}
							type="checkbox"
						/>{" "}
						{t("cropReplaceLabel")}
					</label>
				</Stack>
				<Stack direction="row" gap="small" align="center">
					<Button density="compact" hierarchy="tertiary" disabled={busy} onClick={onCancel} type="button">
						{t("cropCancel")}
					</Button>
					<Button
						density="compact"
						disabled={!blobUrl || busy}
						pending={busy}
						onClick={() => void apply()}
						type="button"
					>
						{t("cropApply")}
					</Button>
				</Stack>
			</div>
		</div>
	);
}

function flintTabs(tabs: SessionTabs, spot: FlintPaneSpot | undefined) {
	if (!spot)
		return tabs.views
			.filter((view) => view.closable && view.pane === `side:${FlintPane.part}`)
			.map((view) => view.pane);
	const key = flintPaneKey(spot);
	return closableSidePaneIds(tabs.views, FlintPane.part, (piece) => {
		const parsed = flintPaneRoute.parse(piece);
		return !!parsed && flintPaneKey(parsed.value) === key;
	});
}

function PreferencesButton() {
	const { t } = useMessages(messages);
	return (
		<IconButton
			title={t("preferences")}
			aria-label={t("preferences")}
			density="compact"
			hierarchy="tertiary"
			onClick={() => openModalRoute(MeModalRoute, ["flint"])}
		>
			<SettingsIcon />
		</IconButton>
	);
}
function FilesButton({ machine, path }: { readonly machine: MachineId; readonly path: string }) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	return (
		<IconButton
			title={t("openInFiles")}
			aria-label={t("openInFiles")}
			density="compact"
			hierarchy="tertiary"
			disabled={!side}
			onClick={() => side?.open(FilesPane, { spot: { machine, path } })}
		>
			<FolderOpenIcon />
		</IconButton>
	);
}
function ActionsMenu({ children }: { readonly children: React.ReactNode }) {
	const { t } = useMessages(messages);
	return (
		<Menu.Root>
			<Menu.Trigger
				render={
					<IconButton
						density="compact"
						hierarchy="tertiary"
						aria-label={t("noteActions")}
						title={t("noteActions")}
					/>
				}
			>
				<MoreHorizIcon />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner align="end" sideOffset={4}>
					<Menu.Popup>{children}</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

type FlintClient = Held<typeof FlintService, typeof EMPTY_READ>["plain"];

interface VaultEntry {
	readonly name: string;
	readonly path: string;
	readonly kind: "file" | "directory";
}

// Files owns navigation. These are vault operations, not a second file tree.
function VaultActions({
	client,
	workspace,
	machine,
	onClose,
	root,
	exactFolder,
	trashMode,
	updateLinks,
	currentPath,
	refuseMutation,
	onOpen,
	onChanged,
}: {
	readonly client: FlintClient;
	readonly workspace: WorkspaceId;
	readonly machine: MachineId;
	readonly onClose: () => void;
	readonly root: string;
	readonly exactFolder: boolean;
	readonly trashMode: "trash" | "permanent";
	readonly updateLinks: boolean;
	readonly currentPath: string | undefined;
	readonly refuseMutation: () => boolean;
	readonly onOpen: (path: string) => void;
	readonly onChanged: (from: string, to: string | null) => void;
}) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const [entry, setEntry] = useState<VaultEntry>({
		name: lastName(currentPath ?? root) ?? "",
		path: currentPath ?? root,
		kind: currentPath ? "file" : "directory",
	});
	const choose = (path: string, kind: VaultEntry["kind"]) => {
		sheet.close();
		if (pathBelow(root, path) === undefined) {
			setError(t("vaultPath"));
			return;
		}
		setEntry({ name: lastName(path) ?? path, path, kind });
		setError(undefined);
	};
	const [error, setError] = useState<string>();
	const [rename, setRename] = useState<{
		from: string;
		kind: "file" | "directory";
		input: string;
		preview: {
			revision: string;
			totalReplacements: number;
			changes: readonly { path: string; replacements: number; samples: readonly string[] }[];
			truncated: boolean;
		} | null;
	} | null>(null);
	const [deleting, setDeleting] = useState<{ path: string; kind: "file" | "directory"; backlinks: number } | null>(
		null,
	);
	const [creating, setCreating] = useState<{ folder: string; input: string; kind: "note" | "folder" } | null>(null);
	const [busy, setBusy] = useState(false);

	const blocked = (path: string) => (currentPath === path || currentPath?.startsWith(`${path}/`)) && refuseMutation();
	const beginRename = (entry: VaultEntry) => {
		const rel = entry.path.startsWith(`${root}/`) ? entry.path.slice(root.length + 1) : entry.path;
		setRename({ from: entry.path, kind: entry.kind, input: rel, preview: null });
		setDeleting(null);
	};

	const previewRename = async () => {
		if (!rename) return;
		setBusy(true);
		setError(undefined);
		try {
			const preview = await client.renameEntry(
				{
					workspace,
					machine,
					folder: root,
					exactFolder,
					from: rename.from,
					to: rename.input,
					updateLinks,
					planOnly: true,
				},
				BACKGROUND_CONTEXT,
			);
			setRename((current) => (current === rename ? { ...rename, preview } : current));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const applyRename = async (withLinks: boolean) => {
		if (!rename || busy || blocked(rename.from) || (withLinks && (!rename.preview || rename.preview.truncated)))
			return;
		setBusy(true);
		setError(undefined);
		try {
			const result = await client.renameEntry(
				{
					workspace,
					machine,
					folder: root,
					exactFolder,
					from: rename.from,
					to: rename.input,
					updateLinks: withLinks,
					...(withLinks && rename.preview ? { expectedRevision: rename.preview.revision } : {}),
					planOnly: false,
				},
				BACKGROUND_CONTEXT,
			);
			if (result.skipped.length > 0) {
				setError(result.skipped.map((skip) => `${skip.path}: ${skip.reason}`).join("; "));
			}
			setRename(null);
			setEntry({ name: lastName(root) ?? root, path: root, kind: "directory" });
			onChanged(result.from, result.to);
		} catch (err) {
			setRename((current) => (current === rename ? { ...rename, preview: null } : current));
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const beginDelete = async (entry: VaultEntry) => {
		setDeleting({ path: entry.path, kind: entry.kind, backlinks: 0 });
		setRename(null);
		if (entry.kind === "file") {
			const res = await client
				.backlinks(
					{
						workspace,
						machine,
						folder: root,
						exactFolder,
						path: entry.path,
						limit: 500,
					},
					BACKGROUND_CONTEXT,
				)
				.catch(() => null);
			if (res)
				setDeleting((current) =>
					current?.path === entry.path
						? { ...current, backlinks: new Set(res.hits.map((hit) => hit.path)).size }
						: current,
				);
		}
	};

	const applyDelete = async () => {
		if (!deleting || busy || blocked(deleting.path)) return;
		setBusy(true);
		setError(undefined);
		try {
			await client.deleteEntry(
				{
					workspace,
					machine,
					folder: root,
					exactFolder,
					path: deleting.path,
					mode: trashMode,
					recursive: deleting.kind === "directory",
				},
				BACKGROUND_CONTEXT,
			);
			const gone = deleting.path;
			setDeleting(null);
			setEntry({ name: lastName(root) ?? root, path: root, kind: "directory" });
			onChanged(gone, null);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const applyCreate = async () => {
		if (!creating || busy || !creating.input.trim() || (creating.kind === "note" && refuseMutation())) return;
		setBusy(true);
		setError(undefined);
		try {
			const relFolder = creating.folder.startsWith(`${root}/`) ? creating.folder.slice(root.length + 1) : "";
			const name = creating.input.trim();
			if (creating.kind === "folder") {
				await client.createFolder(
					{
						workspace,
						machine,
						folder: root,
						exactFolder,
						path: relFolder ? `${relFolder}/${name}` : name,
					},
					BACKGROUND_CONTEXT,
				);
			} else {
				const noteName = /\.(?:md|markdown|mdx)$/i.test(name) ? name : `${name}.md`;
				const snap = await client.createNote(
					{
						workspace,
						machine,
						folder: root,
						exactFolder,
						path: relFolder ? `${relFolder}/${noteName}` : noteName,
						content: `# ${noteTitleFromPath(noteName)}\n`,
					},
					BACKGROUND_CONTEXT,
				);
				onOpen(snap.path);
			}
			setCreating(null);
			setEntry({ name: lastName(root) ?? root, path: root, kind: "directory" });
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const targetFolder = entry.kind === "directory" ? entry.path : folderOf(entry.path);
	return (
		<section className={styles.vaultActions} aria-label={t("vaultActions")}>
			<Stack direction="row" align="center" style={{ justifyContent: "space-between" }}>
				<strong>{t("vaultActions")}</strong>
				<IconButton
					disabled={busy}
					density="compact"
					hierarchy="tertiary"
					aria-label={t("closePanel")}
					onClick={onClose}
				>
					<CloseSmallIcon />
				</IconButton>
			</Stack>
			{!creating && !rename && !deleting && (
				<>
					<RowNote>{entry.path}</RowNote>
					<Stack direction="row" gap="xSmall" align="center" wrap="wrap">
						<Button density="compact" hierarchy="secondary" onClick={() => sheet.open("file")}>
							{t("chooseFile")}
						</Button>
						<Button density="compact" hierarchy="secondary" onClick={() => sheet.open("folder")}>
							{t("chooseFolder")}
						</Button>
						{entry.kind === "file" && (
							<Button density="compact" hierarchy="tertiary" onClick={() => onOpen(entry.path)}>
								{t("openFileButton")}
							</Button>
						)}
						<Button
							density="compact"
							hierarchy="tertiary"
							onClick={() => setCreating({ folder: targetFolder, input: "", kind: "note" })}
						>
							{t("namedNote")}
						</Button>
						<Button
							density="compact"
							hierarchy="tertiary"
							onClick={() => setCreating({ folder: targetFolder, input: "", kind: "folder" })}
						>
							{t("newFolderButton")}
						</Button>
						{entry.path !== root && (
							<>
								<Button density="compact" hierarchy="tertiary" onClick={() => beginRename(entry)}>
									{t("moveRename")}
								</Button>
								<Button density="compact" hierarchy="tertiary" onClick={() => void beginDelete(entry)}>
									{t("deleteButton")}
								</Button>
							</>
						)}
					</Stack>
					{sheet.isOpen("file") && (
						<FilePicker
							machine={machine}
							workspace={workspace}
							start={targetFolder}
							onPick={(path) => choose(path, "file")}
							onClose={sheet.close}
						/>
					)}
					{sheet.isOpen("folder") && (
						<FolderPicker
							machine={machine}
							workspace={workspace}
							start={targetFolder}
							onPick={(path) => choose(path, "directory")}
							onClose={sheet.close}
						/>
					)}
				</>
			)}
			<ErrorLine text={error} />
			{creating && (
				<Stack direction="row" gap="xSmall" align="center" wrap="wrap">
					<Input
						disabled={busy}
						aria-label={creating.kind === "folder" ? t("newFolderButton") : t("newNoteButton")}
						autoComplete="off"
						onValueChange={(input) => setCreating({ ...creating, input })}
						value={creating.input}
					/>
					<Button density="compact" disabled={busy} onClick={() => void applyCreate()} type="button">
						{t(creating.kind === "folder" ? "createFolder" : "createNoteButton")}
					</Button>
					<Button
						density="compact"
						disabled={busy}
						hierarchy="secondary"
						onClick={() => setCreating(null)}
						type="button"
					>
						{t("frontmatterCancel")}
					</Button>
				</Stack>
			)}
			{rename && (
				<div className={styles.conflictBanner} data-flint-rename="" role="alert">
					<span>{t("renameTitle", rename.from)}</span>
					<RowNote>{t("vaultPath")}</RowNote>
					<Input
						disabled={busy}
						aria-label={t("renameButton")}
						autoComplete="off"
						onValueChange={(input) => setRename({ ...rename, input, preview: null })}
						value={rename.input}
					/>
					{rename.preview && (
						<span>
							{t("renamePreview", rename.preview.totalReplacements, rename.preview.changes.length)}
							{rename.preview.changes.slice(0, 5).map((change) => (
								<span className={styles.searchSnippet} key={change.path}>
									{change.path}: {change.samples[0] ?? ""}
								</span>
							))}
						</span>
					)}
					<div className={styles.conflictActions}>
						<Button density="compact" disabled={busy} hierarchy="secondary" onClick={() => setRename(null)}>
							{t("frontmatterCancel")}
						</Button>
						{updateLinks && !rename.preview && (
							<Button
								density="compact"
								disabled={busy}
								hierarchy="secondary"
								onClick={() => void previewRename()}
							>
								{t("renamePreviewButton")}
							</Button>
						)}
						<Button
							density="compact"
							disabled={busy}
							hierarchy="secondary"
							onClick={() => void applyRename(false)}
						>
							{t("renameNoLinks")}
						</Button>
						{updateLinks && (
							<Button
								density="compact"
								disabled={busy || !rename.preview || rename.preview.truncated}
								onClick={() => void applyRename(true)}
							>
								{t("renameApply")}
							</Button>
						)}
					</div>
				</div>
			)}
			{deleting && (
				<div className={styles.conflictBanner} data-flint-delete="" role="alert">
					<span>{t("deleteTitle", deleting.path)}</span>
					<span>{trashMode === "trash" ? t("deleteTrashNote") : t("deletePermanentNote")}</span>
					{deleting.kind === "directory" && <span>{t("deleteFolderNote")}</span>}
					{deleting.backlinks > 0 && <span>{t("deleteBacklinks", deleting.backlinks)}</span>}
					<div className={styles.conflictActions}>
						<Button density="compact" disabled={busy} hierarchy="secondary" onClick={() => setDeleting(null)}>
							{t("frontmatterCancel")}
						</Button>
						<Button density="compact" disabled={busy} onClick={() => void applyDelete()}>
							{t("deleteButton")}
						</Button>
					</div>
				</div>
			)}
		</section>
	);
}

function FlintTemplates({
	client,
	workspace,
	machine,
	folder,
	exactFolder,
	templateFolder,
	onCreate,
}: {
	readonly client: FlintClient;
	readonly workspace: WorkspaceId;
	readonly machine: MachineId | undefined;
	readonly folder: string | undefined;
	readonly exactFolder: boolean;
	readonly templateFolder: string;
	readonly onCreate: (path: string) => void;
}) {
	const { t } = useMessages(messages);
	const [templates, setTemplates] = useState<VaultEntry[] | null>(null);
	const [error, setError] = useState<string>();
	useEffect(() => {
		let cancelled = false;
		void client
			.listFolder(
				{
					workspace,
					...(machine !== undefined ? { machine } : {}),
					...(folder !== undefined ? { folder } : {}),
					path: templateFolder,
					exactFolder,
				},
				BACKGROUND_CONTEXT,
			)
			.then((listed) => {
				if (!cancelled)
					setTemplates(
						listed.entries.filter((entry) => entry.kind === "file" && /\.(?:md|markdown|mdx)$/i.test(entry.name)),
					);
			})
			.catch(() => {
				if (!cancelled) setTemplates([]);
			});
		return () => {
			cancelled = true;
		};
	}, [client, workspace, machine, folder, templateFolder, exactFolder]);

	const createFrom = async (template: VaultEntry) => {
		setError(undefined);
		try {
			const snap = await client.readNote(
				{
					workspace,
					...(machine !== undefined ? { machine } : {}),
					...(folder !== undefined ? { folder } : {}),
					path: template.path,
					vaultOnly: exactFolder,
				},
				BACKGROUND_CONTEXT,
			);
			const title = `Untitled ${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
			const content = renderTemplate(toBufferText(snap.content), { title, date: new Date() });
			const created = await client.createNote(
				{
					workspace,
					...(machine !== undefined ? { machine } : {}),
					...(folder !== undefined ? { folder } : {}),
					path: `${title}.md`,
					exactFolder,
					content,
				},
				BACKGROUND_CONTEXT,
			);
			onCreate(created.path);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	if (templates === null) return <LoadingStatus label={t("templatesLoading")} />;
	return (
		<div data-flint-templates="">
			<ErrorLine text={error} />
			{templates.length === 0 && <RowNote>{t("templatesEmpty")}</RowNote>}
			{templates.map((template) => (
				<Button
					density="compact"
					hierarchy="tertiary"
					key={template.path}
					onClick={() => void createFrom(template)}
					type="button"
				>
					{t("templateCreate", noteTitleFromPath(template.path))}
				</Button>
			))}
		</div>
	);
}

type VaultInfo = Awaited<ReturnType<FlintClient["vaultIndex"]>>;
// Scope replies by all inputs, including the machine. Never reuse the previous
// vault's settings while the new location is loading or has been refused.
function useVaultInfo(
	client: FlintClient | undefined,
	workspace: WorkspaceId,
	machine: MachineId | undefined,
	folder: string | undefined,
	exactFolder: boolean,
	notePath?: string,
) {
	const key = JSON.stringify([workspace, machine, folder, exactFolder, notePath]);
	const [result, setResult] = useState<{ key: string; info?: VaultInfo; error?: string }>();
	useEffect(() => {
		if (!client || !machine) {
			setResult(undefined);
			return;
		}
		const controller = new AbortController();
		setResult(undefined);
		void client
			.vaultIndex(
				{ workspace, machine, exactFolder, ...(folder ? { folder } : {}), ...(notePath ? { notePath } : {}) },
				withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
			)
			.then((info) => {
				if (!controller.signal.aborted && info.machine === machine) setResult({ key, info });
			})
			.catch((err) => {
				if (!controller.signal.aborted) setResult({ key, error: err instanceof Error ? err.message : String(err) });
			});
		return () => controller.abort();
	}, [key, client, workspace, machine, folder, exactFolder, notePath]);
	return result?.key === key ? result : undefined;
}

const NO_DOCUMENT_IMAGE = async () => null;
const NOTHING = () => {};
const DOCUMENT_COMMANDS = { wikilinks: false, sources: {} } as const;

export function FlintDocumentEditor(
	props: DocumentProviderProps & { readonly pane?: DocumentPaneBinding | undefined },
) {
	const { t } = useMessages(messages);
	const prefs = useFlintPreferences();
	return (
		<DocumentThingEditor
			{...props}
			t={t}
			fontSize={prefs.fontSize}
			defaultMode={prefs.defaultMode}
			renderSurface={(surface) => (
				<FlintSurface
					collab={surface.binding}
					commandOptions={DOCUMENT_COMMANDS}
					canInsertTable={() => surface.writable}
					handlers={{ customCallouts: prefs.customCallouts }}
					initialValue={surface.initialValue}
					shikiValue={surface.markdown}
					valueRevision={0}
					label={surface.label}
					writable={surface.writable}
					vimMode={prefs.vimMode}
					livePreview={surface.live}
					readableLine={prefs.readableLine}
					loadImage={NO_DOCUMENT_IMAGE}
					propertyLines={surface.propertyLines}
					proseFont={prefs.proseFont}
					fontSize={prefs.fontSize}
					lineWrap={prefs.lineWrap}
					onChange={NOTHING}
					onSaveShortcut={surface.flush}
				/>
			)}
			renderReading={(markdown) => (
				<div
					data-flint-doc-reading=""
					className={styles.documentReading}
					style={{ fontSize: `${prefs.fontSize}px` }}
					data-prose-font={prefs.proseFont}
				>
					<Markdown text={toReadingMarkdown(markdown)} />
				</div>
			)}
		/>
	);
}

export function FlintSidePane({ session, conversation, route }: SidePartProps<FlintPaneSpot | undefined>) {
	const { t } = useMessages(messages);
	const prefs = useFlintPreferences();
	const [manage, setManage] = useState(false);
	const [showTemplates, setShowTemplates] = useState(false);
	const vaultHold = useHeld(MyPreferences, { key: FlintVaultPreference.name }, CURRENT);
	const preference =
		vaultHold.kind === "ready" ? readPreferenceValue(FlintVaultPreference, vaultHold.held.data.current) : undefined;
	const hold = useHeld(FlintService, {}, EMPTY_READ);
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
	const routeKey = flintPaneKey(route.value);
	const [pathInput, setPathInput] = useState(routePath ?? "");
	const [localSpot, setLocalSpot] = useState<FlintPaneSpot>();
	const [checkedFile, setCheckedFile] = useState<{ key: string; spot: FlintSpot }>();
	const [loadErr, setLoadErr] = useState<string>();
	const [loadingFile, setLoadingFile] = useState(false);
	const guard = useRef<(() => boolean) | undefined>(undefined);
	const replacing = useRef<{ from: PaneId; to: FlintPaneSpot } | null>(null);
	const onGuardChange = useCallback((next: (() => boolean) | undefined) => {
		guard.current = next;
	}, []);
	useEffect(() => {
		const move = replacing.current;
		if (!tabs || !move || tabs.shown === move.from) return;
		replacing.current = null;
		if (!guard.current?.() && flintTabs(tabs, move.to).includes(tabs.shown)) tabs.close([move.from]);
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
	const preferred = activeDocument ? undefined : preference || undefined;
	const effectiveMachine = active?.machine ?? preferred?.machine ?? sessionMachine;
	// A note opened explicitly keeps its own location. A preferred plain vault
	// also retains its siblings when opening one of its nested daily notes.
	const inPreferred =
		preferred &&
		effectiveMachine === preferred.machine &&
		(!active || pathBelow(preferred.folder, active.path) !== undefined);
	const effectiveFolder = indexFolderFor(
		active?.path,
		inPreferred ? preferred.folder : effectiveMachine === sessionMachine ? sessionFolder : undefined,
	);
	const vault = useVaultInfo(
		activeDocument || preference === undefined ? undefined : client,
		session,
		effectiveMachine,
		effectiveFolder,
		Boolean(inPreferred),
		active?.path,
	);
	const vaultInfo = vault?.info;
	const daily = useVaultInfo(
		preferred && active ? client : undefined,
		session,
		preferred?.machine,
		preferred?.folder,
		true,
	);
	const dailyInfo = preferred && active ? daily?.info : vaultInfo;
	const routeFolder =
		preferred && routeMachine === preferred.machine
			? preferred.folder
			: routeMachine === sessionMachine
				? sessionFolder
				: undefined;
	const picker = useWorkspaceMachinePicker(session, effectiveMachine);
	const finderFolder =
		picker.machine === effectiveMachine
			? (vaultInfo?.root ?? effectiveFolder)
			: picker.machine === sessionMachine
				? sessionFolder
				: undefined;
	useEffect(() => {
		void routeMachine;
		void routeKey;
		setPathInput(routePath ?? "");
		setLocalSpot(undefined);
		setLoadErr(undefined);
	}, [routePath, routeMachine, routeKey]);

	const resolveAt = useCallback(
		async (path: string, context: Context, machine: MachineId | undefined, folder: string | undefined) => {
			if (!client) return;
			setLoadErr(undefined);
			try {
				const target = await client.resolveTarget(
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
				const snap = await client.readNote(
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
		(spot: FlintPaneSpot) => {
			if (guard.current?.()) return;
			setLoadErr(undefined);
			setPathInput(isThingSpot(spot) ? "" : spot.path);
			if (!side || !tabs) {
				setLocalSpot(spot);
				return;
			}
			const sources = flintTabs(tabs, route.value);
			const from = sources.length === 1 ? sources[0] : undefined;
			if (!from) return;
			if (flintPaneKey(route.value) === flintPaneKey(spot)) {
				if (!isThingSpot(spot)) setCheckedFile({ key: routeKey, spot });
				return;
			}
			replacing.current = { from, to: spot };
			const existing = flintTabs(tabs, spot)[0];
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

	const vaultFolder = vaultInfo?.root ?? effectiveFolder;
	const [creating, setCreating] = useState(false);
	const createNote = async (
		info: VaultInfo,
		name: string,
		exactFolder: boolean,
		day?: { title: string; date: Date },
	) => {
		if (!client || creating || guard.current?.()) return;
		const scope = { workspace: session, machine: info.machine, folder: info.root };
		// Look up the same vault-relative name that createNote uses. Text-entry resolution
		// trims its input; a placed absolute path keeps any spaces in the folder names.
		const notePath = resolvedPath(info.root, name) ?? name;
		setCreating(true);
		setLoadErr(undefined);
		try {
			let content = `# ${noteTitleFromPath(name)}\n`;
			if (day && info.dailyTemplate) {
				// An existing daily note needs neither a template nor a write.
				const existing = await client.resolveTarget({ ...scope, path: notePath }, BACKGROUND_CONTEXT);
				if (
					existing.kind === "file" &&
					existing.machine === info.machine &&
					pathBelow(info.root, existing.resolvedPath)
				) {
					replaceFile(existing.resolvedPath, existing.machine);
					return;
				}

				const path = /\.md$/i.test(info.dailyTemplate) ? info.dailyTemplate : `${info.dailyTemplate}.md`;
				const template = await client.readNote({ ...scope, path, vaultOnly: true }, BACKGROUND_CONTEXT);
				content = renderTemplate(toBufferText(template.content), day);
			}
			const snap = await client.createNote({ ...scope, exactFolder, path: name, content }, BACKGROUND_CONTEXT);
			replaceFile(snap.path, snap.machine);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			if (/already exists/.test(message)) {
				const resolved = await client
					.resolveTarget({ ...scope, path: notePath }, BACKGROUND_CONTEXT)
					.catch(() => null);
				if (
					resolved?.kind === "file" &&
					resolved.machine === info.machine &&
					pathBelow(info.root, resolved.resolvedPath)
				) {
					replaceFile(resolved.resolvedPath, resolved.machine);
					return;
				}
			}
			setLoadErr(message);
		} finally {
			setCreating(false);
		}
	};

	if (!activeDocument && hold.kind === "loading") {
		return (
			<div className={styles.view} data-flint-pane="loading">
				<LoadingStatus label={t("loading")} />
			</div>
		);
	}
	if (!activeDocument && hold.kind === "unavailable") {
		return (
			<div className={styles.view} data-flint-pane="unavailable">
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (!activeDocument && hold.kind === "failed") {
		return (
			<div className={styles.view} data-flint-pane="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	const dailyPath = (info: VaultInfo, date: Date) => {
		const title = renderTemplate(`{{date:${info.dailyFormat || "YYYY-MM-DD"}}}`, { title: "", date });
		return { title, date, path: `${info.dailyFolder ? `${info.dailyFolder.replace(/\/+$/, "")}/` : ""}${title}.md` };
	};
	const dailyTitle = dailyInfo
		? `${t("commandDailyNote")}: ${dailyInfo.root}/${dailyPath(dailyInfo, new Date()).path}`
		: t("commandDailyNote");
	const vaultTools = (
		<>
			<IconButton
				title={t("newNoteButton")}
				aria-label={t("newNoteButton")}
				density="compact"
				hierarchy="tertiary"
				disabled={!vaultInfo || creating}
				onClick={() =>
					vaultInfo &&
					void createNote(
						vaultInfo,
						`Untitled ${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.md`,
						Boolean(inPreferred),
					)
				}
			>
				<AddIcon />
			</IconButton>
			<IconButton
				title={dailyTitle}
				aria-label={t("commandDailyNote")}
				density="compact"
				hierarchy="tertiary"
				disabled={!dailyInfo || creating}
				onClick={() => {
					if (dailyInfo) {
						const day = dailyPath(dailyInfo, new Date());
						void createNote(dailyInfo, day.path, Boolean(preferred), day);
					}
				}}
			>
				<CalendarMonthIcon />
			</IconButton>
			{effectiveMachine && vaultFolder && <FilesButton machine={effectiveMachine} path={vaultFolder} />}
		</>
	);
	const vaultMenu = (
		<>
			<Menu.Item
				disabled={!vaultInfo}
				onClick={() => {
					setShowTemplates(!showTemplates);
					setManage(false);
				}}
			>
				{t("templatesButton")}
			</Menu.Item>
			<Menu.Item
				disabled={!vaultInfo}
				onClick={() => {
					setManage(!manage);
					setShowTemplates(false);
				}}
			>
				{t("manageFiles")}
			</Menu.Item>
		</>
	);
	return (
		<section
			aria-label={t("paneTitle")}
			className={styles.view}
			data-coding-session={session as SessionId}
			data-flint-pane="ready"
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
			{!activeDocument && !syntheticFile && (
				<header className={styles.bar} data-flint-bar="">
					{vaultTools}
					<span className={styles.headTools} />
					<PreferencesButton />
					<ActionsMenu>{vaultMenu}</ActionsMenu>
				</header>
			)}
			{vaultInfo?.truncated && <RowNote>{t("indexTruncated")}</RowNote>}
			{manage && client && vaultInfo && (
				<VaultActions
					key={`${vaultInfo.machine}:${vaultInfo.root}:${activePath}`}
					client={client}
					currentPath={activePath}
					refuseMutation={() => guard.current?.() ?? false}
					machine={vaultInfo.machine}
					root={vaultInfo.root}
					exactFolder={Boolean(inPreferred)}
					onChanged={(from, to) => {
						if (activePath && (activePath === from || activePath.startsWith(`${from}/`))) {
							if (to) replaceFile(to + activePath.slice(from.length), vaultInfo.machine);
							else if (!guard.current?.()) {
								setLocalSpot(undefined);
								setCheckedFile(undefined);
								route.replace(undefined);
							}
						}
					}}
					onOpen={(path) => replaceFile(path, vaultInfo.machine)}
					trashMode={prefs.trashMode}
					updateLinks={prefs.updateLinks}
					workspace={session}
					onClose={() => setManage(false)}
				/>
			)}
			{showTemplates && client && vaultInfo && (
				<FlintTemplates
					client={client}
					folder={vaultFolder}
					machine={effectiveMachine}
					onCreate={(path) => replaceFile(path)}
					exactFolder={Boolean(inPreferred)}
					templateFolder={prefs.templateFolder || vaultInfo?.templateFolder || "Templates"}
					workspace={session}
				/>
			)}
			<ErrorLine
				text={
					loadErr ??
					vault?.error ??
					daily?.error ??
					(vaultHold.kind === "failed" || vaultHold.kind === "unavailable" ? t("vaultUnavailable") : undefined)
				}
			/>
			<LoadingStatus label={loadingFile ? t("loading") : undefined} />
			{activeDocument ? (
				<FlintDocumentEditor
					key={activeDocument.thing}
					workspace={session}
					thing={activeDocument.thing}
					pane={{
						part: FlintPane.part,
						key: flintPaneKey(route.value),
						sendTarget: { session, conversation },
						onGuardChange,
					}}
				/>
			) : syntheticFile ? (
				<FlintFileViewer
					vaultTools={vaultTools}
					vaultMenu={vaultMenu}
					explicitFolder={effectiveFolder}
					explicitMachine={effectiveMachine}
					file={syntheticFile}
					key={`${effectiveMachine ?? "auto"}:${activePath}`}
					line={active?.line}
					closeKey={flintPaneKey(route.value)}
					onGuardChange={onGuardChange}
					onNavigateWorkspaceFile={replaceFile}
					onStatus={onStatus}
					sendTarget={{ session, conversation }}
				/>
			) : (
				<EmptyState.Root data-flint-empty="">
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
