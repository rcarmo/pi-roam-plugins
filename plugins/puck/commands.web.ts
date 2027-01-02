import type { Command } from "@earendil-works/pi-roam/v1/web";
import { messages } from "./messages.ts";
import { puckPlugin } from "./plugin.ts";

function binding(id: string, title: Parameters<typeof messages.message>[0], ...keys: string[]): Command {
	return { id: puckPlugin.id(id), title: messages.message(title), searchTerms: [messages.message("puck")], keys };
}

export const puckCommands = {
	save: binding("save", "save", "mod+s"),
	undo: binding("undo", "undo", "mod+z"),
	redo: binding("redo", "redo", "mod+shift+z", "mod+y"),
	group: binding("group", "groupLayers", "mod+g"),
	ungroup: binding("ungroup", "ungroupLayers", "mod+shift+g"),
	select: binding("select", "select", "v"),
	pan: binding("pan", "hand", "h"),
	help: binding("keyboard-shortcuts", "shortcuts"),
};
