// Session side-pane UI (`~side/rcarmo.webterm.pane`) for `rcarmo.webterm`:
// - Multi-window switcher with unacknowledged bell (`🔔`) and `OSC 7501` status/progress badges.
// - Focused `Mod+F` scrollback search (`Aa`, `Word`, `.*` linear-time regex, match counter).
// - `OSC 133` Previous / Next prompt navigation, offline Text / HTML / VT capture download,
//   clipboard image / file drag-drop upload (`<= 16 MiB` × 8 files, quoted path without `Enter`),
//   single-driver `BroadcastChannel` Resume / Take over banner, and `Read`-only `"Watching only"` mode.

import { Button, IconButton } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { AddIcon, ErrorLine, useCommand, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { SearchResults } from "ghostty-web";
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	WEBTERM_UPLOAD_MAX_BYTES,
	WEBTERM_UPLOAD_MAX_FILES,
	WebtermBidiPreference,
	type WebtermExportFormat,
	WebtermFontSizePreference,
	WebtermRendererPreference,
	WebtermService,
	type WebtermSummary,
	type WebtermUploadFile,
} from "./contract.ts";
import { type MountedWebtermHandle, mountGhosttySession } from "./ghostty-client.ts";
import { messages } from "./messages.ts";
import { TerminalDriverCoordinator } from "./viewer-handoff.ts";
import {
	CloseWebtermTerminalCommand,
	ExportWebtermHtmlCommand,
	ExportWebtermTextCommand,
	ExportWebtermVtCommand,
	FindInWebtermCommand,
	NewWebtermCommand,
	NextWebtermPromptCommand,
	PrevWebtermPromptCommand,
	UploadWebtermFilesCommand,
} from "./webterm-commands.ts";

const TERMINALS_STATE = ["terminals"] as const;
const BELL_ACK_PREFIX = "rcarmo.webterm:bell-ack:";

function readAckedBell(id: string): number {
	try {
		const raw = localStorage.getItem(`${BELL_ACK_PREFIX}${id}`);
		const n = Number(raw);
		return Number.isSafeInteger(n) && n >= 0 ? n : 0;
	} catch {
		return 0;
	}
}

function writeAckedBell(id: string, count: number): void {
	try {
		localStorage.setItem(`${BELL_ACK_PREFIX}${id}`, String(count));
	} catch {}
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
	const bytes = new Uint8Array(buf);
	if (typeof Buffer !== "undefined") {
		return Buffer.from(bytes).toString("base64");
	}
	let bin = "";
	const step = 0x8000;
	for (let i = 0; i < bytes.length; i += step) {
		bin += String.fromCharCode(...bytes.subarray(i, i + step));
	}
	return btoa(bin);
}

function triggerDownload(filename: string, mime: string, content: string): void {
	const blob = new Blob([content], { type: mime });
	const url = URL.createObjectURL(blob);
	if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) {
		URL.revokeObjectURL(url);
		return;
	}
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function WebtermSidePane({ session, conversation, route }: SidePartProps<string | undefined>) {
	const { t } = useMessages(messages);
	const [fontSize] = usePreference(WebtermFontSizePreference);
	const [rendererPref] = usePreference(WebtermRendererPreference);
	const [bidiPref] = usePreference(WebtermBidiPreference);

	const where = useConversationLocation(session, conversation);
	const convLoc = where.kind === "ready" ? where.chosen : null;

	const hold = useHeld(WebtermService, { session }, TERMINALS_STATE);
	const svc = hold.kind === "ready" ? hold.held.plain : undefined;
	const sessionTerminals = hold.kind === "ready" ? hold.held.data.terminals : [];

	const activeTerminal = useMemo<WebtermSummary | undefined>(() => {
		if (sessionTerminals.length === 0) return undefined;
		const wantedId = route.value;
		if (wantedId) {
			const exact = sessionTerminals.find((r) => r.id === wantedId);
			if (exact) return exact;
		}
		return [...sessionTerminals].reverse().find((r) => r.running) ?? sessionTerminals[sessionTerminals.length - 1];
	}, [sessionTerminals, route.value]);

	const rootRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLElement>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	const handleRef = useRef<MountedWebtermHandle | undefined>(undefined);
	const coordinatorRef = useRef<TerminalDriverCoordinator | undefined>(undefined);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const fontSizeRef = useRef(fontSize);
	fontSizeRef.current = fontSize;
	const takeoverNextRef = useRef(false);

	const [accessMode, setAccessMode] = useState<"use" | "read">("use");
	const [paused, setPaused] = useState(false);
	const [attachGeneration, setAttachGeneration] = useState(0);
	const [errorText, setErrorText] = useState<string>();
	const [connection, setConnection] = useState<"connecting" | "ready" | "paused" | "ended" | "fallback" | "failed">(
		"connecting",
	);
	const [dropActive, setDropActive] = useState(false);

	// Search state
	const [searchOpen, setSearchOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchCase, setSearchCase] = useState(false);
	const [searchWord, setSearchWord] = useState(false);
	const [searchRegex, setSearchRegex] = useState(false);
	const [searchResult, setSearchResult] = useState<SearchResults>({ resultIndex: -1, resultCount: 0 });

	// Bell acknowledgement state
	const [ackedBells, setAckedBells] = useState<Record<string, number>>({});

	const isUnreadBell = useCallback(
		(row: WebtermSummary): boolean => {
			if (row.bellCount <= 0) return false;
			const acked = ackedBells[row.id] ?? readAckedBell(row.id);
			return row.bellCount > acked;
		},
		[ackedBells],
	);

	const acknowledgeBell = useCallback((row: WebtermSummary) => {
		if (row.bellCount <= 0) return;
		setAckedBells((prev) => {
			if (prev[row.id] === row.bellCount) return prev;
			writeAckedBell(row.id, row.bellCount);
			return { ...prev, [row.id]: row.bellCount };
		});
	}, []);

	const activeTerminalId = activeTerminal?.id;

	// biome-ignore lint/correctness/useExhaustiveDependencies: Retry intentionally remounts the client with a new attach ticket.
	useEffect(() => {
		const stageEl = stageRef.current;
		if (!svc || !activeTerminalId || !stageEl) return;
		let cancelled = false;
		let attaching: AbortController | undefined;
		setConnection("connecting");
		const wantTakeover = takeoverNextRef.current;
		takeoverNextRef.current = false;

		const coordinator = new TerminalDriverCoordinator(
			`${session}:${activeTerminalId}`,
			() => {
				if (cancelled) return;
				setPaused(false);
				attaching?.abort();
				const request = new AbortController();
				attaching = request;
				void (async () => {
					try {
						setErrorText(undefined);
						const ticket = await svc.mintAttachTicket(
							{
								session,
								terminal: activeTerminalId,
								takeover: wantTakeover,
							},
							withAbortSignal(request.signal, BACKGROUND_CONTEXT),
						);
						if (cancelled || request.signal.aborted) return;
						setAccessMode(ticket.access);
						const handle = await mountGhosttySession({
							container: stageEl,
							socketPath: ticket.socketPath,
							access: ticket.access,
							fontSize: fontSizeRef.current,
							renderer: rendererPref,
							bidi: bidiPref,
							signal: request.signal,
							onStateChange: (state) => {
								if (!cancelled && !request.signal.aborted) setConnection(state);
							},
							onConnectionError: () => {
								if (!cancelled && !request.signal.aborted) {
									setConnection("failed");
									setErrorText(t("connectionFailed"));
								}
							},
							onSearchResult: (res) => {
								if (!cancelled) setSearchResult(res);
							},
							onRemoteTakenOver: () => {
								if (!cancelled) {
									coordinator.markPaused();
									setPaused(true);
								}
							},
						});
						if (cancelled || request.signal.aborted) {
							handle.dispose();
							return;
						}
						handleRef.current = handle;
					} catch (err) {
						if (!cancelled && !request.signal.aborted) {
							setConnection("failed");
							setErrorText(err instanceof Error ? err.message : String(err));
						}
					}
				})();
			},
			() => {
				if (cancelled) return;
				setPaused(true);
				attaching?.abort();
				handleRef.current?.dispose();
				handleRef.current = undefined;
			},
		);
		coordinatorRef.current = coordinator;

		return () => {
			cancelled = true;
			attaching?.abort();
			coordinator.dispose();
			coordinatorRef.current = undefined;
			handleRef.current?.dispose();
			handleRef.current = undefined;
		};
	}, [svc, session, activeTerminalId, attachGeneration, rendererPref, bidiPref, t]);

	// Live font-size updates without reconnecting PTY!
	useEffect(() => {
		handleRef.current?.setFontSize(fontSize);
	}, [fontSize]);

	// Re-run search when query or flags change
	useEffect(() => {
		if (!searchOpen) return;
		handleRef.current?.search(searchQuery, undefined, {
			caseSensitive: searchCase,
			wholeWord: searchWord,
			regex: searchRegex,
		});
	}, [searchOpen, searchQuery, searchCase, searchWord, searchRegex]);

	const handleOpenNew = useCallback(async () => {
		if (!svc) return;
		try {
			setErrorText(undefined);
			const isDark =
				typeof window !== "undefined" &&
				typeof window.matchMedia === "function" &&
				window.matchMedia("(prefers-color-scheme: dark)").matches;
			const created = await svc.openTerminal(
				{
					session,
					...(convLoc?.machine ? { machine: convLoc.machine } : {}),
					...(convLoc?.folder ? { cwd: convLoc.folder } : {}),
					scheme: isDark ? "dark" : "light",
				},
				BACKGROUND_CONTEXT,
			);
			route.go(created.id);
		} catch (err) {
			setErrorText(err instanceof Error ? err.message : String(err));
		}
	}, [svc, session, convLoc?.machine, convLoc?.folder, route]);

	const handleCloseActive = useCallback(async () => {
		if (!svc || !activeTerminal) return;
		try {
			await svc.closeTerminal({ session, terminal: activeTerminal.id }, BACKGROUND_CONTEXT);
			if (route.value === activeTerminal.id) {
				route.go(undefined);
			}
		} catch (err) {
			setErrorText(err instanceof Error ? err.message : String(err));
		}
	}, [svc, session, activeTerminal, route]);

	const handleExport = useCallback(
		async (format: WebtermExportFormat) => {
			if (!svc || !activeTerminal) return;
			try {
				setErrorText(undefined);
				const exported = await svc.exportCapture(
					{ session, terminal: activeTerminal.id, format },
					BACKGROUND_CONTEXT,
				);
				triggerDownload(exported.filename, exported.mime, exported.content);
			} catch (err) {
				setErrorText(err instanceof Error ? err.message : String(err));
			}
		},
		[svc, session, activeTerminal],
	);

	const uploadFilesToActive = useCallback(
		async (rawFiles: readonly File[]) => {
			if (!svc || !activeTerminal || accessMode !== "use" || rawFiles.length === 0) return;
			try {
				setErrorText(undefined);
				const slice = rawFiles.slice(0, WEBTERM_UPLOAD_MAX_FILES);
				const payloads: WebtermUploadFile[] = [];
				for (const f of slice) {
					if (f.size > WEBTERM_UPLOAD_MAX_BYTES) {
						throw new Error(`File "${f.name || "clipboard"}" exceeds 16 MiB limit.`);
					}
					const buf = await f.arrayBuffer();
					payloads.push({
						name: f.name || "clipboard.png",
						mime: f.type || "application/octet-stream",
						base64: arrayBufferToBase64(buf),
					});
				}
				await svc.uploadFiles(
					{
						session,
						terminal: activeTerminal.id,
						files: payloads,
					},
					BACKGROUND_CONTEXT,
				);
				handleRef.current?.focus();
			} catch (err) {
				setErrorText(err instanceof Error ? err.message : String(err));
			}
		},
		[svc, session, activeTerminal, accessMode],
	);

	const openSearchBar = useCallback(() => {
		setSearchOpen(true);
		queueMicrotask(() => {
			searchInputRef.current?.focus();
			searchInputRef.current?.select();
		});
	}, []);

	const closeSearchBar = useCallback(() => {
		setSearchOpen(false);
		const handle = handleRef.current;
		handle?.clearSearch();
		if (handle && accessMode === "use") handle.focus();
		else bodyRef.current?.focus({ preventScroll: true });
	}, [accessMode]);

	// These actions can remove their own button. Keep focus in the pane without focusing PTY input.
	const focusTerminalArea = (trigger: HTMLButtonElement) => {
		if (trigger.ownerDocument.activeElement === trigger) bodyRef.current?.focus({ preventScroll: true });
	};

	const stepSearch = useCallback(
		(older: boolean) => {
			if (!searchQuery) return;
			handleRef.current?.search(searchQuery, older, {
				caseSensitive: searchCase,
				wholeWord: searchWord,
				regex: searchRegex,
			});
		},
		[searchQuery, searchCase, searchWord, searchRegex],
	);

	// Register command-palette & keyboard actions while Webterm is mounted.
	useCommand(NewWebtermCommand, svc ? () => void handleOpenNew() : undefined);
	useCommand(FindInWebtermCommand, activeTerminal ? openSearchBar : undefined);
	useCommand(
		PrevWebtermPromptCommand,
		activeTerminal ? () => void handleRef.current?.scrollToPrompt(true) : undefined,
	);
	useCommand(
		NextWebtermPromptCommand,
		activeTerminal ? () => void handleRef.current?.scrollToPrompt(false) : undefined,
	);
	useCommand(ExportWebtermTextCommand, activeTerminal ? () => void handleExport("text") : undefined);
	useCommand(ExportWebtermHtmlCommand, activeTerminal ? () => void handleExport("html") : undefined);
	useCommand(ExportWebtermVtCommand, activeTerminal ? () => void handleExport("vt") : undefined);
	useCommand(
		CloseWebtermTerminalCommand,
		activeTerminal && accessMode === "use" ? () => void handleCloseActive() : undefined,
	);
	useCommand(
		UploadWebtermFilesCommand,
		activeTerminal?.running && accessMode === "use" ? () => fileInputRef.current?.click() : undefined,
	);

	useEffect(() => {
		const rootEl = rootRef.current;
		if (!rootEl) return;
		const onKeyDown = (ev: KeyboardEvent) => {
			if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "f") {
				if (activeTerminal) {
					ev.preventDefault();
					ev.stopPropagation();
					openSearchBar();
				}
			}
		};
		const onClick = () => {
			if (activeTerminal) acknowledgeBell(activeTerminal);
		};
		rootEl.addEventListener("keydown", onKeyDown);
		rootEl.addEventListener("click", onClick);
		return () => {
			rootEl.removeEventListener("keydown", onKeyDown);
			rootEl.removeEventListener("click", onClick);
		};
	}, [activeTerminal, acknowledgeBell, openSearchBar]);

	useEffect(() => {
		const bodyEl = bodyRef.current;
		if (!bodyEl) return;
		const onDragOver = (ev: DragEvent) => {
			if (accessMode === "use" && activeTerminal && ev.dataTransfer?.types.includes("Files")) {
				ev.preventDefault();
				setDropActive(true);
			}
		};
		const onDragLeave = () => setDropActive(false);
		const onDrop = (ev: DragEvent) => {
			setDropActive(false);
			if (accessMode !== "use" || !activeTerminal) return;
			const files = Array.from(ev.dataTransfer?.files ?? []);
			if (files.length === 0) return;
			ev.preventDefault();
			ev.stopPropagation();
			void uploadFilesToActive(files);
		};
		const onPaste = (ev: ClipboardEvent) => {
			if (accessMode !== "use" || !activeTerminal) return;
			const dt = ev.clipboardData;
			if (!dt || dt.getData("text/plain")) return;
			const files = Array.from(dt.files ?? []);
			if (files.length === 0) return;
			ev.preventDefault();
			ev.stopPropagation();
			void uploadFilesToActive(files);
		};
		bodyEl.addEventListener("dragover", onDragOver);
		bodyEl.addEventListener("dragleave", onDragLeave);
		bodyEl.addEventListener("drop", onDrop);
		bodyEl.addEventListener("paste", onPaste);
		return () => {
			bodyEl.removeEventListener("dragover", onDragOver);
			bodyEl.removeEventListener("dragleave", onDragLeave);
			bodyEl.removeEventListener("drop", onDrop);
			bodyEl.removeEventListener("paste", onPaste);
		};
	}, [accessMode, activeTerminal, uploadFilesToActive]);

	const onPickUpload = (ev: ChangeEvent<HTMLInputElement>) => {
		const files = Array.from(ev.target.files ?? []);
		ev.target.value = "";
		if (files.length > 0) void uploadFilesToActive(files);
	};

	const sendQuickKey = (seq: string) => {
		if (!svc || !activeTerminal || accessMode !== "use") return;
		void svc.sendInput({ session, terminal: activeTerminal.id, keys: [seq] }, BACKGROUND_CONTEXT).catch(() => {});
		handleRef.current?.focus();
	};

	const searchCountText = useMemo(() => {
		if (!searchQuery) return "";
		if (searchResult.resultCount <= 0) return t("searchNoMatches");
		return `${searchResult.resultIndex + 1} / ${searchResult.resultCount}`;
	}, [searchQuery, searchResult, t]);

	return (
		<div className="rcarmo-webterm-root" data-webterm-pane={session} ref={rootRef}>
			{activeTerminal && sessionTerminals.length > 1 ? (
				<div className="rcarmo-webterm-switcher" data-webterm-switcher="">
					<select
						aria-label={t("terminalWindows")}
						onChange={(event) => {
							const row = sessionTerminals.find((item) => item.id === event.target.value);
							if (row) {
								acknowledgeBell(row);
								route.go(row.id);
							}
						}}
						value={activeTerminal.id}
					>
						{sessionTerminals.map((row) => (
							<option key={row.id} value={row.id}>
								{row.windowNumber}: {row.title}
							</option>
						))}
					</select>
				</div>
			) : null}
			{activeTerminal?.running && accessMode === "use" ? (
				<input hidden multiple onChange={onPickUpload} ref={fileInputRef} type="file" />
			) : null}

			{searchOpen ? (
				<div className="rcarmo-webterm-search-bar" data-webterm-search-bar="">
					<input
						aria-label={t("searchPlaceholder")}
						className="rcarmo-webterm-search-input"
						data-webterm-search-input=""
						onChange={(e) => setSearchQuery(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								stepSearch(!e.shiftKey);
							} else if (e.key === "Escape") {
								e.preventDefault();
								e.stopPropagation();
								closeSearchBar();
							}
						}}
						placeholder={t("searchPlaceholder")}
						ref={searchInputRef}
						spellCheck={false}
						type="text"
						value={searchQuery}
					/>
					<button
						aria-pressed={searchCase}
						className="rcarmo-webterm-btn"
						data-webterm-search-case=""
						onClick={() => setSearchCase((v) => !v)}
						type="button"
					>
						{t("searchCase")}
					</button>
					<button
						aria-pressed={searchWord}
						className="rcarmo-webterm-btn"
						data-webterm-search-word=""
						onClick={() => setSearchWord((v) => !v)}
						type="button"
					>
						{t("searchWord")}
					</button>
					<button
						aria-pressed={searchRegex}
						className="rcarmo-webterm-btn"
						data-webterm-search-regex=""
						onClick={() => setSearchRegex((v) => !v)}
						type="button"
					>
						{t("searchRegex")}
					</button>
					<span className="rcarmo-webterm-search-count" data-webterm-search-count="">
						{searchCountText}
					</span>
					<button className="rcarmo-webterm-btn" onClick={() => stepSearch(true)} type="button">
						↑
					</button>
					<button className="rcarmo-webterm-btn" onClick={() => stepSearch(false)} type="button">
						↓
					</button>
					<button className="rcarmo-webterm-btn" onClick={closeSearchBar} type="button">
						×
					</button>
				</div>
			) : null}

			{paused && activeTerminal ? (
				<div className="rcarmo-webterm-paused-banner" data-webterm-paused="">
					<span>{t("pausedBanner")}</span>
					<div className="rcarmo-webterm-paused-actions">
						<Button
							data-webterm-resume=""
							density="compact"
							hierarchy="secondary"
							onClick={(event) => {
								focusTerminalArea(event.currentTarget);
								setPaused(false);
								setAttachGeneration((g) => g + 1);
							}}
						>
							{t("resumeHere")}
						</Button>
						<button
							className="rcarmo-webterm-btn"
							data-webterm-takeover=""
							onClick={(event) => {
								focusTerminalArea(event.currentTarget);
								takeoverNextRef.current = true;
								setPaused(false);
								setAttachGeneration((g) => g + 1);
							}}
							type="button"
						>
							{t("takeOver")}
						</button>
					</div>
				</div>
			) : null}

			{errorText ? (
				<div className="rcarmo-webterm-notice">
					<ErrorLine text={errorText} />
					{activeTerminal && connection === "failed" ? (
						<Button
							density="compact"
							hierarchy="secondary"
							onClick={(event) => {
								focusTerminalArea(event.currentTarget);
								setAttachGeneration((g) => g + 1);
							}}
						>
							{t("retryConnection")}
						</Button>
					) : null}
				</div>
			) : null}

			<div className="rcarmo-webterm-work">
				<section
					aria-label={t("terminalArea")}
					className="rcarmo-webterm-body"
					data-drop-active={dropActive ? "true" : undefined}
					ref={bodyRef}
					tabIndex={-1}
				>
					{hold.kind !== "ready" ? (
						<output className="rcarmo-webterm-empty">
							{hold.kind === "loading"
								? t("loadingTerminals")
								: hold.kind === "failed"
									? hold.error
									: (hold.why ?? t("unavailableTerminals"))}
						</output>
					) : !activeTerminal ? (
						<div className="rcarmo-webterm-empty" data-webterm-empty="">
							<strong>{t("emptyHeading")}</strong>
							<p>{t("emptyDetail")}</p>
							{accessMode === "use" ? (
								<Button
									data-webterm-empty-open=""
									density="compact"
									iconStart={<AddIcon />}
									onClick={(event) => {
										focusTerminalArea(event.currentTarget);
										void handleOpenNew();
									}}
								>
									{t("newButton")}
								</Button>
							) : null}
						</div>
					) : (
						<>
							<div
								className="rcarmo-webterm-stage"
								data-webterm-stage={activeTerminal.id}
								data-webterm-connection={connection}
								ref={stageRef}
							/>
							{connection === "connecting" && !paused ? (
								<output className="rcarmo-webterm-connecting">{t("connectingTerminal")}</output>
							) : null}
						</>
					)}
				</section>
				{activeTerminal ? (
					<aside aria-label={t("terminalWindows")} className="rcarmo-webterm-list" data-webterm-list="">
						{accessMode === "use" ? (
							<div className="rcarmo-webterm-list-head">
								<IconButton
									aria-label={t("commandNewTerminal")}
									data-webterm-new=""
									density="compact"
									hierarchy="tertiary"
									onClick={() => void handleOpenNew()}
									title={t("commandNewTerminal")}
								>
									<AddIcon />
								</IconButton>
							</div>
						) : null}
						<div className="rcarmo-webterm-tabs">
							{sessionTerminals.map((row) => (
								<button
									aria-current={row.id === activeTerminal.id ? "true" : undefined}
									className="rcarmo-webterm-tab"
									data-webterm-tab={row.id}
									key={row.id}
									onClick={() => {
										acknowledgeBell(row);
										route.go(row.id);
									}}
									type="button"
								>
									<span>
										{row.windowNumber}: {row.title}
									</span>
									{isUnreadBell(row) ? (
										<span
											aria-label={t("bellLabel")}
											className="rcarmo-webterm-bell"
											data-webterm-bell=""
											role="img"
										>
											🔔
										</span>
									) : null}
								</button>
							))}
						</div>
					</aside>
				) : null}
			</div>

			{activeTerminal ? (
				<div className="rcarmo-webterm-status">
					<span className="rcarmo-webterm-location" title={activeTerminal.reportedCwd ?? activeTerminal.cwd}>
						{activeTerminal.reportedCwd ?? activeTerminal.cwd}
					</span>
					{!paused && activeTerminal.running && (connection === "ready" || connection === "fallback") ? (
						<span>{t("runningTerminal")}</span>
					) : null}
					{accessMode === "read" ? <span data-webterm-watching="">{t("watchingOnly")}</span> : null}
					{!activeTerminal.running ? (
						<span data-webterm-ended="">{t("endedBadge", activeTerminal.exitCode)}</span>
					) : null}
					{activeTerminal.programStatus ? (
						<span data-webterm-program-status="">
							{activeTerminal.programStatus}
							{activeTerminal.progressPercent !== null ? ` ${activeTerminal.progressPercent}%` : ""}
						</span>
					) : null}
				</div>
			) : null}
			{activeTerminal && accessMode === "use" && activeTerminal.running ? (
				<div className="rcarmo-webterm-keybar" data-webterm-keybar="">
					{[
						["Escape", "Esc"],
						["Tab", "Tab"],
						["C-c", "Ctrl+C"],
						["C-d", "Ctrl+D"],
						["Up", "↑"],
						["Down", "↓"],
						["Left", "←"],
						["Right", "→"],
					].map(([seq, label]) => (
						<button
							className="rcarmo-webterm-btn"
							data-webterm-key={seq}
							key={seq}
							onClick={() => sendQuickKey(seq!)}
							type="button"
						>
							{label}
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}
