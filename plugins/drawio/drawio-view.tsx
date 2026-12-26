import "./drawio-view.css";
import { Button } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, lastName } from "@earendil-works/pi-roam/v1";
import { ConfirmPopover, ErrorLine, type Held, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { FileViewerProps, ViewedFile, ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import {
	type DiagramSnapshot,
	type DiagramTarget,
	DrawioService,
	diagramKind,
	MAX_DIAGRAM_BYTES,
	type SaveResult,
} from "./contract.ts";
import { DrawioPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import {
	filesTarget,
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
const IMAGE_EXPORT_TIMEOUT = 15_000;
const IMAGE_LIMIT = 8 * 1024 * 1024;
type Client = Held<typeof DrawioService, typeof NO_READ>["plain"];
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
	sendTarget,
	closeKey,
	onStatus,
	fallback,
}: {
	target: DiagramTarget;
	sendTarget?: SendTarget | undefined;
	closeKey?: string | undefined;
	onStatus?: ReportStatus | undefined;
	fallback?: ReactNode;
}) {
	const { t } = useMessages(messages);
	const held = useHeld(DrawioService, {}, NO_READ);
	const client = held.kind === "ready" ? held.held.plain : undefined;
	useEffect(() => {
		if (!client && held.kind !== "loading") onStatus?.({ kind: "shown" });
	}, [client, held.kind, onStatus]);
	return client ? (
		<OpenEditor
			key={`${target.workspace}\0${target.machine}\0${target.path}`}
			client={client}
			target={target}
			sendTarget={sendTarget}
			closeKey={closeKey}
			onStatus={onStatus}
			fallback={fallback}
		/>
	) : held.kind === "loading" ? (
		<output className="drawio-note">{t("loading")}</output>
	) : (
		<p className="drawio-note" role="alert">
			{t("frameFailed")}
		</p>
	);
}

function OpenEditor({
	client,
	target,
	sendTarget,
	closeKey,
	onStatus,
	fallback,
}: {
	client: Client;
	target: DiagramTarget;
	sendTarget?: SendTarget | undefined;
	closeKey?: string | undefined;
	onStatus?: ReportStatus | undefined;
	fallback?: ReactNode;
}) {
	const { t } = useMessages(messages);
	const [reload, setReload] = useState(0);
	const [loaded, setLoaded] = useState<({ snapshot: DiagramSnapshot } | { error: string }) & { epoch: number }>();
	const { machine, workspace, path } = target;
	useEffect(() => {
		let active = true;
		onStatus?.({ kind: "shown" });
		setLoaded(undefined);
		void client.open({ machine, workspace, path }, BACKGROUND_CONTEXT).then(
			(snapshot) => {
				if (active) setLoaded({ snapshot, epoch: reload });
			},
			(err) => {
				if (active) setLoaded({ error: errorText(err), epoch: reload });
			},
		);
		return () => {
			active = false;
		};
	}, [client, machine, workspace, path, onStatus, reload]);
	if (!loaded || loaded.epoch !== reload) return <output className="drawio-note">{t("loading")}</output>;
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
			save={(content, expected) =>
				client.save({ target: { machine, workspace, path }, content, expected }, BACKGROUND_CONTEXT)
			}
			onReload={() => {
				setLoaded(undefined);
				setReload((count) => count + 1);
			}}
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
}: {
	snapshot: DiagramSnapshot;
	path: string;
	sendTarget?: SendTarget | undefined;
	closeKey?: string | undefined;
	save: (content: string, expected: string) => Promise<SaveResult>;
	onReload: () => void;
}) {
	const ref = useRef<HTMLIFrameElement>(null);
	const saveRef = useRef(save);
	const requestSave = useRef<() => void>(undefined);
	const requestImage = useRef<(format: ImageFormat) => void>(undefined);
	const selectPage = useRef<(index: number) => void>(undefined);
	saveRef.current = save;
	const { t } = useMessages(messages);
	const [src, setSrc] = useState<string>();
	const [status, setStatus] = useState<ViewState>("loading");
	const [frameFailed, setFrameFailed] = useState(false);
	const [actionError, setActionError] = useState<string>();
	const [exportingImage, setExportingImage] = useState(false);
	const [pages, setPages] = useState<ReturnType<typeof framePages>>();
	const activePage = useRef<ReturnType<typeof framePage>>(undefined);
	const [editing, setEditing] = useState(false);
	const unsaved = status === "unsaved" || status === "conflict" || status === "saving" || editing;
	const shown = usePaneShown();
	usePaneCloseProtection(DrawioPane.part, closeKey, unsaved);
	useEffect(() => {
		const frame = snapshot.frame;
		const token = frame && frameToken(frame);
		if (!frame || !token) return;
		let port: MessagePort | undefined;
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
			if (saving || conflict || closed) return;
			saving = true;
			setStatus("saving");
			setActionError(undefined);
			try {
				const result = await saveRef.current(content, revision);
				if (closed) return;
				if (result.ok) {
					revision = result.revision;
					const dirty = savingAt !== edits;
					setStatus(dirty ? "unsaved" : "saved");
					send({ action: "status", modified: dirty });
				} else {
					conflict = true;
					setStatus("conflict");
					send({ action: "status", modified: true });
				}
			} catch (err) {
				if (closed) return;
				setActionError(`${t("saveFailed")} ${errorText(err)}`);
				setStatus("unsaved");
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
						if (image) downloadImage(path, format, image);
						else setActionError(t("exportImageFailed"));
					} catch {
						setActionError(t("exportImageFailed"));
					}
					return;
				}
			}
			const msg = protocolObject(event.data);
			if (!msg) return;
			if (msg.event === "init" && !initialized) {
				initialized = true;
				send({ action: "load", xml: snapshot.xml, title: lastName(path), autosave: snapshot.writable ? 1 : 0 });
				return;
			}
			if (msg.event === "load" && initialized && !loaded) {
				loaded = true;
				clearTimeout(setupTimer);
				requestImage.current = (format) => {
					if (imagePending || closed) return;
					const id = ++imageId;
					setActionError(undefined);
					setExportingImage(true);
					imagePending = {
						id,
						format,
						timer: setTimeout(() => {
							imagePending = undefined;
							setExportingImage(false);
							setActionError(t("exportImageFailed"));
						}, IMAGE_EXPORT_TIMEOUT),
					};
					send({ action: "drawio-export-image", id, format });
				};
				if (snapshot.writable) requestSave.current = () => send({ action: "invokeAction", actionName: "save" });
				else {
					const list = framePages(msg);
					pageCount = list?.names.length ?? 0;
					setPages(list);
					selectPage.current = (index) => {
						if (framePageIndex(index, pageCount) !== undefined) send({ action: "drawio-select-page", index });
					};
				}
				activePage.current = framePage(msg.piPage) ?? { index: 0, name: "" };
				setFrameFailed(false);
				setActionError(undefined);
				setStatus("ready");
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
				if (typeof msg.active === "boolean") setEditing(msg.active);
				return;
			}
			if (!loaded || !snapshot.writable) return;
			if (msg.event === "autosave") {
				const page = framePage(msg.piPage);
				if (page) activePage.current = page;
				edits++;
				if (!saving && !svgSavePending && !conflict) setStatus("unsaved");
				return;
			}
			if (conflict) return;
			if (
				msg.event === "save" &&
				typeof msg.xml === "string" &&
				msg.xml.length <= MAX_DIAGRAM_BYTES &&
				!saving &&
				!svgSavePending
			) {
				if (diagramKind(path) !== "svg") {
					void commit(msg.xml, edits);
					return;
				}
				const id = ++saveId;
				setStatus("saving");
				setActionError(undefined);
				svgSavePending = {
					id,
					edits,
					timer: setTimeout(() => {
						svgSavePending = undefined;
						setStatus("unsaved");
						setActionError(t("exportFailed"));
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
			port?.close();
		};
	}, [snapshot, path, t]);
	return (
		<div className="drawio-view" data-drawio-status={status}>
			{frameFailed && (
				<p className="drawio-note" role="alert">
					{t("frameFailed")}
				</p>
			)}
			{actionError && <ErrorLine text={actionError} />}
			{status === "conflict" && (
				<div className="drawio-toolbar">
					<p className="drawio-note" role="alert">
						{t("conflict")}
					</p>
					<ConfirmPopover
						act={t("reloadConfirm")}
						onConfirm={async () => onReload()}
						text={t("reloadWarning")}
						title={t("reloadTitle")}
						trigger={
							<Button density="compact" hierarchy="secondary">
								{t("reload")}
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
				{snapshot.writable && (
					<Button
						className="drawio-save"
						density="compact"
						disabled={status === "loading" || status === "saving" || status === "conflict"}
						onClick={() => requestSave.current?.()}
					>
						{t("save")}
					</Button>
				)}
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
				{sendTarget && status !== "loading" && !frameFailed && (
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
			</div>
			{src && (
				<iframe ref={ref} title={t("drawio")} sandbox="allow-scripts" referrerPolicy="no-referrer" src={src} />
			)}
		</div>
	);
}
