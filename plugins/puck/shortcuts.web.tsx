import { Link } from "@earendil-works/elanor-react";
import { useCommandKeys, useMessages, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { appleDevice, useModalRouteHref } from "@earendil-works/pi-roam/v1/web/kit";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { type RefObject, useMemo } from "react";
import {
	commandDefaultLabels,
	commandShortcutRow,
	ShortcutReference,
	type ShortcutRow,
} from "../../shared/shortcut-reference/shortcut-reference.tsx";
import { puckCommands } from "./commands.web.ts";
import { messages } from "./messages.ts";
import { shortcutReferenceGroups } from "./shortcut-policy.ts";

type CommandId = keyof typeof puckCommands;
const actionKeys = {
	save: "save",
	undo: "undo",
	redo: "redo",
	group: "groupLayers",
	ungroup: "ungroupLayers",
	select: "select",
	pan: "hand",
	help: "shortcuts",
} as const;
export function usePuckCommandKeys() {
	return {
		save: useCommandKeys(puckCommands.save),
		undo: useCommandKeys(puckCommands.undo),
		redo: useCommandKeys(puckCommands.redo),
		group: useCommandKeys(puckCommands.group),
		ungroup: useCommandKeys(puckCommands.ungroup),
		select: useCommandKeys(puckCommands.select),
		pan: useCommandKeys(puckCommands.pan),
		help: useCommandKeys(puckCommands.help),
	};
}

export function PuckShortcutReference({
	pane,
	keys,
	writable,
	preview,
	close,
}: {
	pane: RefObject<HTMLElement | null>;
	keys: ReturnType<typeof usePuckCommandKeys>;
	writable: boolean;
	preview: boolean;
	close: () => void;
}) {
	const { t } = useMessages(messages);
	const apple = appleDevice();
	const defaults = useMemo(() => commandDefaultLabels(Object.values(puckCommands), apple), [apple]);
	const keySettings = useRegistry(PreferenceSections)?.find((section) => section.name === "keys");
	const modalHref = useModalRouteHref();
	const command = (id: CommandId): ShortcutRow =>
		commandShortcutRow({
			id,
			command: puckCommands[id],
			action: t(actionKeys[id]),
			currentKey: keys[id] ?? "",
			defaults,
		});
	const local = (id: string, action: string, shortcut: string): ShortcutRow => ({
		id,
		action,
		shortcut,
		gesture: true,
	});
	const arrow = "↑ ↓ ← →";
	const available = shortcutReferenceGroups(writable, preview);
	const groups = [
		{
			id: "help",
			title: t("shortcutHelp"),
			rows: [local("local-help", t("shortcutHelpLocal"), "?"), command("help")],
		},
		...(available.view
			? [
					{
						id: "view",
						title: t("shortcutView"),
						rows: [
							command("select"),
							command("pan"),
							local("zoomIn", t("zoomIn"), "= / +"),
							local("zoomOut", t("zoomOut"), "−"),
							local("reset", t("resetZoom"), "0"),
							local("fit", t("fit"), "F"),
							local("fitSelection", t("fitSelection"), "Shift+F"),
						],
					},
					{
						id: "layers",
						title: t("shortcutLayers"),
						rows: [
							local("tree", t("shortcutTree"), `${arrow} / Home / End`),
							local("range", t("shortcutRange"), "Shift+↑ / ↓"),
							local("focus", t("shortcutFocus"), `${apple ? "⌘" : "Ctrl"}+↑ / ↓`),
							local("toggle", t("shortcutToggle"), "Space"),
							local("enter", t("shortcutEnter"), "Return"),
							local("escape", t("shortcutEscape"), "Esc"),
						],
					},
				]
			: []),
		...(available.save
			? [
					{
						id: "changes",
						title: t("shortcutChanges"),
						rows: [
							command("save"),
							...(available.edit
								? [
										command("undo"),
										command("redo"),
										command("group"),
										command("ungroup"),
										local("rename", t("renameLayer"), "F2"),
										local("move", t("shortcutAltMove"), "Alt+↑ / ↓"),
										local("nudge", t("shortcutNudge"), arrow),
										local("delete", t("remove"), "Delete / Backspace"),
									]
								: []),
						],
					},
				]
			: []),
	];
	return (
		<ShortcutReference
			pane={pane}
			groups={groups}
			dataAttribute="data-puck-shortcuts"
			labels={{
				title: t("shortcuts"),
				close: t("shortcutClose"),
				action: t("shortcutAction"),
				shortcut: t("shortcutKey"),
				defaults: t("shortcutDefaults"),
				unassigned: t("shortcutUnassigned"),
			}}
			notes={[t("shortcutSettings"), t("shortcutAvailability"), t("shortcutDefaultsNote")]}
			footerAction={
				keySettings ? (
					<Link
						href={modalHref(MeModalRoute, meRoute.format({ kind: "section", name: keySettings.name }))}
						onClick={(event) => {
							if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) close();
						}}
					>
						{t("shortcutPreferences")}
					</Link>
				) : undefined
			}
		/>
	);
}
