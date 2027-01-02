import { Button, Checkbox, Field, IconButton, Input, SearchableDropdown, TextArea } from "@earendil-works/elanor-react";
import { Menu, MoreHorizIcon, Popover, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import {
	createContext,
	type DragEvent,
	type KeyboardEvent,
	type ReactNode,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import { layoutOf } from "./layout.ts";
import { blockMark, PuckMark } from "./marks.web.tsx";
import { messages } from "./messages.ts";
import {
	ALIGN,
	BLOCKS,
	type Block,
	COORD,
	DENSITIES,
	type Design,
	type Pick as DesignPick,
	GROUPS,
	HIERARCHIES,
	isContainer,
	LAYOUTS,
	lookup,
	MAX_EXTENT,
	MIN_EXTENT,
	type Operation,
	resolvePaint,
	SPEC,
	TONES,
	type VisualProps,
} from "./model.ts";
import styles from "./puck.module.css";
import { RECIPE_IDS, RECIPES, type RecipeId } from "./recipes.ts";
import { type LayerSelection, type SelectLayers, sameLayer } from "./selection.ts";
import { countTokenUses, type StructureEdit } from "./structure.ts";

type DestinationLayer = { value: string; label: string; board: string; parent?: string };
type Editor = {
	design: Design;
	selected?: DesignPick;
	onSelect: SelectLayers;
	selection?: LayerSelection;
	structure?: (edit: StructureEdit) => boolean;
	onDrill?: (pick: DesignPick) => void;
	edit: (op: Operation, picks?: readonly DesignPick[]) => boolean;
	onMove?: (
		source: { board: string; nodes: readonly string[] },
		target: DesignPick,
		zone: "before" | "inside" | "after",
	) => boolean;
	writable: boolean;
};
const pickKey = (pick: DesignPick | undefined) => `${pick?.board ?? ""}/${pick?.node ?? ""}`;
export const freshId = (prefix: string) => `${prefix}-${globalThis.crypto.randomUUID().slice(0, 12)}`;
const keys = {
	x: "X",
	y: "Y",
	width: "Width",
	height: "Height",
	fill: "Fill",
	ink: "Text colour",
	background: "Background",
	border: "Border colour",
	borderWidth: "Border width",
	radius: "Corner radius",
	opacity: "Opacity",
	shadow: "Shadow",
	text: "Text",
	detail: "Detail",
	layout: "Flow",
	align: "Alignment",
	padding: "Padding",
	gap: "Gap",
	columns: "Columns",
	wrap: "Wrap",
	fontSize: "Text size",
	bold: "Bold",
	hierarchy: "Hierarchy",
	density: "Density",
	tone: "Tone",
	checked: "Checked",
	values: "Sample values",
	locked: "Locked",
	hidden: "Hidden",
} as const;

export type PaletteFilter = { query: string; category: "all" | "shared" | "blueprints" | "blocks"; place?: boolean };
export function Palette({
	add,
	addRecipe,
	disabled,
	filter,
	change,
}: {
	add: (block: Block) => void;
	addRecipe: (id: RecipeId) => void;
	disabled: boolean;
	filter: PaletteFilter;
	change: (filter: PaletteFilter) => void;
}) {
	const { t } = useMessages(messages);
	const groups = {
		all: t("allComponents"),
		shared: t("editableComponents"),
		blueprints: t("blueprintComponents"),
		blocks: t("blocks"),
	};
	const matches = (label: string) => label.toLocaleLowerCase().includes(filter.query.trim().toLocaleLowerCase());
	return (
		<section className={styles.palette} aria-label={t("components")}>
			<Input
				aria-label={t("findComponent")}
				placeholder={t("findComponent")}
				value={filter.query}
				onChange={(event) => change({ ...filter, query: event.target.value })}
			/>
			<div className={styles.paletteFilters}>
				{(Object.keys(groups) as PaletteFilter["category"][]).map((category) => (
					<Button
						key={category}
						type="button"
						aria-pressed={filter.category === category}
						hierarchy={filter.category === category ? "secondary" : "tertiary"}
						density="compact"
						onClick={() => change({ ...filter, category })}
					>
						{groups[category]}
					</Button>
				))}
			</div>
			<Button
				type="button"
				aria-pressed={filter.place ?? false}
				disabled={disabled}
				density="compact"
				hierarchy="tertiary"
				onClick={() => change({ ...filter, place: !filter.place })}
			>
				{t("placeOnCanvas")}
			</Button>
			{(["shared", "blueprints"] as const).map((group) => {
				const matched = RECIPE_IDS.filter((id) => RECIPES[id].group === group && matches(t("componentRecipe", id)));
				return matched.length && (filter.category === "all" || filter.category === group) ? (
					<details key={group} open={group === "shared" || filter.category !== "all" || !!filter.query}>
						<summary>{groups[group]}</summary>
						<div className={styles.tiles}>
							{matched.map((id) => (
								<Button
									key={id}
									type="button"
									className={styles.tile}
									density="compact"
									hierarchy="secondary"
									disabled={disabled}
									onClick={() => addRecipe(id)}
								>
									<span>{t("componentRecipe", id)}</span>
								</Button>
							))}
						</div>
					</details>
				) : null;
			})}
			{(filter.category === "all" || filter.category === "blocks") &&
				GROUPS.map((group) => {
					const groupBlocks = BLOCKS.filter((block) => SPEC[block][0] === group && block !== "Svg")
						.map((block) => ({
							block,
							label:
								block === "MetricGrid"
									? "Metric grid block"
									: block === "TargetPicker"
										? "Target picker block"
										: block === "ZoomStrip"
											? "Zoom strip block"
											: block,
						}))
						.filter(({ label }) => matches(label));
					return groupBlocks.length ? (
						<details key={group} open>
							<summary>{group}</summary>
							<div className={styles.tiles}>
								{groupBlocks.map(({ block, label }) => (
									<Button
										key={block}
										type="button"
										className={styles.tile}
										density="compact"
										hierarchy="secondary"
										disabled={disabled}
										onClick={() => add(block)}
									>
										<span>{label}</span>
									</Button>
								))}
							</div>
						</details>
					) : null;
				})}
		</section>
	);
}

export function LayerTree({ design, selected, selection, onSelect, onDrill, onMove, edit, writable }: Editor) {
	const { t } = useMessages(messages);
	const [query, setQuery] = useState("");
	const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
	const [rename, setRename] = useState<string>();
	const drag = useRef<{ board: string; nodes: string[] } | undefined>(undefined);
	const [drop, setDrop] = useState<{ key: string; zone: "before" | "inside" | "after" }>();
	const elements = useRef(new Map<string, HTMLButtonElement>());
	const list: {
		pick: DesignPick;
		label: string;
		depth: number;
		folder: boolean;
		type?: Block;
		localLocked?: boolean;
		localHidden?: boolean;
		inheritedLocked?: boolean;
		parent?: string;
		hidden?: boolean;
		locked?: boolean;
	}[] = [];
	const matches = (value: string) => value.toLowerCase().includes(query.trim().toLowerCase());
	function subtreeMatches(node: (typeof design.artboards)[number]["data"]["content"][number]): boolean {
		return matches(`${node.props.name} ${node.props.id} ${node.type}`) || !!node.props.children?.some(subtreeMatches);
	}
	for (const board of design.artboards) {
		const scope = selection?.scope;
		if (scope && scope.board !== board.id) continue;
		const scan = (
			content: typeof board.data.content,
			depth: number,
			parent: string,
			hidden = false,
			locked = false,
		) => {
			for (const entry of content) {
				const { props, type } = entry;
				if (query && !subtreeMatches(entry)) continue;
				const pick = { board: board.id, node: props.id };
				list.push({
					pick,
					label: props.name || type,
					type,
					depth,
					folder: Boolean(props.children?.length),
					parent,
					hidden: hidden || props.hidden,
					locked: locked || props.locked,
					localHidden: props.hidden,
					localLocked: props.locked,
					inheritedLocked: locked,
				});
				if (query || !collapsed.has(pickKey(pick)))
					scan(props.children ?? [], depth + 1, pickKey(pick), hidden || props.hidden, locked || props.locked);
			}
		};
		const pick = { board: board.id };
		const root = scope?.node ? lookup(board.data.content, scope.node)?.node : undefined;
		const content = root ? [root] : board.data.content;
		if (!query || matches(board.name) || content.some(subtreeMatches))
			list.push({ pick, label: board.name, depth: 1, folder: content.length > 0 });
		if (query || !collapsed.has(pickKey(pick))) scan(content, 2, pickKey(pick));
	}
	const selectedKey = pickKey(selected);
	const focusKey = list.some((row) => pickKey(row.pick) === selectedKey) ? selectedKey : pickKey(list[0]?.pick);
	const selectedBoard = design.artboards.find(({ id }) => id === selected?.board);
	const selectedNode = selected?.node;
	useLayoutEffect(() => {
		if (!selectedBoard || !selectedNode) return;
		const parents = new Set([
			pickKey({ board: selectedBoard.id }),
			...[...ascendants(selectedBoard, selectedNode)].map((node) => pickKey({ board: selectedBoard.id, node })),
		]);
		setCollapsed((old) => {
			if (![...parents].some((key) => old.has(key))) return old;
			return new Set([...old].filter((key) => !parents.has(key)));
		});
		const reveal = requestAnimationFrame(() =>
			elements.current.get(selectedKey)?.scrollIntoView({ block: "nearest" }),
		);
		return () => cancelAnimationFrame(reveal);
	}, [selectedBoard, selectedNode, selectedKey]);
	const refocus = (key: string) => requestAnimationFrame(() => elements.current.get(key)?.focus());
	const sourceFor = (pick: DesignPick) => ({
		board: pick.board,
		nodes: (selection?.items.some((entry) => sameLayer(entry, pick)) ? selection.items : [pick]).flatMap((entry) =>
			entry.board === pick.board && entry.node ? [entry.node] : [],
		),
	});
	const zoneOf = (event: DragEvent<HTMLElement>, acceptChildren: boolean) => {
		const rect = event.currentTarget.getBoundingClientRect();
		const ratio = (event.clientY - rect.top) / rect.height;
		return acceptChildren && ratio > 0.28 && ratio < 0.72 ? "inside" : ratio < 0.5 ? "before" : "after";
	};
	const toggle = (id: string) =>
		setCollapsed((previous) => {
			const next = new Set(previous);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	const keydown = (event: KeyboardEvent, index: number) => {
		const row = list[index];
		if (!row) return;
		if (event.key === "F2" && writable && !row.locked) {
			event.preventDefault();
			event.stopPropagation();
			setRename(pickKey(row.pick));
			return;
		}
		if (event.altKey && writable && row.pick.node && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
			event.preventDefault();
			event.stopPropagation();
			const sameParent = list.filter((entry) => entry.parent === row.parent);
			const at = sameParent.indexOf(row);
			const up = event.key === "ArrowUp";
			const source = sourceFor(row.pick);
			const candidates = up ? sameParent.slice(0, at).reverse() : sameParent.slice(at + 1);
			const destination = candidates.find((entry) => entry.pick.node && !source.nodes.includes(entry.pick.node));
			if (destination && onMove?.(source, destination.pick, up ? "before" : "after")) refocus(pickKey(row.pick));
			return;
		}
		if (event.altKey) return;
		const key = pickKey(row.pick);
		let next: string | undefined;
		switch (event.key) {
			case " ":
				onSelect(row.pick, "toggle");
				break;
			case "Enter":
				if (row.pick.node && row.type && isContainer(row.type)) onDrill?.(row.pick);
				else onSelect(row.pick);
				break;
			case "ArrowUp":
				next = pickKey(list[Math.max(0, index - 1)]?.pick);
				break;
			case "ArrowDown":
				next = pickKey(list[Math.min(list.length - 1, index + 1)]?.pick);
				break;
			case "Home":
				next = pickKey(list[0]?.pick);
				break;
			case "End":
				next = pickKey(list.at(-1)?.pick);
				break;
			case "ArrowLeft":
				if (row.folder && !collapsed.has(key)) toggle(key);
				else next = row.parent;
				break;
			case "ArrowRight":
				if (row.folder && collapsed.has(key)) toggle(key);
				else if (row.folder) next = pickKey(list[index + 1]?.pick);
				break;
			default:
				return;
		}
		event.preventDefault();
		event.stopPropagation();
		if (next) {
			const target = list.find((entry) => pickKey(entry.pick) === next)?.pick;
			if (target) {
				onSelect(
					target,
					event.shiftKey ? "range" : "only",
					list.map(({ pick }) => pick),
				);
				elements.current.get(next)?.focus();
			}
		}
	};
	return (
		<>
			<h3>{t("layers")}</h3>
			<Input
				aria-label={t("searchLayers")}
				placeholder={t("searchLayers")}
				value={query}
				onChange={(event) => setQuery(event.target.value)}
			/>
			<div role="tree" aria-label={t("layers")} aria-multiselectable="true" className={styles.layers}>
				{list.map((row, index) => {
					const key = pickKey(row.pick);
					const previousSiblings = list
						.slice(0, index)
						.reverse()
						.filter((item) => item.parent === row.parent);
					const nextSiblings = list.slice(index + 1).filter((item) => item.parent === row.parent);
					const before = previousSiblings.find(
						(item) => item.pick.node && !sourceFor(row.pick).nodes.includes(item.pick.node),
					);
					const after = nextSiblings.find(
						(item) => item.pick.node && !sourceFor(row.pick).nodes.includes(item.pick.node),
					);
					const inside = previousSiblings.find(
						(item) =>
							item.type &&
							isContainer(item.type) &&
							!item.locked &&
							item.pick.node &&
							!sourceFor(row.pick).nodes.includes(item.pick.node),
					);
					const canContain = !row.pick.node || (!!row.type && isContainer(row.type));
					const zone = (event: DragEvent<HTMLElement>) => (!row.pick.node ? "inside" : zoneOf(event, canContain));
					const renameOp = (name: string): Operation =>
						row.pick.node
							? { op: "set", board: row.pick.board, node: row.pick.node, patch: { name } }
							: { op: "set_board", board: row.pick.board, patch: { name } };
					return (
						<div
							className={styles.layerRow}
							role="none"
							key={key}
							style={{ paddingInlineStart: (row.depth - 1) * 12 }}
							data-drop={drop?.key === key ? drop.zone : undefined}
							onDragOver={(event) => {
								if (drag.current && writable) {
									event.preventDefault();
									event.dataTransfer.dropEffect = "move";
									setDrop({ key, zone: zone(event) });
								}
							}}
							onDragLeave={(event) => {
								if (
									!(event.relatedTarget instanceof Node) ||
									!event.currentTarget.contains(event.relatedTarget)
								)
									setDrop((value) => (value?.key === key ? undefined : value));
							}}
							onDrop={(event) => {
								const source = drag.current;
								if (!source) return;
								event.preventDefault();
								drag.current = undefined;
								setDrop(undefined);
								if (onMove?.(source, row.pick, zone(event)))
									refocus(pickKey({ board: row.pick.board, node: source.nodes[0] }));
							}}
						>
							{row.folder ? (
								<IconButton
									aria-label={t(collapsed.has(key) ? "expandLayer" : "collapseLayer", row.label)}
									aria-expanded={!collapsed.has(key)}
									density="compact"
									hierarchy="tertiary"
									onClick={() => toggle(key)}
								>
									<PuckMark name={collapsed.has(key) ? "collapsed" : "expanded"} />
								</IconButton>
							) : (
								<span className={styles.layerSpacer} />
							)}
							{rename === key ? (
								<FieldValue
									draftKey={`layer-rename:${key}`}
									label={t("renameLayer")}
									value={row.label}
									disabled={!writable || !!row.locked}
									max={120}
									autofocus
									onCancel={() => {
										setRename(undefined);
										refocus(key);
									}}
									commit={(name) => {
										const saved = edit(renameOp(name));
										if (saved) {
											setRename(undefined);
											refocus(key);
										}
										return saved;
									}}
								/>
							) : (
								<button
									type="button"
									role="treeitem"
									aria-level={row.depth}
									aria-label={row.label}
									aria-description={
										[
											row.hidden ? t("layerHidden") : null,
											row.locked ? t("layerLocked") : null,
											row.folder && row.type ? t("groupedLayer") : null,
										]
											.filter(Boolean)
											.join(", ") || undefined
									}
									aria-selected={(selection?.items ?? [selected]).some((entry) => sameLayer(entry, row.pick))}
									aria-expanded={row.folder ? !collapsed.has(key) : undefined}
									tabIndex={key === focusKey ? 0 : -1}
									data-puck-layer={row.pick.node ?? row.pick.board}
									data-hidden={row.hidden}
									data-locked={row.locked}
									draggable={writable && !!row.pick.node && !row.locked}
									onDragStart={(event) => {
										drag.current = sourceFor(row.pick);
										event.dataTransfer.effectAllowed = "move";
										event.dataTransfer.setData("text/plain", "Puck layer");
									}}
									onDragEnd={() => {
										drag.current = undefined;
										setDrop(undefined);
									}}
									ref={(el) => {
										if (el) elements.current.set(key, el);
										else elements.current.delete(key);
									}}
									onClick={(event) =>
										onSelect(
											row.pick,
											event.shiftKey ? "range" : event.metaKey || event.ctrlKey ? "toggle" : "only",
											list.map(({ pick }) => pick),
										)
									}
									onDoubleClick={() => {
										if (row.pick.node && canContain) onDrill?.(row.pick);
										else if (row.folder) toggle(key);
									}}
									onKeyDown={(event) => keydown(event, index)}
								>
									<PuckMark
										name={
											row.type === "Frame" && row.folder ? "group" : row.type ? blockMark[row.type] : "board"
										}
									/>
									<span>{row.label}</span>
									{row.folder && row.type && isContainer(row.type) ? (
										<span role="img" aria-label={t("groupedLayer")}>
											<PuckMark name="group" />
										</span>
									) : null}
									{row.hidden ? (
										<span role="img" aria-label={t("layerHidden")}>
											<PuckMark name="hidden" />
										</span>
									) : null}
									{row.locked ? (
										<span role="img" aria-label={t("layerLocked")}>
											<PuckMark name="locked" />
										</span>
									) : null}
								</button>
							)}
							{writable && rename !== key && (
								<Menu.Root>
									<Menu.Trigger
										render={
											<IconButton
												aria-label={t("layerActions", row.label)}
												density="compact"
												hierarchy="tertiary"
											/>
										}
									>
										<MoreHorizIcon />
									</Menu.Trigger>
									<Menu.Portal>
										<Menu.Positioner align="end" sideOffset={4}>
											<Menu.Popup>
												<Menu.Item disabled={!!row.locked} onClick={() => setRename(key)}>
													{t("renameLayer")}
												</Menu.Item>
												{row.pick.node ? (
													<>
														<Menu.Item
															disabled={!!row.locked}
															onClick={() =>
																edit({
																	op: "set",
																	board: row.pick.board,
																	node: row.pick.node!,
																	patch: { hidden: !row.localHidden },
																})
															}
														>
															{t(row.localHidden ? "showLayer" : "hideLayer")}
														</Menu.Item>
														<Menu.Item
															disabled={!!row.inheritedLocked}
															onClick={() =>
																edit({
																	op: "set",
																	board: row.pick.board,
																	node: row.pick.node!,
																	patch: { locked: !row.localLocked },
																})
															}
														>
															{t(row.localLocked ? "unlockLayer" : "lockLayer")}
														</Menu.Item>
													</>
												) : null}

												{row.pick.node && !row.locked
													? (
															[
																["before", "moveBefore", before],
																["after", "moveAfter", after],
																["inside", "moveInside", inside],
															] as const
														).map(([zone, label, target]) => (
															<Menu.Item
																key={zone}
																disabled={!target}
																onClick={() => {
																	if (target && onMove?.(sourceFor(row.pick), target.pick, zone))
																		refocus(key);
																}}
															>
																{t(label)}
																{target ? ` · ${target.label}` : ""}
															</Menu.Item>
														))
													: null}
												{row.pick.node && canContain ? (
													<Menu.Item onClick={() => onDrill?.(row.pick)}>{t("drillInto")}</Menu.Item>
												) : null}
											</Menu.Popup>
										</Menu.Positioner>
									</Menu.Portal>
								</Menu.Root>
							)}
						</div>
					);
				})}
			</div>
			{!list.length && <p>{t("noLayers")}</p>}
		</>
	);
}

type InspectorDraftStore = {
	get: (key: string) => string | undefined;
	set: (key: string, value: string | undefined) => void;
};
export const InspectorDrafts = createContext<InspectorDraftStore | null>(null);

function useDraftValue(key: string, saved: string) {
	const store = useContext(InspectorDrafts);
	const [value, setValue] = useState(() => store?.get(key) ?? saved);
	const latest = useRef(value);
	useLayoutEffect(() => {
		// A focused clean field still follows updates. A remounted dirty field uses the pane's copy.
		latest.current = store?.get(key) ?? saved;
		setValue(latest.current);
	}, [store, key, saved]);
	function set(next: string) {
		store?.set(key, next === saved ? undefined : next);
		latest.current = next;
		setValue(next);
	}
	return { value, latest, set, discard: () => set(saved) };
}

function FieldValue({
	draftKey,
	label,
	value,
	disabled,
	commit,
	numeric,
	multiline,
	max,
	autofocus,
	onCancel,
	placeholder,
	validateText,
	previewColor,
}: {
	draftKey: string;
	label: string;
	value: string | number;
	disabled: boolean;
	commit: (value: string) => boolean;
	numeric?: boolean;
	multiline?: boolean;
	max?: number;
	autofocus?: boolean;
	onCancel?: () => void;
	placeholder?: string;
	validateText?: (raw: string) => string | undefined;
	previewColor?: (raw: string) => string | undefined;
}) {
	const saved = String(value);
	const draft = useDraftValue(draftKey, saved);
	const fieldRef = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		if (autofocus && !disabled) {
			fieldRef.current?.focus();
			fieldRef.current?.select();
		}
	}, [autofocus, disabled]);
	const problem = draft.value !== saved ? validateText?.(draft.value) : undefined;
	const paint = previewColor && !problem ? previewColor(draft.value) : undefined;
	const shared = {
		value: draft.value,
		placeholder,
		"aria-invalid": problem ? true : undefined,
		disabled,
		maxLength: max,
		onBlur: () => {
			const next = draft.latest.current;
			if (disabled || next === saved || validateText?.(next)) return;
			if (numeric && (!next.trim() || !Number.isFinite(Number(next)))) return;
			// Keep the pane's copy if admission changed or the operation was refused.
			if (commit(next)) draft.discard();
		},
		onChange: (event: { target: { value: string } }) => draft.set(event.target.value),
	};
	const discard = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
		if (event.key !== "Escape" || (draft.latest.current === saved && !onCancel)) return;
		event.preventDefault();
		event.stopPropagation();
		draft.discard();
		onCancel?.();
	};
	return (
		<Field.Root>
			<Field.Label>{label}</Field.Label>
			{previewColor && (
				<span className={styles.paintSample} aria-hidden="true">
					<span style={{ backgroundColor: paint }} />
				</span>
			)}
			{multiline ? (
				<TextArea {...shared} rows={3} onKeyDown={discard} />
			) : (
				<Input
					ref={fieldRef}
					{...shared}
					inputMode={numeric ? "decimal" : undefined}
					onKeyDown={(event) => {
						discard(event);
						if (event.key === "Enter") {
							event.preventDefault();
							event.currentTarget.blur();
						}
					}}
				/>
			)}
			{problem && <output className={styles.fieldNotice}>{problem}</output>}
		</Field.Root>
	);
}
const concreteColor = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
function PaintField({
	design,
	keyName,
	label,
	value,
	disabled,
	commit,
	token = false,
	placeholder,
}: {
	design: Design;
	keyName: string;
	label: string;
	value: string;
	disabled: boolean;
	commit: (paint: string) => boolean;
	token?: boolean;
	placeholder?: string;
}) {
	const { t } = useMessages(messages);
	const drafts = useContext(InspectorDrafts);
	const validateText = (raw: string) =>
		concreteColor.test(raw) || (!token && (raw === "" || design.tokens.some(({ name }) => raw === `$${name}`)))
			? undefined
			: t(token ? "validColor" : "validPaint");
	return (
		<div className={styles.paintField}>
			<FieldValue
				draftKey={keyName}
				label={label}
				value={value}
				placeholder={placeholder}
				disabled={disabled}
				max={token ? 9 : 65}
				commit={commit}
				validateText={validateText}
				previewColor={(raw) => (!validateText(raw) ? resolvePaint(design, raw) : undefined)}
			/>
			{!token && (
				<Button
					hierarchy="tertiary"
					density="compact"
					disabled={disabled || (value === "" && !placeholder)}
					aria-label={`${t("clearPaint")} · ${label}`}
					onClick={() => {
						if (commit("")) drafts?.set(keyName, undefined);
					}}
				>
					{t("clearPaint")}
				</Button>
			)}
		</div>
	);
}

const Group = ({ label, children }: { label: string; children: ReactNode }) => (
	<details open className={styles.fieldSection}>
		<summary>{label}</summary>
		<div className={styles.fields}>{children}</div>
	</details>
);
const ascendants = (board: NonNullable<Design["artboards"][number]>, id: string) => {
	const ids = new Set<string>();
	for (
		let here = lookup(board.data.content, id);
		here?.parent;
		here = lookup(board.data.content, here.parent.props.id)
	)
		ids.add(here.parent.props.id);
	return ids;
};

function MovePicker({
	design,
	targets,
	disabled,
	choose,
}: {
	design: Design;
	targets: readonly DestinationLayer[];
	disabled: boolean;
	choose: (target: DestinationLayer) => boolean;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const [search, setSearch] = useState("");
	const filtered = targets.filter(({ label }) =>
		label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
	);
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger render={<Button hierarchy="secondary" density="compact" disabled={disabled} />}>
				{t("moveTo")}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="start" sideOffset={4}>
					<Popover.Popup className={styles.insertPopup}>
						<SearchableDropdown.Root<DestinationLayer>
							items={targets}
							filteredItems={filtered}
							itemToStringLabel={(item) => item.label}
							inputValue={search}
							inline
							open
							value={null}
							onInputValueChange={(text) => setSearch(text)}
							onValueChange={(item) => {
								if (item && choose(item)) {
									popup.onOpenChange(false);
									setSearch("");
								}
							}}
						>
							<SearchableDropdown.InputGroup>
								<SearchableDropdown.Input aria-label={t("moveTo")} placeholder={t("searchLayers")} />
							</SearchableDropdown.InputGroup>
							<SearchableDropdown.Empty>{t("noLayers")}</SearchableDropdown.Empty>
							<SearchableDropdown.List>
								{design.artboards.map(({ id, name }) => {
									const items = filtered.filter(({ board }) => board === id);
									return items.length ? (
										<SearchableDropdown.Group key={id}>
											<SearchableDropdown.GroupLabel>{name}</SearchableDropdown.GroupLabel>
											{items.map((item) => (
												<SearchableDropdown.Item key={item.value} value={item}>
													{item.label}
												</SearchableDropdown.Item>
											))}
										</SearchableDropdown.Group>
									) : null;
								})}
							</SearchableDropdown.List>
						</SearchableDropdown.Root>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

export function Inspector({ design, selected, selection, writable, edit, onMove, structure }: Editor) {
	const { t } = useMessages(messages);
	const board = design.artboards.find((item) => item.id === selected?.board);
	const found = board && selected?.node ? lookup(board.data.content, selected.node) : undefined;
	const node = found?.node,
		props = node?.props;
	const lockedParent =
		board &&
		props &&
		[...ascendants(board, props.id)].some((id) => lookup(board.data.content, id)?.node.props.locked);
	const disabled = !writable || Boolean(props?.locked || lockedParent);
	const chosen = board
		? (selection?.items ?? []).flatMap((pick) => {
				const row = pick.node && pick.board === board.id ? lookup(board.data.content, pick.node) : undefined;
				return row ? [row.node] : [];
			})
		: [];
	if (board && chosen.length > 1) {
		const ids = chosen.map(({ props }) => props.id);
		const readOnly =
			!writable ||
			chosen.some(
				({ props }) =>
					props.locked ||
					[...ascendants(board, props.id)].some((id) => lookup(board.data.content, id)?.node.props.locked),
			);
		const batchKey = (field: string) => JSON.stringify([board.id, [...ids].sort(), field]);
		const applyCommon = (patch: Partial<VisualProps>) =>
			structure?.({ kind: "patch", board: board.id, nodes: ids, patch }) ?? false;
		const compare = (key: keyof VisualProps) => {
			const first = chosen[0]?.props[key];
			return { mixed: chosen.some(({ props }) => props[key] !== first), value: first };
		};
		return (
			<>
				<h3>{t("mixedLayers", chosen.length)}</h3>
				<Group label={t("geometry")}>
					{(["width", "height"] as const).map((key) => {
						const { mixed, value } = compare(key);
						return (
							<FieldValue
								key={key}
								draftKey={batchKey(key)}
								label={keys[key]}
								value={mixed ? "" : String(value ?? "")}
								placeholder={mixed ? t("mixedValue") : undefined}
								numeric
								disabled={readOnly}
								validateText={(raw) =>
									Number(raw) >= MIN_EXTENT && Number(raw) <= MAX_EXTENT
										? undefined
										: t("numericRange", MIN_EXTENT, MAX_EXTENT)
								}
								commit={(raw) => applyCommon({ [key]: Number(raw) })}
							/>
						);
					})}
				</Group>
				<Group label={t("appearance")}>
					{(["fill", "ink", "border"] as const).map((key) => {
						const { mixed, value } = compare(key);
						return (
							<PaintField
								key={key}
								design={design}
								keyName={batchKey(key)}
								label={keys[key]}
								value={mixed ? "" : String(value ?? "")}
								placeholder={mixed ? t("mixedValue") : undefined}
								disabled={readOnly}
								commit={(paint) => applyCommon({ [key]: paint })}
							/>
						);
					})}
				</Group>
				<DesignSettings design={design} edit={edit} writable={writable} structure={structure} />
			</>
		);
	}
	const draftKey = (field: string) => JSON.stringify(["selection", board?.id, props?.id, field]);
	const patch = (value: Partial<VisualProps>) => {
		if (board && props) return edit({ op: "set", board: board.id, node: props.id, patch: value });
		return board ? edit({ op: "set_board", board: board.id, patch: value }) : false;
	};
	const field = (
		key: keyof VisualProps & keyof typeof keys,
		value: string | number,
		numeric?: boolean,
		min?: number,
		max?: number,
	) => (
		<FieldValue
			key={key}
			draftKey={draftKey(key)}
			label={keys[key]}
			disabled={disabled}
			value={value}
			numeric={numeric}
			validateText={
				numeric && min !== undefined && max !== undefined
					? (raw) =>
							raw.trim() && Number.isFinite(Number(raw)) && Number(raw) >= min && Number(raw) <= max
								? undefined
								: t("numericRange", min, max)
					: undefined
			}
			commit={(raw) =>
				patch({
					[key]: numeric
						? Math.min(
								max ?? Infinity,
								Math.max(min ?? -Infinity, key === "columns" ? Math.round(Number(raw)) : Number(raw)),
							)
						: raw,
				})
			}
		/>
	);
	const choice = (key: keyof VisualProps & keyof typeof keys, value: string, values: readonly string[]) => (
		<div key={key} className={styles.choice}>
			<span>{keys[key]}</span>
			<TargetPicker
				label={keys[key]}
				disabled={disabled}
				value={value}
				items={values.map((v) => ({ value: v, label: v }))}
				onChange={(next) => patch({ [key]: next })}
			/>
		</div>
	);
	const toggle = (key: keyof VisualProps & keyof typeof keys, value: boolean | undefined, locked = disabled) => (
		<div key={key} className={styles.toggle}>
			<Checkbox.Root
				aria-label={keys[key]}
				checked={value ?? false}
				disabled={locked}
				onCheckedChange={(next) => patch({ [key]: next })}
			>
				<Checkbox.Indicator />
			</Checkbox.Root>
			<span aria-hidden="true">{keys[key]}</span>
		</div>
	);
	const siblings = found?.list;
	const boardOrNode = props ?? board;
	const targets: DestinationLayer[] = [];
	if (node)
		for (const candidate of design.artboards) {
			targets.push({ value: candidate.id, label: candidate.name, board: candidate.id });
			function collect(list: typeof candidate.data.content, prefix: string) {
				for (const item of list) {
					if (item.props.id === node?.props.id || item.props.locked || !item.props.children) continue;
					const label = `${prefix} / ${item.props.name}`;
					targets.push({ value: item.props.id, label, board: candidate.id, parent: item.props.id });
					collect(item.props.children, label);
				}
			}
			collect(candidate.data.content, candidate.name);
		}
	return (
		<>
			<h3>{t("inspector")}</h3>
			{board && boardOrNode && (
				<div key={pickKey(selected)} className={styles.inspectorFields}>
					<Group label={t("details")}>
						<FieldValue
							draftKey={draftKey("name")}
							label={t("name")}
							value={boardOrNode.name}
							disabled={disabled}
							max={120}
							commit={(name) => patch({ name })}
						/>
						{node && props && (
							<>
								{[
									"Heading",
									"Text",
									"Button",
									"Input",
									"Switch",
									"Checkbox",
									"MetricGrid",
									"TargetPicker",
								].includes(node.type) && (
									<FieldValue
										draftKey={draftKey("text")}
										label={keys.text}
										value={props.text ?? props.name}
										disabled={disabled}
										max={2_000}
										multiline={node.type === "Text"}
										commit={(text) => patch({ text })}
									/>
								)}
								{["Input", "MetricGrid", "TargetPicker"].includes(node.type) &&
									field("detail", props.detail ?? "")}
								{node.type === "Sparkline" && (
									<FieldValue
										draftKey={draftKey("values")}
										label={keys.values}
										value={props.values ?? "3,5,4,8"}
										disabled={disabled}
										max={640}
										multiline
										commit={(values) => patch({ values })}
									/>
								)}
								{node.type === "Button" && (
									<>
										{choice("hierarchy", props.hierarchy ?? "secondary", HIERARCHIES)}
										{choice("density", props.density ?? "default", DENSITIES)}
									</>
								)}
								{["Button", "Sparkline"].includes(node.type) && choice("tone", props.tone ?? "neutral", TONES)}
								{["Switch", "Checkbox"].includes(node.type) && toggle("checked", props.checked)}
								{toggle("hidden", props.hidden)}
								{toggle("locked", props.locked, !writable || Boolean(lockedParent))}
							</>
						)}
					</Group>
					<Group label={t("geometry")}>
						<div className={styles.twoFields}>
							{layoutOf(found?.parent?.props) === "free" ? (
								<>
									{field("x", boardOrNode.x, true, -COORD, COORD)}
									{field("y", boardOrNode.y, true, -COORD, COORD)}
								</>
							) : null}
							{field("width", boardOrNode.width, true, MIN_EXTENT, MAX_EXTENT)}
							{field("height", boardOrNode.height, true, MIN_EXTENT, MAX_EXTENT)}
						</div>
						{!node && (
							<div className={styles.controls}>
								{(
									[
										["phone", 390, 844],
										["tablet", 768, 1024],
										["desktop", 1440, 900],
									] as const
								).map(([label, w, h]) => (
									<Button
										key={label}
										density="compact"
										hierarchy="tertiary"
										disabled={disabled}
										onClick={() => patch({ width: Number(w), height: Number(h) })}
									>
										<PuckMark name={label} /> {t(label)}
									</Button>
								))}
							</div>
						)}
					</Group>
					{props && node && isContainer(node.type) && (
						<Group label={t("layout")}>
							{choice("layout", props.layout ?? "free", LAYOUTS)}
							{choice("align", props.align ?? "start", ALIGN)}
							<div className={styles.twoFields}>
								{field("gap", props.gap ?? 8, true, 0, 96)}
								{field("padding", props.padding ?? 8, true, 0, 96)}
								{props.layout === "grid" && field("columns", props.columns ?? 2, true, 1, 12)}
							</div>
							{toggle("wrap", props.wrap)}
						</Group>
					)}
					<Group label={t("appearance")}>
						{props ? (
							<>
								{(["fill", "ink", "border"] as const).map((key) => (
									<PaintField
										key={key}
										design={design}
										keyName={draftKey(key)}
										label={keys[key]}
										value={props[key] ?? ""}
										disabled={disabled}
										commit={(paint) => patch({ [key]: paint })}
									/>
								))}
								<div className={styles.twoFields}>
									{field("borderWidth", props.borderWidth ?? 1, true, 0, 24)}
									{field("radius", props.radius ?? 0, true, 0, 128)}
									{field("opacity", props.opacity ?? 1, true, 0, 1)}
									{field("fontSize", props.fontSize ?? 14, true, 8, 96)}
								</div>
								{toggle("shadow", props.shadow)}
								{toggle("bold", props.bold)}
							</>
						) : (
							<PaintField
								design={design}
								keyName={draftKey("background")}
								label={keys.background}
								value={board.background ?? ""}
								disabled={disabled}
								commit={(background) => edit({ op: "set_board", board: board.id, patch: { background } })}
							/>
						)}
						{design.tokens.length > 0 && <p>{design.tokens.map((token) => `$${token.name}`).join(", ")}</p>}
					</Group>
					<div className={styles.controls}>
						<Button
							disabled={disabled}
							density="compact"
							hierarchy="secondary"
							onClick={() => {
								const id = freshId(node ? "layer" : "board");
								edit(
									node
										? { op: "duplicate", board: board.id, node: node.props.id, id }
										: { op: "duplicate_board", board: board.id, id },
									[node ? { board: board.id, node: id } : { board: id }],
								);
							}}
						>
							{t("duplicate")}
						</Button>
						<Button
							disabled={disabled || (!node && design.artboards.length === 1)}
							density="compact"
							hierarchy="secondary"
							semantic="negative"
							onClick={() =>
								edit(
									node
										? { op: "remove", board: board.id, node: node.props.id }
										: { op: "remove_board", board: board.id },
								)
							}
						>
							{t("remove")}
						</Button>
						{!node &&
							([-1, 1] as const).map((delta) => {
								const index = design.artboards.indexOf(board) + delta;
								return (
									<Button
										key={delta}
										disabled={disabled || index < 0 || index >= design.artboards.length}
										density="compact"
										hierarchy="tertiary"
										onClick={() => edit({ op: "reorder_board", board: board.id, index })}
									>
										{t(delta < 0 ? "raise" : "lower")}
									</Button>
								);
							})}
						{node &&
							found &&
							siblings &&
							(
								[
									[-1, "raise"],
									[1, "lower"],
								] as const
							).map(([delta, label]) => (
								<Button
									key={label}
									disabled={
										disabled || found.position + delta < 0 || found.position + delta >= siblings.length
									}
									density="compact"
									hierarchy="tertiary"
									onClick={() =>
										edit({
											op: "move",
											board: board.id,
											toBoard: board.id,
											node: node.props.id,
											parent: found.parent?.props.id,
											index: found.position + delta,
										})
									}
								>
									{t(label)}
								</Button>
							))}
					</div>
					{node && (
						<MovePicker
							design={design}
							targets={targets}
							disabled={disabled}
							choose={(to) =>
								onMove?.(
									{ board: board.id, nodes: [node.props.id] },
									{ board: to.board, node: to.parent },
									"inside",
								) ?? false
							}
						/>
					)}
				</div>
			)}
			<DesignSettings design={design} edit={edit} writable={writable} structure={structure} />
		</>
	);
}

function DesignSettings({
	design,
	edit,
	writable,
	structure,
}: Pick<Editor, "design" | "edit" | "writable" | "structure">) {
	const { t } = useMessages(messages);
	const name = useDraftValue("new-token-name", "");
	const color = useDraftValue("new-token-colour", "#4682b4");
	const [replacement, setReplacement] = useState<{ from: string; to?: string }>();
	return (
		<details className={styles.settings} data-puck-document-settings="">
			<summary>{t("settings")}</summary>
			<FieldValue
				draftKey="design-name"
				label={t("name")}
				value={design.name}
				disabled={!writable}
				max={120}
				commit={(name) => edit({ op: "document", name })}
			/>
			<FieldValue
				draftKey="design-note"
				label={t("note")}
				value={design.note}
				disabled={!writable}
				max={2_000}
				multiline
				commit={(note) => edit({ op: "document", note })}
			/>
			<Group label={t("tokens")}>
				{design.tokens.map((token) => {
					const usages = countTokenUses(design, token.name);
					return (
						<div key={token.name} className={styles.tokenRow}>
							<PaintField
								design={design}
								keyName={`token:${token.name}`}
								label={`$${token.name}`}
								value={token.color}
								disabled={!writable}
								token
								commit={(color) => edit({ op: "token", name: token.name, color })}
							/>
							<output>{t("tokenUsage", usages)}</output>
							{usages ? (
								<Button
									hierarchy="tertiary"
									density="compact"
									disabled={!writable || design.tokens.length < 2}
									onClick={() => setReplacement({ from: token.name })}
								>
									{t("replaceToken")}
								</Button>
							) : (
								<Button
									hierarchy="tertiary"
									density="compact"
									disabled={!writable}
									onClick={() => edit({ op: "token", name: token.name })}
								>
									{t("removeToken")}
								</Button>
							)}
							{replacement?.from === token.name ? (
								<>
									<TargetPicker
										label={t("replacementToken")}
										value={replacement.to ?? null}
										disabled={!writable}
										items={design.tokens
											.filter(({ name }) => name !== token.name)
											.map(({ name }) => ({ value: name, label: `$${name}` }))}
										onChange={(to) => setReplacement({ from: token.name, to })}
									/>
									<Button
										hierarchy="secondary"
										density="compact"
										disabled={!writable || !replacement.to}
										onClick={() => {
											if (
												replacement.to &&
												structure?.({ kind: "replace-token", from: token.name, to: replacement.to })
											)
												setReplacement(undefined);
										}}
									>
										{t("replaceToken")}
									</Button>
									<Button hierarchy="tertiary" density="compact" onClick={() => setReplacement(undefined)}>
										{t("cancel")}
									</Button>
								</>
							) : null}
						</div>
					);
				})}
				{writable && (
					<>
						<Input
							aria-label="Token name"
							maxLength={64}
							value={name.value}
							onChange={(event) => name.set(event.target.value)}
						/>
						<Input
							aria-label="Token colour"
							maxLength={9}
							value={color.value}
							onChange={(event) => color.set(event.target.value)}
						/>
						<Button
							density="compact"
							hierarchy="secondary"
							disabled={!name.value}
							onClick={() => {
								if (edit({ op: "token", name: name.value, color: color.value })) {
									name.discard();
									color.discard();
								}
							}}
						>
							{t("addToken")}
						</Button>
					</>
				)}
			</Group>
		</details>
	);
}
