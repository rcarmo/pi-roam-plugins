// Active-model allowlist `ModelPicker` & `ModelChoices` replacements (`replaces: true`),
// provider-grouped `<ModelSearchList>` popup, and the dual-list
// `ModelAllowlistSection` preference UI (`Your preferences -> PowerToys`).

import {
	announce,
	Button,
	Dropdown,
	type DropdownRootChangeEventReason,
	type DropdownTriggerProps,
	SearchableDropdown,
	type SearchableDropdownRootChangeEventReason,
	type SearchableDropdownTriggerProps,
	Skeleton,
	Text,
} from "@earendil-works/elanor-react";
import { PI_WORKSPACE, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type ModelChoice, THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import {
	ModelProvider,
	type ProviderId,
	type ProviderRows,
	messages as providerMessages,
} from "@earendil-works/pi-roam/v1/providers";
import {
	AddThing,
	CheckIcon,
	CheckRow,
	ErrorLine,
	RowList,
	RowSheet,
	SmartToyIcon,
	slotOf,
	useAction,
	useHeld,
	useHost,
	useMessages,
	useNarrowViewport,
	usePopup,
	useWorkspace,
	ValueRow,
	WarningIcon,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { CommandGroup, CommandItem, useCommandMenuQuery } from "@earendil-works/pi-roam/v1/web/commands";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type ModelChoicesProps,
	type ModelPickerHandle,
	type ModelPickerProps,
	type ModelPickerVariant,
	useSessionModels,
} from "@earendil-works/pi-roam/v1/web/providers";
import {
	memo,
	type ReactNode,
	type Ref,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { TransferPicker } from "../../shared/transfer-picker/transfer-picker.tsx";
import { ModelAllowlistPreference, PowertoysModelCatalog } from "./contract.ts";
import { PowertoysRecentProviders } from "./contract.web.ts";
import { messages } from "./messages.ts";
import {
	addModelsToAllowlist,
	filterProviderRowsForAllowlist,
	groupedModels,
	type ListedModel,
	levelsShown,
	listedProviders,
	MAX_MODEL_ALLOWLIST_ITEMS,
	type ModelAllowlistConfig,
	type ModelGroup,
	mergeProviderRows,
	modelOffer,
	normalizeModelAllowlistConfig,
	type OfferedModel,
	offeredModel,
	partitionAllowlistProviderRows,
	rankedModels,
	removeModelsFromAllowlist,
} from "./model-allowlist.ts";
import styles from "./model-picker.module.css";
import { readMountedSessionId } from "./title.ts";

type ThinkingLevel = ModelChoice["thinking"];

export const DEFAULT_THINKING_LEVEL: ThinkingLevel = "medium";

const EMPTY_READ = [] as const;
const WORKSPACE_INFO = ["info"] as const;
const NO_ITEMS: readonly never[] = [];
const EMPTY_RECENT = new Map<ProviderId, number>();
const TOUCH_MEDIA = "(pointer: coarse)";

type CloseReason = SearchableDropdownRootChangeEventReason | DropdownRootChangeEventReason;
const CLOSES_TO_FOCUS: ReadonlySet<CloseReason> = new Set<CloseReason>(["item-press", "escape-key", "trigger-press"]);

function recentOf(chosen: Readonly<Record<string, number>>): ReadonlyMap<ProviderId, number> {
	return new Map(Object.entries(chosen) as [ProviderId, number][]);
}

function sameListedModel(a: ListedModel, b: ListedModel): boolean {
	return a.provider === b.provider && a.info.model === b.info.model;
}

function listedModelLabel(item: ListedModel): string {
	return item.info.name;
}

function useAllowlistConfig(): ModelAllowlistConfig {
	const [pref] = usePreference(ModelAllowlistPreference);
	return useMemo(() => normalizeModelAllowlistConfig(pref), [pref]);
}

function useReturnFocus(returnFocus: (() => void) | undefined) {
	const trigger = useRef<HTMLButtonElement>(null);
	const popup = useRef<HTMLDivElement>(null);
	return useMemo(() => {
		const closed = (reason: CloseReason): void => {
			if (returnFocus !== undefined && CLOSES_TO_FOCUS.has(reason)) queueMicrotask(returnFocus);
		};
		const finalFocus = (): false => {
			const focused = document.activeElement;
			const onNothing = (focused === null || focused === document.body) && getSelection()?.isCollapsed !== false;
			if (onNothing || popup.current?.contains(focused)) returnFocus?.();
			return false;
		};
		const picked = (text: string): void => {
			if (returnFocus !== undefined && trigger.current !== null) announce(text, trigger.current);
		};
		return { trigger, popup, closed, picked, finalFocus: returnFocus === undefined ? undefined : finalFocus };
	}, [returnFocus]);
}

// ---------------------------------------------------------------------------
// `ModelSearchList` for `ModelPicker` popups and sheets
// ---------------------------------------------------------------------------

export interface ModelSearchListProps {
	readonly groups: readonly ModelGroup[];
	readonly found: readonly ListedModel[];
	readonly searching: boolean;
	readonly searchLabel: string;
	readonly searchPlaceholder: string;
	readonly emptySearchLabel: string;
	readonly listLabel: string;
	readonly topSlot?: ReactNode;
}

export function ModelSearchList({
	groups,
	found,
	searching,
	searchLabel,
	searchPlaceholder,
	emptySearchLabel,
	listLabel,
	topSlot,
}: ModelSearchListProps) {
	return (
		<>
			<SearchableDropdown.InputGroup>
				<SearchableDropdown.Input
					aria-label={searchLabel}
					data-providers-search=""
					placeholder={searchPlaceholder}
				/>
			</SearchableDropdown.InputGroup>
			{topSlot}
			<SearchableDropdown.Empty>{emptySearchLabel}</SearchableDropdown.Empty>
			<SearchableDropdown.List aria-label={listLabel}>
				{searching
					? found.map((each) => <ModelOptionRow key={each.key} model={each} />)
					: groups.map((group) => (
							<SearchableDropdown.Group data-providers-group={group.provider} key={group.provider}>
								<SearchableDropdown.GroupLabel>{group.providerLabel}</SearchableDropdown.GroupLabel>
								{group.models.map((each) => (
									<ModelOptionRow key={each.key} model={each} />
								))}
							</SearchableDropdown.Group>
						))}
			</SearchableDropdown.List>
		</>
	);
}

const ModelOptionRow = memo(function ModelOptionRow({
	model,
	onDoubleClick,
}: {
	readonly model: ListedModel;
	readonly onDoubleClick?: ((model: ListedModel) => void) | undefined;
}) {
	return (
		<SearchableDropdown.Item
			className={styles.option}
			data-powertoys-model-key={model.key}
			data-providers-model={model.info.model}
			onDoubleClick={onDoubleClick === undefined ? undefined : () => onDoubleClick(model)}
			value={model}
		>
			{model.info.name}
			<span className={styles.provider}>{model.providerLabel}</span>
			<SearchableDropdown.ItemIndicator data-providers-check="" />
		</SearchableDropdown.Item>
	);
});

// ---------------------------------------------------------------------------
// `PowertoysModelPicker` (`ModelPicker` replacement with `{ replaces: true }`)
// ---------------------------------------------------------------------------

export function PowertoysModelPicker({
	models: rawModels,
	value,
	onChange,
	onNone,
	returnFocus,
	variant = "field",
	addProvidersAt,
	ref,
}: ModelPickerProps) {
	const { t } = useMessages(providerMessages);
	const allowlist = useAllowlistConfig();
	const filteredModels = useMemo(() => filterProviderRowsForAllowlist(rawModels, allowlist), [rawModels, allowlist]);

	if (rawModels === undefined || filteredModels === undefined) {
		return (
			<PickerGroup state="loading" variant={variant}>
				{variant === "ghost" ? <GhostLoading /> : <FieldLoading />}
			</PickerGroup>
		);
	}

	if (modelOffer(rawModels, value) === "none" && onChange === undefined) {
		return variant === "ghost" ? null : <Text data-providers-picker="none">{t("noProviders")}</Text>;
	}

	// Resolve `chosen` against `rawModels` so any already-selected model on an existing session
	// or subagent displays cleanly and preserves its Thinking selector without mutating `value`,
	// even when that model is not in the personal allowlist.
	const chosen = value === null ? undefined : offeredModel(rawModels, value);
	const rawOffered = modelOffer(rawModels, null) !== "none";
	const filteredEmptyDueToAllowlist = rawOffered && modelOffer(filteredModels, null) === "none";

	if (variant === "rows") {
		return (
			<PickerRows
				chosen={chosen}
				filteredEmptyDueToAllowlist={filteredEmptyDueToAllowlist}
				models={filteredModels}
				onChange={onChange}
				onNone={onNone}
				rawModels={rawModels}
				value={value}
			/>
		);
	}

	if (onChange === undefined) {
		return (
			<PickerGroup state="read" variant={variant}>
				<span className={`${partClass("model", variant)} ${styles.text}`} data-providers-picker="read">
					<ModelLabel chosen={chosen} none={t("noModel")} value={value} variant={variant} />
				</span>
				{value !== null && levelsShown(chosen) ? (
					<span className={`${partClass("thinking", variant)} ${styles.text}`} data-providers-picker="read">
						<LevelText level={value.thinking} />
					</span>
				) : null}
			</PickerGroup>
		);
	}

	return (
		<PickerGroup state="pick" variant={variant}>
			<PickModel
				addProvidersAt={addProvidersAt}
				chosen={chosen}
				filteredEmptyDueToAllowlist={filteredEmptyDueToAllowlist}
				handle={ref}
				models={filteredModels}
				onChange={onChange}
				onNone={onNone}
				rawModels={rawModels}
				returnFocus={returnFocus}
				value={value}
				variant={variant}
			/>
			{value !== null && levelsShown(chosen) ? (
				<PickLevel onChange={onChange} returnFocus={returnFocus} value={value} variant={variant} />
			) : null}
		</PickerGroup>
	);
}

type ModelSelection = {
	readonly models: readonly ProviderRows[];
	readonly rawModels: readonly ProviderRows[];
	readonly filteredEmptyDueToAllowlist: boolean;
	readonly value: ModelChoice | null;
	readonly onChange: (choice: ModelChoice) => void;
	readonly onNone: (() => void) | undefined;
};

function PickerRows({
	models,
	rawModels,
	filteredEmptyDueToAllowlist,
	value,
	chosen,
	onChange,
	onNone,
}: {
	readonly models: readonly ProviderRows[];
	readonly rawModels: readonly ProviderRows[];
	readonly filteredEmptyDueToAllowlist: boolean;
	readonly value: ModelChoice | null;
	readonly chosen: OfferedModel | undefined;
	readonly onChange: ((choice: ModelChoice) => void) | undefined;
	readonly onNone: (() => void) | undefined;
}) {
	const { t } = useMessages(providerMessages);
	const level = value !== null && levelsShown(chosen);
	if (onChange === undefined) {
		return (
			<>
				<ValueRow
					label={t("model")}
					value={<ModelLabel chosen={chosen} none={t("noModel")} value={value} variant="rows" />}
				/>
				{level ? <ValueRow label={t("thinking")} value={value.thinking} /> : null}
			</>
		);
	}
	return (
		<>
			<EditableModel
				chosen={chosen}
				filteredEmptyDueToAllowlist={filteredEmptyDueToAllowlist}
				models={models}
				onChange={onChange}
				onNone={onNone}
				rawModels={rawModels}
				value={value}
			/>
			{level ? (
				<ValueRow
					control={<PickLevel onChange={onChange} returnFocus={undefined} value={value} variant="rows" />}
					label={t("thinking")}
				/>
			) : null}
		</>
	);
}

function EditableModel(props: ModelSelection & { readonly chosen: OfferedModel | undefined }) {
	const { t } = useMessages(providerMessages);
	const narrow = useNarrowViewport();
	const [open, setOpen] = useState(false);
	const desktop = useRef<HTMLButtonElement>(null);
	const wasOpen = useRef(false);
	useLayoutEffect(() => {
		if (wasOpen.current && !open) desktop.current?.focus({ preventScroll: true });
		wasOpen.current = open;
	}, [open]);
	if (!narrow && !open) {
		return <ValueRow control={<PickModel {...props} rowTrigger={desktop} variant="rows" />} label={t("model")} />;
	}
	return (
		<>
			<ValueRow
				data={{ "data-providers-model-trigger": "", "data-providers-picker": "pick" }}
				label={t("model")}
				onChoose={() => setOpen(true)}
				value={<ModelLabel chosen={props.chosen} none={t("chooseModel")} value={props.value} variant="rows" />}
			/>
			{open ? <SheetModels {...props} onClose={() => setOpen(false)} /> : null}
		</>
	);
}

function SheetModels({
	onClose,
	chosen,
	...selection
}: ModelSelection & { readonly chosen: OfferedModel | undefined; readonly onClose: () => void }) {
	const { t } = useMessages(providerMessages);
	const [showAllHere, setShowAllHere] = useState(false);
	const activeModels = showAllHere ? selection.rawModels : selection.models;
	const { choices, query } = usePickerModelList({ ...selection, models: activeModels });
	const body = useRef<HTMLDivElement>(null);
	const [height, setHeight] = useState<number>();
	return (
		<RowSheet
			Icon={SmartToyIcon}
			line={<ModelLabel chosen={chosen} none={t("noModel")} value={selection.value} variant="rows" />}
			onClose={onClose}
			title={t("model")}
		>
			{({ close }) => {
				const { root, shown } = choices(close);
				return (
					<div
						className={styles.sheet}
						data-providers-models=""
						ref={body}
						style={{ blockSize: shown.searching ? height : undefined }}
					>
						<SearchableDropdown.Root
							{...root}
							inline
							inputValue={query}
							onInputValueChange={(next) => {
								if (!shown.searching) setHeight(body.current?.offsetHeight);
								root.onInputValueChange(next);
							}}
							open
						>
							<PickerPopupBody
								add={undefined}
								filteredEmpty={selection.filteredEmptyDueToAllowlist && !showAllHere}
								onEditAllowlist={() => {
									close();
									openModalRoute(MeModalRoute, ["powertoys"]);
								}}
								onShowAll={() => setShowAllHere(true)}
								shown={shown}
							/>
						</SearchableDropdown.Root>
					</div>
				);
			}}
		</RowSheet>
	);
}

function PickerGroup({
	state,
	variant,
	children,
}: {
	readonly state: "loading" | "read" | "pick";
	readonly variant: ModelPickerVariant;
	readonly children: ReactNode;
}) {
	const { t } = useMessages(providerMessages);
	if (variant === "ghost") return children;
	return (
		<fieldset
			aria-busy={state === "loading" ? true : undefined}
			aria-label={t("model")}
			className={styles.picker}
			data-providers-picker={state}
		>
			{children}
		</fieldset>
	);
}

function partClass(part: "model" | "thinking", variant: ModelPickerVariant): string {
	return variant === "rows" ? styles.row : `${styles[part]} ${styles[variant]}`;
}

function triggerLook(variant: ModelPickerVariant) {
	return variant === "field"
		? ({ variant: "default", density: "default" } as const)
		: ({ variant: "ghost", density: "compact" } as const);
}

function GhostLoading() {
	const { t } = useMessages(providerMessages);
	return (
		<>
			<SearchableDropdown.Root items={NO_ITEMS}>
				<ModelTrigger data-providers-picker="loading" inert variant="ghost">
					<Skeleton>{t("modelSkeleton")}</Skeleton>
				</ModelTrigger>
			</SearchableDropdown.Root>
			<Dropdown.Root>
				<LevelTrigger data-providers-picker="loading" inert variant="ghost">
					<Skeleton>{DEFAULT_THINKING_LEVEL}</Skeleton>
				</LevelTrigger>
			</Dropdown.Root>
		</>
	);
}

function FieldLoading() {
	const { t } = useMessages(providerMessages);
	return (
		<>
			<SearchableDropdown.Root items={NO_ITEMS}>
				<Skeleton className={styles.model}>
					<ModelTrigger data-providers-picker="loading" inert variant="field">
						<span>{t("modelSkeleton")}</span>
					</ModelTrigger>
				</Skeleton>
			</SearchableDropdown.Root>
			<Dropdown.Root>
				<Skeleton className={styles.thinking}>
					<LevelTrigger data-providers-picker="loading" inert variant="field">
						<span>{DEFAULT_THINKING_LEVEL}</span>
					</LevelTrigger>
				</Skeleton>
			</Dropdown.Root>
		</>
	);
}

function ModelTrigger({
	variant,
	children,
	...props
}: Omit<SearchableDropdownTriggerProps, "className" | "variant" | "density"> & {
	readonly variant: ModelPickerVariant;
}) {
	return (
		<SearchableDropdown.Trigger {...props} {...triggerLook(variant)} className={partClass("model", variant)}>
			{children}
			{variant === "ghost" ? null : <SearchableDropdown.Icon />}
		</SearchableDropdown.Trigger>
	);
}

function LevelTrigger({
	variant,
	children,
	...props
}: Omit<DropdownTriggerProps, "className" | "variant" | "density"> & { readonly variant: ModelPickerVariant }) {
	return (
		<Dropdown.Trigger {...props} {...triggerLook(variant)} className={partClass("thinking", variant)}>
			{children}
			{variant === "ghost" ? null : <Dropdown.Icon />}
		</Dropdown.Trigger>
	);
}

const SHORT_LEVELS: Partial<Record<ThinkingLevel, string>> = { minimal: "min", medium: "med" };

function LevelText({ level }: { readonly level: ThinkingLevel }) {
	const short = SHORT_LEVELS[level];
	if (short === undefined) return level;
	return (
		<>
			<span className={styles.levelFull}>{level}</span>
			<span className={styles.levelShort}>{short}</span>
		</>
	);
}

function ModelLabel({
	value,
	chosen,
	none,
	variant,
}: {
	readonly value: ModelChoice | null;
	readonly chosen: OfferedModel | undefined;
	readonly none: string;
	readonly variant: ModelPickerVariant;
}) {
	const { t } = useMessages(providerMessages);
	if (value === null) return <ModelName>{none}</ModelName>;
	if (chosen === undefined && variant === "ghost") return <ModelName>{value.model}</ModelName>;
	if (chosen === undefined) {
		return (
			<span className={styles.modelLabel} data-providers-gone="">
				<WarningIcon aria-label={t("notAvailable")} />
				<ModelName>{value.model}</ModelName>
				<span className={styles.notAvailable}>{t("notAvailable")}</span>
			</span>
		);
	}
	return (
		<span className={variant === "rows" ? styles.rowLabel : styles.modelLabel}>
			<ModelName>{chosen.model.name}</ModelName>
			<span className={styles.modelProvider}>({chosen.providerLabel})</span>
		</span>
	);
}

function ModelName({ children }: { readonly children: ReactNode }) {
	return (
		<span className={styles.modelName} data-providers-name="">
			{children}
		</span>
	);
}

type ShownList = {
	readonly groups: readonly ModelGroup[];
	readonly found: readonly ListedModel[];
	readonly searching: boolean;
	readonly offered: boolean;
	readonly none: { readonly chosen: boolean; readonly pick: () => void } | undefined;
};

function PickModel({
	chosen,
	returnFocus,
	variant,
	addProvidersAt,
	handle,
	rowTrigger,
	...selection
}: ModelSelection & {
	readonly chosen: OfferedModel | undefined;
	readonly variant: ModelPickerVariant;
	readonly returnFocus?: (() => void) | undefined;
	readonly addProvidersAt?: WorkspaceId | undefined;
	readonly handle?: Ref<ModelPickerHandle> | undefined;
	readonly rowTrigger?: Ref<HTMLButtonElement>;
}) {
	const { t } = useMessages(providerMessages);
	const popup = usePopup();
	const focus = useReturnFocus(returnFocus);
	const [showAllHere, setShowAllHere] = useState(false);
	const activeModels = showAllHere ? selection.rawModels : selection.models;
	const { choices, opened } = usePickerModelList({
		...selection,
		models: activeModels,
	});
	const { root, shown } = choices((next, changed) => {
		if (next === null) popup.onOpenChange(false);
		else if (changed) focus.picked(t("pickedModel", next.info.name, next.providerLabel));
	});
	const [asTap, setAsTap] = useState(false);
	useImperativeHandle(
		handle,
		() => ({
			open: () => {
				setAsTap(matchMedia(TOUCH_MEDIA).matches);
				setShowAllHere(false);
				opened();
				popup.onOpenChange(true);
			},
		}),
		[opened, popup],
	);
	const [adding, setAdding] = useState(false);
	const rawOffered = modelOffer(selection.rawModels, null) !== "none";
	const add =
		rawOffered || addProvidersAt === undefined
			? undefined
			: () => {
					popup.onOpenChange(false);
					setAdding(true);
				};
	return (
		<>
			<SearchableDropdown.Root
				{...root}
				onOpenChange={(open, details) => {
					if (open) {
						setAsTap(false);
						setShowAllHere(false);
						opened();
					}
					popup.onOpenChange(open);
					if (!open) focus.closed(details.reason);
				}}
				open={popup.open}
			>
				<ModelTrigger
					aria-label={t("model")}
					data-providers-model-trigger=""
					data-providers-picker="pick"
					ref={rowTrigger ?? focus.trigger}
					variant={variant}
				>
					<ModelLabel chosen={chosen} none={t("chooseModel")} value={selection.value} variant={variant} />
				</ModelTrigger>
				<SearchableDropdown.Portal>
					<SearchableDropdown.Positioner>
						<SearchableDropdown.Popup
							aria-label={t("chooseModel")}
							data-providers-models=""
							finalFocus={focus.finalFocus}
							initialFocus={asTap ? focus.popup : undefined}
							onFocus={asTap ? (event) => event.preventBaseUIHandler() : undefined}
							ref={focus.popup}
						>
							<PickerPopupBody
								add={add}
								filteredEmpty={selection.filteredEmptyDueToAllowlist && !showAllHere}
								onEditAllowlist={() => {
									popup.onOpenChange(false);
									openModalRoute(MeModalRoute, ["powertoys"]);
								}}
								onShowAll={() => setShowAllHere(true)}
								shown={shown}
							/>
						</SearchableDropdown.Popup>
					</SearchableDropdown.Positioner>
				</SearchableDropdown.Portal>
			</SearchableDropdown.Root>
			{adding && addProvidersAt !== undefined ? (
				<AddThing
					kind={ModelProvider}
					onAdded={() => setAdding(false)}
					onClose={() => setAdding(false)}
					workspace={addProvidersAt}
				/>
			) : null}
		</>
	);
}

function PickerPopupBody({
	shown,
	filteredEmpty,
	add,
	onShowAll,
	onEditAllowlist,
}: {
	readonly shown: ShownList;
	readonly filteredEmpty: boolean;
	readonly add: (() => void) | undefined;
	readonly onShowAll: () => void;
	readonly onEditAllowlist: () => void;
}) {
	const { t } = useMessages(providerMessages);
	const { t: pt } = useMessages(messages);
	if (!shown.offered) {
		if (filteredEmpty) {
			return (
				<div className={styles.none} data-powertoys-allowlist-empty-workspace="" data-providers-no-models="">
					<Text>{pt("modelAllowlistNoneInWorkspace")}</Text>
					<div className={styles.noneActions}>
						<Button
							data-powertoys-show-workspace-models=""
							density="compact"
							hierarchy="secondary"
							onClick={onShowAll}
						>
							{pt("modelAllowlistShowWorkspaceModels")}
						</Button>
						<Button
							data-powertoys-open-allowlist-settings=""
							density="compact"
							hierarchy="tertiary"
							onClick={onEditAllowlist}
						>
							{pt("modelAllowlistEditSettings")}
						</Button>
					</div>
				</div>
			);
		}
		return (
			<div className={styles.none} data-providers-no-models="">
				<Text>{t("noModelsHere")}</Text>
				{add === undefined ? null : (
					<Button data-providers-add-provider="" hierarchy="secondary" onClick={add}>
						{t("addProvider")}
					</Button>
				)}
			</div>
		);
	}

	const noneButton =
		shown.none === undefined ? null : (
			<button className={styles.noModel} data-providers-no-model="" onClick={shown.none.pick} type="button">
				{t("noModelRow")}
				{shown.none.chosen ? <CheckIcon /> : null}
			</button>
		);

	return (
		<ModelSearchList
			emptySearchLabel={t("noneFound")}
			found={shown.found}
			groups={shown.groups}
			listLabel={t("modelsTitle")}
			searching={shown.searching}
			searchLabel={t("search")}
			searchPlaceholder={t("search")}
			topSlot={noneButton}
		/>
	);
}

function usePickerModelList({
	models,
	value,
	onChange,
	onNone,
}: Pick<ModelSelection, "models" | "value" | "onChange" | "onNone">) {
	const [query, setQuery] = useState("");
	const recentSlot = slotOf(useHost(), PowertoysRecentProviders);
	const [recent, setRecent] = useState(() => recentOf(recentSlot.read()));
	const [listing, setListing] = useState(() => ({ models, listed: listedProviders(models) }));
	if (listing.models !== models) setListing({ models, listed: listedProviders(models, listing.listed) });
	const { listed } = listing;
	const current = value?.provider;
	const groups = useMemo(() => groupedModels(listed, recent, current), [listed, recent, current]);
	const all = useMemo(() => groups.flatMap((group) => group.models), [groups]);
	const ranked = useMemo(() => rankedModels(groups, query), [groups, query]);
	const searching = ranked !== undefined;
	const found = ranked ?? all;
	const selected = useMemo(
		() =>
			value === null
				? null
				: (all.find((each) => each.provider === value.provider && each.info.model === value.model) ?? null),
		[all, value],
	);
	const pick = (next: ListedModel) => {
		const same = value !== null && value.provider === next.provider && value.model === next.info.model;
		if (!same) {
			onChange({
				provider: next.provider,
				model: next.info.model,
				thinking: value?.thinking ?? DEFAULT_THINKING_LEVEL,
			});
		}
		return !same;
	};
	const offered = modelOffer(models, null) !== "none";
	const choices = (picked: (model: ListedModel | null, changed: boolean) => void) => {
		const none =
			onNone === undefined
				? undefined
				: {
						chosen: value === null,
						pick: () => {
							if (value !== null) onNone();
							picked(null, value !== null);
						},
					};
		const root = {
			items: all,
			filteredItems: found,
			isItemEqualToValue: sameListedModel,
			itemToStringLabel: listedModelLabel,
			autoHighlight: true,
			onInputValueChange: setQuery,
			value: selected,
			onValueChange: (next: ListedModel | null) => {
				if (next === null) return;
				const changed = pick(next);
				picked(next, changed);
				recentSlot.set((before) => ({ ...before, [next.provider]: Date.now() }));
			},
		};
		return { root, shown: { groups, found, searching, offered, none } satisfies ShownList };
	};
	const opened = useCallback(() => {
		setQuery("");
		setRecent(recentOf(recentSlot.read()));
	}, [recentSlot]);
	return { choices, opened, query };
}

function PickLevel({
	value,
	onChange,
	returnFocus,
	variant,
}: {
	readonly value: ModelChoice;
	readonly onChange: (choice: ModelChoice) => void;
	readonly returnFocus: (() => void) | undefined;
	readonly variant: ModelPickerVariant;
}) {
	const { t } = useMessages(providerMessages);
	const popup = usePopup();
	const focus = useReturnFocus(returnFocus);
	return (
		<Dropdown.Root
			onOpenChange={(open, details) => {
				popup.onOpenChange(open);
				if (!open) focus.closed(details.reason);
			}}
			onValueChange={(next) => {
				if (next === null || next === value.thinking) return;
				onChange({ ...value, thinking: next });
				focus.picked(t("pickedLevel", next));
			}}
			open={popup.open}
			value={value.thinking}
		>
			<LevelTrigger
				aria-label={t("thinkingLevel")}
				data-providers-picker="pick"
				data-providers-thinking=""
				ref={focus.trigger}
				variant={variant}
			>
				<Dropdown.Value>{(level: ThinkingLevel) => <LevelText level={level} />}</Dropdown.Value>
			</LevelTrigger>
			<Dropdown.Portal>
				<Dropdown.Positioner>
					<Dropdown.Popup data-providers-levels="" finalFocus={focus.finalFocus} ref={focus.popup}>
						<Dropdown.List>
							{THINKING_LEVELS.map((level) => (
								<Dropdown.Item data-providers-level={level} key={level} value={level}>
									<Dropdown.ItemText>{level}</Dropdown.ItemText>
									<Dropdown.ItemIndicator data-providers-check="" />
								</Dropdown.Item>
							))}
						</Dropdown.List>
					</Dropdown.Popup>
				</Dropdown.Positioner>
			</Dropdown.Portal>
		</Dropdown.Root>
	);
}

// ---------------------------------------------------------------------------
// `PowertoysModelChoices` (`ModelChoices` command-menu replacement)
// ---------------------------------------------------------------------------

export function PowertoysModelChoices({ models: rawModels, value, onPick }: ModelChoicesProps) {
	const allowlist = useAllowlistConfig();
	const filtered = useMemo(() => filterProviderRowsForAllowlist(rawModels, allowlist) ?? [], [rawModels, allowlist]);
	const effectiveModels =
		modelOffer(filtered, null) === "none" && modelOffer(rawModels, null) !== "none" ? rawModels : filtered;

	const recentSlot = slotOf(useHost(), PowertoysRecentProviders);
	const query = useCommandMenuQuery();
	const [order] = useState(() => recentOf(recentSlot.read()));
	const listed = useMemo(() => listedProviders(effectiveModels), [effectiveModels]);
	const current = value?.provider;
	const groups = useMemo(() => groupedModels(listed, order, current), [listed, order, current]);
	const found = useMemo(() => rankedModels(groups, query), [groups, query]);

	if (modelOffer(effectiveModels, null) === "none") {
		return <CommandGroup title={providerMessages.message("noModelsHere")}>{null}</CommandGroup>;
	}

	const renderItem = (each: ListedModel, hint?: string) => {
		const chosen = value !== null && value.provider === each.provider && value.model === each.info.model;
		const pick = () => {
			recentSlot.set((before) => ({ ...before, [each.provider]: Date.now() }));
			if (!chosen) {
				return onPick({
					provider: each.provider,
					model: each.info.model,
					thinking: value?.thinking ?? DEFAULT_THINKING_LEVEL,
				});
			}
		};
		return (
			<CommandItem
				hint={hint}
				icon={chosen ? CheckIcon : undefined}
				key={each.key}
				onPick={pick}
				title={each.info.name}
			/>
		);
	};

	if (found !== undefined) {
		return (
			<CommandGroup title={providerMessages.message(found.length === 0 ? "noneFound" : "modelsTitle")}>
				{found.map((each) => renderItem(each, each.providerLabel))}
			</CommandGroup>
		);
	}

	return groups.map((group) => (
		<CommandGroup key={group.provider} title={providerMessages.message("providerText", group.providerLabel)}>
			{group.models.map((each) => renderItem(each))}
		</CommandGroup>
	));
}

// ---------------------------------------------------------------------------
// Dual-list `ModelAllowlistSection` in `Your preferences -> PowerToys`
// ---------------------------------------------------------------------------

const modelKey = (model: ListedModel) => model.key;
function transferModels(rows: readonly ProviderRows[]) {
	const groups = groupedModels(listedProviders(rows), EMPTY_RECENT, undefined);
	return {
		groups: groups.map((group) => ({ key: group.provider, label: group.providerLabel, items: group.models })),
		rank: (query: string) => rankedModels(groups, query),
	};
}

export function ModelAllowlistSection() {
	const { t } = useMessages(messages);
	const { t: pt } = useMessages(providerMessages);
	const [rawPref, setRawPref] = usePreference(ModelAllowlistPreference);
	const config = useMemo(() => normalizeModelAllowlistConfig(rawPref), [rawPref]);
	const action = useAction();

	const rootHold = useWorkspace(PI_WORKSPACE, WORKSPACE_INFO);
	const piWorkspace = rootHold.kind === "ready" ? rootHold.held.data.info.workspace : undefined;
	const [mountedSession] = useState<SessionId | undefined>(() => {
		if (typeof document === "undefined") return undefined;
		return readMountedSessionId(document) as SessionId | undefined;
	});

	const rootOffered = useSessionModels(piWorkspace, "new");
	const sessionOffered = useSessionModels(mountedSession, "own");
	const catalogHold = useHeld(PowertoysModelCatalog, {}, EMPTY_READ);
	const catalog = catalogHold.kind === "ready" ? catalogHold.held : undefined;
	const { overlap: loadCatalog, error: catalogError } = useAction(catalog);
	const catalogClient = catalog?.plain;
	const [catalogRows, setCatalogRows] = useState<readonly ProviderRows[] | undefined>(undefined);

	useEffect(() => {
		if (catalogClient === undefined) return;
		let alive = true;
		void loadCatalog((ctx) => catalogClient.list({}, ctx)).then((result) => {
			if (alive) setCatalogRows(result.kind === "done" ? result.value.rows : []);
		});
		return () => {
			alive = false;
		};
	}, [catalogClient, loadCatalog]);

	const offeredRows = useMemo(
		() =>
			mergeProviderRows(
				sessionOffered.kind === "ready" ? sessionOffered.rows : undefined,
				rootOffered.kind === "ready" ? rootOffered.rows : undefined,
				catalogRows,
			),
		[sessionOffered, rootOffered, catalogRows],
	);

	const { availableRows, allowedRows, totalAvailable, totalAllowed } = useMemo(
		() => partitionAllowlistProviderRows(offeredRows, config.models),
		[offeredRows, config.models],
	);

	const available = useMemo(() => transferModels(availableRows), [availableRows]);
	const allowed = useMemo(() => transferModels(allowedRows), [allowedRows]);
	const saveConfig = async (next: ModelAllowlistConfig) =>
		(await action.run((ctx) => setRawPref(next, ctx))).kind === "done";
	const emptyAvailable = t(
		offeredRows.length > 0
			? "modelAllowlistEmptyAvailable"
			: catalogHold.kind === "loading" || (catalogClient !== undefined && catalogRows === undefined)
				? "modelAllowlistLoading"
				: catalogError !== undefined || catalogHold.kind === "failed" || catalogHold.kind === "unavailable"
					? "modelAllowlistCatalogUnavailable"
					: "modelAllowlistNoProviders",
	);

	return (
		<div className={styles.allowlistSection} data-powertoys-model-allowlist="">
			<h4 className={styles.sectionTitle}>{t("modelAllowlistHeading")}</h4>
			<RowList>
				<CheckRow
					checked={config.enabled}
					data={{ "data-powertoys-model-allowlist-checkbox": "" }}
					description={t("modelAllowlistDescription")}
					disabled={action.pending}
					label={t("modelAllowlistLabel")}
					onChange={(enabled) => saveConfig({ ...config, enabled })}
				/>
			</RowList>

			<TransferPicker<ListedModel>
				available={{
					...available,
					title: t("modelAllowlistAvailableTitle"),
					badge: String(totalAvailable),
					search: t("modelAllowlistSearchAvailable"),
					empty: emptyAvailable,
				}}
				allowed={{
					...allowed,
					title: t("modelAllowlistAllowedTitle"),
					badge: totalAllowed === 0 ? t("modelAllowlistAllShownBadge") : String(totalAllowed),
					search: t("modelAllowlistSearchAllowed"),
					empty: t("modelAllowlistEmptyAllowed"),
				}}
				labels={{
					selectVisible: t("modelAllowlistSelectVisible"),
					clearSelection: t("modelAllowlistClearSelection"),
					noMatches: pt("noneFound"),
					add: t("modelAllowlistAddSelected"),
					remove: t("modelAllowlistRemoveSelected"),
					limit: t("modelAllowlistFull", MAX_MODEL_ALLOWLIST_ITEMS),
				}}
				pending={action.pending}
				remaining={MAX_MODEL_ALLOWLIST_ITEMS - totalAllowed}
				itemKey={modelKey}
				itemLabel={listedModelLabel}
				renderOption={(model, move) => <ModelOptionRow key={model.key} model={model} onDoubleClick={move} />}
				onAdd={(items) => saveConfig(addModelsToAllowlist(config, items))}
				onRemove={(items) => saveConfig(removeModelsFromAllowlist(config, items))}
			/>
			<ErrorLine text={action.error} />
		</div>
	);
}
