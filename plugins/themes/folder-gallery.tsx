import { Button } from "@earendil-works/elanor-react";
import { invalid, mayMake, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	useAction,
	useHeldEach,
	useLinks,
	useMakeIn,
	useMessages,
	useNames,
	useTargetNames,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import type { ThemePreset } from "./catalogue.ts";
import { ThemeEditorView, ThemeKind } from "./contract.ts";
import styles from "./gallery.module.css";
import { ThemeImportForm, ThemeSwatches } from "./import-form.tsx";
import { messages } from "./messages.ts";
import { previewTheme, subscribePreview } from "./preview.ts";
import { MAX_THEME_NAME_CHARS, resolveFolderTheme, type ThemeThingState } from "./theme-state.ts";

const READ = ["theme"] as const;
const SUMMARY = ["summary"] as const;
const PLACE = ["info", "makes"] as const;

export type FolderCopy = {
	readonly canCopy: boolean;
	readonly pending: boolean;
	readonly copyPreset: (preset: ThemePreset) => void;
};

/** The caller keys this component by the resolved route workspace, never a home alias. */
export function FolderGallery({
	workspace,
	ignoreFolder,
	focusPalettes,
	onCopyChange,
}: {
	readonly workspace: WorkspaceId;
	readonly ignoreFolder: boolean;
	readonly focusPalettes: () => void;
	readonly onCopyChange: (workspace: WorkspaceId, copy: FolderCopy | undefined) => void;
}) {
	const { t } = useMessages(messages);
	const names = useNames();
	const links = useLinks();
	const makeIn = useMakeIn();
	const action = useAction();
	const place = useWorkspace(workspace, PLACE);
	const info = place.kind === "ready" ? place.held.data.info : undefined;
	const canMake = info?.present === true && place.kind === "ready" && mayMake(place.held.data.makes, ThemeKind);
	const list = useThings(workspace, { kind: ThemeKind });
	const rows = useMemo(
		() => (list.kind === "ready" ? list.rows.filter((row) => row.letIn && !row.hidden) : []),
		[list],
	);
	const params = useMemo(() => rows.map(({ thing }) => ({ workspace, thing })), [rows, workspace]);
	const holds = useHeldEach(ThemeKind.contract, params, READ);
	const summaries = useHeldEach(ThemeKind.contract, params, SUMMARY);
	const entries = rows.map((row, index) => {
		const hold = holds[index];
		const summary = summaries[index];
		const held = hold?.kind === "ready" ? hold.held : undefined;
		return {
			...row,
			state: held?.data.theme ?? null,
			configure: held?.can.configure,
			summary: summary?.kind === "ready" ? summary.held.data.summary : undefined,
		};
	});
	const settled =
		list.kind === "ready" &&
		holds.length === rows.length &&
		summaries.length === rows.length &&
		holds.every((hold) => hold.kind !== "loading") &&
		summaries.every((hold) => hold.kind !== "loading");
	const winnerId = settled ? resolveFolderTheme(entries)?.thing : undefined;
	const winner = entries.find((row) => row.thing === winnerId);
	const selection = settled
		? entries.find((row) => row.from === null && (row.state?.active ?? row.summary?.active))
		: undefined;
	const homes = useTargetNames({ workspaces: rows.flatMap((row) => (row.from === null ? [] : [row.from])) });
	const homeName = (home: WorkspaceId) => {
		const named = homes.workspaces.get(home);
		return named ? names.place(named.kind, named.name) : t("folderHomeUnavailable");
	};
	const preview = useSyncExternalStore(subscribePreview, previewTheme)?.workspace === workspace;
	const [made, setMade] = useState<{ thing: ThingId; name: string; seen: boolean }>();
	const [switching, setSwitching] = useState<ThingId>();
	const [awaiting, setAwaiting] = useState<{ thing: ThingId; revision: number }>();
	const madeElement = useRef<HTMLLIElement>(null);
	const focused = useRef<ThingId>(undefined);
	const live = useRef<{ entries: typeof entries; selection: typeof selection; settled: boolean; canMake: boolean }>(
		undefined,
	);
	const busy = useRef(false);
	useLayoutEffect(() => {
		live.current = { entries, selection, settled, canMake };
		return () => {
			live.current = undefined;
		};
	});
	const madeRow = made && entries.find((row) => row.thing === made.thing);
	useLayoutEffect(() => {
		if (!made || !madeElement.current) return;
		if (madeRow && !made.seen) setMade({ ...made, seen: true });
		if (focused.current !== made.thing) {
			focused.current = made.thing;
			madeElement.current.focus({ preventScroll: true });
			madeElement.current.scrollIntoView({ block: "nearest" });
		}
	}, [made, madeRow]);
	const awaitingRow = awaiting && entries.find(({ thing }) => thing === awaiting.thing);
	const waitingForSelection = !!(awaitingRow?.state && awaiting && awaitingRow.state.revision < awaiting.revision);

	const changed = () => invalid("args", t("folderActionChanged"));
	const open = (thing: ThingId) => {
		if (
			!live.current?.entries.some((row) => row.thing === thing) &&
			!(canMake && made?.thing === thing && !made.seen)
		)
			return;
		links.open({ kind: "thing", workspace, thing }, { kind: "view", view: ThemeEditorView });
	};
	const copy = (suggested: string, input: { base: string } | { theme: ThemeThingState } | { from: ThingId }) => {
		if (!live.current?.canMake || busy.current) return;
		busy.current = true;
		const name = suggested.slice(0, MAX_THEME_NAME_CHARS);
		void action
			.run(async (ctx) => {
				const current = live.current;
				if (!current?.canMake) throw changed();
				let initial: { base: string } | { theme: ThemeThingState };
				if ("from" in input) {
					const source = current.entries.find((row) => row.from !== null && row.thing === input.from);
					if (!source?.state) throw changed();
					initial = { theme: { ...source.state, active: false } };
				} else initial = input;
				return makeIn(workspace, ThemeKind, { name, input: initial }, ctx);
			})
			.then((result) => {
				if (result.kind === "done" && live.current) setMade({ thing: result.value.thing, name, seen: false });
			})
			.finally(() => {
				busy.current = false;
			});
	};
	const toggle = (thing: ThingId, revision: number, active: boolean) => {
		if (busy.current || waitingForSelection) return;
		busy.current = true;
		setSwitching(thing);
		void action
			.run(async (ctx) => {
				const current = live.current;
				const row = current?.entries.find((row) => row.thing === thing);
				if (
					!current?.settled ||
					!row?.configure ||
					row.from !== null ||
					row.state?.revision !== revision ||
					row.state.active === active ||
					(current.selection && current.selection.thing !== thing && !current.selection.configure)
				)
					throw changed();
				return row.configure.setActive({ active, expectedRevision: revision, expectedHome: workspace }, ctx);
			})
			.then((result) => {
				if (!live.current) return;
				if (result.kind === "done") setAwaiting({ thing, revision: result.value.revision });
				setSwitching(undefined);
			})
			.finally(() => {
				busy.current = false;
			});
	};

	const making = action.pending && switching === undefined;
	const ordered = madeRow ? [madeRow, ...entries.filter((row) => row.thing !== madeRow.thing)] : entries;
	const newPlaceholder = made && !madeRow && !made.seen && canMake;
	const unavailable =
		(list.kind !== "loading" && list.kind !== "ready") || (place.kind !== "loading" && !info?.present);
	// Publish folder-only actions without remounting the personal preference controls as the route settles.
	useLayoutEffect(() => {
		onCopyChange(workspace, {
			canCopy: canMake,
			pending: action.pending,
			copyPreset: (preset) => copy(t("duplicateThemeName", preset.label), { base: preset.id }),
		});
	});
	useLayoutEffect(() => () => onCopyChange(workspace, undefined), [workspace, onCopyChange]);

	return (
		<section
			aria-label={info ? t("folderThemesAt", names.place(info.kind, info.name)) : t("folderThemesHeading")}
			className={styles.folderBox}
			data-themes-folder-themes=""
		>
			<h3 className={styles.heading}>
				{info ? t("folderThemesAt", names.place(info.kind, info.name)) : t("folderThemesHeading")}
			</h3>
			<p className={styles.lead}>{t("folderThemesLead")}</p>
			{unavailable ? (
				<p className={styles.lead}>{t("folderThemesUnavailable")}</p>
			) : !settled || !info ? (
				<LoadingStatus label={t("folderThemesLoading")} />
			) : (
				<>
					<p className={styles.lead} data-themes-folder-selection="">
						{selection
							? t("folderSelected", selection.name)
							: winner?.from
								? t("folderInherited", winner.name, homeName(winner.from))
								: t("folderFallback")}
					</p>
					{selection && !selection.state ? (
						<p className={styles.lead}>
							{t("folderSelectionUnreadable")}{" "}
							{winner?.from ? t("folderInherited", winner.name, homeName(winner.from)) : t("folderFallback")}
						</p>
					) : null}
					{preview || ignoreFolder ? (
						<p className={styles.lead}>{t(preview ? "folderPreviewOverride" : "folderPersonalOverride")}</p>
					) : null}
					{ordered.length === 0 && !newPlaceholder ? (
						<p className={styles.lead}>{t("folderThemesEmpty")}</p>
					) : null}
				</>
			)}
			{ordered.length > 0 || newPlaceholder ? (
				<ul className={styles.folderList}>
					{newPlaceholder && made ? (
						<li
							className={styles.folderRow}
							key={made.thing}
							ref={madeElement}
							tabIndex={-1}
							data-folder-theme={made.thing}
						>
							<strong>{made.name}</strong>
							<Button disabled density="compact" hierarchy="secondary">
								{t("activate")}
							</Button>
							<Button
								aria-label={t("openThemeLabel", made.name)}
								density="compact"
								hierarchy="tertiary"
								onClick={() => open(made.thing)}
							>
								{t("openTheme")}
							</Button>
						</li>
					) : null}
					{ordered.map((row) => {
						const state = row.state;
						const inherited = row.from !== null;
						const selected = !inherited && (state?.active ?? row.summary?.active) === true;
						const mode = state?.mode ?? row.summary?.mode;
						const canSwitch =
							settled &&
							info?.present === true &&
							!!row.configure &&
							(!selection || selected || !!selection.configure);
						return (
							<li
								className={styles.folderRow}
								key={row.thing}
								ref={made?.thing === row.thing ? madeElement : undefined}
								tabIndex={made?.thing === row.thing ? -1 : undefined}
								data-folder-theme={row.thing}
							>
								<div className={styles.folderIdentity}>
									<strong>{row.name}</strong>
									{row.from ? (
										<span className={styles.badge}>{t("inheritedFrom", homeName(row.from))}</span>
									) : null}
									{selected ? (
										<span className={styles.badge}>{t("folderSelectedBadge")}</span>
									) : inherited && winner?.thing === row.thing ? (
										<span className={styles.badge}>{t("folderAppliesBadge")}</span>
									) : null}
									{mode ? (
										<span className={styles.badge}>
											{t(mode === "auto" ? "modeAuto" : mode === "dark" ? "modeDark" : "modeLight")}
										</span>
									) : null}
									{state ? <ThemeSwatches state={state} /> : null}
								</div>
								<div className={styles.folderActions}>
									{!inherited ? (
										<Button
											aria-label={t(selected ? "folderStopLabel" : "folderUseLabel", row.name)}
											disabled={!canSwitch || action.pending || waitingForSelection}
											focusableWhenDisabled
											density="compact"
											hierarchy="secondary"
											pending={switching === row.thing && action.pending}
											onClick={() => {
												if (state) toggle(row.thing, state.revision, !selected);
											}}
										>
											{t(selected ? "folderStop" : "activate")}
										</Button>
									) : canMake && state ? (
										<Button
											aria-label={t("folderCopyLabel", row.name)}
											disabled={action.pending}
											density="compact"
											hierarchy="secondary"
											onClick={() => copy(t("copyThemeName", row.name), { from: row.thing })}
										>
											{t("folderCopy")}
										</Button>
									) : null}
									<Button
										aria-label={t("openThemeLabel", row.name)}
										disabled={!state}
										density="compact"
										hierarchy="tertiary"
										onClick={() => open(row.thing)}
									>
										{t("openTheme")}
									</Button>
									{!row.configure && !inherited && settled ? (
										<span className={styles.lead}>{t("folderReadOnly")}</span>
									) : null}
								</div>
							</li>
						);
					})}
				</ul>
			) : null}
			{selection && !selection.configure ? <p className={styles.lead}>{t("folderCannotSwitch")}</p> : null}
			{info && !canMake ? <p className={styles.lead}>{t("folderThemesNoMake")}</p> : null}
			<div>
				<Button density="compact" hierarchy="tertiary" onClick={focusPalettes}>
					{t("folderChoosePalettes")}
				</Button>
				<p className={styles.lead}>{t("folderChoosePalettesLead")}</p>
			</div>
			<ThemeImportForm
				scope={workspace}
				mode="folder"
				disabled={!canMake || action.pending}
				pending={making}
				onApply={(candidate, name) => copy(name, { theme: candidate.state })}
			/>
			<ErrorLine text={action.error} />
			{made && selection?.thing !== made.thing ? (
				<output className={styles.lead}>{t("folderMade", made.name)}</output>
			) : null}
		</section>
	);
}
