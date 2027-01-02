import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stagePlugin } from "./stage-plugin.ts";

// Use real declaration schemas and defaults without importing integration facets.
// This list defines fixture scope; it does not prove production registration.
const exportsByPlugin: Readonly<Record<string, readonly string[]>> = {
	daisy: ["DaisyPanePreference", "DaisyDepthPreference", "DaisyPollPreference", "DaisyLivePreference"],
	dream: [
		"DreamPanePreference",
		"DreamLogFormatPreference",
		"DreamAutoEnabledPreference",
		"DreamSynthesizerPreference",
	],
	editor: [
		"EditorCopilotPreference",
		"EditorPanePreference",
		"EditorVimPreference",
		"EditorLivePreviewPreference",
		"EditorFontSizePreference",
		"EditorProseFontPreference",
		"EditorTabSizePreference",
		"EditorWhitespacePreference",
		"EditorLineWrapPreference",
	],
	flint: [
		"FlintPanePreference",
		"FlintVaultPreference",
		"FlintVimPreference",
		"FlintFontSizePreference",
		"FlintProseFontPreference",
		"FlintDefaultModePreference",
		"FlintAutosavePreference",
		"FlintLineWrapPreference",
		"FlintReadableLinePreference",
		"FlintWikilinksPreference",
		"FlintAttachmentFolderPreference",
		"FlintTemplateFolderPreference",
		"FlintTrashPreference",
		"FlintUpdateLinksPreference",
		"FlintCalloutsPreference",
	],
	gitea: [
		"GiteaStarsPreference",
		"GiteaIssuesPreference",
		"GiteaPullsPreference",
		"GiteaCommitChartPreference",
		"GiteaCommitsPreference",
	],
	github: ["FreshnessPreference"],
	goals: ["GoalsPanePreference"],
	hydra: ["HydraPanePreference", "HydraTimeframePreference"],
	notify: [
		"NotifyPanePreference",
		"NotifyLogFormatPreference",
		"NotifyStripMarkdownPreference",
		"NotifyTriggersPreference",
		"NotifyQuietHoursPreference",
		"NotifySummarizerPreference",
	],
	plan: ["PlanPanePreference"],
	portainer: [
		"PortainerPanePreference",
		"PortainerDashboardPreference",
		"PortainerDefaultFilterPreference",
		"PortainerAutoRefreshPreference",
		"PortainerRefreshMinutesPreference",
		"PortainerRefreshScalePreference",
		"PortainerSandboxTemplatesPreference",
	],
	powertoys: [
		"TimingPanePreference",
		"SystemMetersPreference",
		"ActiveAgentsPreference",
		"QuestionReminderPreference",
		"HandoffRequestPreference",
		"ComposerResizePreference",
		"VoiceDictationPreference",
		"IPadScribblePreference",
		"HideInvitePreference",
		"LinkPreviewsPreference",
		"LocalImagesPreference",
		"FocusTitlePreference",
		"PaneControlsPreference",
		"TerminalDropPastePreference",
		"HorizontalTerminalTabsPreference",
		"HydraLocationIconPreference",
		"ModelAllowlistPreference",
	],
	proxmox: [
		"ProxmoxPanePreference",
		"ProxmoxDashboardPreference",
		"ProxmoxDefaultTimeframePreference",
		"ProxmoxAutoRefreshPreference",
		"ProxmoxRefreshMinutesPreference",
	],
	scheduler: ["SchedulerPanePreference"],
	subscriptions: ["RailPanelPreference"],
	themes: ["PalettePreference", "StripedTablesPreference", "TintPreference", "IgnoreFolderThemesPreference"],
	usage: ["UsagePanePreference"],
	viewer: [
		"ViewerPanePreference",
		"ViewerWatchPreference",
		"ViewerWatchIntervalPreference",
		"ViewerBackdropPreference",
	],
	webterm: [
		"WebtermPanePreference",
		"WebtermFontSizePreference",
		"WebtermRendererPreference",
		"WebtermBidiPreference",
	],
};

/** A new, single-plugin catalogue for a component test's real preference store. */
export async function stageTestPreferences(root: string, slug: string): Promise<string> {
	if (!Object.hasOwn(exportsByPlugin, slug)) throw new Error(`plugins/${slug}: no component preference fixture`);
	const names = exportsByPlugin[slug].join(", ");
	const contract = slug === "hydra" ? "./pane-contract.ts" : "./contract.ts";

	// Refuse any existing path, in particular the checkout or a staged production catalogue.
	await mkdir(root);
	// Plan exports its preferences from a contract that also imports its Markdown parser.
	const dependencies = slug === "plan" ? ["@lezer/markdown", "@lezer/common", "@lezer/highlight"] : [];
	const folder = await stagePlugin(root, slug, dependencies);
	for (const dir of [folder, join(folder, "src")]) {
		for (const facet of ["server", "web", "worker", "tui"]) {
			for (const ext of ["ts", "tsx", "js", "mjs"]) await rm(join(dir, `${facet}.${ext}`), { force: true });
		}
	}
	const manifest = join(folder, "plugin.json");
	const original = JSON.parse(await readFile(manifest, "utf8"));
	await writeFile(manifest, JSON.stringify({ ...original, requires: ["pi.preferences"] }, null, "\t"));
	await writeFile(
		join(folder, "server.ts"),
		`// roam-test: keeps no state
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { ${names} } from "${contract}";
export default defineFacet((_host, self) => self.contribute(Preferences, [${names}]));
`,
	);
	return folder;
}
