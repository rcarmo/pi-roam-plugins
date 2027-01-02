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
import { kanbanPlugin } from "./plugin.ts";

function binding(id: string, title: Parameters<typeof messages.message>[0], ...keys: string[]): Command {
	return {
		id: kanbanPlugin.id(id),
		title: messages.message(title),
		searchTerms: [messages.message("paneTitle")],
		keys,
	};
}

export const navigationCommands = {
	shortcuts: binding("shortcuts", "shortcuts"),
	toggleSource: binding("toggle-source", "commandToggleSource", "v"),
	toggleArchive: binding("toggle-archive", "commandToggleArchive", "shift+a"),
	openLink: binding("open-link", "commandOpenLink", "o"),
	save: binding("save-board", "commandSaveBoard", "mod+s"),
	addLane: binding("add-lane", "addLaneButton", "shift+n"),
	renameLane: binding("rename-lane", "renameLaneMenu", "r"),
	moveLaneLeft: binding("move-lane-left", "moveLaneLeft", "alt+shift+left"),
	moveLaneRight: binding("move-lane-right", "moveLaneRight", "alt+shift+right"),
	deleteLane: binding("delete-lane", "deleteLaneMenu", "shift+delete"),
	addCard: binding("add-card", "addCardButton", "c"),
	editCard: binding("edit-card", "editCardMenu", "e", "f2"),
	toggleCard: binding("toggle-card", "commandToggleCard", "x"),
	moveCardUp: binding("move-card-up", "moveCardUp", "alt+up"),
	moveCardDown: binding("move-card-down", "moveCardDown", "alt+down"),
	moveCardLeft: binding("move-card-left", "commandMoveCardLeft", "alt+left"),
	moveCardRight: binding("move-card-right", "commandMoveCardRight", "alt+right"),
	archiveCard: binding("archive-card", "archiveCardMenu", "a"),
	deleteCard: binding("delete-card", "deleteCardMenu", "delete", "backspace"),
	restoreCard: binding("restore-card", "commandRestoreCard", "u"),
};

type Actions = { [K in keyof typeof navigationCommands]: (() => void) | undefined };

export function useNavigationKeys(actions: Actions | undefined) {
	const c = navigationCommands;
	return {
		shortcuts: useCommandBinding(c.shortcuts, actions?.shortcuts),
		toggleSource: useCommandBinding(c.toggleSource, actions?.toggleSource),
		toggleArchive: useCommandBinding(c.toggleArchive, actions?.toggleArchive),
		openLink: useCommandBinding(c.openLink, actions?.openLink),
		save: useCommandBinding(c.save, actions?.save),
		addLane: useCommandBinding(c.addLane, actions?.addLane),
		renameLane: useCommandBinding(c.renameLane, actions?.renameLane),
		moveLaneLeft: useCommandBinding(c.moveLaneLeft, actions?.moveLaneLeft),
		moveLaneRight: useCommandBinding(c.moveLaneRight, actions?.moveLaneRight),
		deleteLane: useCommandBinding(c.deleteLane, actions?.deleteLane),
		addCard: useCommandBinding(c.addCard, actions?.addCard),
		editCard: useCommandBinding(c.editCard, actions?.editCard),
		toggleCard: useCommandBinding(c.toggleCard, actions?.toggleCard),
		moveCardUp: useCommandBinding(c.moveCardUp, actions?.moveCardUp),
		moveCardDown: useCommandBinding(c.moveCardDown, actions?.moveCardDown),
		moveCardLeft: useCommandBinding(c.moveCardLeft, actions?.moveCardLeft),
		moveCardRight: useCommandBinding(c.moveCardRight, actions?.moveCardRight),
		archiveCard: useCommandBinding(c.archiveCard, actions?.archiveCard),
		deleteCard: useCommandBinding(c.deleteCard, actions?.deleteCard),
		restoreCard: useCommandBinding(c.restoreCard, actions?.restoreCard),
	};
}

/** Command values come from the host resolver. Local keys and pointer gestures are listed separately. */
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
				keys.shortcuts
					? { id: "shortcuts", action: t("shortcuts"), shortcut: keys.shortcuts, defaults: ["?"] }
					: { id: "shortcuts", action: t("shortcuts"), shortcut: "?" },
				{ id: "arrows", action: t("shortcutArrows"), shortcut: "↑ ↓ ← →" },
				{ id: "home-end", action: t("shortcutHomeEnd"), shortcut: "Home / End" },
				{ id: "activate", action: t("shortcutActivate"), shortcut: "Enter / Space" },
				{ id: "cancel", action: t("shortcutCancel"), shortcut: "Escape" },
				command("toggleSource"),
				command("toggleArchive"),
				command("openLink"),
			],
		},
		...(writable
			? [
					{
						id: "cards",
						title: t("shortcutCards"),
						rows: (
							[
								"editCard",
								"toggleCard",
								"addCard",
								"moveCardUp",
								"moveCardDown",
								"moveCardLeft",
								"moveCardRight",
								"archiveCard",
								"deleteCard",
								"restoreCard",
							] as const
						).map((id) => command(id)),
					},
					{
						id: "lanes",
						title: t("shortcutLanes"),
						rows: (["addLane", "renameLane", "moveLaneLeft", "moveLaneRight", "deleteLane", "save"] as const).map(
							(id) => command(id),
						),
					},
					{
						id: "forms",
						title: t("shortcutForms"),
						rows: [
							{ id: "apply-form", action: t("shortcutApplyForm"), shortcut: "Enter" },
							{ id: "newline-card", action: t("shortcutCardNewline"), shortcut: "Shift+Enter" },
							{ id: "cancel-form", action: t("shortcutCancelForm"), shortcut: "Escape" },
							gesture("drag-card", t("shortcutDragCard"), t("shortcutDragGrip")),
						],
					},
				]
			: []),
	];
	return groups;
}
