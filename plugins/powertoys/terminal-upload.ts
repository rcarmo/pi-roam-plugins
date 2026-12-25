// Terminal drag-and-drop & clipboard-image paste uploader for `rcarmo.powertoys`.
// Saves up to 8 files (16 MiB each, 32 MiB total) into `<uploads>/<session>/` on a `pi-env`
// machine (requiring `Use` tick) and pastes POSIX/PowerShell-quoted paths into
// `[data-terminal] textarea` without appending `Enter`.

import type { SessionId } from "@earendil-works/pi-roam/v1";

export const MAX_TERMINAL_UPLOAD_FILES = 8;
export const MAX_TERMINAL_UPLOAD_BYTES = 16 * 1024 * 1024;
export const MAX_TERMINAL_UPLOAD_BATCH_BYTES = 32 * 1024 * 1024;
export const MAX_TERMINAL_UPLOAD_BASE64_LENGTH = Math.ceil(MAX_TERMINAL_UPLOAD_BYTES / 3) * 4;

export interface TerminalUploadPayloadFile {
	readonly name: string;
	readonly mime: string;
	readonly base64: string;
}

export interface TerminalUploader {
	upload(args: {
		readonly session: SessionId;
		readonly files: readonly TerminalUploadPayloadFile[];
	}): Promise<{ readonly paths: readonly string[]; readonly quotedText: string }>;
}

export function uploadExtensionForMime(mime: string): string {
	return /^[\w!#$&^.+-]+\/([a-z0-9]{1,16})(?:\+[a-z0-9-]+)?$/i.exec(mime)?.[1]?.toLowerCase() ?? "bin";
}

export function sanitizeUploadFilename(
	rawName: string,
	fallbackExt = "png",
	platform: "posix" | "windows" = "posix",
): string {
	const ext = fallbackExt.replace(/^\./, "");
	const fallback = `clipboard.${/^[a-z0-9]{1,16}$/i.test(ext) ? ext : "bin"}`;
	const windows = platform === "windows";
	let buf = "";
	for (const ch of rawName) {
		const code = ch.charCodeAt(0);
		if (ch === "/" || ch === "\\" || ch === ":" || code === 0 || (windows && '<>"|?*'.includes(ch))) {
			if (!buf.endsWith("_")) buf += "_";
		} else if (
			code >= 32 &&
			code !== 127 &&
			(!windows || !((code >= 128 && code <= 159) || code === 0x2028 || code === 0x2029))
		) {
			buf += ch;
		}
	}
	const cleaned = windows ? buf.trim().replace(/[. ]+$/, "") : buf.trim();
	if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
	if (cleaned.length <= 120) return cleaned;
	const dot = cleaned.lastIndexOf(".");
	if (dot > 0 && cleaned.length - dot <= 16) {
		const ending = cleaned.slice(dot);
		return `${cleaned.slice(0, 120 - ending.length)}${ending}`;
	}
	const bounded = cleaned.slice(0, 120);
	return windows ? bounded.replace(/[. ]+$/, "") || fallback : bounded;
}

export function quoteShellPath(filePath: string, platform: "posix" | "windows"): string {
	if (platform === "windows") {
		// PowerShell literal strings do not interpolate. Typographic single quotes are delimiters too.
		return `'${filePath.replace(/['‘’‚‛]/g, "$&$&")}'`;
	}
	if (/^[A-Za-z0-9_./:@+-]+$/.test(filePath)) return filePath;
	return `'${filePath.replace(/'/g, "'\\''")}'`;
}

export function quoteTerminalUploadPaths(paths: readonly string[], platform: "posix" | "windows"): string {
	return paths.map((p) => quoteShellPath(p, platform)).join(" ");
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	if (typeof Buffer !== "undefined") {
		return Buffer.from(bytes).toString("base64");
	}
	let bin = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(bin);
}

export function dispatchPasteToTerminalField(field: HTMLTextAreaElement, text: string): void {
	if (!text) return;
	const doc = field.ownerDocument;
	const win = doc.defaultView as (Window & { ClipboardEvent?: typeof ClipboardEvent; Event?: typeof Event }) | null;
	let event: Event;
	if (typeof win?.ClipboardEvent === "function") {
		event = new win.ClipboardEvent("paste", { bubbles: true, cancelable: true });
	} else {
		const EventCtor = win?.Event ?? Event;
		event = new EventCtor("paste", { bubbles: true, cancelable: true });
	}
	Object.defineProperty(event, "clipboardData", {
		configurable: true,
		value: {
			getData: (format: string) => (format === "text/plain" || format === "text" ? text : ""),
			types: ["text/plain"],
		},
	});
	field.focus({ preventScroll: true });
	const cancelled = !field.dispatchEvent(event);
	if (!cancelled) {
		// Fallback for plain textareas that did not call `event.preventDefault()` on `paste`.
		field.value = `${field.value}${text}`;
		field.dispatchEvent(new Event("input", { bubbles: true }));
	}
}

function resolveTerminalSessionId(terminalEl: HTMLElement): SessionId | undefined {
	const fromAncestor = terminalEl.closest<HTMLElement>("[data-coding-session]")?.dataset.codingSession?.trim();
	if (fromAncestor) return fromAncestor as SessionId;
	if (typeof window !== "undefined") {
		const m = /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(window.location.pathname);
		if (m?.[1]) return m[1] as SessionId;
	}
	const fallback = terminalEl.ownerDocument
		.querySelector<HTMLElement>("[data-coding-session]")
		?.dataset.codingSession?.trim();
	return fallback ? (fallback as SessionId) : undefined;
}

function asElement(value: unknown): Element | null {
	if (typeof value === "object" && value !== null && (value as Node).nodeType === 1) {
		return value as Element;
	}
	return null;
}

function findInteractiveTerminalField(target: EventTarget | null): {
	readonly terminalEl: HTMLElement;
	readonly field: HTMLTextAreaElement;
	readonly session: SessionId;
} | null {
	const el = asElement(target);
	if (!el) return null;
	const terminalEl = el.closest<HTMLElement>("[data-terminal]");
	if (!terminalEl) return null;
	const state = terminalEl.getAttribute("data-terminal-state");
	if (state === "ended" || state === "failed") return null;
	const field = terminalEl.querySelector<HTMLTextAreaElement>("textarea");
	if (!field || field.disabled || field.readOnly) return null;
	const session = resolveTerminalSessionId(terminalEl);
	if (!session) return null;
	return { terminalEl, field, session };
}

async function prepareFilesForUpload(rawFiles: readonly File[]): Promise<TerminalUploadPayloadFile[]> {
	if (rawFiles.length > MAX_TERMINAL_UPLOAD_FILES) {
		throw new Error(`At most ${MAX_TERMINAL_UPLOAD_FILES} files may be uploaded at once.`);
	}
	let total = 0;
	for (const file of rawFiles) {
		if (file.size > MAX_TERMINAL_UPLOAD_BYTES) {
			throw new Error(`File "${file.name || "clipboard"}" exceeds 16 MiB terminal upload limit.`);
		}
		total += file.size;
	}
	if (total > MAX_TERMINAL_UPLOAD_BATCH_BYTES) throw new Error("Terminal uploads are limited to 32 MiB per batch.");

	const out: TerminalUploadPayloadFile[] = [];
	for (const file of rawFiles) {
		const name = sanitizeUploadFilename(file.name, file.type ? uploadExtensionForMime(file.type) : "png");
		const buf = await file.arrayBuffer();
		out.push({
			name,
			mime: file.type || "application/octet-stream",
			base64: arrayBufferToBase64(buf),
		});
	}
	return out;
}

const activeTerminalUploadRoots = new WeakSet<HTMLElement>();

export function mountTerminalDropPasteController(root: HTMLElement, uploader: TerminalUploader): () => void {
	if (activeTerminalUploadRoots.has(root)) return () => {};
	activeTerminalUploadRoots.add(root);
	let activeDropTerminal: HTMLElement | null = null;

	const clearDropHighlight = () => {
		if (activeDropTerminal) {
			activeDropTerminal.removeAttribute("data-powertoys-drop-active");
			activeDropTerminal = null;
		}
	};

	const hasFilesInTransfer = (dt: DataTransfer | null | undefined): boolean => {
		if (!dt) return false;
		if (dt.files && dt.files.length > 0) return true;
		return Array.from(dt.types ?? []).includes("Files");
	};

	const onDragOver = (ev: DragEvent) => {
		if (!hasFilesInTransfer(ev.dataTransfer)) return;
		const resolved = findInteractiveTerminalField(ev.target);
		if (!resolved) {
			clearDropHighlight();
			return;
		}
		ev.preventDefault();
		if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
		if (activeDropTerminal !== resolved.terminalEl) {
			clearDropHighlight();
			activeDropTerminal = resolved.terminalEl;
			activeDropTerminal.setAttribute("data-powertoys-drop-active", "true");
		}
	};

	const onDragLeave = (ev: DragEvent) => {
		if (!activeDropTerminal) return;
		const next = ev.relatedTarget;
		if (next instanceof Node && activeDropTerminal.contains(next)) return;
		clearDropHighlight();
	};

	const onDrop = (ev: DragEvent) => {
		const files = Array.from(ev.dataTransfer?.files ?? []);
		const resolved = findInteractiveTerminalField(ev.target);
		clearDropHighlight();
		if (!resolved || files.length === 0) return;
		ev.preventDefault();
		ev.stopPropagation();

		void (async () => {
			try {
				const prepared = await prepareFilesForUpload(files);
				if (prepared.length === 0) return;
				const result = await uploader.upload({ session: resolved.session, files: prepared });
				resolved.terminalEl.removeAttribute("data-powertoys-upload-error");
				dispatchPasteToTerminalField(resolved.field, result.quotedText);
			} catch (err) {
				resolved.terminalEl.setAttribute(
					"data-powertoys-upload-error",
					err instanceof Error ? err.message : String(err),
				);
			}
		})();
	};

	const onPaste = (ev: ClipboardEvent) => {
		const dt = ev.clipboardData;
		if (!dt) return;
		// Leave plain text pastes untouched so normal Cmd+V / Ctrl+Shift+V text works natively.
		const plainText = dt.getData("text/plain");
		if (plainText && plainText.length > 0) return;

		const files: File[] = [];
		if (dt.files && dt.files.length > 0) {
			files.push(...Array.from(dt.files));
		} else if (dt.items) {
			for (const item of Array.from(dt.items)) {
				if (item.kind === "file") {
					const f = item.getAsFile();
					if (f) files.push(f);
				}
			}
		}
		if (files.length === 0) return;

		const resolved = findInteractiveTerminalField(ev.target);
		if (!resolved) return;
		ev.preventDefault();
		ev.stopPropagation();

		void (async () => {
			try {
				const prepared = await prepareFilesForUpload(files);
				if (prepared.length === 0) return;
				const result = await uploader.upload({ session: resolved.session, files: prepared });
				dispatchPasteToTerminalField(resolved.field, result.quotedText);
			} catch {
				// Ignore transient upload refusal.
			}
		})();
	};

	const docRoot = root.ownerDocument.documentElement;
	if (docRoot) docRoot.dataset.powertoysTerminalDrop = "ready";

	root.addEventListener("dragover", onDragOver, true);
	root.addEventListener("dragleave", onDragLeave, true);
	root.addEventListener("drop", onDrop, true);
	root.addEventListener("paste", onPaste, true);

	return () => {
		activeTerminalUploadRoots.delete(root);
		clearDropHighlight();
		if (docRoot) delete docRoot.dataset.powertoysTerminalDrop;
		root.removeEventListener("dragover", onDragOver, true);
		root.removeEventListener("dragleave", onDragLeave, true);
		root.removeEventListener("drop", onDrop, true);
		root.removeEventListener("paste", onPaste, true);
	};
}
