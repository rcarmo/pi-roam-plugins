// Session side-pane UI (`~side/rcarmo.webterm.pane`) for `rcarmo.webterm`:
// - Multi-window switcher with unacknowledged bell (`🔔`) and `OSC 7501` status/progress badges.
// - Focused `Mod+F` scrollback search (`Aa`, `Word`, `.*` linear-time regex, match counter).
// - `OSC 133` Previous / Next prompt navigation, offline Text / HTML / VT capture download,
//   clipboard image / file drag-drop upload (quoted paths without `Enter`),
//   single-driver `BroadcastChannel` Resume / Take over banner, and `Read`-only `"Watching only"` mode.

import { Button, CopyButton, IconButton, Search } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	CloseIcon,
	ErrorLine,
	useAction,
	useCommand,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useOpenCommandMenu } from "@earendil-works/pi-roam/v1/web/commands";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { SearchResults } from "ghostty-web";
import {
	type ChangeEvent,
	useCallback,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import {
	encodeWebtermKeys,
	WEBTERM_UPLOAD_MAX_BATCH_BYTES,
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
import {
	isDarkTerminal,
	type MountedWebtermHandle,
	mountGhosttySession,
	type SearchDirection,
} from "./ghostty-client.ts";
import { messages } from "./messages.ts";
import { NewTerminalPlaces, type TerminalTarget } from "./new-terminal.tsx";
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
const SEARCH_LIMIT = 1024; // Ghostty SearchAddon measures UTF-16 code units.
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
	} catch {
		// A browser can block local storage; the acknowledgement still applies for this visit.
	}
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

	const hold = useHeld(WebtermService, { session }, TERMINALS_STATE);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const svc = held?.plain;
	const { pending: opening, error: openError, run: runOpen } = useAction(held);
	const machines = useMachines(session);
	const openMenu = useOpenCommandMenu();
	const offersNew = svc && openMenu && machines.kind === "ready" && machines.rows.some((row) => row.access === "use");
	const sessionTerminals = hold.kind === "ready" ? hold.held.data.terminals : [];

	const activeTerminal = useMemo<WebtermSummary | undefined>(() => {
		if (sessionTerminals.length === 0) return undefined;
		const wantedId = route.value;
		if (wantedId !== undefined) return sessionTerminals.find((r) => r.id === wantedId);
		return [...sessionTerminals].reverse().find((r) => r.running) ?? sessionTerminals[sessionTerminals.length - 1];
	}, [sessionTerminals, route.value]);

	const rootRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLElement>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	const handleRef = useRef<MountedWebtermHandle | undefined>(undefined);
	const selectionOwnerRef = useRef<{ session: SessionId; terminal: string; signal: AbortSignal }>(undefined);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const fontSizeRef = useRef(fontSize);
	fontSizeRef.current = fontSize;
	const takeoverNextRef = useRef<string>(undefined);

	const [accessMode, setAccessMode] = useState<"use" | "read">();
	const [paused, setPaused] = useState(false);
	const [attachGeneration, setAttachGeneration] = useState(0);
	const [errorText, setErrorText] = useState<string>();
	const [connection, setConnection] = useState<"connecting" | "ready" | "paused" | "ended" | "fallback" | "failed">(
		"connecting",
	);
	const [dropActive, setDropActive] = useState(false);
	const [uploadReceipt, setUploadReceipt] = useState<{ session: SessionId; terminal: string; text: string }>();
	const receipt =
		uploadReceipt?.session === session && uploadReceipt.terminal === activeTerminal?.id && accessMode === "use"
			? uploadReceipt.text
			: undefined;

	// Search state
	const [searchOpen, setSearchOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const searchCountId = useId();
	const searchTooLong = searchQuery.length > SEARCH_LIMIT;
	const [searchCase, setSearchCase] = useState(false);
	const [searchWord, setSearchWord] = useState(false);
	const [searchRegex, setSearchRegex] = useState(false);
	const [searchResult, setSearchResult] = useState<SearchResults>();

	const runSearch = useCallback(
		(direction?: SearchDirection) => {
			// Clear stale highlights rather than silently searching a truncated pattern.
			handleRef.current?.search(searchTooLong ? "" : searchQuery, direction, {
				caseSensitive: searchCase,
				wholeWord: searchWord,
				regex: searchRegex,
			});
		},
		[searchTooLong, searchQuery, searchCase, searchWord, searchRegex],
	);

	useEffect(() => {
		if (searchOpen) runSearch();
	}, [searchOpen, runSearch]);

	// Reapply the latest query after a window change or reconnect, without reattaching on each keystroke.
	const searchAfterAttach = useEffectEvent(() => {
		if (searchOpen) runSearch();
	});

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
	useLayoutEffect(() => {
		const stageEl = stageRef.current;
		const wantTakeover = takeoverNextRef.current === activeTerminalId;
		takeoverNextRef.current = undefined;
		setAccessMode(undefined);
		setPaused(false);
		setConnection("connecting");
		setSearchResult(undefined);
		setErrorText(undefined);
		if (!svc || !activeTerminalId || !stageEl) return;
		const request = new AbortController();
		const { signal } = request;
		let coordinator: TerminalDriverCoordinator | undefined;
		const dispose = () => {
			request.abort();
			coordinator?.dispose();
			handleRef.current?.dispose();
			handleRef.current = undefined;
			selectionOwnerRef.current = undefined;
		};
		const pause = () => {
			if (signal.aborted) return;
			dispose();
			setAccessMode(undefined);
			setConnection("paused");
			setPaused(true);
		};
		const fail = (message: string) => {
			if (signal.aborted) return;
			dispose();
			setAccessMode(undefined);
			setConnection("failed");
			setErrorText(message);
		};
		void (async () => {
			try {
				const ticket = await svc.mintAttachTicket(
					{ session, terminal: activeTerminalId, takeover: wantTakeover },
					withAbortSignal(signal, BACKGROUND_CONTEXT),
				);
				if (signal.aborted) return;
				const handle = await mountGhosttySession({
					container: stageEl,
					socketPath: ticket.socketPath,
					access: ticket.access,
					fontSize: fontSizeRef.current,
					renderer: rendererPref,
					bidi: bidiPref,
					signal,
					onDriverGranted: () => {
						if (!signal.aborted && ticket.access === "use")
							coordinator ??= new TerminalDriverCoordinator(`${session}:${activeTerminalId}`, pause);
					},
					onStateChange: (state) => {
						if (signal.aborted) return;
						setConnection(state);
						if (state === "ready" || state === "fallback") setAccessMode(ticket.access);
					},
					onConnectionError: () => fail(t("connectionFailed")),
					onInputTooLarge: (show) => {
						if (signal.aborted) return;
						const message = t("inputTooLarge");
						setErrorText((current) => (show ? message : current === message ? undefined : current));
					},
					onSearchResult: (res) => {
						if (!signal.aborted) setSearchResult(res);
					},
					onRemoteTakenOver: pause,
				});
				if (signal.aborted) {
					handle.dispose();
					return;
				}
				handleRef.current = handle;
				selectionOwnerRef.current = { session, terminal: activeTerminalId, signal };
				searchAfterAttach();
			} catch (err) {
				fail(err instanceof Error ? err.message : String(err));
			}
		})();
		return dispose;
	}, [svc, session, activeTerminalId, attachGeneration, rendererPref, bidiPref, t]);

	// Live font-size updates without reconnecting PTY!
	useEffect(() => {
		handleRef.current?.setFontSize(fontSize);
	}, [fontSize]);

	// A late open should not switch windows after the person navigated or left the pane.
	const visit = useRef<object>(undefined);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new visit on a route change
	useLayoutEffect(() => {
		visit.current = {};
		return () => {
			visit.current = undefined;
		};
	}, [route.value, session, conversation]);

	const handleOpenNew = async (target: TerminalTarget) => {
		const from = visit.current;
		if (!svc || !from) return;
		const scheme = isDarkTerminal(rootRef.current ?? document.documentElement) ? "dark" : "light";
		const opened = await runOpen((ctx) => svc.openTerminal({ session, ...target, scheme }, ctx));
		if (opened.kind === "done" && visit.current === from) {
			const body = bodyRef.current;
			const focused = document.activeElement;
			if (!activeTerminal && (focused?.matches("[data-webterm-empty-open]") || focused === document.body))
				body?.focus({ preventScroll: true });
			route.go(opened.value.id);
		}
	};
	const newPlaces = () => <NewTerminalPlaces conversation={conversation} open={handleOpenNew} session={session} />;
	const showNewPlaces = () => {
		if (!opening) openMenu?.({ title: t("commandNewTerminal"), page: newPlaces() });
	};

	const handleCloseActive = useCallback(async () => {
		if (!svc || !activeTerminal || accessMode !== "use") return;
		const from = visit.current;
		try {
			await svc.closeTerminal({ session, terminal: activeTerminal.id }, BACKGROUND_CONTEXT);
		} catch (err) {
			if (from === visit.current) setErrorText(err instanceof Error ? err.message : String(err));
		}
	}, [svc, session, activeTerminal, accessMode]);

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
			if (!svc || !activeTerminal?.running || accessMode !== "use" || rawFiles.length === 0) return;
			const owner = selectionOwnerRef.current;
			if (!owner || owner.signal.aborted || owner.session !== session || owner.terminal !== activeTerminal.id)
				return;
			try {
				setErrorText(undefined);
				setUploadReceipt(undefined);
				if (rawFiles.length > WEBTERM_UPLOAD_MAX_FILES) throw new Error(t("uploadTooMany"));
				let total = 0;
				for (const f of rawFiles) {
					if (f.size > WEBTERM_UPLOAD_MAX_BYTES) throw new Error(t("uploadFileTooLarge", f.name || "clipboard"));
					total += f.size;
				}
				if (total > WEBTERM_UPLOAD_MAX_BATCH_BYTES) throw new Error(t("uploadBatchTooLarge"));

				const payloads: WebtermUploadFile[] = [];
				for (const f of rawFiles) {
					const buf = await f.arrayBuffer();
					if (owner !== selectionOwnerRef.current) return;
					payloads.push({
						name: f.name || ".",
						mime: f.type || "application/octet-stream",
						base64: arrayBufferToBase64(buf),
					});
				}
				const terminal = activeTerminal.id;
				const result = await svc.uploadFiles(
					{ session, terminal, files: payloads },
					withAbortSignal(owner.signal, BACKGROUND_CONTEXT),
				);
				if (owner !== selectionOwnerRef.current || owner.signal.aborted || result.inserted) return;
				if (result.pasteAllowed && handleRef.current?.sendRaw(result.quotedText)) return;
				setUploadReceipt({ session, terminal, text: result.quotedText });
			} catch (err) {
				if (owner === selectionOwnerRef.current) setErrorText(err instanceof Error ? err.message : String(err));
			}
		},
		[svc, session, activeTerminal, accessMode, t],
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

	// Register command-palette & keyboard actions while Webterm is mounted.
	useCommand(NewWebtermCommand, offersNew && !opening ? () => ({ page: newPlaces() }) : undefined);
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
			if (ev.defaultPrevented || ev.isComposing || ev.keyCode === 229) return;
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
		// Intercept Mod+F before Ghostty's native keydown listener can send Ctrl+F to the PTY.
		rootEl.addEventListener("keydown", onKeyDown, true);
		rootEl.addEventListener("click", onClick);
		return () => {
			rootEl.removeEventListener("keydown", onKeyDown, true);
			rootEl.removeEventListener("click", onClick);
		};
	}, [activeTerminal, acknowledgeBell, openSearchBar]);

	useEffect(() => {
		const bodyEl = bodyRef.current;
		if (!bodyEl) return;
		const onDragOver = (ev: DragEvent) => {
			if (accessMode === "use" && activeTerminal?.running && ev.dataTransfer?.types.includes("Files")) {
				ev.preventDefault();
				setDropActive(true);
			}
		};
		const onDragLeave = () => setDropActive(false);
		const onDrop = (ev: DragEvent) => {
			setDropActive(false);
			if (accessMode !== "use" || !activeTerminal?.running) return;
			const files = Array.from(ev.dataTransfer?.files ?? []);
			if (files.length === 0) return;
			ev.preventDefault();
			ev.stopPropagation();
			void uploadFilesToActive(files);
		};
		const onPaste = (ev: ClipboardEvent) => {
			if (accessMode !== "use" || !activeTerminal?.running) return;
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
		const owner = selectionOwnerRef.current;
		const handle = handleRef.current;
		if (
			!owner ||
			owner.signal.aborted ||
			owner.session !== session ||
			owner.terminal !== activeTerminal?.id ||
			accessMode !== "use" ||
			!handle
		)
			return;
		if (handle.sendRaw(new TextDecoder().decode(encodeWebtermKeys([seq])))) handle.focus();
	};

	const searchCountText = useMemo(() => {
		if (!searchQuery) return "";
		if (searchTooLong) return t("searchTooLong");
		if (!searchResult) return "";
		if (searchResult.error) return t("searchError");
		if (searchResult.pending) return "…";
		if (searchResult.resultCount <= 0) return t("searchNoMatches");
		return `${searchResult.resultIndex + 1} / ${searchResult.resultCount}${searchResult.truncated ? "+" : ""}`;
	}, [searchQuery, searchTooLong, searchResult, t]);

	const shareContext = () => {
		const root = rootRef.current;
		if (!activeTerminal || !root?.isConnected || root.closest("[hidden]")) return null;
		const reference = t("shareTerminal", activeTerminal.windowNumber, activeTerminal.id);
		const owner = selectionOwnerRef.current;
		if (paused || (connection !== "ready" && connection !== "ended")) return reference;
		if (owner?.session !== session || owner.terminal !== activeTerminal.id) return reference;
		const text = handleRef.current?.visibleSelection();
		return text ? `${reference}\n\n${t("shareSelection")}\n${text}` : reference;
	};

	return (
		<div className="rcarmo-webterm-root" data-webterm-pane={session} ref={rootRef}>
			{activeTerminal?.running && accessMode === "use" ? (
				<input key={activeTerminal.id} hidden multiple onChange={onPickUpload} ref={fileInputRef} type="file" />
			) : null}

			{searchOpen ? (
				<div
					className="rcarmo-webterm-search-bar"
					data-webterm-search-bar=""
					onKeyDownCapture={(event) => {
						if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
							return;
						if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							closeSearchBar();
						} else if (event.key === "Enter" && event.target === searchInputRef.current) {
							event.preventDefault();
							event.stopPropagation();
							runSearch(event.shiftKey ? "newer" : "older");
						}
					}}
				>
					<div className="rcarmo-webterm-search-query">
						<Search
							aria-describedby={searchCountId}
							aria-invalid={searchTooLong || !!searchResult?.error}
							aria-label={t("searchPlaceholder")}
							data-webterm-search-input=""
							density="compact"
							onValueChange={setSearchQuery}
							placeholder={t("searchPlaceholder")}
							ref={searchInputRef}
							rootClassName="rcarmo-webterm-search-input"
							spellCheck={false}
							type="text"
							value={searchQuery}
						/>
						<output className="rcarmo-webterm-search-count" data-webterm-search-count="" id={searchCountId}>
							{searchCountText}
						</output>
					</div>
					<div className="rcarmo-webterm-search-actions">
						<Button
							aria-label={t("searchCaseLabel")}
							aria-pressed={searchCase}
							data-webterm-search-case=""
							density="compact"
							hierarchy={searchCase ? "secondary" : "tertiary"}
							onClick={() => setSearchCase((v) => !v)}
							title={t("searchCaseLabel")}
						>
							{t("searchCase")}
						</Button>
						<Button
							aria-label={t("searchWordLabel")}
							aria-pressed={searchWord}
							data-webterm-search-word=""
							density="compact"
							hierarchy={searchWord ? "secondary" : "tertiary"}
							onClick={() => setSearchWord((v) => !v)}
							title={t("searchWordLabel")}
						>
							{t("searchWord")}
						</Button>
						<Button
							aria-label={t("searchRegexLabel")}
							aria-pressed={searchRegex}
							data-webterm-search-regex=""
							density="compact"
							hierarchy={searchRegex ? "secondary" : "tertiary"}
							onClick={() => setSearchRegex((v) => !v)}
							title={t("searchRegexLabel")}
						>
							{t("searchRegex")}
						</Button>
						<IconButton
							aria-keyshortcuts="Enter"
							aria-label={t("searchOlder")}
							onClick={() => runSearch("older")}
							title={`${t("searchOlder")} (Enter)`}
						>
							<ArrowUpwardIcon />
						</IconButton>
						<IconButton
							aria-keyshortcuts="Shift+Enter"
							aria-label={t("searchNewer")}
							onClick={() => runSearch("newer")}
							title={`${t("searchNewer")} (Shift+Enter)`}
						>
							<ArrowDownwardIcon />
						</IconButton>
						<IconButton
							aria-keyshortcuts="Escape"
							aria-label={t("searchClose")}
							onClick={closeSearchBar}
							title={`${t("searchClose")} (Escape)`}
						>
							<CloseIcon />
						</IconButton>
					</div>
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
								takeoverNextRef.current = activeTerminal.id;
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

			{openError ? (
				<div className="rcarmo-webterm-notice">
					<ErrorLine text={openError} />
				</div>
			) : null}
			{receipt ? (
				<div className="rcarmo-webterm-notice">
					<output>{t("uploadSaved")}</output>
					<CopyButton density="compact" hierarchy="secondary" copiedLabel={t("uploadCopied")} value={receipt}>
						{t("uploadCopy")}
					</CopyButton>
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
				{sessionTerminals.length > 0 ? (
					<aside aria-label={t("terminalWindows")} className="rcarmo-webterm-list" data-webterm-list="">
						<div className="rcarmo-webterm-list-head">
							<div className="rcarmo-webterm-terminal-actions">
								{offersNew ? (
									<IconButton
										aria-haspopup="dialog"
										aria-label={t("commandNewTerminal")}
										aria-disabled={opening}
										data-webterm-new=""
										density="compact"
										hierarchy="tertiary"
										onClick={showNewPlaces}
										title={t("commandNewTerminal")}
									>
										<AddIcon />
									</IconButton>
								) : null}
								{activeTerminal ? (
									<SendToAgent
										compact
										context={shareContext}
										key={activeTerminal.id}
										source={t("paneTitle")}
										t={t}
										target={{ session, conversation }}
									/>
								) : null}
							</div>
						</div>
						{sessionTerminals.length > 1 || !activeTerminal ? (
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
									value={activeTerminal?.id ?? ""}
								>
									{!activeTerminal ? (
										<option value="" disabled>
											{t("chooseWindow")}
										</option>
									) : null}
									{sessionTerminals.map((row) => (
										<option key={row.id} value={row.id}>
											{row.windowNumber}: {row.title}
										</option>
									))}
								</select>
							</div>
						) : null}
						<div className="rcarmo-webterm-tabs">
							{sessionTerminals.map((row) => (
								<button
									aria-current={row.id === activeTerminal?.id ? "true" : undefined}
									className="rcarmo-webterm-tab"
									data-webterm-tab={row.id}
									key={row.id}
									onClick={() => {
										acknowledgeBell(row);
										route.go(row.id);
									}}
									type="button"
								>
									<span title={row.title}>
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
						{activeTerminal &&
						(accessMode === "read" || !activeTerminal.running || activeTerminal.programStatus) ? (
							<div className="rcarmo-webterm-terminal-status">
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
					</aside>
				) : null}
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
							<strong>{route.value !== undefined ? t("missingWindow") : t("emptyHeading")}</strong>
							<p>{sessionTerminals.length ? t("chooseWindow") : t("emptyDetail")}</p>
							{offersNew && sessionTerminals.length === 0 ? (
								<Button
									aria-haspopup="dialog"
									data-webterm-empty-open=""
									density="compact"
									iconStart={<AddIcon />}
									onClick={showNewPlaces}
									pending={opening}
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
								<LoadingStatus className="rcarmo-webterm-connecting" label={t("connectingTerminal")} />
							) : null}
						</>
					)}
				</section>
			</div>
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
