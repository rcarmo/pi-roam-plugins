// Lazy browser Ghostty WASM + WebSocket terminal controller for `rcarmo.webterm`.
// Loads `/x/rcarmo.webterm/runtime/ghostty-web.js` and `ghostty-vt.wasm` on first mount,
// keeping `web.tsx` free of dynamic `import()` and zero-overhead when `Webterm` is closed.

import type {
	FitAddon,
	Ghostty,
	ITerminalOptions,
	ITheme,
	SearchAddon,
	SearchOptions,
	SearchResults,
	Terminal,
} from "ghostty-web";
import {
	WEBTERM_RUNTIME_JS_PATH,
	WEBTERM_RUNTIME_WASM_PATH,
	type WebtermFontSize,
	type WebtermRenderer,
} from "./contract.ts";

export interface GhosttyRuntimeGlobal {
	readonly Ghostty: typeof Ghostty;
	readonly Terminal: typeof Terminal;
	readonly FitAddon: typeof FitAddon;
	readonly SearchAddon: typeof SearchAddon;
}

declare global {
	interface Window {
		__rcarmoGhosttyWeb?: GhosttyRuntimeGlobal;
	}
}

export type SearchDirection = "older" | "newer";

export interface MountedWebtermHandle {
	search(query: string, direction: SearchDirection | undefined, options: SearchOptions): void;
	clearSearch(): void;
	visibleSelection(): string | null;
	scrollToPrompt(older: boolean): boolean;
	pasteText(text: string): void;
	sendRaw(text: string): void;
	setFontSize(size: WebtermFontSize): void;
	syncTheme(): void;
	focus(): void;
	dispose(): void;
}

export function createScrollbackSearch(addon: SearchAddon): MountedWebtermHandle["search"] {
	return (query, direction, options) => {
		// Ghostty searches backwards through scrollback: findNext moves towards older output.
		if (!query) addon.clearDecorations();
		else if (direction === "older") addon.findNext(query, options);
		else if (direction === "newer") addon.findPrevious(query, options);
		else addon.refresh(query, options);
	};
}

export function visibleGhosttySelection(
	terminal: Pick<Terminal, "rows" | "getSelectionPosition" | "getSelection">,
): string | null {
	const selection = terminal.getSelectionPosition();
	if (!selection) return null;
	// The pinned Ghostty build clamps these coordinates to the viewport but getSelection() reads the
	// entire selection. Edge rows cannot prove the result contains no off-screen scrollback.
	const isInteriorRow = (y: number) => Number.isInteger(y) && y > 0 && y < terminal.rows - 1;
	if (!isInteriorRow(selection.start.y) || !isInteriorRow(selection.end.y)) return null;
	const text = terminal.getSelection();
	return text.trim() ? text : null;
}

export interface MountWebtermOptions {
	readonly container: HTMLElement;
	readonly socketPath: string;
	readonly access: "use" | "read";
	readonly fontSize: WebtermFontSize;
	readonly renderer: WebtermRenderer;
	readonly bidi: boolean;
	readonly signal?: AbortSignal;
	readonly onConnectionError?: () => void;
	readonly onSearchResult?: (res: SearchResults) => void;
	readonly onRemoteTakenOver?: () => void;
	readonly onStateChange?: (state: "connecting" | "ready" | "paused" | "ended" | "fallback") => void;
}

let runtimeScriptPromise: Promise<GhosttyRuntimeGlobal> | undefined;
let sharedGhosttyPromise: Promise<Ghostty> | undefined;

function loadRuntimeScript(doc: Document): Promise<GhosttyRuntimeGlobal> {
	const win = doc.defaultView as Window | null;
	if (win?.__rcarmoGhosttyWeb) {
		return Promise.resolve(win.__rcarmoGhosttyWeb);
	}
	if (!runtimeScriptPromise) {
		runtimeScriptPromise = new Promise<GhosttyRuntimeGlobal>((resolve, reject) => {
			const script = doc.createElement("script");
			const finish = (error?: Error) => {
				clearTimeout(timeout);
				script.remove();
				const loaded = doc.defaultView?.__rcarmoGhosttyWeb;
				if (loaded && !error) resolve(loaded);
				else reject(error ?? new Error("ghostty-web runtime global missing after script load"));
			};
			const timeout = setTimeout(() => finish(new Error("Timed out loading the Ghostty runtime.")), 20_000);
			script.src = WEBTERM_RUNTIME_JS_PATH;
			script.async = true;
			script.onload = () => finish();
			script.onerror = () => finish(new Error("Failed loading ghostty-web runtime script"));
			doc.head.appendChild(script);
		}).catch((err) => {
			runtimeScriptPromise = undefined;
			throw err;
		});
	}
	return runtimeScriptPromise;
}

async function getSharedGhosttyInstance(doc: Document): Promise<{
	readonly runtime: GhosttyRuntimeGlobal;
	readonly ghostty: Ghostty;
}> {
	const runtime = await loadRuntimeScript(doc);
	if (!sharedGhosttyPromise) {
		sharedGhosttyPromise = (async () => {
			const resp = await fetch(WEBTERM_RUNTIME_WASM_PATH, { signal: AbortSignal.timeout(20_000) });
			if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ghostty-vt.wasm`);
			const bytes = await resp.arrayBuffer();
			return await runtime.Ghostty.loadFromBytes(bytes);
		})().catch((err) => {
			sharedGhosttyPromise = undefined;
			throw err;
		});
	}
	return { runtime, ghostty: await sharedGhosttyPromise };
}

function resolveCssColor(host: HTMLElement, expr: string, fallback: string): string {
	const doc = host.ownerDocument;
	if (!doc?.body || typeof getComputedStyle !== "function") return fallback;
	const probe = doc.createElement("span");
	probe.style.position = "absolute";
	probe.style.visibility = "hidden";
	probe.style.pointerEvents = "none";
	probe.style.color = expr;
	host.appendChild(probe);
	const computed = getComputedStyle(probe).color.trim();
	probe.remove();
	if (!computed || computed === expr) return fallback;
	const m = computed.match(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
	if (m) {
		const hex = (n: string) => Number(n).toString(16).padStart(2, "0");
		return `#${hex(m[1]!)}${hex(m[2]!)}${hex(m[3]!)}`;
	}
	return computed.startsWith("#") ? computed : fallback;
}

export function buildThemeFromHost(host: HTMLElement): ITheme {
	const isDark =
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-color-scheme: dark)").matches;
	const bg = resolveCssColor(
		host,
		"var(--semantic-color-background-primary, var(--semantic-color-background-surface))",
		isDark ? "#16181f" : "#f7f7f5",
	);
	const fg = resolveCssColor(host, "var(--semantic-color-text-primary)", isDark ? "#e6edf3" : "#1d2330");
	const accent = resolveCssColor(
		host,
		"var(--semantic-color-accent-primary, var(--semantic-color-text-link))",
		isDark ? "#4d9abf" : "#3683aa",
	);
	return {
		background: bg,
		foreground: fg,
		cursor: accent,
		selectionBackground: isDark ? "#2d4f6c" : "#cfe3f2",
		black: isDark ? "#1d2330" : "#24292f",
		red: isDark ? "#f08f88" : "#cf222e",
		green: isDark ? "#6ab98e" : "#1a7f37",
		yellow: isDark ? "#f1be58" : "#9a6700",
		blue: isDark ? "#4d9abf" : "#0969da",
		magenta: isDark ? "#a798d6" : "#8250df",
		cyan: isDark ? "#83ccd2" : "#1b7c83",
		white: isDark ? "#d4d7df" : "#6e7781",
		brightBlack: "#6e7686",
		brightRed: "#ff9b93",
		brightGreen: "#7fd1a4",
		brightYellow: "#ffd06b",
		brightBlue: "#6cb6ff",
		brightMagenta: "#c2b5eb",
		brightCyan: "#9be0e6",
		brightWhite: "#ffffff",
	};
}

function canUseCanvas2D(doc: Document): boolean {
	if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) {
		return false;
	}
	try {
		const c = doc.createElement("canvas");
		return c.getContext("2d") !== null;
	} catch {
		return false;
	}
}

export async function mountGhosttySession(opts: MountWebtermOptions): Promise<MountedWebtermHandle> {
	const {
		container,
		socketPath,
		access,
		signal,
		onSearchResult,
		onRemoteTakenOver,
		onStateChange,
		onConnectionError,
	} = opts;
	const doc = container.ownerDocument;
	signal?.throwIfAborted();

	// JSDOM intentionally has no renderer; do not silently show this mock input in a real browser.
	if (/jsdom/i.test(doc.defaultView?.navigator.userAgent ?? "")) {
		container.replaceChildren();
		const fallbackPre = doc.createElement("pre");
		fallbackPre.className = "rcarmo-webterm-fallback-screen";
		fallbackPre.setAttribute("data-webterm-fallback", access);
		const fallbackInput = doc.createElement("textarea");
		fallbackInput.className = "rcarmo-webterm-fallback-input";
		fallbackInput.setAttribute("aria-label", "Webterm input");
		fallbackInput.readOnly = access !== "use";
		container.append(fallbackPre, fallbackInput);
		onStateChange?.("fallback");
		return {
			search(query) {
				onSearchResult?.({
					resultIndex: query ? 0 : -1,
					resultCount: query ? 1 : 0,
				});
			},
			clearSearch() {},
			visibleSelection: () => null,
			scrollToPrompt() {
				return true;
			},
			pasteText(text) {
				if (access === "use") fallbackInput.value += text;
			},
			sendRaw(text) {
				if (access === "use") fallbackInput.value += text;
			},
			setFontSize() {},
			syncTheme() {},
			focus() {
				if (access === "use") fallbackInput.focus();
			},
			dispose() {
				container.replaceChildren();
			},
		};
	}

	if (!canUseCanvas2D(doc) || typeof WebSocket === "undefined") {
		throw new Error("Webterm requires Canvas 2D and WebSocket support.");
	}
	onStateChange?.("connecting");
	const { runtime, ghostty } = await getSharedGhosttyInstance(doc);
	signal?.throwIfAborted();
	let disposed = false;

	const termOptions: ITerminalOptions = {
		ghostty,
		cols: 100,
		rows: 30,
		fontSize: opts.fontSize,
		fontFamily:
			'ui-monospace, "SFMono-Regular", "FiraCode Nerd Font", "Fira Code", Menlo, Monaco, Consolas, monospace',
		scrollback: 5000,
		cursorBlink: access === "use",
		disableStdin: access !== "use",
		renderer: opts.renderer as ITerminalOptions["renderer"],
		bidi: opts.bidi,
		theme: buildThemeFromHost(container),
		emitTerminalResponses: false,
	};

	const terminal = new runtime.Terminal(termOptions);
	const fitAddon = new runtime.FitAddon();
	const searchAddon = new runtime.SearchAddon();
	terminal.loadAddon(fitAddon);
	terminal.loadAddon(searchAddon);

	if (onSearchResult) {
		searchAddon.onDidChangeResults((res) => onSearchResult(res));
	}

	const mountPoint = doc.createElement("div");
	mountPoint.className = "rcarmo-webterm-terminal";
	container.replaceChildren(mountPoint);

	const wsUrl = new URL(socketPath, doc.baseURI);
	wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
	let ws: WebSocket;
	try {
		try {
			await terminal.openAsync(mountPoint);
		} catch {
			signal?.throwIfAborted();
			terminal.open(mountPoint);
		}
		signal?.throwIfAborted();
		ws = new WebSocket(wsUrl.href);
	} catch (error) {
		terminal.dispose();
		mountPoint.remove();
		throw error;
	}
	ws.binaryType = "arraybuffer";

	let streamReady = false;
	let terminalEnded = false;
	let failed = false;
	const fail = () => {
		if (disposed || failed || terminalEnded) return;
		failed = true;
		streamReady = false;
		clearTimeout(connectTimeout);
		onConnectionError?.();
	};
	const connectTimeout = setTimeout(() => {
		fail();
		ws.close();
	}, 15_000);

	ws.onmessage = (ev) => {
		if (disposed) return;
		if (ev.data instanceof ArrayBuffer) {
			terminal.write(new Uint8Array(ev.data));
			return;
		}
		if (typeof ev.data === "string") {
			try {
				const [kind, payload] = JSON.parse(ev.data) as [string, Record<string, unknown>];
				if (kind === "stream") {
					const c = Number(payload?.cols);
					const r = Number(payload?.rows);
					if (c >= 2 && r >= 1) terminal.resize(c, r);
				} else if (kind === "ready") {
					if (failed) return;
					clearTimeout(connectTimeout);
					streamReady = true;
					try {
						fitAddon.fit();
					} catch {}
					onStateChange?.("ready");
				} else if (kind === "exit") {
					terminalEnded = true;
					streamReady = false;
					clearTimeout(connectTimeout);
					onStateChange?.("ended");
				}
			} catch {}
		}
	};

	ws.onerror = fail;
	ws.onclose = (ev) => {
		clearTimeout(connectTimeout);
		if (disposed || terminalEnded) return;
		if (ev.code === 4001) {
			onStateChange?.("paused");
			onRemoteTakenOver?.();
		} else {
			fail();
		}
	};

	terminal.onData((data) => {
		if (access !== "use" || !streamReady || ws.readyState !== WebSocket.OPEN) return;
		ws.send(JSON.stringify(["stdin", data]));
	});

	terminal.onResize(({ cols, rows }) => {
		if (access !== "use" || !streamReady || ws.readyState !== WebSocket.OPEN) return;
		ws.send(JSON.stringify(["resize", { width: cols, height: rows }]));
	});

	const resizeObserver =
		typeof ResizeObserver !== "undefined"
			? new ResizeObserver(() => {
					if (!disposed && streamReady) {
						try {
							fitAddon.fit();
						} catch {}
					}
				})
			: undefined;
	resizeObserver?.observe(container);

	return {
		search: createScrollbackSearch(searchAddon),
		visibleSelection: () => (disposed || !mountPoint.isConnected ? null : visibleGhosttySelection(terminal)),
		clearSearch() {
			searchAddon.clearDecorations();
		},
		scrollToPrompt(older) {
			return terminal.scrollToPrompt(older);
		},
		pasteText(text) {
			if (access !== "use") return;
			terminal.paste(text);
		},
		sendRaw(text) {
			if (access !== "use" || !streamReady || ws.readyState !== WebSocket.OPEN) return;
			ws.send(JSON.stringify(["stdin", text]));
		},
		setFontSize(size) {
			terminal.options.fontSize = size;
			terminal.remeasureFont();
			try {
				fitAddon.fit();
			} catch {}
		},
		syncTheme() {
			terminal.options.theme = buildThemeFromHost(container);
			terminal.refresh();
		},
		focus() {
			if (access === "use") terminal.focus();
		},
		dispose() {
			disposed = true;
			clearTimeout(connectTimeout);
			resizeObserver?.disconnect();
			try {
				ws.close();
			} catch {}
			searchAddon.dispose();
			terminal.dispose();
			mountPoint.remove();
		},
	};
}
