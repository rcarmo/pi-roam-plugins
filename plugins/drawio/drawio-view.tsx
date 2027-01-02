import "./drawio-view.css";
import { Button } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	type Context,
	lastName,
	type SessionId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	ConfirmPopover,
	ErrorLine,
	type Held,
	NotAvailable,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { FileViewerProps, ViewedFile, ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import { SendThingSnapshot } from "../../shared/thing-editor/send.web.tsx";
import {
	type DiagramSnapshot,
	type DiagramSummary,
	type DiagramTarget,
	type DrawioDiagramId,
	DrawioService,
	diagramKind,
	MAX_DIAGRAM_BYTES,
	type SaveResult,
} from "./contract.ts";
import { DrawioPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import {
	assetPort,
	filesTarget,
	frameAssetPath,
	framePage,
	framePageIndex,
	framePages,
	framePort,
	frameToken,
	type ImageFormat,
	type ImageRequest,
	imageExportResult,
	protocolObject,
	svgSaveData,
} from "./protocol.ts";

const NO_READ = [] as const;
const MAX_ASSET_BYTES = 12 * 1024 * 1024;
const MAX_ASSET_CACHE_BYTES = 32 * 1024 * 1024;
const IMAGE_EXPORT_TIMEOUT = 15_000;
const IMAGE_LIMIT = 8 * 1024 * 1024;
type Client = Held<typeof DrawioService, typeof NO_READ>["plain"];
export type DrawioSource = {
	readonly open: (ctx: Context) => Promise<DiagramSnapshot>;
	readonly save: (xml: string, revision: string, ctx: Context) => Promise<SaveResult>;
};
type CloseGuard = () => boolean;
type ThingShare = {
	readonly diagram: DrawioDiagramId;
	readonly session?: SessionId | undefined;
	readonly authorize: (revision: string, ctx: Context) => Promise<boolean>;
};
type EditorSurfaceProps = {
	readonly path: string;
	readonly source: DrawioSource;
	readonly sendTarget?: SendTarget | undefined;
	readonly closeKey?: string | undefined;
	readonly onGuard?: ((guard: CloseGuard | undefined) => void) | undefined;
	readonly onStatus?: ReportStatus | undefined;
	readonly fallback?: ReactNode;
	readonly thingShare?: ThingShare | undefined;
	readonly watch?:
		| { readonly readable: boolean; readonly revision: string | undefined; readonly writable: boolean }
		| undefined;
};
type ReportStatus = (status: ViewerStatus) => void;
function errorText(err: unknown) {
	return err instanceof Error ? err.message : String(err);
}

/** Download on the reader's browser. Never turn exports into workspace writes. */
function downloadImage(path: string, format: ImageFormat, blob: Blob) {
	const name = lastName(path).replace(/\.(?:drawio|dio)(?:\.svg)?$/i, "") || "diagram";
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = `${name}-export.${format}`;
	document.body.append(link);
	try {
		link.click();
	} finally {
		link.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
}

export function DrawioFileViewer({ file, onStatus }: FileViewerProps) {
	if (diagramKind(file.name) === undefined) return <SvgPreview file={file} reportStatus={onStatus} />;
	return <FileDiagram file={file} onStatus={onStatus} />;
}

function FileDiagram({ file, onStatus }: { file: ViewedFile; onStatus: ReportStatus }) {
	const [target, setTarget] = useState<DiagramTarget>();
	const { t } = useMessages(messages);
	useEffect(() => {
		let active = true;
		// Use the identity of this specific ViewedFile, even when two panes show the same path on different machines.
		void file.url("once", BACKGROUND_CONTEXT).then(
			(url) => {
				if (!active) return;
				const target = filesTarget(url, location.origin, file.path);
				if (target) setTarget(target);
				else onStatus({ kind: "failed", text: t("wrongFileLink") });
			},
			(err) => {
				if (active) onStatus({ kind: "failed", text: errorText(err) });
			},
		);
		return () => {
			active = false;
		};
	}, [file, onStatus, t]);
	return (
		target && (
			<DrawioEditor
				target={target}
				onStatus={onStatus}
				fallback={diagramKind(file.name) === "svg" ? <SvgPreview file={file} /> : undefined}
			/>
		)
	);
}

/** An SVG image context is inert: no scripts or linked external resources. Never inject markup into Pi Roam. */
export function SvgPreview({ file, reportStatus }: { file: ViewedFile; reportStatus?: ReportStatus | undefined }) {
	const [src, setSrc] = useState<string>();
	const [failed, setFailed] = useState(false);
	const { t } = useMessages(messages);
	useEffect(() => {
		const abort = new AbortController();
		let objectUrl: string | undefined;
		const fail = () => {
			if (abort.signal.aborted) return;
			setFailed(true);
			reportStatus?.({ kind: "failed", text: t("previewFailed") });
		};
		void (async () => {
			if (file.size > IMAGE_LIMIT) return fail();
			const url = await file.url("once", BACKGROUND_CONTEXT);
			if (abort.signal.aborted) return;
			const response = await fetch(url, { signal: abort.signal });
			if (!response.ok || !response.body) return fail();
			const reader = response.body.getReader();
			let bytes = 0;
			const chunks: Uint8Array<ArrayBuffer>[] = [];
			for (;;) {
				const item = await reader.read();
				if (item.done) break;
				bytes += item.value.byteLength;
				if (bytes > IMAGE_LIMIT) {
					await reader.cancel();
					return fail();
				}
				chunks.push(new Uint8Array(item.value));
			}
			if (abort.signal.aborted) return;
			objectUrl = URL.createObjectURL(new Blob(chunks, { type: "image/svg+xml" }));
			setSrc(objectUrl);
		})().catch(fail);
		return () => {
			abort.abort();
			if (objectUrl) URL.revokeObjectURL(objectUrl);
		};
	}, [file, reportStatus, t]);
	if (failed)
		return reportStatus ? null : (
			<p className="drawio-note" role="alert">
				{t("previewFailed")}
			</p>
		);
	return (
		src && (
			<img
				className="drawio-image"
				alt={file.name}
				src={src}
				onLoad={() => reportStatus?.({ kind: "shown" })}
				onError={() => {
					setFailed(true);
					reportStatus?.({ kind: "failed", text: t("previewFailed") });
				}}
			/>
		)
	);
}

export function DrawioEditor({
	target,
	...props
}: Omit<EditorSurfaceProps, "path" | "source" | "thingShare" | "watch"> & { target: DiagramTarget }) {
	const { t } = useMessages(messages);
	const held = useHeld(DrawioService, {}, NO_READ);
	const client = held.kind === "ready" ? held.held.plain : undefined;
	const { onStatus } = props;
	useEffect(() => {
		if (!client && held.kind !== "loading") onStatus?.({ kind: "shown" });
	}, [client, held.kind, onStatus]);
	return client ? (
		<FileEditorSurface
			key={`${target.workspace}\0${target.machine}\0${target.path}`}
			target={target}
			client={client}
			{...props}
		/>
	) : held.kind === "loading" ? (
		<LoadingStatus className="drawio-note" label={t("loading")} />
	) : (
		<p className="drawio-note" role="alert">
			{t("frameFailed")}
		</p>
	);
}
function FileEditorSurface({
	target,
	client,
	...props
}: Omit<EditorSurfaceProps, "path" | "source"> & { target: DiagramTarget; client: Client }) {
	const { workspace, machine, path } = target;
	const source = useMemo<DrawioSource>(
		() => ({
			open: (ctx) => client.open({ workspace, machine, path }, ctx),
			save: (content, expected, ctx) =>
				client.save({ target: { workspace, machine, path }, content, expected }, ctx),
		}),
		[client, workspace, machine, path],
	);
	return <DrawioEditorSurface {...props} path={path} source={source} />;
}

/** One iframe lifecycle for Files, native Things and the session side pane. */
export function DrawioEditorSurface({
	source,
	path,
	sendTarget,
	closeKey,
	onStatus,
	fallback,
	onGuard,
	thingShare,
	watch,
}: EditorSurfaceProps) {
	const { t } = useMessages(messages);
	const shown = usePaneShown();
	const [reload, setReload] = useState(0);
	const [loaded, setLoaded] = useState<({ snapshot: DiagramSnapshot } | { error: string }) & { epoch: number }>();
	const [baseRevision, setBaseRevision] = useState<string>();
	const [blocked, setBlocked] = useState(false);
	const frameGuard = useRef<CloseGuard | undefined>(undefined);
	const canRead = watch?.readable ?? true;
	const watchRevision = watch?.revision;
	const watchWritable = watch?.writable;
	const watcher = useRef(watchRevision);
	watcher.current = watchRevision;
	const promptedRevision = useRef<string | undefined>(undefined);
	const report = useRef(onStatus);
	report.current = onStatus;
	useLayoutEffect(() => {
		onGuard?.(() => frameGuard.current?.() ?? false);
		return () => onGuard?.(undefined);
	}, [onGuard]);
	const reloadContent = useCallback(() => {
		setBlocked(false);
		setReload((count) => count + 1);
	}, []);
	useEffect(() => {
		if (!canRead) {
			if (!frameGuard.current?.()) setLoaded(undefined);
			return;
		}
		// A still-mounted editor owns the draft in its opaque iframe. Re-admission
		// resumes that exact frame, rather than reopening the saved revision over it.
		if (frameGuard.current?.()) return;
		const abort = new AbortController();
		promptedRevision.current = watcher.current;
		report.current?.({ kind: "shown" });
		void source.open(withAbortSignal(abort.signal, BACKGROUND_CONTEXT)).then(
			(snapshot) => {
				if (abort.signal.aborted) return;
				setBaseRevision(snapshot.revision);
				setLoaded({ snapshot, epoch: reload });
			},
			(err) => {
				if (!abort.signal.aborted) setLoaded({ error: errorText(err), epoch: reload });
			},
		);
		return () => abort.abort();
	}, [source, reload, canRead]);
	useEffect(() => {
		if (
			!canRead ||
			!shown ||
			!watchRevision ||
			!loaded ||
			loaded.epoch !== reload ||
			blocked ||
			frameGuard.current?.()
		)
			return;
		if (
			(watchRevision !== baseRevision && watchRevision !== promptedRevision.current) ||
			("snapshot" in loaded && watchWritable !== loaded.snapshot.writable)
		)
			reloadContent();
	}, [canRead, shown, watchRevision, watchWritable, loaded, reload, blocked, baseRevision, reloadContent]);
	if (!canRead && (!loaded || "error" in loaded || !blocked)) return <NotAvailable />;
	if (!loaded || loaded.epoch !== reload) return <LoadingStatus className="drawio-note" label={t("loading")} />;
	if ("error" in loaded)
		return (
			<p className="drawio-note" role="alert">
				{loaded.error}
			</p>
		);
	const { snapshot } = loaded;
	if (!snapshot.frame || !frameToken(snapshot.frame))
		return (
			<>
				<p className="drawio-note" role="alert">
					{snapshot.setupError ?? t("frameFailed")}
				</p>
				{fallback}
			</>
		);
	return (
		<DrawioFrame
			key={snapshot.frame}
			snapshot={snapshot}
			path={path}
			sendTarget={sendTarget}
			closeKey={closeKey}
			thingShare={thingShare}
			canWrite={watch?.writable}
			canRead={canRead}
			onBlocked={setBlocked}
			frameGuard={frameGuard}
			onSaved={setBaseRevision}
			save={(content, expected) => source.save(content, expected, BACKGROUND_CONTEXT)}
			onReload={reloadContent}
		/>
	);
}

type ViewState = "loading" | "ready" | "unsaved" | "saving" | "saved" | "conflict";

export function DrawioFrame({
	snapshot,
	path,
	sendTarget,
	closeKey,
	save,
	onReload,
	thingShare,
	canWrite,
	canRead = true,
	onBlocked,
	frameGuard,
	onSaved,
}: {
	snapshot: DiagramSnapshot;
	path: string;
	sendTarget?: SendTarget | undefined;
	closeKey?: string | undefined;
	save: (content: string, expected: string) => Promise<SaveResult>;
	onReload: () => void;
	thingShare?: ThingShare | undefined;
	canWrite?: boolean | undefined;
	canRead?: boolean;
	onBlocked?: ((blocked: boolean) => void) | undefined;
	frameGuard?: RefObject<CloseGuard | undefined> | undefined;
	onSaved?: ((revision: string) => void) | undefined;
}) {
	const pathRef = useRef(path);
	pathRef.current = path;
	const isThing = thingShare !== undefined;
	// The frame's editor/viewer mode is fixed at creation. Never show a writable
	// frame to a reader. A dirty frame stays parked until Write is restored.
	const suspended = !canRead || (snapshot.writable && canWrite === false);
	const access = useRef({ read: canRead, active: !suspended, write: canWrite !== false });
	access.current = { read: canRead, active: !suspended, write: canWrite !== false };
	const ref = useRef<HTMLIFrameElement>(null);
	const saveRef = useRef(save);
	const requestSave = useRef<() => void>(undefined);
	const requestImage = useRef<(format: ImageFormat) => void>(undefined);
	const selectPage = useRef<(index: number) => void>(undefined);
	saveRef.current = save;
	const { t } = useMessages(messages);
	const translate = useRef(t);
	translate.current = t;
	const [src, setSrc] = useState<string>();
	const [status, setStatus] = useState<ViewState>("loading");
	const [frameFailed, setFrameFailed] = useState(false);
	const [actionError, setActionError] = useState<string>();
	const [exportingImage, setExportingImage] = useState(false);
	const [pages, setPages] = useState<ReturnType<typeof framePages>>();
	const activePage = useRef<ReturnType<typeof framePage>>(undefined);
	const [editing, setEditing] = useState(false);
	const [preview, setPreview] = useState(false);
	const [saved, setSaved] = useState<{ revision: string; summary: DiagramSummary | undefined }>(() => ({
		revision: snapshot.revision,
		summary: snapshot.summary,
	}));
	const unsaved = status === "unsaved" || status === "conflict" || status === "saving" || editing;
	const shown = usePaneShown();
	const busyRef = useRef({ status, editing, preview: false });
	const updateStatus = useCallback((next: ViewState) => {
		busyRef.current.status = next;
		setStatus(next);
	}, []);
	const updateEditing = useCallback((active: boolean) => {
		busyRef.current.editing = active;
		setEditing(active);
	}, []);
	const updatePreview = useCallback((open: boolean) => {
		busyRef.current.preview = open;
		setPreview(open);
	}, []);
	const guard = useCallback(() => {
		const { status, editing, preview } = busyRef.current;
		return preview || editing || status === "unsaved" || status === "conflict" || status === "saving";
	}, []);
	usePaneCloseProtection(DrawioPane.part, closeKey, guard);
	useLayoutEffect(() => {
		if (!frameGuard) return;
		frameGuard.current = guard;
		return () => {
			frameGuard.current = undefined;
		};
	}, [frameGuard, guard]);
	useLayoutEffect(() => {
		onBlocked?.(unsaved || preview);
	}, [onBlocked, unsaved, preview]);
	useEffect(() => {
		const frame = snapshot.frame;
		const token = frame && frameToken(frame);
		if (!frame || !token) return;
		let port: MessagePort | undefined;
		let assets: MessagePort | undefined;
		const assetAbort = new AbortController();
		const assetCache = new Map<string, Promise<{ type: string; body: ArrayBuffer }>>();
		let assetCacheBytes = 0;
		const frameBase = frame.slice(0, frame.indexOf("index.html"));
		// The sandboxed frame's own requests carry no sign-in cookie, so a sign-in proxy in
		// front of Pi (Radius) refuses them. Fetch bundled assets here, signed in, and hand
		// them over the frame's private asset channel instead.
		function serveAsset(event: MessageEvent) {
			const data = event.data as { id?: unknown; path?: unknown } | null;
			if (!data || typeof data !== "object" || !Number.isSafeInteger(data.id)) return;
			const id = data.id as number;
			const path = frameAssetPath(data.path);
			const reply = (message: Record<string, unknown>, transfer: Transferable[] = []) =>
				assets?.postMessage(message, transfer);
			if (!path || !access.current.read) {
				reply({ id, ok: false, status: 404 });
				return;
			}
			let pending = assetCache.get(path);
			if (!pending) {
				const url = frameBase + path.split("/").map(encodeURIComponent).join("/");
				pending = (async () => {
					const response = await fetch(url, { credentials: "same-origin", signal: assetAbort.signal });
					if (!response.ok) throw new Error(`asset ${response.status}`);
					const body = await response.arrayBuffer();
					if (body.byteLength > MAX_ASSET_BYTES) throw new Error("asset too large");
					return { type: response.headers.get("content-type") ?? "application/octet-stream", body };
				})();
				if (assetCacheBytes < MAX_ASSET_CACHE_BYTES) {
					assetCache.set(path, pending);
					pending.then(
						({ body }) => {
							assetCacheBytes += body.byteLength;
						},
						() => assetCache.delete(path),
					);
				}
			}
			void pending.then(
				({ type, body }) => {
					const copy = body.slice(0);
					if (access.current.read) reply({ id, ok: true, type, body: copy }, [copy]);
					else reply({ id, ok: false, status: 404 });
				},
				() => reply({ id, ok: false, status: 502 }),
			);
		}
		let revision = snapshot.revision;
		let closed = false;
		let initialized = false;
		let loaded = false;
		let pageCount = 0;
		let conflict = false;
		let saving = false;
		let edits = 0;
		let saveId = 0;
		let imageId = 0;
		let imagePending: (ImageRequest & { timer: ReturnType<typeof setTimeout> }) | undefined;
		let svgSavePending: { id: number; timer: ReturnType<typeof setTimeout>; edits: number } | undefined;
		const setupTimer = setTimeout(() => setFrameFailed(true), 20_000);
		const send = (message: Record<string, unknown>) => port?.postMessage(JSON.stringify(message));
		async function commit(content: string, savingAt: number) {
			if (saving || conflict || closed || !access.current.active || !access.current.write) return;
			saving = true;
			updateStatus("saving");
			setActionError(undefined);
			try {
				const result = await saveRef.current(content, revision);
				if (closed) return;
				if (result.ok) {
					revision = result.revision;
					setSaved({ revision, summary: result.summary });
					onSaved?.(revision);
					const dirty = savingAt !== edits;
					updateStatus(dirty ? "unsaved" : "saved");
					send({ action: "status", modified: dirty });
				} else {
					conflict = true;
					updateStatus("conflict");
					send({ action: "status", modified: true });
				}
			} catch (err) {
				if (closed) return;
				setActionError(`${translate.current("saveFailed")} ${errorText(err)}`);
				updateStatus("unsaved");
				send({ action: "status", modified: true });
			} finally {
				saving = false;
			}
		}
		function received(event: MessageEvent) {
			if (loaded && imagePending) {
				const image = imageExportResult(event.data, imagePending);
				if (image !== undefined) {
					const { format, timer } = imagePending;
					clearTimeout(timer);
					imagePending = undefined;
					setExportingImage(false);
					try {
						if (!access.current.active) return;
						if (image) downloadImage(pathRef.current, format, image);
						else setActionError(translate.current("exportImageFailed"));
					} catch {
						setActionError(translate.current("exportImageFailed"));
					}
					return;
				}
			}
			const msg = protocolObject(event.data);
			if (!msg) return;
			if (msg.event === "init" && !initialized && access.current.read) {
				initialized = true;
				send({
					action: "load",
					xml: snapshot.xml,
					title: lastName(pathRef.current),
					autosave: snapshot.writable ? 1 : 0,
				});
				return;
			}
			if (msg.event === "load" && initialized && !loaded) {
				loaded = true;
				clearTimeout(setupTimer);
				requestImage.current = (format) => {
					if (imagePending || closed || !access.current.active) return;
					const id = ++imageId;
					setActionError(undefined);
					setExportingImage(true);
					imagePending = {
						id,
						format,
						timer: setTimeout(() => {
							imagePending = undefined;
							setExportingImage(false);
							setActionError(translate.current("exportImageFailed"));
						}, IMAGE_EXPORT_TIMEOUT),
					};
					send({ action: "drawio-export-image", id, format });
				};
				if (snapshot.writable)
					requestSave.current = () => {
						if (access.current.active && access.current.write)
							send({ action: "invokeAction", actionName: "save" });
					};
				else {
					const list = framePages(msg);
					pageCount = list?.names.length ?? 0;
					setPages(list);
					selectPage.current = (index) => {
						if (access.current.active && framePageIndex(index, pageCount) !== undefined)
							send({ action: "drawio-select-page", index });
					};
				}
				activePage.current = framePage(msg.piPage) ?? { index: 0, name: "" };
				setFrameFailed(false);
				setActionError(undefined);
				updateStatus("ready");
				return;
			}
			if (loaded && msg.event === "drawio-page") {
				const page = framePage(msg);
				if (snapshot.writable) {
					if (page) activePage.current = page;
				} else {
					const active = framePageIndex(msg.index, pageCount);
					if (active !== undefined) setPages((list) => list && { ...list, active });
					if (page && (pageCount === 0 ? page.index === 0 : page.index === active)) activePage.current = page;
				}
				return;
			}
			if (loaded && snapshot.writable && msg.event === "drawio-editing") {
				if (typeof msg.active === "boolean") updateEditing(msg.active);
				return;
			}
			if (!loaded || !snapshot.writable) return;
			if (msg.event === "autosave") {
				const page = framePage(msg.piPage);
				if (page) activePage.current = page;
				edits++;
				if (!saving && !svgSavePending && !conflict) updateStatus("unsaved");
				return;
			}
			if (conflict || !access.current.active || !access.current.write) return;
			if (
				msg.event === "save" &&
				typeof msg.xml === "string" &&
				msg.xml.length <= MAX_DIAGRAM_BYTES &&
				!saving &&
				!svgSavePending
			) {
				if (isThing || diagramKind(pathRef.current) !== "svg") {
					void commit(msg.xml, edits);
					return;
				}
				const id = ++saveId;
				updateStatus("saving");
				setActionError(undefined);
				svgSavePending = {
					id,
					edits,
					timer: setTimeout(() => {
						svgSavePending = undefined;
						updateStatus("unsaved");
						setActionError(translate.current("exportFailed"));
						send({ action: "status", modified: true });
					}, 15_000),
				};
				send({ action: "export", format: "xmlsvg", asText: true, embedImages: false, piSaveId: id });
				return;
			}
			if (svgSavePending) {
				const svg = svgSaveData(msg, svgSavePending.id);
				if (svg !== undefined) {
					const requestedAt = svgSavePending.edits;
					clearTimeout(svgSavePending.timer);
					svgSavePending = undefined;
					void commit(svg, requestedAt);
				}
			}
		}
		function bind(event: MessageEvent) {
			if (!assets) {
				assets = assetPort(event, ref.current?.contentWindow ?? null, token!);
				if (assets) {
					assets.onmessage = serveAsset;
					return;
				}
			}
			if (port) return;
			port = framePort(event, ref.current?.contentWindow ?? null, token!);
			if (port) port.onmessage = received;
		}
		window.addEventListener("message", bind);
		setSrc(frame);
		return () => {
			closed = true;
			clearTimeout(setupTimer);
			if (svgSavePending) clearTimeout(svgSavePending.timer);
			if (imagePending) clearTimeout(imagePending.timer);
			window.removeEventListener("message", bind);
			requestSave.current = undefined;
			requestImage.current = undefined;
			selectPage.current = undefined;
			assetAbort.abort();
			assets?.close();
			port?.close();
		};
	}, [snapshot, isThing, onSaved, updateStatus, updateEditing]);
	const nativeShare = thingShare && {
		compact: true,
		source: t("drawio"),
		t,
		onPreviewChange: updatePreview,
		disabled: !shown || suspended,
		context: [
			t("shareThing", thingShare.diagram),
			t("shareRevision", saved.revision),
			...(saved.summary ? [t("shareCounts", saved.summary.pages, saved.summary.nodes, saved.summary.edges)] : []),
		].join("\n"),
		guard: { denied: t("shareRefused"), authorize: (ctx: Context) => thingShare.authorize(saved.revision, ctx) },
	};
	const toolbar = !suspended && (
		<>
			{status === "loading" && !frameFailed ? <LoadingStatus className="drawio-note" label={t("loading")} /> : null}
			{frameFailed && (
				<p className="drawio-note" role="alert">
					{t("frameFailed")}
				</p>
			)}
			{actionError && <ErrorLine text={actionError} />}
			{status === "conflict" && (
				<div className="drawio-toolbar">
					<p className="drawio-note" role="alert">
						{t(thingShare ? "thingConflict" : "conflict")}
					</p>
					<ConfirmPopover
						act={t("reloadConfirm")}
						onConfirm={async () => onReload()}
						text={t("reloadWarning")}
						title={t("reloadTitle")}
						trigger={
							<Button density="compact" hierarchy="secondary">
								{t(thingShare ? "reloadThing" : "reload")}
							</Button>
						}
					/>
				</div>
			)}
			{!snapshot.writable && (
				<div className="drawio-toolbar">
					<p className="drawio-note">{t("readOnly")}</p>
					{pages && (
						<div className="drawio-page-picker">
							<span aria-hidden="true">{t("page")}</span>
							<TargetPicker
								label={t("page")}
								items={pages.names.map((name, index) => ({
									value: String(index),
									label: name || t("pageNumber", index + 1),
								}))}
								value={String(pages.active)}
								onChange={(value) => selectPage.current?.(Number(value))}
							/>
						</div>
					)}
				</div>
			)}
			<div className="drawio-toolbar drawio-status">
				{status !== "loading" && (
					<>
						<Button
							className="drawio-export-png"
							density="compact"
							hierarchy="secondary"
							disabled={exportingImage}
							onClick={() => requestImage.current?.("png")}
						>
							{t("exportPng")}
						</Button>
						<Button
							className="drawio-export-svg"
							density="compact"
							hierarchy="secondary"
							disabled={exportingImage}
							onClick={() => requestImage.current?.("svg")}
						>
							{t("exportSvg")}
						</Button>
					</>
				)}
				{nativeShare &&
					status !== "loading" &&
					!frameFailed &&
					(sendTarget ? (
						<SendToAgent {...nativeShare} target={sendTarget} />
					) : (
						<SendThingSnapshot {...nativeShare} session={thingShare?.session} />
					))}
				{!thingShare && sendTarget && status !== "loading" && !frameFailed && (
					<SendToAgent
						compact
						disabled={!shown}
						context={() => {
							const page = activePage.current;
							if (!page) return null;
							const number = t("pageNumber", page.index + 1);
							const label = page.name.trim() ? `${number} — ${page.name}` : number;
							return [t("shareFile", path), t("sharePage", label), unsaved ? t("shareDraft") : null]
								.filter((line) => line !== null)
								.join("\n");
						}}
						source={t("drawio")}
						t={t}
						target={sendTarget}
					/>
				)}
				<output className="drawio-note">{exportingImage ? t("exportingImage") : null}</output>
				<output className="drawio-note">
					{status === "loading"
						? t("loading")
						: status === "saving"
							? t("saving")
							: status === "saved"
								? t("saved")
								: status === "unsaved"
									? t("unsaved")
									: null}
				</output>
				{snapshot.writable && (
					<Button
						className="drawio-save"
						density="compact"
						hierarchy={canWrite !== false && status === "unsaved" ? "primary" : "secondary"}
						disabled={canWrite === false || status === "loading" || status === "saving" || status === "conflict"}
						onClick={() => requestSave.current?.()}
					>
						{t("save")}
					</Button>
				)}
			</div>
		</>
	);
	return (
		<>
			{suspended &&
				(canRead ? (
					<output className="drawio-note">{t(unsaved ? "writePaused" : "readOnly")}</output>
				) : (
					<NotAvailable />
				))}
			<div
				className="drawio-view"
				data-drawio-status={suspended ? undefined : status}
				inert={suspended}
				style={suspended ? { display: "none" } : undefined}
			>
				{toolbar}
				{src && (
					<iframe ref={ref} title={t("drawio")} sandbox="allow-scripts" referrerPolicy="no-referrer" src={src} />
				)}
			</div>
		</>
	);
}
