import { type Command, useMessages, useMessageText } from "@earendil-works/pi-roam/v1/web";
import { appleDevice } from "@earendil-works/pi-roam/v1/web/kit";
import { useMemo } from "react";
import {
	commandDefaultLabels,
	commandShortcutRow,
	type ShortcutGroup,
	type ShortcutRow,
	useCommandBinding,
} from "../../shared/shortcut-reference/shortcut-reference.tsx";
import { messages } from "./messages.ts";
import { mindmapPlugin } from "./plugin.ts";

function binding(id: string, title: Parameters<typeof messages.message>[0], ...keys: string[]): Command {
	return {
		id: mindmapPlugin.id(id),
		title: messages.message(title),
		searchTerms: [messages.message("paneTitle")],
		keys,
		...(id === "zoom-in" || id === "zoom-out" ? { repeats: true as const } : {}),
	};
}
export const navigationCommands = {
	paste: binding("paste", "pasteNode", "mod+v"),
	cut: binding("cut", "cutNode", "mod+x"),
	copy: binding("copy", "copyNode", "mod+c"),
	promote: binding("promote", "promoteNode", "alt+left"),
	down: binding("move-down", "moveDown", "alt+down"),
	up: binding("move-up", "moveUp", "alt+up"),
	redo: binding("redo", "redo", "mod+shift+z", "mod+y"),
	undo: binding("undo", "undo", "mod+z"),
	remove: binding("delete-node", "deleteNode", "delete", "backspace"),
	sibling: binding("add-sibling", "addSibling", "shift+enter"),
	child: binding("add-child", "addChild", "mod+enter"),
	edit: binding("edit-node", "editNode", "enter", "f2"),
	select: binding("select", "select", "v"),
	hand: binding("hand", "hand", "h"),
	all: binding("select-all", "selectAll", "mod+a"),
	fit: binding("fit", "zoomFit", "shift+1", "f"),
	branch: binding("fit-selection", "fitBranch", "shift+2", "b"),
	zoomIn: binding("zoom-in", "zoomIn", "mod+=", "=", "shift+=", "mod+shift+="),
	zoomOut: binding("zoom-out", "zoomOut", "mod+-", "-"),
	reset: binding("zoom-reset", "zoomReset", "mod+0", "0"),
	fold: binding("collapse", "collapseBranch", "c"),
	foldAll: binding("collapse-all", "foldAll", "shift+c"),
	tidy: binding("tidy", "tidy", "shift+t"),
};
// The host resolves remaps, chords, command-menu picks and repeat policy inside this editor's scope.
const useBinding = useCommandBinding;
type Actions = { [K in keyof typeof navigationCommands]: (() => void) | undefined };
export function useNavigationKeys(actions: Actions | undefined) {
	const c = navigationCommands;
	return {
		edit: useBinding(c.edit, actions?.edit),
		child: useBinding(c.child, actions?.child),
		sibling: useBinding(c.sibling, actions?.sibling),
		remove: useBinding(c.remove, actions?.remove),
		undo: useBinding(c.undo, actions?.undo),
		redo: useBinding(c.redo, actions?.redo),
		up: useBinding(c.up, actions?.up),
		down: useBinding(c.down, actions?.down),
		promote: useBinding(c.promote, actions?.promote),
		copy: useBinding(c.copy, actions?.copy),
		cut: useBinding(c.cut, actions?.cut),
		paste: useBinding(c.paste, actions?.paste),
		select: useBinding(c.select, actions?.select),
		hand: useBinding(c.hand, actions?.hand),
		all: useBinding(c.all, actions?.all),
		fit: useBinding(c.fit, actions?.fit),
		branch: useBinding(c.branch, actions?.branch),
		zoomIn: useBinding(c.zoomIn, actions?.zoomIn),
		zoomOut: useBinding(c.zoomOut, actions?.zoomOut),
		reset: useBinding(c.reset, actions?.reset),
		fold: useBinding(c.fold, actions?.fold),
		foldAll: useBinding(c.foldAll, actions?.foldAll),
		tidy: useBinding(c.tidy, actions?.tidy),
	};
}

/** Command values come from the same resolver as the toolbar hints. Local gestures are separate. */
export function useNavigationReference(keys: ReturnType<typeof useNavigationKeys>, writable: boolean) {
	const { t } = useMessages(messages);
	const text = useMessageText();
	const apple = appleDevice();
	const defaults = useMemo(() => commandDefaultLabels(Object.values(navigationCommands), apple), [apple]);
	const command = (id: keyof typeof navigationCommands, action?: string): ShortcutRow => {
		const declared = navigationCommands[id];
		return commandShortcutRow({
			id,
			command: declared,
			action: action ?? text(declared.title),
			currentKey: keys[id],
			defaults,
		});
	};
	const gesture = (id: string, action: string, shortcut: string): ShortcutRow => ({
		id,
		action,
		shortcut,
		gesture: true,
	});
	const groups: readonly ShortcutGroup[] = [
		{
			id: "view",
			title: t("shortcutView"),
			rows: [
				{ id: "reference", action: t("shortcuts"), shortcut: "?" },
				{ id: "arrows", action: t("shortcutArrows"), shortcut: "↑ ↓ ← →" },
				command("hand"),
				command("zoomIn"),
				command("zoomOut"),
				command("reset"),
				command("fit"),
				command("branch", t("shortcutFitSelection")),
			],
		},
		{
			id: "selection",
			title: t("shortcutSelection"),
			rows: [
				command("select"),
				command("all"),
				{ id: "cancel", action: t("shortcutClearSelection"), shortcut: "Escape" },
				command("fold", t("shortcutFold")),
				command("foldAll", t("shortcutFoldAll")),
				command("copy"),
			],
		},
		...(writable
			? [
					{
						id: "edit",
						title: t("shortcutEdit"),
						rows: (
							[
								"edit",
								"child",
								"sibling",
								"remove",
								"promote",
								"up",
								"down",
								"cut",
								"paste",
								"undo",
								"redo",
								"tidy",
							] as const
						).map((id) => command(id)),
					},
				]
			: []),
		{
			id: "pointer",
			title: t("shortcutPointer"),
			rows: [
				gesture("pan-pointer", t("hand"), t("shortcutPanPointer")),
				gesture("pan-space", t("hand"), t("shortcutHeldSpace")),
				gesture("pan-sideways", t("shortcutPanSideways"), t("shortcutSidewaysGesture")),
				gesture("pan-touch", t("shortcutPanTouch"), t("shortcutSwipe")),
				gesture("zoom-pointer", t("zoomControls"), t("shortcutZoomPointer")),
				gesture("fold-space", t("shortcutFold"), t("shortcutTapSpace")),
				gesture("select-box", t("shortcutSelectBox"), t("shortcutDragBox")),
				gesture("toggle-selection", t("shortcutToggleNode"), t("shortcutShiftClick")),
				...(writable
					? [
							gesture("move-group", t("shortcutMoveGroup"), t("shortcutDragSelected")),
							gesture("node-menu", t("shortcutNodeMenu"), t("shortcutMenuGesture")),
							gesture("move-touch", t("shortcutMoveTouch"), t("shortcutTouchDrag")),
							gesture("link", t("shortcutLink"), t("shortcutLinkGesture")),
						]
					: []),
			],
		},
	];
	return groups;
}
