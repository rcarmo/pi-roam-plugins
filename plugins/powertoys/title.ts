// Computes and synchronises contextual `document.title` (`<session name> - <pane>`, modal headings, and non-session views)
// from Pi Roam's live session workspace hold, pane-layout focus attributes, and navigation state.

import { changesSubtree } from "../../shared/dom-observer/changes.ts";

// A page hold can overlap its replacement, even across different builds of this facet.
// Share ownership on the document so a successor never captures the previous writer's output.
const titleOwner = Symbol.for("rcarmo.powertoys.focus-title");
type TitleDocument = Document & {
	[titleOwner]?: { original: string; waiting: Set<() => void> };
};

export function followDocumentTitle(doc: TitleDocument, start: (original: string) => () => void): () => void {
	doc[titleOwner] ??= { original: doc.title, waiting: new Set() };
	const state = doc[titleOwner];
	let stop: (() => void) | undefined;
	const takeOver = () => {
		stop = start(state.original);
	};
	state.waiting.add(takeOver);
	if (state.waiting.size === 1) takeOver();
	return () => {
		if (!state.waiting.delete(takeOver) || !stop) return;
		stop();
		const next = state.waiting.values().next().value;
		if (next) next();
		else {
			delete doc[titleOwner];
			doc.title = state.original;
		}
	};
}

export type SessionTurnStatus = "idle" | "working" | "needs-you" | "failed" | string;

export interface SessionTitleFacts {
	readonly name: string;
	readonly place?: string | undefined;
	readonly status?: SessionTurnStatus | undefined;
}

export interface TitleFallbacks {
	readonly appTitle?: string | undefined;
	readonly defaultPane?: string | undefined;
	readonly inbox?: string | undefined;
	readonly newSession?: string | undefined;
	/** Frame of the six-position working indicator. */
	readonly workingFrame?: number | undefined;
}

const STATUS_PREFIX: Readonly<Record<string, string>> = {
	"needs-you": "● ",
	failed: "! ",
};

// Clockwise around the six-dot Braille cell. The leading dot and four-dot
// trail leave one gap, which moves clockwise on each frame.
const BRAILLE_RING = [1, 2, 4, 32, 16, 8] as const;
export function workingTitleFrame(frame: number): string {
	const head = ((Math.trunc(frame) % BRAILLE_RING.length) + BRAILLE_RING.length) % BRAILLE_RING.length;
	let dots = 0;
	for (let trail = 0; trail < 5; trail++) {
		dots |= BRAILLE_RING[(head - trail + BRAILLE_RING.length) % BRAILLE_RING.length]!;
	}
	return String.fromCodePoint(0x2800 + dots);
}

function cleanText(value: string | null | undefined): string {
	return (value ?? "").replace(/\s+/g, " ").trim();
}

// Only text read by the title formatter can invalidate it. In particular a session, main
// or dialog contains far more than its title: do not watch all of its descendants as text.
const TITLE_TEXT = '[data-pane-title], [data-coding-title="session"], [data-coding-where], [data-title-bar-subtitle]';
const TITLE_STRUCTURE = `${TITLE_TEXT}, [role="dialog"], [data-coding-strip], [data-coding-session], [data-coding-session-header], [data-coding-title-mark], [data-title-bar-title], [data-coding-inbox], [data-coding-start-composer], main`;

function affectsTitle(record: MutationRecord): boolean {
	const target = record.target instanceof Element ? record.target : record.target.parentElement;
	if (!target) return false;
	if (record.type === "attributes") {
		switch (record.attributeName) {
			case "role":
				return record.oldValue === "dialog" || target.getAttribute("role") === "dialog";
			case "aria-label":
				return target.hasAttribute("data-coding-inbox");
			case "title":
				return target.matches("[data-coding-strip] [data-active] > *");
			case "data-focused":
			case "data-active":
			case "aria-selected":
				return (
					target.closest("[data-pane-tabs], [data-coding-strip]") !== null ||
					target.querySelector("[data-pane-title]") !== null
				);
			default:
				return true;
		}
	}
	// Most streamed tokens and meter samples only edit a text node. One ancestor
	// check rules those out without inspecting siblings or walking a transcript.
	const text = target.closest(`${TITLE_TEXT}, h1, h2, h3`);
	if (!text && record.type === "characterData") return false;
	if (text?.matches(TITLE_TEXT)) return true;
	// Use the mutation parent for context: removed headings and strip tabs are already detached.
	let selector = TITLE_STRUCTURE;
	if (target.closest('[role="dialog"]')) {
		if (text) return true;
		selector += ", h1, h2, h3";
	} else if (
		target.closest("[data-title-bar-title], [data-coding-session-header]") ||
		target.closest("main, [data-note], [data-transcript]")?.matches("main")
	) {
		if (text?.matches("h1, h2")) return true;
		selector += ", h1, h2";
	}
	if (target.closest("[data-coding-strip]")) selector += ", [title]";
	return changesSubtree(record, selector);
}

export function observeTitleMutations(root: HTMLElement, schedule: () => void): MutationObserver {
	const observer = new MutationObserver((records) => {
		if (records.some(affectsTitle)) schedule();
	});
	observer.observe(root, {
		childList: true,
		subtree: true,
		characterData: true,
		attributeOldValue: true,
		attributeFilter: [
			"data-focused",
			"data-active",
			"aria-selected",
			"title",
			"role",
			"aria-label",
			"data-pane-title",
			"data-coding-strip",
			"data-coding-session",
			"data-coding-session-header",
			"data-coding-title",
			"data-coding-title-mark",
			"data-coding-inbox",
			"data-coding-start-composer",
			"data-coding-where",
			"data-title-bar-title",
			"data-title-bar-subtitle",
		],
	});
	return observer;
}

/** Reads the currently focused pane's title from desktop `PaneLayout` or narrow `SessionStrip`. */
export function readFocusedPaneTitle(root: ParentNode): string | undefined {
	const desktopFocused = cleanText(
		root.querySelector<HTMLElement>("[data-focused] [data-active] [data-pane-title]")?.textContent,
	);
	if (desktopFocused !== "") return desktopFocused;

	const desktopActive = cleanText(root.querySelector<HTMLElement>("[data-active] [data-pane-title]")?.textContent);
	if (desktopActive !== "") return desktopActive;

	const phoneStripTab = root.querySelector<HTMLElement>("[data-coding-strip] [data-active] > [title]");
	const phoneTitle = cleanText(phoneStripTab?.getAttribute("title") ?? phoneStripTab?.textContent);
	if (phoneTitle !== "") return phoneTitle;

	return undefined;
}

/** Reads an open modal dialog's active section or heading title, if any. */
export function readModalTitle(root: ParentNode): string | undefined {
	const dialog = root.querySelector<HTMLElement>('[role="dialog"]');
	if (dialog === null) return undefined;
	const headings = [...dialog.querySelectorAll<HTMLElement>("h1, h2, h3")];
	const sectionHeading = cleanText(headings.at(-1)?.textContent);
	return sectionHeading !== "" ? sectionHeading : undefined;
}

/** Reads the active non-session screen title (Settings, Inbox, Start screen, Plugins, or Thing/Workspace view). */
export function readScreenTitle(root: ParentNode, fallbacks?: TitleFallbacks): string | undefined {
	const appTitle = cleanText(fallbacks?.appTitle);
	const barTitle = cleanText(root.querySelector<HTMLElement>("[data-title-bar-title] h1")?.textContent);
	const barSub = cleanText(root.querySelector<HTMLElement>("[data-title-bar-subtitle]")?.textContent);
	if (barTitle !== "") return barSub !== "" ? `${barTitle} · ${barSub}` : barTitle;

	if (root.querySelector("[data-coding-inbox]") !== null) {
		const inboxLabel = cleanText(root.querySelector<HTMLElement>("[data-coding-inbox]")?.getAttribute("aria-label"));
		return inboxLabel !== "" ? inboxLabel : (fallbacks?.inbox ?? "Inbox");
	}

	if (root.querySelector("[data-coding-start-composer]") !== null) {
		const baseNew = fallbacks?.newSession ?? "New session";
		const where = cleanText(root.querySelector<HTMLElement>("[data-coding-where]")?.textContent);
		return where !== "" ? `${baseNew} · ${where}` : baseNew;
	}

	const sessionHeader = cleanText(root.querySelector<HTMLElement>("[data-coding-session-header] h2")?.textContent);
	if (sessionHeader !== "") return sessionHeader;

	const mainHeading = cleanText(
		root.querySelector<HTMLElement>(
			"main h1:not([data-note] *, [role='dialog'] *), main h2:not([data-note] *, [role='dialog'] *)",
		)?.textContent,
	);
	if (mainHeading !== "" && (appTitle === "" || mainHeading.toLowerCase() !== appTitle.toLowerCase())) {
		return mainHeading;
	}

	return undefined;
}

/** Formats the full `document.title` string from live session facts and DOM pane/screen focus. */
export function formatFocusDocumentTitle(
	root: ParentNode,
	sessionFacts?: SessionTitleFacts | undefined,
	fallbackOrOptions: string | TitleFallbacks = "",
): string {
	const opts: TitleFallbacks =
		typeof fallbackOrOptions === "string" ? { appTitle: fallbackOrOptions } : fallbackOrOptions;
	const appTitle = cleanText(opts.appTitle);
	const joinWithApp = (head: string) => (appTitle !== "" ? `${head} - ${appTitle}` : head);

	const modal = readModalTitle(root);
	const pane = readFocusedPaneTitle(root);

	const domStatus = cleanText(root.querySelector<HTMLElement>("[data-coding-title-mark]")?.dataset.codingTitleMark);
	const domSessionName =
		cleanText(root.querySelector<HTMLElement>("[data-coding-session-header] h2")?.textContent) ||
		cleanText(root.querySelector<HTMLElement>('[data-coding-title="session"]')?.textContent);

	const sessionName = cleanText(sessionFacts?.name) || domSessionName;

	if (sessionName !== "") {
		const statusKey = sessionFacts?.status ?? domStatus;
		const prefix =
			statusKey === "working" ? `${workingTitleFrame(opts.workingFrame ?? 0)} ` : (STATUS_PREFIX[statusKey] ?? "");
		const effectivePane = pane ?? opts.defaultPane ?? "Chat";
		const place = cleanText(sessionFacts?.place);
		const core =
			place !== ""
				? `${prefix}${sessionName} - ${effectivePane} · ${place}`
				: `${prefix}${sessionName} - ${effectivePane}`;
		return modal !== undefined ? `${modal} - ${core}` : core;
	}

	if (modal !== undefined) {
		const screen = readScreenTitle(root, opts);
		return screen !== undefined && screen !== modal ? `${modal} - ${screen}` : joinWithApp(modal);
	}

	const screen = readScreenTitle(root, opts);
	if (screen !== undefined) {
		if (pane !== undefined && pane !== screen) return `${screen} - ${pane}`;
		return joinWithApp(screen);
	}

	if (pane !== undefined) return joinWithApp(pane);
	return appTitle;
}

/** Finds the currently mounted `[data-coding-session]` session ID on the page, if any. */
export function readMountedSessionId(root: ParentNode): string | undefined {
	const id = root.querySelector<HTMLElement>("[data-coding-session]")?.dataset.codingSession?.trim();
	return id ? id : undefined;
}
