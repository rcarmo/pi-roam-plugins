// The theme Thing editor pane: token groups with colour pickers, light/dark
// variant tabs, scoped + in-folder preview, WCAG/APCA contrast readouts,
// reset/diff against the base built-in, and plain-JSON export/import.
// Editing is a draft until Save (revision-fenced); import replaces the draft
// and never activates; preview never persists.

import { Button, Field, Input, SearchableDropdown, SegmentedControl, TextArea } from "@earendil-works/elanor-react";
import {
	CheckRow,
	ConfirmPopover,
	ErrorLine,
	RowList,
	type ThingViewProps,
	useAction,
	useLinks,
	useLocate,
	useMakeIn,
	useMessages,
	useNames,
	useTargetNames,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { resolveThemePreset, type ThemeMode, type ThemePreset, WEB_THEME_PRESETS } from "./catalogue.ts";
import { ThemeEditorView, ThemeKind } from "./contract.ts";
import { deriveSemanticVariables } from "./derive.ts";
import styles from "./editor.module.css";
import { messages } from "./messages.ts";
import { previewTheme, setPreviewTheme, subscribePreview } from "./preview.ts";
import {
	contrastPairs,
	deriveVariant,
	diffPaths,
	exportTheme,
	importTheme,
	isHexColour,
	MAX_THEME_IMPORT_CHARS,
	paletteColour,
	palettePaths,
	resetPalettePaths,
	SYNTAX_ROLES,
	TERMINAL_ROLES,
	type ThemeThingMode,
	type ThemeThingState,
	TOKEN_GROUPS,
	TOKEN_LABELS,
	themeStateFromPreset,
	withPaletteColour,
} from "./theme-state.ts";

type Variant = ThemeMode;

const MODE_LABELS = { auto: "modeAuto", light: "modeLight", dark: "modeDark" } as const;
const sameTheme = (a: ThemeThingState, b: ThemeThingState) => JSON.stringify(a) === JSON.stringify(b);

export function ThemeEditor({ held, workspace, thing }: ThingViewProps<typeof ThemeKind, ["theme"]>) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const links = useLinks();
	const makeIn = useMakeIn();
	const { things } = useTargetNames({ things: [thing], at: workspace });
	const name = things.get(thing)?.name ?? t("kindTitle");
	const location = useLocate({ kind: "thing", workspace, thing });
	const names = useNames();
	const placed =
		location.kind === "ready" &&
		(location.placement === "above" || location.placement === "here") &&
		location.row.letIn &&
		location.row.thing === thing;
	const home = placed ? location.path.find((row) => row.workspace === (location.row.from ?? workspace)) : undefined;
	const inherited = home !== undefined && home.workspace !== workspace;
	const saved = held.data.theme;
	const configure = held.can.configure;

	const [base, setBase] = useState(saved);
	const [draft, setDraft] = useState(saved);
	const [variant, setVariant] = useState<Variant>(saved.mode === "light" ? "light" : "dark");
	const [notice, setNotice] = useState("");
	const [noticeRevision, setNoticeRevision] = useState(0);
	const [importText, setImportText] = useState("");
	const [template, setTemplate] = useState<ThemePreset | null>(null);
	const templateLabelId = useId();
	const templateValueId = useId();
	const reloadRevision = useRef<number | null>(null);
	// Compare with the snapshot we started editing, not a second viewer's latest save.
	const dirty = useMemo(() => !sameTheme(draft, base), [draft, base]);
	const conflict = saved.revision > base.revision && dirty;
	function load(next: ThemeThingState) {
		setBase(next);
		setDraft(next);
		if (!next[variant]) setVariant(variant === "light" ? "dark" : "light");
		setNotice("");
	}
	if (!dirty && saved.revision > base.revision) load(saved);

	// A second, kept-mounted view must not clear or repaint the first view's preview.
	const owner = useId();
	const previewInFolder = useSyncExternalStore(subscribePreview, previewTheme)?.owner === owner;
	useLayoutEffect(() => {
		if (previewInFolder && previewTheme()?.owner === owner) setPreviewTheme({ owner, workspace, state: draft });
	}, [owner, workspace, draft, previewInFolder]);
	useLayoutEffect(
		() => () => {
			if (previewTheme()?.owner === owner) setPreviewTheme(null);
		},
		[owner],
	);

	const palette = variant === "light" ? draft.light : draft.dark;
	const otherPalette = variant === "light" ? draft.dark : draft.light;
	const hasBase = draft.base !== "" && resolveThemePreset(draft.base)[variant] !== undefined;
	const diffs = useMemo(() => diffPaths(draft, variant), [draft, variant]);
	const pairs = useMemo(() => (palette ? contrastPairs(palette, variant) : []), [palette, variant]);
	const warnings = pairs.filter((pair) => pair.warn).length;
	const previewVars = useMemo(() => (palette ? deriveSemanticVariables(palette, variant) : {}), [palette, variant]);
	const exported = useMemo(() => exportTheme(draft, name), [draft, name]);
	const fileRef = useRef<HTMLInputElement>(null);

	const setColour = (path: string, colour: string) => {
		if (!palette || !isHexColour(colour)) return;
		const next = withPaletteColour(palette, path, colour);
		setDraft(variant === "light" ? { ...draft, light: next } : { ...draft, dark: next });
	};

	const setMode = (mode: ThemeThingMode) => {
		if (mode === "auto" && (draft.light === null || draft.dark === null)) return;
		setDraft({ ...draft, mode });
		if (mode !== "auto") setVariant(mode);
	};

	const deriveOther = () => {
		if (!palette) return;
		const derived = deriveVariant(palette);
		setDraft(
			variant === "light" ? { ...draft, dark: derived, mode: "auto" } : { ...draft, light: derived, mode: "auto" },
		);
		setVariant(variant === "light" ? "dark" : "light");
	};

	const save = () => {
		if (!home || !configure || conflict || action.pending) return;
		void action.run(async (ctx) => {
			const committed = await configure.save({ theme: draft, expectedRevision: base.revision }, ctx);
			load(committed);
			setNotice(t("saved"));
		});
	};

	const toggleActive = () => {
		if (!home || !configure || conflict || action.pending) return;
		void action.run(async (ctx) => {
			const committed = await configure.setActive(
				{ active: !saved.active, expectedRevision: saved.revision, expectedHome: home.workspace },
				ctx,
			);
			setBase(committed);
			setDraft(
				dirty
					? { ...draft, active: committed.active, revision: committed.revision, updatedAt: committed.updatedAt }
					: committed,
			);
		});
	};

	const duplicate = () => {
		void action.run(async (ctx) => {
			const made = await makeIn(
				workspace,
				ThemeKind,
				{ name: t("copyThemeName", name), input: { theme: { ...draft, active: false } } },
				ctx,
			);
			links.open({ kind: "thing", workspace, thing: made.thing }, { kind: "view", view: ThemeEditorView });
		});
	};

	const doImport = (text: string) => {
		const result = importTheme(text);
		if (!result.ok) {
			setNotice(result.error);
			return;
		}
		setDraft({ ...result.state, active: saved.active, revision: base.revision, updatedAt: base.updatedAt });
		setVariant(result.state.mode === "light" ? "light" : "dark");
		setNotice(result.dropped.length > 0 ? t("importDropped", result.dropped.join(", ")) : t("importClean"));
	};

	const readOnly = configure === undefined;
	const locked = readOnly || action.pending;
	const templateLocked = locked || conflict;
	const templateLabel = (preset: ThemePreset) => t("templateOption", preset.label, t(MODE_LABELS[preset.mode]));
	const applyTemplate = () => {
		// ConfirmPopover can still be open when a hold or action changes.
		if (templateLocked || !template) return;
		const { base: templateBase, mode, light, dark, glow } = themeStateFromPreset(template);
		const next = { ...draft, base: templateBase, mode, light, dark, glow };
		const matchesSaved = sameTheme(next, base);
		if (!matchesSaved || dirty) setDraft(matchesSaved ? base : next);
		if (mode !== "auto") setVariant(mode);
		setNotice(matchesSaved ? t("templateMatchesSaved") : t("templateApplied", template.label));
		// Announce a repeat application even when the status text is identical.
		setNoticeRevision((count) => count + 1);
	};

	return (
		<div className={styles.editor} data-theme-editor="">
			<p className={styles.lead}>
				{!home
					? t("unknownHome")
					: inherited
						? t("inheritedLead", names.place(home.kind, home.name))
						: t("editorLead")}
			</p>
			<p className={styles.status} data-theme-active={saved.active ? "true" : "false"}>
				{saved.active ? t("editorActive") : t("editorInactive")}
				{saved.base !== "" ? ` · ${resolveThemePreset(saved.base).label}` : ""}
			</p>
			{readOnly ? <p className={styles.lead}>{t("editorReadOnly")}</p> : null}
			{conflict ? (
				<div className={styles.banner} role="alert">
					{t("conflict")}
				</div>
			) : null}
			<div className={styles.actions}>
				<Button
					data-theme-activate=""
					density="compact"
					disabled={!home || locked || conflict}
					hierarchy="secondary"
					onClick={toggleActive}
					type="button"
				>
					{!home
						? t("activation")
						: saved.active
							? t(inherited ? "deactivateInherited" : "deactivate")
							: t(inherited ? "activateInherited" : "activate")}
				</Button>
			</div>
			<ErrorLine text={action.error} />
			<div aria-live="polite" className={styles.notice}>
				<span key={noticeRevision}>{notice}</span>
			</div>

			<div className={styles.toolbar}>
				<span className={styles.groupLabel} id={templateLabelId}>
					{t("templateLabel")}
				</span>
				<SearchableDropdown.Root<ThemePreset>
					autoHighlight
					disabled={templateLocked}
					items={WEB_THEME_PRESETS}
					itemToStringLabel={templateLabel}
					itemToStringValue={(preset) => preset.id}
					onValueChange={setTemplate}
					value={template}
				>
					<SearchableDropdown.Trigger
						aria-labelledby={`${templateLabelId} ${templateValueId}`}
						className={styles.templateTrigger}
						data-theme-template=""
						density="compact"
					>
						<span id={templateValueId}>{template ? templateLabel(template) : t("templateChoose")}</span>
						<SearchableDropdown.Icon />
					</SearchableDropdown.Trigger>
					<SearchableDropdown.Portal>
						<SearchableDropdown.Positioner>
							<SearchableDropdown.Popup aria-label={t("templateLabel")}>
								<SearchableDropdown.InputGroup>
									<SearchableDropdown.Input
										aria-label={t("templateSearch")}
										data-theme-template-search=""
										placeholder={t("templateSearch")}
									/>
								</SearchableDropdown.InputGroup>
								<SearchableDropdown.Empty>{t("templateEmpty")}</SearchableDropdown.Empty>
								<SearchableDropdown.List aria-label={t("templateLabel")}>
									<SearchableDropdown.Collection>
										{(preset: ThemePreset) => (
											<SearchableDropdown.Item key={preset.id} value={preset}>
												{templateLabel(preset)}
												<SearchableDropdown.ItemIndicator />
											</SearchableDropdown.Item>
										)}
									</SearchableDropdown.Collection>
								</SearchableDropdown.List>
							</SearchableDropdown.Popup>
						</SearchableDropdown.Positioner>
					</SearchableDropdown.Portal>
				</SearchableDropdown.Root>
				<ConfirmPopover
					act={t("templateReplace")}
					onConfirm={async () => applyTemplate()}
					text={t("templateConfirmText", template?.label ?? "")}
					title={t("templateConfirmTitle")}
					trigger={
						<Button
							data-theme-template-apply=""
							density="compact"
							disabled={templateLocked || !template}
							hierarchy="secondary"
							onClick={(event) => {
								if (dirty) return;
								// Use the same trigger for clean and dirty drafts so focus survives applying.
								event.preventBaseUIHandler();
								applyTemplate();
							}}
							type="button"
						>
							{t("templateApply")}
						</Button>
					}
				/>
				<ConfirmPopover
					act={t("reloadConfirm")}
					onConfirm={async () => {
						if (locked || !dirty) return;
						if (saved.revision !== reloadRevision.current) {
							setNotice(t("reloadChanged"));
							setNoticeRevision((count) => count + 1);
							return;
						}
						load(saved);
						setNotice(t("reloaded"));
						setNoticeRevision((count) => count + 1);
					}}
					text={t("reloadConfirmText")}
					title={t("reloadConfirmTitle")}
					trigger={
						<Button
							data-theme-reload=""
							density="compact"
							disabled={locked || !dirty}
							focusableWhenDisabled
							hierarchy="secondary"
							onClick={() => {
								reloadRevision.current = saved.revision;
							}}
							type="button"
						>
							{t("reloadDraft")}
						</Button>
					}
				/>
			</div>

			<div className={styles.toolbar}>
				<span className={styles.groupLabel}>{t("modeHeading")}</span>
				<SegmentedControl.Root<ThemeThingMode>
					aria-label={t("modeHeading")}
					density="compact"
					onValueChange={([next]) => {
						if (next === "light" || next === "dark" || next === "auto") setMode(next);
					}}
					value={[draft.mode]}
				>
					<SegmentedControl.Item data-theme-mode="light" disabled={locked || draft.light === null} value="light">
						{t("modeLight")}
					</SegmentedControl.Item>
					<SegmentedControl.Item data-theme-mode="dark" disabled={locked || draft.dark === null} value="dark">
						{t("modeDark")}
					</SegmentedControl.Item>
					<SegmentedControl.Item
						data-theme-mode="auto"
						disabled={locked || draft.light === null || draft.dark === null}
						value="auto"
					>
						{t("modeAuto")}
					</SegmentedControl.Item>
				</SegmentedControl.Root>
				<span className={styles.groupLabel}>{t("variantHeading")}</span>
				<SegmentedControl.Root<Variant>
					aria-label={t("variantHeading")}
					density="compact"
					onValueChange={([next]) => {
						if (next === "light" || next === "dark") setVariant(next);
					}}
					value={[variant]}
				>
					<SegmentedControl.Item data-theme-variant="light" disabled={draft.light === null} value="light">
						{t("variantLight")}
					</SegmentedControl.Item>
					<SegmentedControl.Item data-theme-variant="dark" disabled={draft.dark === null} value="dark">
						{t("variantDark")}
					</SegmentedControl.Item>
				</SegmentedControl.Root>
				{palette !== null && otherPalette === null && !readOnly ? (
					<Button density="compact" hierarchy="secondary" disabled={locked} onClick={deriveOther} type="button">
						{variant === "light" ? t("deriveDark") : t("deriveLight")}
					</Button>
				) : null}
				{palette !== null && otherPalette !== null && !readOnly ? (
					<Button density="compact" hierarchy="tertiary" disabled={locked} onClick={deriveOther} type="button">
						{variant === "light" ? t("deriveDark") : t("deriveLight")}
					</Button>
				) : null}
			</div>

			<RowList>
				<CheckRow
					checked={draft.glow}
					data={{ "data-theme-glow": "" }}
					description={t("glowDescription")}
					disabled={locked}
					label={t("glowLabel")}
					onChange={(next) => setDraft({ ...draft, glow: next })}
				/>
				<CheckRow
					checked={previewInFolder}
					data={{ "data-theme-preview-folder": "" }}
					description={t("previewInFolderDescription")}
					label={t("previewInFolder")}
					onChange={(next) => setPreviewTheme(next ? { owner, workspace, state: draft } : null)}
				/>
			</RowList>
			<div className={styles.toolbar}>
				<span className={styles.groupLabel}>{t("stripedHeading")}</span>
				<SegmentedControl.Root<string>
					aria-label={t("stripedHeading")}
					density="compact"
					onValueChange={([next]) =>
						setDraft({ ...draft, stripedTables: next === "on" ? true : next === "off" ? false : null })
					}
					value={[draft.stripedTables === null ? "follow" : draft.stripedTables ? "on" : "off"]}
				>
					<SegmentedControl.Item disabled={locked} value="follow">
						{t("stripedFollow")}
					</SegmentedControl.Item>
					<SegmentedControl.Item disabled={locked} value="on">
						{t("stripedOn")}
					</SegmentedControl.Item>
					<SegmentedControl.Item disabled={locked} value="off">
						{t("stripedOff")}
					</SegmentedControl.Item>
				</SegmentedControl.Root>
			</div>

			{palette !== null ? (
				<section aria-label={t("previewHeading")} className={styles.preview} style={previewVars as never}>
					<div className={styles.previewCard}>
						<strong>{name}</strong>
						<span className={styles.previewSecondary}>{t("sampleSecondary")}</span>
						<span className={styles.previewAccent}>{t("sampleAccent")}</span>
						<code
							className={styles.previewCode}
							style={{ backgroundColor: palette.codeBackground, color: palette.codeForeground }}
						>
							<span style={{ color: palette.syntax.keyword }}>const</span>{" "}
							<span style={{ color: palette.syntax.variable }}>theme</span> ={" "}
							<span style={{ color: palette.syntax.string }}>"folder"</span>{" "}
							<span style={{ color: palette.syntax.comment }}>{"// preview"}</span>
						</code>
						<code
							aria-hidden="true"
							className={styles.previewTerminal}
							style={{ backgroundColor: palette.codeBackground }}
						>
							{TERMINAL_ROLES.slice(0, 8).map((role) => (
								<span key={role} style={{ color: palette.terminal[role] }}>
									{"█"}
								</span>
							))}
						</code>
					</div>
				</section>
			) : null}

			<p className={styles.lead}>
				{draft.base === ""
					? t("fromScratch")
					: diffs.length === 0
						? t("noDiffFromBase", resolveThemePreset(draft.base).label)
						: t("diffFromBase", diffs.length, resolveThemePreset(draft.base).label)}
			</p>

			{palette !== null
				? TOKEN_GROUPS.map((group) => {
						const paths =
							group.map === "syntax"
								? SYNTAX_ROLES.map((role) => `syntax.${role}`)
								: group.map === "terminal"
									? TERMINAL_ROLES.map((role) => `terminal.${role}`)
									: [...group.tokens];
						return (
							<details className={styles.group} key={group.id} open={!group.collapsed}>
								<summary className={styles.groupSummary}>
									{group.label}
									{hasBase && !readOnly ? (
										<Button
											density="compact"
											hierarchy="tertiary"
											aria-label={t("resetGroupLabel", group.label)}
											disabled={locked || !paths.some((path) => diffs.includes(path))}
											onClick={(event) => {
												event.preventDefault();
												setDraft(resetPalettePaths(draft, variant, paths));
											}}
											type="button"
										>
											{t("resetGroup")}
										</Button>
									) : null}
								</summary>
								<div className={styles.tokenGrid}>
									{paths.map((path) => (
										<TokenRow
											colour={paletteColour(palette, path)}
											differs={diffs.includes(path)}
											disabled={locked}
											key={path}
											label={TOKEN_LABELS[path] ?? path.split(".")[1] ?? path}
											onChange={(colour) => setColour(path, colour)}
											onReset={
												hasBase && diffs.includes(path) && !readOnly
													? () => setDraft(resetPalettePaths(draft, variant, [path]))
													: undefined
											}
											path={path}
											hexLabel={t("hexLabel", TOKEN_LABELS[path] ?? path)}
											colourLabel={t("colourLabel", TOKEN_LABELS[path] ?? path)}
											resetLabel={t("resetToken", TOKEN_LABELS[path] ?? path)}
										/>
									))}
								</div>
							</details>
						);
					})
				: null}

			<section aria-label={t("contrastHeading")} className={styles.contrast}>
				<h3 className={styles.heading}>{t("contrastHeading")}</h3>
				<p aria-live="polite" className={styles.lead}>
					{warnings === 0 ? t("contrastOk") : t("contrastSummary", warnings)}
				</p>
				<table className={styles.contrastTable}>
					<thead>
						<tr>
							<th>Pair</th>
							<th>WCAG</th>
							<th>APCA Lc</th>
							<th>Target</th>
						</tr>
					</thead>
					<tbody>
						{pairs.map((pair) => (
							<tr data-contrast-warn={pair.warn ? "true" : "false"} key={pair.label}>
								<td>
									<span
										aria-hidden="true"
										className={styles.swatch}
										style={{ backgroundColor: pair.background, color: pair.derivedForeground }}
									>
										Aa
									</span>{" "}
									{pair.label}
									{pair.derivedForeground !== pair.foreground
										? ` (authored ${pair.foreground} → derived ${pair.derivedForeground})`
										: ""}
								</td>
								<td>{pair.derivedWcag.toFixed(2)}:1</td>
								<td>{pair.derivedLc.toFixed(0)}</td>
								<td>Lc {pair.targetLc}</td>
							</tr>
						))}
					</tbody>
				</table>
			</section>

			<div className={styles.actions}>
				<Button
					data-theme-save=""
					density="compact"
					disabled={!home || locked || !dirty || conflict}
					hierarchy="primary"
					onClick={save}
					pending={action.pending}
					type="button"
				>
					{t("save")}
				</Button>
				<Button density="compact" disabled={locked} hierarchy="secondary" onClick={duplicate} type="button">
					{t("duplicate")}
				</Button>
				{hasBase && !readOnly ? (
					<Button
						density="compact"
						hierarchy="tertiary"
						disabled={locked}
						onClick={() => setDraft(resetPalettePaths(draft, variant, palettePaths()))}
						type="button"
					>
						{t("resetAll")}
					</Button>
				) : null}
			</div>

			<section aria-label={t("exportHeading")} className={styles.exportBox}>
				<h3 className={styles.heading}>{t("exportHeading")}</h3>
				<Field.Root>
					<Field.Label>{t("exportLabel")}</Field.Label>
					<TextArea monospace readOnly rows={8} value={exported} />
				</Field.Root>
				<div className={styles.actions}>
					<Button
						density="compact"
						hierarchy="secondary"
						onClick={() =>
							void action.run(async () => {
								await navigator.clipboard.writeText(exported);
								setNotice(t("copied"));
							})
						}
						disabled={!navigator.clipboard || action.pending}
						type="button"
					>
						{t("copyExport")}
					</Button>
					<Button
						density="compact"
						hierarchy="secondary"
						onClick={() => {
							const url = URL.createObjectURL(new Blob([exported], { type: "application/json" }));
							const anchor = document.createElement("a");
							anchor.href = url;
							anchor.download = `${name.replace(/[^\w-]+/g, "-").toLowerCase() || "theme"}.theme.json`;
							anchor.click();
							URL.revokeObjectURL(url);
						}}
						type="button"
					>
						{t("downloadExport")}
					</Button>
				</div>
				<Field.Root>
					<Field.Label>{t("importLabel")}</Field.Label>
					<TextArea
						monospace
						data-theme-import=""
						disabled={locked}
						onValueChange={setImportText}
						rows={6}
						value={importText}
					/>
				</Field.Root>
				<div className={styles.actions}>
					<Button
						data-theme-import-apply=""
						density="compact"
						disabled={locked || importText.trim() === ""}
						hierarchy="secondary"
						onClick={() => doImport(importText)}
						type="button"
					>
						{t("importApply")}
					</Button>
					<Button
						density="compact"
						disabled={locked}
						hierarchy="tertiary"
						onClick={() => fileRef.current?.click()}
						type="button"
					>
						{t("importApply")}…
					</Button>
					<input
						accept="application/json,.json"
						aria-label={t("importLabel")}
						hidden
						onChange={(event) => {
							const file = event.currentTarget.files?.[0];
							if (!file || locked) return;
							if (file.size > MAX_THEME_IMPORT_CHARS) setNotice(t("fileTooLarge"));
							else void action.run(async () => doImport(await file.text()));
							event.currentTarget.value = "";
						}}
						ref={fileRef}
						type="file"
					/>
				</div>
			</section>
		</div>
	);
}

function TokenRow({
	path,
	label,
	colour,
	differs,
	disabled,
	onChange,
	onReset,
	hexLabel,
	colourLabel,
	resetLabel,
}: {
	readonly path: string;
	readonly label: string;
	readonly colour: string;
	readonly differs: boolean;
	readonly disabled: boolean;
	readonly onChange: (colour: string) => void;
	readonly onReset?: (() => void) | undefined;
	readonly hexLabel: string;
	readonly colourLabel: string;
	readonly resetLabel: string;
}) {
	const { t } = useMessages(messages);
	const input = useRef<HTMLInputElement>(null);
	const [hex, setHex] = useState(colour);
	useEffect(() => setHex(colour), [colour]);
	const valid = isHexColour(hex);
	return (
		<div className={styles.tokenRow} data-theme-token={path}>
			<input
				aria-label={colourLabel}
				className={styles.colourInput}
				disabled={disabled}
				onChange={(event) => onChange(event.currentTarget.value)}
				type="color"
				value={colour}
			/>
			<span className={styles.tokenLabel}>
				{label}
				{differs ? (
					<span aria-label={t("differs")} className={styles.diffDot} role="img">
						●
					</span>
				) : null}
			</span>
			<Input
				ref={input}
				aria-invalid={!valid}
				aria-label={hexLabel}
				className={styles.hexInput}
				disabled={disabled}
				maxLength={7}
				onBlur={() => {
					if (!valid) setHex(colour);
				}}
				onValueChange={(value) => {
					const next = value.toLowerCase();
					setHex(next);
					if (isHexColour(next)) onChange(next);
				}}
				spellCheck={false}
				value={hex}
			/>
			{onReset ? (
				<Button
					aria-label={resetLabel}
					density="compact"
					hierarchy="tertiary"
					disabled={disabled}
					onClick={() => {
						onReset();
						input.current?.focus();
					}}
					type="button"
				>
					↺
				</Button>
			) : null}
		</div>
	);
}
