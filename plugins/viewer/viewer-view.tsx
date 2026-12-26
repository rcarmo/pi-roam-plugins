// React views for `rcarmo.viewer`:
// - `ViewerSvgFileViewer` (`rcarmo.viewer.svg`): script-inert SVG preview with `Fit`/`1:1` & backdrop switcher.
// - `ViewerCadFileViewer` (`rcarmo.viewer.cad`): WebGL2 + Canvas2D CAD viewport for STL, STEP/IGES, GLB/glTF, OBJ & PLY.
// - `ViewerSceneFileViewer` (`rcarmo.viewer.scene`): capability-confined HTML scene frame with offline `./_vendor/three/*`.
// - `ViewerSidePane` (`~side/rcarmo.viewer.pane`): live-watching workspace preview pane + filtered directory pinboard.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { EmptyState } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	PI_WORKSPACE,
	type SessionId,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	ErrorLine,
	NotAvailable,
	RowNote,
	SearchField,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { FilePane, type FileViewerProps } from "@earendil-works/pi-roam/v1/web/files";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SidePartProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type MouseEvent as ReactMouseEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { WorkspacePathFinder } from "../../shared/workspace-finder/path-typeahead.tsx";
import { BackdropPicker } from "./backdrop-picker.tsx";
import {
	classifyTreeItemKind,
	extensionOfPath,
	extractMachineFromAddress,
	joinViewerPath,
	type ParsedCadMesh,
	parentViewerPath,
	parseCadMeshByExtension,
	type TreeItemVisualKind,
	VIEWER_MAX_CAD_BYTES,
	type ViewerBackdrop,
	ViewerBackdropPreference,
	type ViewerCapabilitySnapshot,
	type ViewerDirectoryEntry,
	ViewerService,
	ViewerWatchIntervalPreference,
	ViewerWatchPreference,
} from "./contract.ts";
import type { ViewerRouteSpot } from "./contract.web.ts";
import { ViewerPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { tessellateStepInBrowser } from "./stepwright-browser.ts";
import { type CadViewportHandle, formatCadSummary, mountCadViewport } from "./stl-viewer.ts";

const SERVICE_STATE = ["reloads", "slots"] as const;
const NO_STATE = [] as const;

function base64ToUint8Array(base64: string): Uint8Array {
	if (typeof Buffer !== "undefined") {
		return new Uint8Array(Buffer.from(base64, "base64"));
	}
	const bin = atob(base64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function parseSvgIntrinsicSize(svgText: string): string | undefined {
	const head = svgText.slice(0, 2048);
	const wMatch = /\bwidth=["']\s*([\d.]+)\s*(?:px)?\s*["']/i.exec(head);
	const hMatch = /\bheight=["']\s*([\d.]+)\s*(?:px)?\s*["']/i.exec(head);
	if (wMatch?.[1] && hMatch?.[1]) {
		return `${Math.round(Number(wMatch[1]))}×${Math.round(Number(hMatch[1]))}`;
	}
	const vbMatch = /\bviewBox=["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(head);
	if (vbMatch?.[1] && vbMatch?.[2]) {
		return `${Math.round(Number(vbMatch[1]))}×${Math.round(Number(vbMatch[2]))}`;
	}
	return undefined;
}

function useViewerPrefs(): {
	readonly watchDefault: boolean;
	readonly watchIntervalMs: number;
	readonly backdropDefault: ViewerBackdrop;
} {
	const [watchDefault] = usePreference(ViewerWatchPreference);
	const [watchIntervalMs] = usePreference(ViewerWatchIntervalPreference);
	const [backdropDefault] = usePreference(ViewerBackdropPreference);
	return useMemo(
		() => ({ watchDefault, watchIntervalMs, backdropDefault }),
		[watchDefault, watchIntervalMs, backdropDefault],
	);
}

function TreeKindGlyph({ kind }: { readonly kind: TreeItemVisualKind }) {
	return (
		<svg
			aria-hidden="true"
			className="rcarmo-viewer-tree-icon"
			fill="none"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth="1.8"
			viewBox="0 0 24 24"
		>
			{kind === "folder" ? (
				<path d="M3 6.5A2 2 0 0 1 5 4.5h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-11Z" />
			) : kind === "cad" ? (
				<>
					<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" />
					<path d="m12 12 8-4.5M12 12v9M12 12 4 7.5" />
				</>
			) : kind === "markdown" ? (
				<>
					<rect height="14" rx="2" width="18" x="3" y="5" />
					<path d="M6.5 15V9l2.5 3 2.5-3v6M16.5 9v6m-2-2 2 2 2-2" />
				</>
			) : kind === "code" ? (
				<path d="m8 8-4 4 4 4m8-8 4 4-4 4m-2-12-4 16" />
			) : kind === "config" ? (
				<path d="M8 4H6.5A2.5 2.5 0 0 0 4 6.5v3A2.5 2.5 0 0 1 1.5 12 2.5 2.5 0 0 1 4 14.5v3A2.5 2.5 0 0 0 6.5 20H8m8-16h1.5A2.5 2.5 0 0 1 20 6.5v3a2.5 2.5 0 0 0 2.5 2.5 2.5 2.5 0 0 0-2.5 2.5v3a2.5 2.5 0 0 1-2.5 2.5H16" />
			) : kind === "image" || kind === "web" ? (
				<>
					<rect height="16" rx="2" width="18" x="3" y="4" />
					<circle cx="8.5" cy="9.5" r="1.5" />
					<path d="m21 15-5-5L5 20" />
				</>
			) : (
				<>
					<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z" />
					<path d="M14 3v6h6M8 13h8M8 17h5" />
				</>
			)}
		</svg>
	);
}

function CadViewportSurface({ mesh }: { readonly mesh: ParsedCadMesh }) {
	const { t } = useMessages(messages);
	const stageRef = useRef<HTMLDivElement>(null);
	const handleRef = useRef<CadViewportHandle | undefined>(undefined);
	const [wireframe, setWireframe] = useState(false);
	const [autoSpin, setAutoSpin] = useState(false);

	useEffect(() => {
		const el = stageRef.current;
		if (!el) return;
		const handle = mountCadViewport(el, mesh);
		handleRef.current = handle;
		return () => {
			handle.dispose();
			handleRef.current = undefined;
		};
	}, [mesh]);

	useEffect(() => {
		handleRef.current?.setWireframe(wireframe);
	}, [wireframe]);

	useEffect(() => {
		handleRef.current?.setAutoSpin(autoSpin);
	}, [autoSpin]);

	const summary = useMemo(() => formatCadSummary(mesh), [mesh]);

	return (
		<div
			className="rcarmo-viewer-cad-stage"
			data-triangles={String(mesh.triangles)}
			data-viewer-cad=""
			ref={stageRef}
		>
			<span className="rcarmo-viewer-badge rcarmo-viewer-cad-summary" data-viewer-cad-summary="">
				{summary}
			</span>
			<div className="rcarmo-viewer-cad-overlay" data-viewer-cad-controls="">
				<button
					aria-pressed={wireframe}
					className="rcarmo-viewer-pill-btn"
					data-viewer-wire=""
					onClick={() => setWireframe((w) => !w)}
					type="button"
				>
					{t("wireToggle")}
				</button>
				<button
					aria-pressed={autoSpin}
					className="rcarmo-viewer-pill-btn"
					data-viewer-spin=""
					onClick={() => setAutoSpin((s) => !s)}
					type="button"
				>
					{t("spinToggle")}
				</button>
				<button
					className="rcarmo-viewer-pill-btn"
					data-viewer-reset=""
					onClick={() => handleRef.current?.resetCamera()}
					type="button"
				>
					{t("resetCamera")}
				</button>
			</div>
		</div>
	);
}

export function ViewerSvgFileViewer({ file, onStatus }: FileViewerProps) {
	const { t } = useMessages(messages);
	const prefs = useViewerPrefs();
	const action = useAction();
	const [blobUrl, setBlobUrl] = useState<string>();
	const [dimensions, setDimensions] = useState<string>();
	const [fitMode, setFitMode] = useState<"fit" | "actual">("fit");
	const [backdrop, setBackdrop] = useState<ViewerBackdrop>(prefs.backdropDefault);

	useEffect(() => {
		setBackdrop(prefs.backdropDefault);
	}, [prefs.backdropDefault]);

	useEffect(() => {
		const abort = new AbortController();
		let revokedUrl: string | undefined;
		onStatus({ kind: "loading" });

		void action
			.overlap((ctx) => file.text(withAbortSignal(abort.signal, ctx)))
			.then((res) => {
				if (abort.signal.aborted) return;
				if (res.kind === "failed") {
					onStatus({ kind: "failed", text: res.error });
					return;
				}
				const svgText = res.value;
				if (!svgText) {
					onStatus({ kind: "failed", text: "SVG file could not be read as UTF-8 text." });
					return;
				}
				setDimensions(parseSvgIntrinsicSize(svgText));
				revokedUrl = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
				setBlobUrl(revokedUrl);
				onStatus({ kind: "shown" });
			});

		return () => {
			abort.abort();
			if (revokedUrl) URL.revokeObjectURL(revokedUrl);
		};
	}, [file, action.overlap, onStatus]);

	return (
		<div className="rcarmo-viewer-root" data-viewer-svg-file={file.path}>
			<div className="rcarmo-viewer-toolbar">
				<span className="rcarmo-viewer-badge" data-viewer-badge="">
					{dimensions ? `SVG · ${dimensions}` : "SVG"}
				</span>
				<button
					className="rcarmo-viewer-pill-btn"
					data-viewer-fit=""
					onClick={() => setFitMode((m) => (m === "fit" ? "actual" : "fit"))}
					type="button"
				>
					{fitMode === "fit" ? t("fitToggle") : t("actualSizeToggle")}
				</button>
				<BackdropPicker onChange={setBackdrop} value={backdrop} />
			</div>
			<div className="rcarmo-viewer-stage" data-backdrop={backdrop} data-zoom={fitMode}>
				{blobUrl ? (
					<img
						alt={file.name}
						className="rcarmo-viewer-graphic"
						data-viewer-svg-img=""
						decoding="async"
						onLoad={(ev) => {
							const img = ev.currentTarget;
							if (img.naturalWidth && img.naturalHeight) {
								setDimensions(`${img.naturalWidth}×${img.naturalHeight}`);
							}
						}}
						src={blobUrl}
					/>
				) : null}
			</div>
		</div>
	);
}

export function ViewerCadFileViewer({ file, onStatus }: FileViewerProps) {
	const action = useAction();
	const [mesh, setMesh] = useState<ParsedCadMesh>();

	useEffect(() => {
		const abort = new AbortController();
		onStatus({ kind: "loading" });
		setMesh(undefined);

		void action
			.overlap(async (ctx) => {
				if (file.size > VIEWER_MAX_CAD_BYTES) {
					throw new Error("CAD model exceeds 64 MiB viewer limit.");
				}
				const downloadUrl = await file.url("once", withAbortSignal(abort.signal, ctx));
				const resp = await fetch(downloadUrl, { signal: abort.signal });
				if (!resp.ok) throw new Error(`HTTP ${resp.status} loading CAD model.`);
				const buf = await resp.arrayBuffer();
				return await parseCadMeshByExtension(extensionOfPath(file.name), buf, tessellateStepInBrowser);
			})
			.then((res) => {
				if (abort.signal.aborted) return;
				if (res.kind === "failed") {
					onStatus({ kind: "failed", text: res.error });
					return;
				}
				setMesh(res.value);
				onStatus({ kind: "shown" });
			});

		return () => {
			abort.abort();
		};
	}, [file, action.overlap, onStatus]);

	if (!mesh) return null;
	return (
		<div className="rcarmo-viewer-root" data-viewer-cad-file={file.path}>
			<CadViewportSurface mesh={mesh} />
		</div>
	);
}

export function ViewerSceneFileViewer({ file, onStatus }: FileViewerProps) {
	const { t } = useMessages(messages);
	const rootRef = useRef<HTMLDivElement>(null);
	const serviceHold = useHeld(ViewerService, {}, NO_STATE);
	const action = useAction();
	const [workspace, setWorkspace] = useState<WorkspaceId>();
	const [machine, setMachine] = useState<MachineId>();
	const [cap, setCap] = useState<ViewerCapabilitySnapshot>();
	const [reloadSeq, setReloadSeq] = useState(0);

	useEffect(() => {
		const enclosing = rootRef.current
			?.closest("[data-coding-session]")
			?.getAttribute("data-coding-session") as SessionId | null;
		setWorkspace(enclosing ?? PI_WORKSPACE);
		if (typeof window !== "undefined") {
			setMachine(extractMachineFromAddress(window.location.href, file.path));
		}
	}, [file.path]);

	const svc = serviceHold.kind === "ready" ? serviceHold.held.plain : undefined;

	// biome-ignore lint/correctness/useExhaustiveDependencies: Reload renews the capability.
	useEffect(() => {
		if (!svc || !workspace) return;
		const abort = new AbortController();
		let activeToken: string | undefined;
		setCap(undefined);
		onStatus({ kind: "loading" });

		void action
			.overlap((ctx) =>
				svc.openCapability(
					{
						workspace,
						...(machine ? { machine } : {}),
						path: file.path,
					},
					withAbortSignal(abort.signal, ctx),
				),
			)
			.then((res) => {
				if (abort.signal.aborted) {
					if (res.kind === "done") {
						void svc.revokeCapability({ token: res.value.token }, BACKGROUND_CONTEXT).catch(() => {});
					}
					return;
				}
				if (res.kind === "failed") {
					onStatus({ kind: "failed", text: res.error });
					return;
				}
				activeToken = res.value.token;
				setCap(res.value);
				onStatus({ kind: "shown" });
			});

		return () => {
			abort.abort();
			if (activeToken) {
				void svc.revokeCapability({ token: activeToken }, BACKGROUND_CONTEXT).catch(() => {});
			}
		};
	}, [svc, workspace, machine, file.path, action.overlap, onStatus, reloadSeq]);

	const iframeSrc = cap?.frameUrl;

	return (
		<div className="rcarmo-viewer-root" data-viewer-scene-file={file.path} ref={rootRef}>
			<div className="rcarmo-viewer-toolbar">
				<span className="rcarmo-viewer-badge">HTML · Three.js ready</span>
				<button
					className="rcarmo-viewer-pill-btn"
					data-viewer-scene-reload=""
					onClick={() => setReloadSeq((n) => n + 1)}
					type="button"
				>
					{t("reloadButton")}
				</button>
				{iframeSrc ? (
					<button
						className="rcarmo-viewer-pill-btn"
						data-viewer-scene-external=""
						onClick={() => window.open(iframeSrc, "_blank", "noopener,noreferrer")}
						type="button"
					>
						{t("openExternal")}
					</button>
				) : null}
			</div>
			<div className="rcarmo-viewer-body">
				{iframeSrc ? (
					<iframe
						className="rcarmo-viewer-frame"
						data-viewer-scene-frame=""
						referrerPolicy="no-referrer"
						sandbox="allow-scripts allow-downloads"
						src={iframeSrc}
						title={file.name}
					/>
				) : null}
			</div>
		</div>
	);
}

export function ViewerSidePane({ session, conversation, route }: SidePartProps<ViewerRouteSpot | undefined>) {
	const { t } = useMessages(messages);
	const prefs = useViewerPrefs();
	const side = useSessionSide();
	const where = useConversationLocation(session, conversation);
	const convLoc = where.kind === "ready" ? where.chosen : null;

	const serviceHold = useHeld(ViewerService, {}, SERVICE_STATE);
	const svc = serviceHold.kind === "ready" ? serviceHold.held.plain : undefined;
	const slotsList = serviceHold.kind === "ready" ? serviceHold.held.data.slots : undefined;
	const reloadsList = serviceHold.kind === "ready" ? serviceHold.held.data.reloads : undefined;

	const routeSpot = route.value;
	const activeSlotName = routeSpot?.kind === "slot" ? routeSpot.slot : undefined;
	const slotTarget = useMemo(() => {
		if (!activeSlotName || !slotsList) return undefined;
		const wantKey = `${session}:${activeSlotName}`;
		return slotsList.find((e) => e.key === wantKey)?.target;
	}, [activeSlotName, slotsList, session]);

	const resolvedTarget = useMemo(() => {
		if (slotTarget) {
			return {
				machine: slotTarget.machine,
				path: slotTarget.path,
				tree: slotTarget.tree === true,
				filter: slotTarget.filter ?? "",
				watchOverride: slotTarget.watch,
			};
		}
		if (routeSpot?.kind === "path") {
			return {
				machine: routeSpot.machine ?? convLoc?.machine,
				path: routeSpot.path,
				tree: routeSpot.tree === true,
				filter: routeSpot.filter ?? "",
				watchOverride: routeSpot.watch,
			};
		}
		return undefined;
	}, [slotTarget, routeSpot, convLoc?.machine]);

	const [pathDraft, setPathDraft] = useState(resolvedTarget?.path ?? "");
	const [watchEnabled, setWatchEnabled] = useState<boolean>(resolvedTarget?.watchOverride ?? prefs.watchDefault);
	const [fitMode, setFitMode] = useState<"fit" | "actual">("fit");
	const [backdrop, setBackdrop] = useState<ViewerBackdrop>(prefs.backdropDefault);
	const [localReload, setLocalReload] = useState(0);
	const [opened, setOpened] = useState<{
		readonly session: SessionId;
		readonly requestedFolder: string | undefined;
		readonly cap: ViewerCapabilitySnapshot;
		readonly requestedPath: string;
		readonly requestedMachine: MachineId | undefined;
		readonly requestedTree: boolean;
		readonly text?: string;
		readonly entries?: readonly ViewerDirectoryEntry[];
	}>();
	const cap = opened?.cap;
	const targetFolder = resolvedTarget?.machine === convLoc?.machine ? convLoc?.folder : undefined;
	const matchesTarget =
		opened?.session === session &&
		opened.requestedFolder === targetFolder &&
		opened.requestedPath === resolvedTarget?.path &&
		opened?.requestedMachine === resolvedTarget?.machine &&
		opened?.requestedTree === resolvedTarget?.tree;
	const activeMachine = resolvedTarget?.machine ?? (matchesTarget ? cap?.machine : undefined) ?? convLoc?.machine;
	const activeFolder = activeMachine === convLoc?.machine ? convLoc?.folder : undefined;
	const [errorText, setErrorText] = useState<string>();
	const [cadMesh, setCadMesh] = useState<ParsedCadMesh>();
	const [blobUrl, setBlobUrl] = useState<string>();
	const [dimensions, setDimensions] = useState<string>();
	const textBody = matchesTarget ? opened?.text : undefined;
	const dirEntries = matchesTarget ? opened?.entries : undefined;
	const [dirFilter, setDirFilter] = useState(resolvedTarget?.filter ?? "");
	const [dirTargetMode, setDirTargetMode] = useState<"preview" | "files" | "tab">("preview");

	const scrollBoxRef = useRef<HTMLElement | null>(null);
	const savedScrollTopRef = useRef(0);

	useEffect(() => {
		if (resolvedTarget?.path) setPathDraft(resolvedTarget.path);
		if (resolvedTarget?.filter !== undefined) setDirFilter(resolvedTarget.filter);
		if (resolvedTarget?.watchOverride !== undefined) setWatchEnabled(resolvedTarget.watchOverride);
	}, [resolvedTarget?.path, resolvedTarget?.filter, resolvedTarget?.watchOverride]);

	const serverReloadRev = useMemo(() => {
		if (!reloadsList) return 0;
		const wildcard = reloadsList.find((e) => e.key === `${session}:*`)?.revision ?? 0;
		const slotSpecific = activeSlotName
			? (reloadsList.find((e) => e.key === `${session}:${activeSlotName}`)?.revision ?? 0)
			: 0;
		return Math.max(wildcard, slotSpecific);
	}, [reloadsList, session, activeSlotName]);

	// Load capability & content whenever target or reload counters advance.
	useEffect(() => {
		const reloadTag = `${localReload}:${serverReloadRev}`;
		if (!svc || !resolvedTarget?.path || !reloadTag) {
			setOpened(undefined);
			setErrorText(undefined);
			return;
		}
		let cancelled = false;
		let mintedToken: string | undefined;
		let createdBlobUrl: string | undefined;

		if (scrollBoxRef.current) {
			savedScrollTopRef.current = scrollBoxRef.current.scrollTop;
		}

		void (async () => {
			try {
				setErrorText(undefined);
				const nextCap = await svc.openCapability(
					{
						workspace: session,
						...(resolvedTarget.machine ? { machine: resolvedTarget.machine } : {}),
						...(targetFolder ? { folder: targetFolder } : {}),
						path: resolvedTarget.path,
						tree: resolvedTarget.tree,
					},
					BACKGROUND_CONTEXT,
				);
				if (cancelled) {
					void svc.revokeCapability({ token: nextCap.token }, BACKGROUND_CONTEXT).catch(() => {});
					return;
				}
				mintedToken = nextCap.token;
				const next = {
					session,
					requestedFolder: targetFolder,
					cap: nextCap,
					requestedPath: resolvedTarget.path,
					requestedMachine: resolvedTarget.machine,
					requestedTree: resolvedTarget.tree,
				};
				const readsText = nextCap.kind === "text" || nextCap.kind === "markdown";
				// Publish text and directory entries only when the corresponding read has finished.
				if ((!readsText && nextCap.kind !== "directory") || nextCap.status === "missing") setOpened(next);

				if (nextCap.status === "missing") {
					setCadMesh(undefined);
					setBlobUrl(undefined);
					return;
				}

				if (nextCap.kind === "directory") {
					const dirRes = await svc.listDirectory(
						{
							workspace: session,
							machine: nextCap.machine,
							path: nextCap.resolvedPath,
						},
						BACKGROUND_CONTEXT,
					);
					if (cancelled) return;
					setOpened({ ...next, entries: dirRes.entries });
					setDimensions(`${dirRes.entries.length} ${dirRes.entries.length === 1 ? "item" : "items"}`);
					return;
				}

				if (
					nextCap.kind === "cad" ||
					nextCap.kind === "svg" ||
					nextCap.kind === "image" ||
					nextCap.kind === "markdown" ||
					nextCap.kind === "text"
				) {
					const bytesRes = await svc.readBytesBase64(
						{
							workspace: session,
							machine: nextCap.machine,
							path: nextCap.resolvedPath,
						},
						BACKGROUND_CONTEXT,
					);
					if (cancelled) return;
					const rawBytes = base64ToUint8Array(bytesRes.base64);

					if (nextCap.kind === "cad") {
						const arrayBuf = rawBytes.buffer.slice(
							rawBytes.byteOffset,
							rawBytes.byteOffset + rawBytes.byteLength,
						) as ArrayBuffer;
						const parsed = await parseCadMeshByExtension(
							extensionOfPath(nextCap.resolvedPath),
							arrayBuf,
							tessellateStepInBrowser,
						);
						if (cancelled) return;
						setCadMesh(parsed);
						setDimensions(formatCadSummary(parsed));
					} else if (nextCap.kind === "svg" || nextCap.kind === "image") {
						if (nextCap.kind === "svg") {
							setDimensions(parseSvgIntrinsicSize(new TextDecoder().decode(rawBytes)));
						} else {
							setDimensions(undefined);
						}
						createdBlobUrl = URL.createObjectURL(new Blob([rawBytes as BlobPart], { type: nextCap.mime }));
						setBlobUrl(createdBlobUrl);
					} else {
						const decoded = new TextDecoder().decode(rawBytes);
						const lineCount = decoded.length === 0 ? 0 : decoded.split("\n").length;
						setDimensions(`${lineCount} ${lineCount === 1 ? "line" : "lines"}`);
						setOpened({ ...next, text: decoded });
					}
				}
			} catch (err) {
				if (!cancelled) {
					setErrorText(err instanceof Error ? err.message : String(err));
				}
			}
		})();

		return () => {
			cancelled = true;
			if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
			if (mintedToken) {
				void svc.revokeCapability({ token: mintedToken }, BACKGROUND_CONTEXT).catch(() => {});
			}
		};
	}, [
		svc,
		session,
		targetFolder,
		resolvedTarget?.machine,
		resolvedTarget?.path,
		resolvedTarget?.tree,
		localReload,
		serverReloadRev,
	]);

	useLayoutEffect(() => {
		if (matchesTarget && opened?.text !== undefined && scrollBoxRef.current)
			scrollBoxRef.current.scrollTop = savedScrollTopRef.current;
	}, [matchesTarget, opened]);

	// Poll `statTarget` while `Watch` is enabled to auto-reload modified or newly generated files.
	useEffect(() => {
		if (!svc || !watchEnabled || !cap || !matchesTarget) return;
		const abort = new AbortController();
		let timer: ReturnType<typeof setTimeout>;
		const schedule = () => {
			timer = setTimeout(async () => {
				if (abort.signal.aborted) return;
				try {
					if (typeof document !== "undefined" && document.hidden) {
						schedule();
						return;
					}
					const stat = await svc.statTarget(
						{
							workspace: session,
							machine: cap.machine,
							path: cap.resolvedPath,
							tree: resolvedTarget?.tree === true,
						},
						withAbortSignal(abort.signal, BACKGROUND_CONTEXT),
					);
					if (
						!abort.signal.aborted &&
						(stat.status !== cap.status || stat.mtimeMs !== cap.mtimeMs || stat.size !== cap.size)
					) {
						setLocalReload((n) => n + 1);
						return;
					}
				} catch {
					// A failed poll can be retried at the next interval.
				}
				if (!abort.signal.aborted) schedule();
			}, prefs.watchIntervalMs);
		};
		schedule();
		return () => {
			abort.abort();
			clearTimeout(timer);
		};
	}, [svc, session, watchEnabled, cap, matchesTarget, resolvedTarget?.tree, prefs.watchIntervalMs]);

	const navigateToPath = useCallback(
		(nextPath: string, tree = false, machine = activeMachine) => {
			route.go({
				kind: "path",
				...(machine ? { machine } : {}),
				path: nextPath,
				...(tree ? { tree: true } : {}),
			});
		},
		[route, activeMachine],
	);

	const openFromPinboard = useCallback(
		(entry: ViewerDirectoryEntry, ev: ReactMouseEvent) => {
			if (!cap) return;
			const fullPath = joinViewerPath(cap.resolvedPath, entry.relPath);
			if (entry.kind === "directory") {
				navigateToPath(fullPath, true);
				return;
			}
			const split = ev.metaKey || ev.ctrlKey;
			if (dirTargetMode === "files" || split) {
				side?.open(
					FilePane,
					{ machine: cap.machine, path: fullPath },
					split ? { focus: false } : { focus: false, pending: true },
				);
				return;
			}
			if (dirTargetMode === "tab") {
				side?.open(ViewerPane, { kind: "path", machine: cap.machine, path: fullPath }, { focus: false });
				return;
			}
			if (svc) {
				void svc
					.setSlot(
						{
							workspace: session,
							slot: "preview",
							machine: cap.machine,
							path: fullPath,
							tree: false,
						},
						BACKGROUND_CONTEXT,
					)
					.then(() => {
						side?.open(ViewerPane, { kind: "slot", slot: "preview" }, { focus: false });
					})
					.catch(() => {});
			}
		},
		[cap, dirTargetMode, navigateToPath, session, side, svc],
	);

	const filteredDirEntries = useMemo(() => {
		const q = dirFilter.trim().toLowerCase();
		if (!q) return dirEntries;
		return dirEntries?.filter((e) => e.relPath.toLowerCase().includes(q));
	}, [dirEntries, dirFilter]);

	const shortBadge = useMemo(() => {
		if (!cap) return undefined;
		if (cap.status === "missing") return "WAITING";
		const tag = cap.kind.toUpperCase();
		return dimensions ? `${tag} · ${dimensions}` : tag;
	}, [cap, dimensions]);

	const frameSrc = useMemo(() => {
		if (!cap || cap.status !== "ready") return undefined;
		const sep = cap.frameUrl.includes("?") ? "&" : "?";
		return `${cap.frameUrl}${sep}v=${Math.round(cap.mtimeMs)}.${localReload}.${serverReloadRev}`;
	}, [cap, localReload, serverReloadRev]);

	const shareCurrent = matchesTarget && !errorText && cap?.status === "ready" ? cap : undefined;
	const parentDir = cap ? parentViewerPath(cap.resolvedPath) : null;

	if (serviceHold.kind === "unavailable") {
		return (
			<>
				<NotAvailable />
				{serviceHold.why ? <RowNote>{serviceHold.why}</RowNote> : null}
			</>
		);
	}
	if (serviceHold.kind === "failed") return <ErrorLine text={serviceHold.error} />;

	return (
		<div className="rcarmo-viewer-root" data-viewer-side-pane={session}>
			<WorkspacePathFinder
				findFiles={svc?.findFiles}
				folder={activeFolder}
				machine={activeMachine}
				noMatchesLabel={t("typeaheadNoMatches")}
				openLabel={t("openButton")}
				placeholder={t("pathPlaceholder")}
				onChange={setPathDraft}
				onOpenFile={(path, machine) => navigateToPath(path, false, machine)}
				value={pathDraft}
				workspace={session}
			/>
			<div className="rcarmo-viewer-toolbar">
				{shortBadge ? (
					<span className="rcarmo-viewer-badge" data-viewer-status-badge="">
						{shortBadge}
					</span>
				) : null}
				{cap && (cap.kind === "svg" || cap.kind === "image") ? (
					<>
						<button
							className="rcarmo-viewer-pill-btn"
							data-viewer-side-fit=""
							onClick={() => setFitMode((m) => (m === "fit" ? "actual" : "fit"))}
							type="button"
						>
							{fitMode === "fit" ? t("fitToggle") : t("actualSizeToggle")}
						</button>
						<BackdropPicker onChange={setBackdrop} value={backdrop} />
					</>
				) : null}
				<button
					aria-pressed={watchEnabled}
					className="rcarmo-viewer-pill-btn"
					data-viewer-watch-toggle=""
					onClick={() => setWatchEnabled((w) => !w)}
					type="button"
				>
					{t("watchToggle")}
				</button>
				<button
					className="rcarmo-viewer-pill-btn"
					data-viewer-reload-btn=""
					disabled={!cap && !(svc && resolvedTarget?.path && errorText)}
					onClick={() => setLocalReload((n) => n + 1)}
					type="button"
				>
					{t("reloadButton")}
				</button>
				{shareCurrent ? (
					<SendToAgent
						compact
						context={t(
							"shareReference",
							shareCurrent.resolvedPath,
							shareCurrent.machine,
							shareCurrent.kind.toUpperCase(),
						)}
						key={JSON.stringify([shareCurrent.machine, shareCurrent.resolvedPath, shareCurrent.kind])}
						source={t("paneTitle")}
						t={t}
						target={{ session, conversation }}
					/>
				) : null}
				{frameSrc && cap?.kind === "html" ? (
					<button
						className="rcarmo-viewer-pill-btn"
						data-viewer-external-btn=""
						onClick={() => window.open(frameSrc, "_blank", "noopener,noreferrer")}
						type="button"
					>
						{t("openExternal")}
					</button>
				) : null}
			</div>

			{errorText ? <ErrorLine text={errorText} /> : null}

			<div className="rcarmo-viewer-body">
				{!resolvedTarget?.path ? (
					serviceHold.kind === "ready" ? (
						<EmptyState.Root className="rcarmo-viewer-empty" data-viewer-empty="">
							<EmptyState.Body>
								<EmptyState.Copy>
									<EmptyState.Title level={2}>{t("emptyHeading")}</EmptyState.Title>
									<EmptyState.Description>{t("emptyDetail")}</EmptyState.Description>
								</EmptyState.Copy>
							</EmptyState.Body>
						</EmptyState.Root>
					) : null
				) : cap?.status === "missing" ? (
					<div className="rcarmo-viewer-empty" data-viewer-waiting="">
						<strong>{t("waitingHeading")}</strong>
						<p>{t("waitingDetail", cap.resolvedPath)}</p>
					</div>
				) : cap?.kind === "directory" ? (
					<div className="rcarmo-viewer-tree" data-viewer-tree="">
						<div className="rcarmo-viewer-tree-bar">
							<button
								aria-label={t("parentDirectory")}
								className="rcarmo-viewer-pill-btn"
								data-viewer-tree-up=""
								disabled={!parentDir}
								onClick={() => parentDir && navigateToPath(parentDir, true)}
								type="button"
							>
								↑
							</button>
							<div className="rcarmo-viewer-tree-filter-slot">
								<SearchField
									autoFocus={false}
									clearLabel={t("clearFilter")}
									data={{ "data-viewer-tree-filter": "" }}
									onChange={setDirFilter}
									placeholder={t("filterPlaceholder")}
									value={dirFilter}
								/>
							</div>
							<select
								aria-label={t("targetPaneLabel")}
								className="rcarmo-viewer-select"
								data-viewer-tree-target=""
								onChange={(e) => setDirTargetMode(e.target.value as "preview" | "files" | "tab")}
								value={dirTargetMode}
							>
								<option value="preview">{t("targetAuto")}</option>
								<option value="files">{t("targetFiles")}</option>
								<option value="tab">{t("targetNewTab")}</option>
							</select>
						</div>
						{!dirEntries || !filteredDirEntries ? null : dirEntries.length === 0 ? (
							<EmptyState.Root className="rcarmo-viewer-empty">
								<EmptyState.Body>
									<EmptyState.Copy>
										<EmptyState.Description>{t("emptyDirectory")}</EmptyState.Description>
									</EmptyState.Copy>
								</EmptyState.Body>
							</EmptyState.Root>
						) : filteredDirEntries.length === 0 ? (
							<div className="rcarmo-viewer-empty">{t("noFilterMatches")}</div>
						) : (
							<ul className="rcarmo-viewer-tree-list">
								{filteredDirEntries.map((entry) => {
									const vis = classifyTreeItemKind(entry.name, entry.kind === "directory");
									return (
										<li key={entry.relPath}>
											<button
												className="rcarmo-viewer-tree-row"
												data-kind={vis}
												data-viewer-tree-item={entry.relPath}
												onClick={(ev) => openFromPinboard(entry, ev)}
												type="button"
											>
												<TreeKindGlyph kind={vis} />
												<span>{entry.kind === "directory" ? `${entry.name}/` : entry.name}</span>
											</button>
										</li>
									);
								})}
							</ul>
						)}
					</div>
				) : cap?.kind === "cad" && cadMesh ? (
					<CadViewportSurface mesh={cadMesh} />
				) : (cap?.kind === "svg" || cap?.kind === "image") && blobUrl ? (
					<div className="rcarmo-viewer-stage" data-backdrop={backdrop} data-zoom={fitMode}>
						<img
							alt={cap.entryRelPath}
							className="rcarmo-viewer-graphic"
							data-viewer-side-img=""
							decoding="async"
							onLoad={(ev) => {
								const img = ev.currentTarget;
								if (img.naturalWidth && img.naturalHeight) {
									setDimensions(`${img.naturalWidth}×${img.naturalHeight}`);
								}
							}}
							src={blobUrl}
						/>
					</div>
				) : cap?.kind === "markdown" && textBody !== undefined ? (
					<div
						className="rcarmo-viewer-markdown"
						data-selectable={textBody.trim() ? "" : undefined}
						data-viewer-side-markdown=""
						ref={(el) => {
							scrollBoxRef.current = el;
						}}
					>
						<Markdown text={textBody} />
					</div>
				) : cap?.kind === "text" && textBody !== undefined ? (
					<pre
						className="rcarmo-viewer-code"
						data-selectable={textBody ? "" : undefined}
						data-viewer-side-code=""
						ref={(el) => {
							scrollBoxRef.current = el;
						}}
					>
						{textBody}
					</pre>
				) : cap?.kind === "video" && frameSrc ? (
					<div className="rcarmo-viewer-stage">
						{/* biome-ignore lint/a11y/useMediaCaption: arbitrary user-generated workspace video files lack caption tracks */}
						<video className="rcarmo-viewer-graphic" controls playsInline preload="metadata" src={frameSrc} />
					</div>
				) : cap?.kind === "audio" && frameSrc ? (
					<div className="rcarmo-viewer-stage">
						{/* biome-ignore lint/a11y/useMediaCaption: arbitrary workspace audio files lack caption tracks */}
						<audio controls preload="metadata" src={frameSrc} />
					</div>
				) : cap?.kind === "pdf" && frameSrc ? (
					<iframe className="rcarmo-viewer-frame" src={frameSrc} title={cap.entryRelPath || "PDF"} />
				) : cap?.kind === "html" && frameSrc ? (
					<iframe
						className="rcarmo-viewer-frame"
						data-viewer-side-frame=""
						referrerPolicy="no-referrer"
						sandbox="allow-scripts allow-downloads"
						src={frameSrc}
						title={cap.entryRelPath || "Scene"}
					/>
				) : null}
			</div>
		</div>
	);
}
