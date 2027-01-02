// Web facet for `rcarmo.themes`: applies the nearest active folder theme Thing,
// or the person's chosen palette and Default accent tint, across UI, Shiki code
// tokens, and Ghostty terminals; exposes the Themes preference section, the
// theme editor view, and ⌘K commands.

import "./effects.css";
import { Button, SegmentedControl } from "@earendil-works/elanor-react";
import { defineFacet, PI_WORKSPACE, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CheckIcon,
	CheckRow,
	type Command,
	command,
	ErrorLine,
	pageHold,
	RowList,
	SearchField,
	thingPage,
	useAction,
	useCommand,
	useHeld,
	useHeldEach,
	useLinks,
	useMe,
	useMessages,
	useThings,
	useWorkspace,
	VisibilityIcon,
} from "@earendil-works/pi-roam/v1/web";
import {
	Theme as ChromeTheme,
	MeModalRoute,
	rememberedTheme as rememberedChromeTheme,
} from "@earendil-works/pi-roam/v1/web/chrome";
import { CommandGroup, CommandItem, useCommandMenuQuery } from "@earendil-works/pi-roam/v1/web/commands";
import { openModalRoute, useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import {
	DEFAULT_TINT_OPTIONS,
	IgnoreFolderThemesPreference,
	normaliseHexTint,
	PalettePreference,
	resolveThemePreset,
	StripedTablesPreference,
	ThemeEditorView,
	type ThemeId,
	ThemeKind,
	type ThemeMode,
	type ThemePreset,
	TintPreference,
	WEB_THEME_PRESETS,
} from "./contract.ts";
import { deriveSemanticVariables, deriveTintVariables } from "./derive.ts";
import { ThemeEditor } from "./editor.tsx";
import { type FolderCopy, FolderGallery } from "./folder-gallery.tsx";
import styles from "./gallery.module.css";
import { ThemesIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { themesPlugin } from "./plugin.ts";
import { previewTheme, subscribePreview } from "./preview.ts";
import {
	type RememberedFolderTheme,
	type RememberedThemeState,
	readRememberedFolderTheme,
	readRememberedTheme,
	THEMES_META_ATTR,
	writeRememberedTheme,
} from "./remembered.ts";
import { effectiveMode, paletteForMode, resolveFolderTheme, type ThemeThingState } from "./theme-state.ts";

const CURRENT = ["current"] as const;
const THEME_READ = ["theme"] as const;

export const ChoosePaletteCommand: Command = {
	id: themesPlugin.id("choose-palette"),
	title: messages.message("commandPalette"),
	icon: VisibilityIcon,
};

export const OpenGalleryCommand: Command = {
	id: themesPlugin.id("open-gallery"),
	title: messages.message("commandOpenGallery"),
	icon: ThemesIcon,
};

export const OpenFolderThemeCommand: Command = {
	id: themesPlugin.id("open-folder-theme"),
	title: messages.message("commandOpenFolderTheme"),
	icon: ThemesIcon,
};

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	pageHold(self, ThemeAppearanceHold);
	command(self, ChoosePaletteCommand);
	command(self, OpenGalleryCommand);
	command(self, OpenFolderThemeCommand);
	thingPage(self, ThemeKind, {
		title: messages.message("kindTitle"),
		icon: ThemesIcon,
		views: [
			{
				id: ThemeEditorView,
				title: messages.message("viewEditor"),
				area: "main",
				component: ThemeEditor,
				read: THEME_READ,
				keepMounted: true,
			},
		],
	});
	preferenceSection(self, {
		name: "themes",
		title: messages.message("sectionTitle"),
		icon: ThemesIcon,
		component: ThemeGallerySection,
	});
});

function systemPrefersDark(): boolean {
	try {
		return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
	} catch {
		return false;
	}
}

function setBrowserThemeColor(hex: string | null): void {
	const existing = document.head.querySelector<HTMLMetaElement>(`meta[${THEMES_META_ATTR}]`);
	if (hex === null) {
		existing?.remove();
		return;
	}
	const meta = existing ?? document.createElement("meta");
	meta.name = "theme-color";
	meta.content = hex;
	if (existing === null) {
		meta.setAttribute(THEMES_META_ATTR, "");
		document.head.prepend(meta);
	}
}

/** The folder being viewed, from the page route. Home is Pi; unknown has none. */
function useRouteWorkspaceState(): { workspace: WorkspaceId | null; loading: boolean } {
	const route = useRoute();
	// PI_WORKSPACE is an empty hold alias, not a valid link or storage key.
	const root = useWorkspace(route.kind === "home" ? PI_WORKSPACE : undefined, ["info"]);
	if (route.kind === "target" || route.kind === "at") return { workspace: route.target.workspace, loading: false };
	if (route.kind === "home" && root.kind === "ready")
		return { workspace: root.held.data.info.workspace, loading: false };
	return { workspace: null, loading: route.kind === "home" && root.kind === "loading" };
}

function useRouteWorkspace(): WorkspaceId | null {
	return useRouteWorkspaceState().workspace;
}

interface LiveFolder {
	readonly thing: string;
	readonly name: string;
	readonly state: ThemeThingState;
}

type FolderSnapshot = {
	readonly workspace: WorkspaceId;
	readonly folder: LiveFolder | null;
};

function folderColors(state: ThemeThingState, baseMode: ThemeMode, personalStripes: boolean) {
	const renderedScheme = effectiveMode(state, baseMode);
	const palette = paletteForMode(state, renderedScheme);
	return {
		mode: state.mode,
		renderedScheme,
		vars: palette ? deriveSemanticVariables(palette, renderedScheme) : {},
		themeColor: palette?.bgPrimary ?? null,
		stripedTables: state.stripedTables ?? personalStripes,
		glow: state.glow,
	};
}

type FolderColors = Pick<
	RememberedFolderTheme,
	"mode" | "renderedScheme" | "vars" | "themeColor" | "stripedTables" | "glow"
>;
type PersonalColors = Pick<RememberedThemeState, "explicitScheme" | "renderedScheme" | "themeColor" | "vars">;

/** Page-lifetime follower syncing folder/personal appearance onto `:root`. */
export function ThemeAppearanceHold() {
	const me = useMe();
	const links = useLinks();
	const workspace = useRouteWorkspace();
	const paletteHold = useHeld(MyPreferences, { key: PalettePreference.name }, CURRENT);
	const tintHold = useHeld(MyPreferences, { key: TintPreference.name }, CURRENT);
	const stripesHold = useHeld(MyPreferences, { key: StripedTablesPreference.name }, CURRENT);
	const ignoreHold = useHeld(MyPreferences, { key: IgnoreFolderThemesPreference.name }, CURRENT);
	const chromeHold = useHeld(MyPreferences, { key: ChromeTheme.name }, CURRENT);
	const requested = useSyncExternalStore(subscribePreview, previewTheme);
	const preview = requested?.workspace === workspace ? requested.state : null;

	const list = useThings(workspace ?? PI_WORKSPACE, { kind: ThemeKind });
	const rows = useMemo(
		() => (list.kind === "ready" && workspace !== null ? list.rows.filter((row) => row.letIn && !row.hidden) : []),
		[list, workspace],
	);
	const holdParams = useMemo(
		() => rows.map((row) => ({ workspace: workspace ?? PI_WORKSPACE, thing: row.thing })),
		[rows, workspace],
	);
	const holds = useHeldEach(ThemeKind.contract, holdParams, THEME_READ);

	const initialRemembered = useMemo(readRememberedTheme, []);
	const [knownPalette, setKnownPalette] = useState<ThemeId>(initialRemembered.palette);
	const [knownTint, setKnownTint] = useState<string>(initialRemembered.tint);
	const [knownStripes, setKnownStripes] = useState(initialRemembered.stripedTables);
	const [knownIgnore, setKnownIgnore] = useState(initialRemembered.ignoreFolderThemes === true);
	const [systemDark, setSystemDark] = useState<boolean>(systemPrefersDark);
	const appliedInlineKeys = useRef<Set<string>>(new Set(Object.keys(initialRemembered.vars)));
	const lastFolder = useRef<FolderSnapshot | null>(null);
	const personalColors = useRef<PersonalColors>(initialRemembered);

	const livePalette =
		paletteHold.kind === "ready" ? readPreferenceValue(PalettePreference, paletteHold.held.data.current) : undefined;
	const liveTint =
		tintHold.kind === "ready" ? readPreferenceValue(TintPreference, tintHold.held.data.current) : undefined;
	const liveStripes =
		stripesHold.kind === "ready"
			? readPreferenceValue(StripedTablesPreference, stripesHold.held.data.current)
			: undefined;
	const liveIgnore =
		ignoreHold.kind === "ready"
			? readPreferenceValue(IgnoreFolderThemesPreference, ignoreHold.held.data.current)
			: undefined;
	const chromeTheme =
		chromeHold.kind === "ready"
			? readPreferenceValue(ChromeTheme, chromeHold.held.data.current)
			: rememberedChromeTheme();

	if (livePalette !== undefined && livePalette !== knownPalette) setKnownPalette(livePalette);
	if (liveTint !== undefined && liveTint !== knownTint) setKnownTint(liveTint);
	if (liveStripes !== undefined && liveStripes !== knownStripes) setKnownStripes(liveStripes);
	if (liveIgnore !== undefined && liveIgnore !== knownIgnore) setKnownIgnore(liveIgnore);

	const activePalette = livePalette ?? knownPalette;
	const activeTint = normaliseHexTint(liveTint ?? knownTint);
	const personalStripes = liveStripes ?? knownStripes;
	const ignoreFolder = liveIgnore ?? knownIgnore;

	const baseMode: ThemeMode = chromeTheme === "system" ? (systemDark ? "dark" : "light") : chromeTheme;
	const settled = list.kind !== "loading" && holds.every((hold) => hold.kind !== "loading");
	const live = useMemo<LiveFolder | null>(() => {
		if (workspace === null || !settled) return null;
		const resolved = resolveFolderTheme(
			rows.map((row, index) => {
				const hold = holds[index];
				return { ...row, state: hold?.kind === "ready" ? hold.held.data.theme : null };
			}),
		);
		return resolved?.state ? { thing: resolved.thing, name: resolved.name, state: resolved.state } : null;
	}, [workspace, settled, rows, holds]);
	const liveColors = useMemo(
		() => (live === null ? null : folderColors(live.state, baseMode, personalStripes)),
		[live, baseMode, personalStripes],
	);
	const remembered = useMemo(
		() => (workspace === null ? null : readRememberedFolderTheme(workspace, baseMode)),
		[workspace, baseMode],
	);
	const last = lastFolder.current;
	const sameWorkspace = last !== null && last.workspace === workspace;
	// Keep the full live answer while holds are pending, including a settled "none".
	// It can render either scheme; the persisted cache can only use its stored Auto scheme.
	const heldFolder = sameWorkspace ? last.folder : null;
	const cached = sameWorkspace ? null : remembered;
	const pendingThing = heldFolder?.thing ?? cached?.thing;
	const pendingIndex = rows.findIndex((row) => row.thing === pendingThing);
	const pendingHold = holds[pendingIndex];
	const invalidated =
		!settled &&
		pendingThing !== undefined &&
		list.kind !== "loading" &&
		(pendingIndex < 0 ||
			(pendingHold !== undefined &&
				pendingHold.kind !== "loading" &&
				(pendingHold.kind !== "ready" || !pendingHold.held.data.theme.active)));
	const fallbackAllowed = !ignoreFolder && !settled && !invalidated;
	const paintState = preview ?? (!ignoreFolder && settled ? live?.state : fallbackAllowed ? heldFolder?.state : null);
	const folder = useMemo<FolderColors | null>(
		() =>
			paintState
				? paintState === live?.state
					? liveColors
					: folderColors(paintState, baseMode, personalStripes)
				: fallbackAllowed
					? cached
					: null,
		[paintState, live, liveColors, baseMode, personalStripes, fallbackAllowed, cached],
	);
	const synthwave =
		paintState?.glow && (paintState.base === "synthwave-84" || paintState.base === "synthwave-84-full")
			? paintState.base
			: null;
	const folderKey =
		folder === null
			? ""
			: JSON.stringify([
					folder.mode,
					folder.renderedScheme,
					folder.vars,
					folder.themeColor,
					folder.stripedTables,
					folder.glow,
					synthwave,
				]);
	const paintedStripes = folder?.stripedTables ?? personalStripes;
	const personalTint = activePalette === "default" ? activeTint : "";

	useEffect(() => {
		if (typeof matchMedia !== "function") return;
		const mq = matchMedia("(prefers-color-scheme: dark)");
		const onChange = () => setSystemDark(mq.matches);
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);

	const synthwaveMotion =
		synthwave === "synthwave-84-full" || (folder === null && activePalette === "synthwave-84-full");
	useEffect(() => {
		if (!synthwaveMotion) {
			delete document.documentElement.dataset.themeMotion;
			return;
		}
		const syncVisibility = () => {
			if (document.visibilityState === "hidden") document.documentElement.dataset.themeMotion = "paused";
			else delete document.documentElement.dataset.themeMotion;
		};
		syncVisibility();
		document.addEventListener("visibilitychange", syncVisibility);
		return () => {
			document.removeEventListener("visibilitychange", syncVisibility);
			delete document.documentElement.dataset.themeMotion;
		};
	}, [synthwaveMotion]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: folderKey captures the rendered folder colours and scheme, not its revision or hold state.
	useLayoutEffect(() => {
		const root = document.documentElement;
		const preset = resolveThemePreset(activePalette);
		for (const key of appliedInlineKeys.current) root.style.removeProperty(key);
		appliedInlineKeys.current.clear();
		const personalMode = preset.mode === "auto" ? baseMode : preset.mode;
		const surface = personalMode === "light" ? preset.light : preset.dark;
		let vars: Readonly<Record<string, string>> = {};
		if (preset.id !== "default") {
			vars = surface ? deriveSemanticVariables(surface, personalMode) : {};
		} else if (personalTint !== "") {
			// Use the host's own canvas and text colours for tint contrast, not the folder colours.
			if (chromeTheme === "system") delete root.dataset.colorScheme;
			else if (root.dataset.colorScheme !== chromeTheme) root.dataset.colorScheme = chromeTheme;
			const computed = getComputedStyle(root);
			vars = deriveTintVariables(personalTint, personalMode, {
				canvas: computed.getPropertyValue("--semantic-color-background-canvas").trim(),
				textPrimary: computed.getPropertyValue("--semantic-color-text-primary").trim(),
			});
		}
		const explicitScheme = preset.mode === "auto" ? null : preset.mode;
		const themeColor =
			preset.id === "default" || (explicitScheme === null && chromeTheme === "system")
				? null
				: (surface?.bgPrimary ?? null);
		personalColors.current = { vars, explicitScheme, renderedScheme: personalMode, themeColor };

		root.toggleAttribute("data-rcarmo-striped-tables", paintedStripes);
		root.toggleAttribute("data-rcarmo-theme-glow", folder?.glow === true);
		const theme = folder !== null ? (synthwave ?? "custom") : preset.id;
		if (theme === "default") delete root.dataset.piTheme;
		else root.dataset.piTheme = theme;
		if (folder !== null || personalTint === "") delete root.dataset.piTint;
		else root.dataset.piTint = personalTint;
		const inlineScheme = folder ? (folder.renderedScheme ?? baseMode) : preset.id === "default" ? null : personalMode;
		if (inlineScheme) {
			root.style.setProperty("color-scheme", inlineScheme);
			appliedInlineKeys.current.add("color-scheme");
		}
		for (const [key, val] of Object.entries(folder?.vars ?? vars)) {
			root.style.setProperty(key, val);
			appliedInlineKeys.current.add(key);
		}
		const scheme = folder ? inlineScheme : (explicitScheme ?? (chromeTheme === "system" ? null : chromeTheme));
		if (scheme === null) delete root.dataset.colorScheme;
		// The host's terminal watcher uses this record even for a palette change within one scheme.
		else root.setAttribute("data-color-scheme", scheme);
		setBrowserThemeColor(
			folder ? (folder.mode === "auto" && chromeTheme === "system" ? null : folder.themeColor) : themeColor,
		);
	}, [activePalette, personalTint, chromeTheme, baseMode, paintedStripes, folderKey]);

	useLayoutEffect(() => {
		return () => {
			const root = document.documentElement;
			root.removeAttribute("data-rcarmo-striped-tables");
			delete root.dataset.piTheme;
			delete root.dataset.piTint;
			delete root.dataset.themeMotion;
			delete root.dataset.rcarmoThemeGlow;
			for (const key of appliedInlineKeys.current) root.style.removeProperty(key);
			appliedInlineKeys.current.clear();
			const restored = rememberedChromeTheme();
			if (restored === "system") delete root.dataset.colorScheme;
			else root.dataset.colorScheme = restored;
			setBrowserThemeColor(null);
		};
	}, []);

	// Persistence follows the live answer, not the appearance painted over it by a preview.
	// biome-ignore lint/correctness/useExhaustiveDependencies: chromeTheme can change the browser colour in personalColors without changing baseMode.
	useLayoutEffect(() => {
		let update: { workspace: WorkspaceId; entry: RememberedFolderTheme | null } | undefined;
		if (workspace !== null && (settled || invalidated)) {
			lastFolder.current = { workspace, folder: live };
			update = {
				workspace,
				entry:
					live && liveColors
						? {
								...liveColors,
								thing: live.thing,
								name: live.name,
								explicitScheme: liveColors.mode === "auto" ? null : liveColors.mode,
								updatedAt: Date.now(),
							}
						: null,
			};
		} else if (lastFolder.current?.workspace !== workspace) {
			lastFolder.current = null;
		}
		writeRememberedTheme(
			{
				...personalColors.current,
				palette: activePalette,
				tint: activeTint,
				stripedTables: personalStripes,
				ignoreFolderThemes: ignoreFolder,
			},
			update,
		);
	}, [
		workspace,
		baseMode,
		settled,
		invalidated,
		live,
		liveColors,
		activePalette,
		activeTint,
		personalStripes,
		ignoreFolder,
		chromeTheme,
	]);

	const signedIn = me?.kind === "person";
	useCommand(ChoosePaletteCommand, signedIn ? () => ({ page: <PaletteCommandPage /> }) : undefined);
	useCommand(OpenGalleryCommand, signedIn ? () => openModalRoute(MeModalRoute, ["themes"]) : undefined);
	useCommand(
		OpenFolderThemeCommand,
		signedIn && !ignoreFolder && live !== null && workspace !== null
			? () =>
					links.open(
						{ kind: "thing", workspace, thing: live.thing as never },
						{ kind: "view", view: ThemeEditorView },
					)
			: undefined,
	);

	return null;
}

function PaletteCommandPage() {
	const [palette, setPalette] = usePreference(PalettePreference);
	const action = useAction();
	const query = useCommandMenuQuery();
	const filtered = useMemo(() => WEB_THEME_PRESETS.filter((p) => rankLabel(query, `${p.label} ${p.id}`) > 0), [query]);
	return (
		<CommandGroup title={messages.message("paletteLabel")}>
			{filtered.map((preset) => (
				<CommandItem
					icon={preset.id === palette ? CheckIcon : undefined}
					key={preset.id}
					onPick={() => action.run((ctx) => setPalette(preset.id, ctx))}
					title={preset.label}
				/>
			))}
		</CommandGroup>
	);
}

const MODE_FILTERS = [
	["all", "modeAll"],
	["dark", "modeDark"],
	["light", "modeLight"],
	["auto", "modeAuto"],
] as const;

type ModeFilter = (typeof MODE_FILTERS)[number][0];

function swatchColors(preset: ThemePreset): readonly string[] {
	if (preset.id === "default") {
		return ["#fcfcfc", "#1b1b1b", "#3683aa", "#469b6e", "#e26b63"];
	}
	const p = preset.dark ?? preset.light;
	if (!p) return ["#1b1b1b", "#3683aa"];
	return [p.bgPrimary, p.bgSecondary, p.accent, p.success, p.danger];
}

function ThemeGallerySection() {
	const { t } = useMessages(messages);
	const { workspace, loading } = useRouteWorkspaceState();
	const [ignoreFolder, setIgnoreFolder] = usePreference(IgnoreFolderThemesPreference);
	const personal = useRef<HTMLDivElement>(null);
	const focusPalettes = () => personal.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
	const liveCopy = useRef<{ workspace: WorkspaceId; copy: FolderCopy }>(undefined);
	const [folderActions, setFolderActions] = useState<{ workspace: WorkspaceId; canCopy: boolean; pending: boolean }>();
	const publish = useCallback((where: WorkspaceId, copy: FolderCopy | undefined) => {
		if (!copy) {
			if (liveCopy.current?.workspace === where) liveCopy.current = undefined;
			setFolderActions((before) => (before?.workspace === where ? undefined : before));
			return;
		}
		liveCopy.current = { workspace: where, copy };
		const { canCopy, pending } = copy;
		setFolderActions((before) =>
			before?.workspace === where && before.canCopy === canCopy && before.pending === pending
				? before
				: { workspace: where, canCopy, pending },
		);
	}, []);
	const copy: FolderCopy = {
		canCopy: folderActions?.workspace === workspace && folderActions?.canCopy === true,
		pending: folderActions?.workspace === workspace && folderActions?.pending === true,
		copyPreset: (preset) => {
			const current = liveCopy.current;
			if (current && current.workspace === workspace) current.copy.copyPreset(preset);
		},
	};
	return (
		<div className={styles.section} data-themes-gallery="">
			{workspace && workspace !== PI_WORKSPACE ? (
				<FolderGallery
					key={workspace}
					workspace={workspace}
					ignoreFolder={ignoreFolder}
					focusPalettes={focusPalettes}
					onCopyChange={publish}
				/>
			) : (
				<section className={styles.folderBox} data-themes-folder-themes="">
					<h3 className={styles.heading}>{t("folderThemesHeading")}</h3>
					{loading ? (
						<LoadingStatus label={t("folderThemesLoading")} />
					) : (
						<p className={styles.lead}>{t("folderThemesUnavailable")}</p>
					)}
				</section>
			)}
			<div ref={personal}>
				<PersonalPalette copy={copy} ignoreFolder={ignoreFolder} setIgnoreFolder={setIgnoreFolder} />
			</div>
		</div>
	);
}

function PersonalPalette({
	copy,
	ignoreFolder,
	setIgnoreFolder,
}: {
	readonly copy: FolderCopy;
	readonly ignoreFolder: boolean;
	readonly setIgnoreFolder: ReturnType<typeof usePreference<boolean>>[1];
}) {
	const { t } = useMessages(messages);
	const [palette, setPalette] = usePreference(PalettePreference);
	const [tint, setTint] = usePreference(TintPreference);
	const [stripedTables, setStripedTables] = usePreference(StripedTablesPreference);
	const action = useAction();

	const [query, setQuery] = useState("");
	const [modeFilter, setModeFilter] = useState<ModeFilter>("all");
	const [customHex, setCustomHex] = useState(() => normaliseHexTint(tint) || "#1d9bf0");
	const [tintSwitchRefused, setTintSwitchRefused] = useState(false);

	const visible = useMemo(() => {
		const q = query.trim().toLowerCase();
		return WEB_THEME_PRESETS.filter((preset) => {
			if (modeFilter !== "all" && preset.mode !== modeFilter) return false;
			if (q === "") return true;
			return preset.label.toLowerCase().includes(q) || preset.id.toLowerCase().includes(q);
		});
	}, [query, modeFilter]);

	const activeTint = normaliseHexTint(tint);
	const applyTint = (value: string) => {
		void action.run(async (ctx) => {
			setTintSwitchRefused(false);
			await setTint(value, ctx);
			if (palette === "default") return;
			try {
				await setPalette("default", ctx);
			} catch (error) {
				setTintSwitchRefused(true);
				throw error;
			}
		});
	};

	return (
		<section className={styles.personal} aria-label={t("myPalette")}>
			<h3 className={styles.heading}>{t("myPalette")}</h3>
			<RowList>
				<CheckRow
					checked={stripedTables}
					data={{ "data-themes-striped-tables": "" }}
					description={t("stripedTablesDescription")}
					disabled={action.pending}
					label={t("stripedTablesLabel")}
					onChange={(next) => void action.run((ctx) => setStripedTables(next, ctx))}
				/>
				<CheckRow
					checked={ignoreFolder}
					data={{ "data-themes-ignore-folder": "" }}
					description={t("ignoreFolderDescription")}
					disabled={action.pending}
					label={t("ignoreFolderLabel")}
					onChange={(next) => void action.run((ctx) => setIgnoreFolder(next, ctx))}
				/>
			</RowList>

			<div className={styles.tintBox} data-themes-tint-box="">
				<p className={styles.lead}>{t("tintSwitchLead")}</p>
				<div className={styles.tintRow}>
					<span className={styles.cardTitle}>{t("customTintHeading")}</span>
					<div className={styles.tintSwatches}>
						{DEFAULT_TINT_OPTIONS.filter((opt) => opt.value !== "").map((opt) => (
							<button
								aria-label={opt.label}
								aria-pressed={activeTint === opt.value}
								className={styles.tintDot}
								data-themes-tint-swatch={opt.value}
								key={opt.value}
								onClick={() => {
									setCustomHex(opt.value);
									applyTint(opt.value);
								}}
								style={{ backgroundColor: opt.value }}
								title={opt.label}
								type="button"
							/>
						))}
					</div>
				</div>
				<div className={styles.tintRow}>
					<input
						aria-label={t("customTintInputLabel")}
						className={styles.tintInput}
						data-themes-tint-input=""
						maxLength={7}
						onChange={(e) => setCustomHex(e.currentTarget.value)}
						placeholder="#1d9bf0"
						value={customHex}
					/>
					<Button
						density="compact"
						disabled={normaliseHexTint(customHex) === ""}
						hierarchy="secondary"
						onClick={() => {
							const clean = normaliseHexTint(customHex);
							if (clean === "") return;
							applyTint(clean);
						}}
					>
						{t("customTintApply")}
					</Button>
					{activeTint !== "" ? (
						<Button
							density="compact"
							hierarchy="tertiary"
							onClick={() => void action.run((ctx) => setTint("", ctx))}
						>
							{t("customTintClear")}
						</Button>
					) : null}
				</div>
			</div>

			<div className={styles.toolbar}>
				<div className={styles.searchSlot}>
					<SearchField
						autoFocus={false}
						clearLabel={t("filterClear")}
						data={{ "data-themes-search": "" }}
						onChange={setQuery}
						placeholder={t("filterPlaceholder")}
						value={query}
					/>
				</div>
				<SegmentedControl.Root<ModeFilter>
					aria-label={t("modeLabel")}
					density="compact"
					onValueChange={([next]) => {
						const match = MODE_FILTERS.find(([mode]) => mode === next);
						if (match !== undefined) setModeFilter(match[0]);
					}}
					value={[modeFilter]}
				>
					{MODE_FILTERS.map(([mode, label]) => (
						<SegmentedControl.Item data-themes-filter={mode} key={mode} value={mode}>
							{t(label)}
						</SegmentedControl.Item>
					))}
				</SegmentedControl.Root>
			</div>

			{tintSwitchRefused && activeTint !== "" && palette !== "default" ? (
				<output className={styles.lead}>{t("tintSwitchRefused")}</output>
			) : null}
			<ErrorLine text={action.error} />

			<div className={styles.grid} data-themes-grid="">
				{visible.length === 0 ? <output className={styles.lead}>{t("filterNoMatches")}</output> : null}
				{visible.map((preset) => {
					const active = preset.id === palette;
					const modeBadge =
						preset.mode === "auto" ? t("badgeAuto") : preset.mode === "light" ? t("badgeLight") : t("badgeDark");
					return (
						<div
							className={styles.card}
							data-active={active ? "true" : "false"}
							data-theme-card={preset.id}
							key={preset.id}
						>
							<button
								aria-pressed={active}
								className={styles.cardPick}
								data-theme-pick={preset.id}
								onClick={() => void action.run((ctx) => setPalette(preset.id, ctx))}
								type="button"
							>
								<span className={styles.cardHead}>
									<span className={styles.cardTitle}>{preset.label}</span>
									<span className={styles.badgeRow}>
										{preset.glow ? <span className={styles.badge}>{t("badgeGlow")}</span> : null}
										{preset.dark?.monochrome ? <span className={styles.badge}>{t("badgeMono")}</span> : null}
										<span className={styles.badge}>{modeBadge}</span>
									</span>
								</span>
								<span className={styles.swatches}>
									{swatchColors(preset).map((hex, idx) => (
										<span
											className={styles.swatch}
											key={`${preset.id}-${idx}`}
											style={{ backgroundColor: hex }}
										/>
									))}
								</span>
							</button>
							<Button
								aria-label={t("copyToFolderLabel", preset.label)}
								data-theme-duplicate={preset.id}
								density="compact"
								disabled={!copy.canCopy || copy.pending}
								hierarchy="tertiary"
								onClick={() => copy.copyPreset(preset)}
								type="button"
							>
								{t("copyToFolder")}
							</Button>
						</div>
					);
				})}
			</div>
		</section>
	);
}
