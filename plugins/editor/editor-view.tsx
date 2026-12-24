// Interactive CodeMirror 6 + Shiki file editor (`FileViewers` `Edit` + `~side/rcarmo.editor.pane`).

import { Button } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	lastName,
	PI_WORKSPACE,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { codeLanguage, ErrorLine, NotAvailable, RowNote, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { FileViewerProps } from "@earendil-works/pi-roam/v1/web/files";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { type CodeMirrorHandle, CodeMirrorShikiSurface } from "./cm-surface.tsx";
import {
	type EditorFileSnapshot,
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorService,
	type EditorSpot,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
	extractMachineFromAddress,
} from "./contract.ts";
import styles from "./editor.module.css";
import { messages } from "./messages.ts";

const CURRENT = ["current"] as const;
const EMPTY_READ = [] as const;

export interface ResolvedEditorPrefs {
	readonly vimMode: boolean;
	readonly fontSize: (typeof EditorFontSizePreference)["default"];
	readonly tabSize: (typeof EditorTabSizePreference)["default"];
	readonly showWhitespace: boolean;
	readonly lineWrap: boolean;
}

export function useEditorPreferences(): ResolvedEditorPrefs {
	const vimHold = useHeld(MyPreferences, { key: EditorVimPreference.name }, CURRENT);
	const fontHold = useHeld(MyPreferences, { key: EditorFontSizePreference.name }, CURRENT);
	const tabHold = useHeld(MyPreferences, { key: EditorTabSizePreference.name }, CURRENT);
	const wsHold = useHeld(MyPreferences, { key: EditorWhitespacePreference.name }, CURRENT);
	const wrapHold = useHeld(MyPreferences, { key: EditorLineWrapPreference.name }, CURRENT);

	return {
		vimMode:
			vimHold.kind === "ready"
				? readPreferenceValue(EditorVimPreference, vimHold.held.data.current)
				: EditorVimPreference.default,
		fontSize:
			fontHold.kind === "ready"
				? readPreferenceValue(EditorFontSizePreference, fontHold.held.data.current)
				: EditorFontSizePreference.default,
		tabSize:
			tabHold.kind === "ready"
				? readPreferenceValue(EditorTabSizePreference, tabHold.held.data.current)
				: EditorTabSizePreference.default,
		showWhitespace:
			wsHold.kind === "ready"
				? readPreferenceValue(EditorWhitespacePreference, wsHold.held.data.current)
				: EditorWhitespacePreference.default,
		lineWrap:
			wrapHold.kind === "ready"
				? readPreferenceValue(EditorLineWrapPreference, wrapHold.held.data.current)
				: EditorLineWrapPreference.default,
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
 * `FileViewer` implementation (`rcarmo.editor.edit`) mounted inside Pi Roam's `FilePane`.
 */
export function EditorFileViewer({ file, onStatus, line }: FileViewerProps) {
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
	const cmHandleRef = useRef<CodeMirrorHandle>(null);

	useEffect(() => {
		if (svcHold.kind === "loading") return;
		let cancelled = false;
		onStatus({ kind: "loading" });

		const load = async () => {
			const workspace = resolveAmbientSessionWorkspace(rootRef.current);
			const urlMachine = extractMachineFromAddress(window.location.href, file.path);

			if (client) {
				try {
					const snap = await client.readFile(
						{
							workspace,
							...(urlMachine !== undefined ? { machine: urlMachine } : {}),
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
					// Fall back to read-only `file.text()` if `EditorService` could not resolve machine in standalone view.
					if (cancelled) return;
					const fallbackText = await file.text(BACKGROUND_CONTEXT).catch(() => undefined);
					if (cancelled) return;
					if (fallbackText !== undefined) {
						setLoaded({
							machine: urlMachine ?? ("fallback" as MachineId),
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

			// Fallback when `EditorService` is unavailable (`Read`-only viewer stand-in).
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
	}, [client, file, onStatus, svcHold.kind]);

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
	const language = codeLanguage(file.name);

	return (
		<div className={styles.view} data-editor-viewer={file.path} ref={rootRef}>
			{loaded ? (
				<>
					<header className={styles.bar} data-editor-bar="">
						<div className={styles.metaCluster}>
							<span className={styles.langBadge} data-editor-lang="">
								{language ?? "text"}
							</span>
							{prefs.vimMode ? (
								<span className={styles.vimBadge} data-editor-vim-badge="">
									VIM
								</span>
							) : null}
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
						</div>

						<div className={styles.headTools}>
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

					<CodeMirrorShikiSurface
						askedLine={line}
						className={styles.cmHost}
						fontSize={prefs.fontSize}
						handleRef={cmHandleRef}
						initialValue={loaded.content}
						label={file.name}
						language={language}
						lineWrap={prefs.lineWrap}
						onChange={(next) => {
							setDraft(next);
							if (justSaved) setJustSaved(false);
						}}
						onCursorChange={setCursor}
						onSaveShortcut={() => void saveBuffer(false)}
						showWhitespace={prefs.showWhitespace}
						tabSize={prefs.tabSize}
						valueRevision={docEpoch}
						vimMode={prefs.vimMode}
						writable={loaded.writable && !busy}
					/>
				</>
			) : null}
		</div>
	);
}

/**
 * Companion splittable **Editor** side-pane (`~side/rcarmo.editor.pane[/<machine>/<path…>]`)
 * supporting extensionless files (`Makefile`, `Dockerfile`, `.env`) and `rcarmo__editor__open`.
 */
export function EditorSidePane({ session, route }: SidePartProps<EditorSpot | undefined>) {
	const { t } = useMessages(messages);
	const hold = useHeld(EditorService, {}, EMPTY_READ);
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

	const handleOpenSubmit = (e: FormEvent) => {
		e.preventDefault();
		const trimmed = pathInput.trim();
		if (!trimmed) return;
		setLoadErr(undefined);
		setActivePath(trimmed);
	};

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
								...(activeMachine !== undefined ? { machine: activeMachine } : {}),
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
			<form className={styles.pathBar} onSubmit={handleOpenSubmit}>
				<input
					className={styles.pathInput}
					data-editor-path-input=""
					onChange={(e) => setPathInput(e.target.value)}
					placeholder={t("pathPlaceholder")}
					value={pathInput}
				/>
				<span data-editor-open-btn="" style={{ display: "contents" }}>
					<Button density="compact" disabled={!pathInput.trim()} hierarchy="secondary" type="submit">
						{t("openFileButton")}
					</Button>
				</span>
			</form>

			<ErrorLine text={loadErr} />

			{syntheticFile ? (
				<EditorFileViewer
					file={syntheticFile}
					key={`${activeMachine ?? "auto"}:${activePath}`}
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
