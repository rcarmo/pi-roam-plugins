const textSurfaces = [
	"input",
	"textarea",
	"select",
	"[role=combobox]",
	"[role=menuitem]",
	"[role=textbox]",
	"[contenteditable]:not([contenteditable=false])",
	".cm-editor",
	".xterm",
	"[role=terminal]",
	"[data-terminal]",
	"iframe",
].join(",");
const overlaySurfaces = '[role="dialog"],[role="menu"],[role="listbox"]';

function within(target: EventTarget | null | undefined, selector: string): boolean {
	return !!target && "closest" in target && typeof target.closest === "function" && !!target.closest(selector);
}
export function protectedElement(target: EventTarget | null | undefined): boolean {
	return (
		(!!target && "isContentEditable" in target && target.isContentEditable === true) || within(target, textSurfaces)
	);
}
export const overlayElement = (target: EventTarget | null | undefined) => within(target, overlaySurfaces);
export const blockedInputPath = (path: readonly EventTarget[]) =>
	path.some((target) => protectedElement(target) || overlayElement(target));

/** Pi Roam resolves active commands and pending chords before this local key. */
export function acceptsPuckQuestion(
	event: Pick<
		KeyboardEvent,
		"key" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "isComposing" | "keyCode" | "defaultPrevented"
	>,
	{
		shown,
		focused,
		localSurface,
		hostTakes,
		path,
	}: { shown: boolean; focused: boolean; localSurface: boolean; hostTakes: boolean; path: readonly EventTarget[] },
) {
	return (
		shown &&
		focused &&
		localSurface &&
		!hostTakes &&
		event.key === "?" &&
		!event.ctrlKey &&
		!event.metaKey &&
		!event.altKey &&
		!event.repeat &&
		!event.isComposing &&
		event.keyCode !== 229 &&
		!event.defaultPrevented &&
		!blockedInputPath(path)
	);
}

export const shortcutReferenceGroups = (writable: boolean, preview: boolean) => ({
	view: !preview,
	save: writable,
	edit: writable && !preview,
});
