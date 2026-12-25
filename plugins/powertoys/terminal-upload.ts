// Terminal drag-and-drop & clipboard-image paste uploader for `rcarmo.powertoys`.
// Saves up to 8 files (16 MiB each, 32 MiB total) into `<uploads>/<session>/` on a `pi-env`
// machine (requiring `Use` tick) and pastes POSIX/PowerShell-quoted paths into
// `[data-terminal] textarea` without appending `Enter`.

import { checkValue, SessionId } from "@earendil-works/pi-roam/v1";
import type { MachineAccess, MachineId } from "@earendil-works/pi-roam/v1/environments";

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
		readonly machine: MachineId;
		readonly files: readonly TerminalUploadPayloadFile[];
	}): Promise<{ readonly machine: MachineId; readonly paths: readonly string[]; readonly quotedText: string }>;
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

export function dispatchPasteToTerminalField(field: HTMLTextAreaElement, text: string, focus = true): void {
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
	if (focus) field.focus({ preventScroll: true });
	const cancelled = !field.dispatchEvent(event);
	if (!cancelled) {
		// Fallback for plain textareas that did not call `event.preventDefault()` on `paste`.
		field.value = `${field.value}${text}`;
		field.dispatchEvent(new Event("input", { bubbles: true }));
	}
}

const TERMINAL_PANE = "[data-terminals-pane]";
const TERMINAL_VIEW = "[data-terminal]";
const CODING_SESSION = "[data-coding-session]";

function sessionOf(terminal: Element): SessionId | undefined {
	const session = terminal.closest(CODING_SESSION)?.getAttribute("data-coding-session");
	return session && checkValue(SessionId, session) === undefined ? (session as SessionId) : undefined;
}

/** Only hold Machines for sessions with a mounted host terminal pane. Never use the page route. */
export function watchTerminalUploadSessions(
	root: HTMLElement,
	onSessions: (sessions: SessionId[]) => void,
): () => void {
	let previous: string | undefined;
	const scan = () => {
		const sessions = new Set<SessionId>();
		for (const pane of root.querySelectorAll(TERMINAL_PANE)) {
			const session = sessionOf(pane);
			if (session !== undefined) sessions.add(session);
		}
		const list = [...sessions].sort();
		const key = JSON.stringify(list);
		if (key === previous) return;
		previous = key;
		onSessions(list);
	};
	const observer = new MutationObserver((records) => {
		// Screen redraws can be frequent. Only rescan on changes that can add/remove a pane or session.
		const includesPane = (node: Node) =>
			node instanceof Element && (node.matches(TERMINAL_PANE) || node.querySelector(TERMINAL_PANE) !== null);
		if (
			records.some(
				(record) =>
					record.type === "attributes" || [...record.addedNodes, ...record.removedNodes].some(includesPane),
			)
		)
			scan();
	});
	observer.observe(root, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ["data-coding-session"],
	});
	scan();
	return () => observer.disconnect();
}

/** The host authorizes typing against this same session's Machines projection. Never filter to the first usable row. */
export function soleTerminalUploadMachine(
	rows: readonly { machine: MachineId; access: MachineAccess }[],
): MachineId | undefined {
	return rows.length === 1 && rows[0]?.access === "use" ? rows[0].machine : undefined;
}

function asElement(value: unknown): Element | null {
	if (typeof value === "object" && value !== null && (value as Node).nodeType === 1) return value as Element;
	return null;
}

function findInteractiveTerminal(terminalEl: HTMLElement) {
	const terminal = terminalEl.getAttribute("data-terminal");
	if (!terminal || terminalEl.getAttribute("data-terminal-state") !== "connected") return;
	const field = terminalEl.querySelector<HTMLTextAreaElement>("textarea[data-terminal-input]");
	if (!field || field.disabled || field.readOnly || field.closest(TERMINAL_VIEW) !== terminalEl) return;
	return { terminal, field };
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

export function mountTerminalDropPasteController(
	root: HTMLElement,
	uploader: TerminalUploader,
	options: {
		readonly machineFor: (session: SessionId) => MachineId | undefined;
		readonly unknownTarget: string;
		readonly inactiveTarget: string;
		readonly targetChanged: string;
		readonly errorText: (error: unknown) => string;
	},
): () => void {
	if (activeTerminalUploadRoots.has(root)) return () => {};
	activeTerminalUploadRoots.add(root);
	let mounted = true;
	let activeDropTerminal: HTMLElement | null = null;
	let notice: { target: HTMLElement; line: HTMLElement } | undefined;
	const clearNotice = () => {
		notice?.target.removeAttribute("data-powertoys-upload-error");
		notice?.line.remove();
		notice = undefined;
	};
	const refuse = (target: HTMLElement, message: string) => {
		if (!mounted || !root.contains(target)) return;
		clearNotice();
		const line = root.ownerDocument.createElement("div");
		line.setAttribute("role", "alert");
		line.setAttribute("data-powertoys-upload-note", "");
		line.textContent = message;
		target.setAttribute("data-powertoys-upload-error", message);
		target.append(line);
		notice = { target, line };
	};
	const clearDropHighlight = () => {
		activeDropTerminal?.removeAttribute("data-powertoys-drop-active");
		activeDropTerminal = null;
	};
	const paneAt = (target: EventTarget | null) => asElement(target)?.closest<HTMLElement>(TERMINAL_PANE);
	const terminalAt = (target: EventTarget | null, pane: HTMLElement) => {
		const view = asElement(target)?.closest<HTMLElement>(TERMINAL_VIEW);
		return view?.closest(TERMINAL_PANE) === pane ? view : undefined;
	};
	const transfer = (ev: Event, files: readonly File[], pane: HTMLElement) => {
		ev.preventDefault();
		ev.stopPropagation();
		const view = terminalAt(ev.target, pane);
		const input = view && findInteractiveTerminal(view);
		if (!view || !input) {
			refuse(view ?? pane, options.inactiveTarget);
			return;
		}
		const session = sessionOf(view);
		const machine = session && options.machineFor(session);
		if (!session || !machine || sessionOf(pane) !== session) {
			refuse(view, options.unknownTarget);
			return;
		}
		clearNotice();
		const stillCurrent = () => {
			const current = findInteractiveTerminal(view);
			return (
				mounted &&
				root.contains(view) &&
				view.closest(TERMINAL_PANE) === pane &&
				current?.terminal === input.terminal &&
				current.field === input.field &&
				sessionOf(view) === session &&
				sessionOf(pane) === session &&
				options.machineFor(session) === machine
			);
		};
		void (async () => {
			try {
				const prepared = await prepareFilesForUpload(files);
				if (!stillCurrent()) return refuse(pane, options.targetChanged);
				const result = await uploader.upload({ session, machine, files: prepared });
				if (result.machine !== machine || !stillCurrent()) return refuse(pane, options.targetChanged);
				// The host handles this on the captured field. Don't steal focus/selection after an upload.
				dispatchPasteToTerminalField(input.field, result.quotedText, false);
			} catch (error) {
				if (stillCurrent()) refuse(view, options.errorText(error));
				else refuse(pane, options.targetChanged);
			}
		})();
	};

	const onDragOver = (ev: DragEvent) => {
		const dt = ev.dataTransfer;
		if (!dt || (!dt.files?.length && !Array.from(dt.types ?? []).includes("Files"))) return;
		const pane = paneAt(ev.target);
		const view = pane && terminalAt(ev.target, pane);
		const session = view && sessionOf(view);
		const allowed = !!(
			pane &&
			view &&
			session &&
			sessionOf(pane) === session &&
			options.machineFor(session) &&
			findInteractiveTerminal(view)
		);
		if (pane) {
			ev.preventDefault();
			// Accept the drop event even when refusing the upload; otherwise the user gets no explanation.
			dt.dropEffect = "copy";
		}
		if (activeDropTerminal !== view || !allowed) clearDropHighlight();
		if (allowed && view) {
			activeDropTerminal = view;
			view.setAttribute("data-powertoys-drop-active", "true");
		}
	};
	const onDragLeave = (ev: DragEvent) => {
		if (ev.relatedTarget instanceof Node && activeDropTerminal?.contains(ev.relatedTarget)) return;
		clearDropHighlight();
	};
	const onDrop = (ev: DragEvent) => {
		clearDropHighlight();
		const dt = ev.dataTransfer;
		const pane = paneAt(ev.target);
		if (!dt || !pane) return;
		const files = Array.from(dt.files ?? []);
		if (files.length > 0) transfer(ev, files, pane);
		else if (Array.from(dt.types ?? []).includes("Files")) ev.preventDefault();
	};
	const onPaste = (ev: ClipboardEvent) => {
		const dt = ev.clipboardData;
		const pane = paneAt(ev.target);
		// Leave normal text pastes (including the quoted paths) untouched.
		if (!dt || !pane || dt.getData("text/plain")) return;
		const files = Array.from(dt.files ?? []);
		if (files.length === 0) {
			for (const item of Array.from(dt.items ?? [])) {
				const file = item.kind === "file" ? item.getAsFile() : null;
				if (file) files.push(file);
			}
		}
		if (files.length > 0) transfer(ev, files, pane);
	};

	const docRoot = root.ownerDocument.documentElement;
	docRoot.dataset.powertoysTerminalDrop = "ready";
	root.addEventListener("dragover", onDragOver, true);
	root.addEventListener("dragleave", onDragLeave, true);
	root.addEventListener("drop", onDrop, true);
	root.addEventListener("paste", onPaste, true);
	return () => {
		mounted = false;
		activeTerminalUploadRoots.delete(root);
		clearNotice();
		clearDropHighlight();
		delete docRoot.dataset.powertoysTerminalDrop;
		root.removeEventListener("dragover", onDragOver, true);
		root.removeEventListener("dragleave", onDragLeave, true);
		root.removeEventListener("drop", onDrop, true);
		root.removeEventListener("paste", onPaste, true);
	};
}
