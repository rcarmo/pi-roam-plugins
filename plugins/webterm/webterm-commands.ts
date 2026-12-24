// Command definitions for `rcarmo.webterm`.

import type { Command } from "@earendil-works/pi-roam/v1/web";
import { WebtermIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { webtermPlugin } from "./plugin.ts";

export const OpenWebtermPaneCommand: Command = {
	id: webtermPlugin.id("open"),
	title: messages.message("commandOpenPane"),
	icon: WebtermIcon,
};

export const NewWebtermCommand: Command = {
	id: webtermPlugin.id("new"),
	title: messages.message("commandNewTerminal"),
	icon: WebtermIcon,
};

export const FindInWebtermCommand: Command = {
	id: webtermPlugin.id("find"),
	title: messages.message("commandFind"),
	icon: WebtermIcon,
};

export const PrevWebtermPromptCommand: Command = {
	id: webtermPlugin.id("prev-prompt"),
	title: messages.message("commandPrevPrompt"),
	icon: WebtermIcon,
};

export const NextWebtermPromptCommand: Command = {
	id: webtermPlugin.id("next-prompt"),
	title: messages.message("commandNextPrompt"),
	icon: WebtermIcon,
};

export const ExportWebtermTextCommand: Command = {
	id: webtermPlugin.id("export-text"),
	title: messages.message("commandExportText"),
	icon: WebtermIcon,
};

export const ExportWebtermHtmlCommand: Command = {
	id: webtermPlugin.id("export-html"),
	title: messages.message("commandExportHtml"),
	icon: WebtermIcon,
};

export const ExportWebtermVtCommand: Command = {
	id: webtermPlugin.id("export-vt"),
	title: messages.message("commandExportVt"),
	icon: WebtermIcon,
};

export const OpenWebtermSettingsCommand: Command = {
	id: webtermPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: WebtermIcon,
};

export const CloseWebtermTerminalCommand: Command = {
	id: webtermPlugin.id("close-terminal"),
	title: messages.message("commandCloseTerminal"),
	icon: WebtermIcon,
};

export const UploadWebtermFilesCommand: Command = {
	id: webtermPlugin.id("upload"),
	title: messages.message("commandUploadFiles"),
	icon: WebtermIcon,
};
