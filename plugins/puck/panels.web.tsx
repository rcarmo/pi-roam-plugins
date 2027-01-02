import {
	Button,
	Checkbox,
	Field,
	IconButton,
	Input,
	SearchableDropdown,
	SegmentedControl,
	SelectionControlAndLabel,
	TextArea,
} from "@earendil-works/elanor-react";
import { Menu, Popover, useCommandTakes, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import {
	type CSSProperties,
	createContext,
	type DragEvent,
	type KeyboardEvent,
	type ReactNode,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { NavigationHint } from "../../shared/navigation-controls/zoom-strip.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import { layoutOf } from "./layout.ts";
import { layerMark, type Mark, PuckMark, recipeMark } from "./marks.web.tsx";
import { type InspectorField, messages } from "./messages.ts";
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
	validId,
} from "./model.ts";
import styles from "./puck.module.css";
import { RECIPE_IDS, RECIPES, type RecipeId } from "./recipes.ts";
import { type LayerSelection, type SelectLayers, sameLayer } from "./selection.ts";
import { countTokenUses, type StructureEdit } from "./structure.ts";

type DestinationLayer = { value: string; label: string; board: string; parent?: string };
type Editor = {
	onKeyboardFocus?: (pick: DesignPick) => void;
	keyboardMarker?: DesignPick;
	onExport?: (format: "json" | "html") => void;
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
		dragFrom?: Design,
	) => boolean;
	onTreeDrag?: (active: boolean) => void;
	writable: boolean;
};
const pickKey = (pick: DesignPick | undefined) => `${pick?.board ?? ""}/${pick?.node ?? ""}`;
export const freshId = (prefix: string) => `${prefix}-${globalThis.crypto.randomUUID().slice(0, 12)}`;

export type PaletteFilter = { query: string; category: "all" | "shared" | "blueprints" | "blocks"; place?: boolean };
export function Palette({
	add,
	addRecipe,
	disabled,
	filter,
	destination,
	change,
}: {
	add: (block: Block, direction?: "row" | "column") => void;
	addRecipe: (id: RecipeId) => void;
	disabled: boolean;
	filter: PaletteFilter;
	destination?: string;
	change: (filter: PaletteFilter) => void;
}) {
	const { t } = useMessages(messages);
	const groups = {
		all: t("allComponents"),
		shared: t("editableComponents"),
		blueprints: t("blueprintComponents"),
		blocks: t("blocks"),
	};
	const query = filter.query.trim().toLocaleLowerCase();
	const matches = (label: string) => label.toLocaleLowerCase().includes(query);
	return (
		<section className={styles.palette} aria-label={t("components")}>
			{destination && !filter.place ? <output>{t("insertDestination", destination)}</output> : null}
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
				const matched = RECIPE_IDS.filter(
					(id) =>
						RECIPES[id].group === group &&
						[t("componentRecipe", id), ...t("componentAliases", id).split("|").filter(Boolean)].some(matches),
				);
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
									<PuckMark name={recipeMark[id]} />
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
						.flatMap((block): { block: Block; label: string; direction?: "row" | "column" }[] =>
							block === "Stack"
								? [
										{ block, label: t("columnStack"), direction: "column" },
										{ block, label: t("rowStack"), direction: "row" },
									]
								: [{ block, label: t("blockTile", block) }],
						)
						.filter(({ label }) => matches(label));
					return groupBlocks.length ? (
						<details key={group} open>
							<summary>{t("blockCategory", group)}</summary>
							<div className={styles.tiles}>
								{groupBlocks.map(({ block, label, direction }) => (
									<Button
										key={direction ?? block}
										type="button"
										className={styles.tile}
										density="compact"
										hierarchy="secondary"
										disabled={disabled}
										onClick={() => add(block, direction)}
									>
										<PuckMark name={layerMark(block, direction)} />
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

export function LayerTree({
	design,
	selected,
	selection,
	onSelect,
	onDrill,
	onMove,
	onTreeDrag,
	onKeyboardFocus,
	keyboardMarker,
	edit,
	structure,
	writable,
}: Editor) {
	const { t } = useMessages(messages);
	const commandTakes = useCommandTakes();
	const [query, setQuery] = useState("");
	const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
	const [rename, setRename] = useState<string>();
	const drag = useRef<{ board: string; nodes: string[]; design: Design } | undefined>(undefined);
	const [drop, setDrop] = useState<{ key: string; zone: "before" | "inside" | "after" }>();
	const elements = useRef(new Map<string, HTMLButtonElement>());
	const [roving, setRoving] = useState<string>();
	useLayoutEffect(
		() => () => {
			if (drag.current) onTreeDrag?.(false);
		},
		[onTreeDrag],
	);
	useLayoutEffect(() => {
		if (drag.current && (!writable || drag.current.design !== design)) {
			drag.current = undefined;
			setDrop(undefined);
			onTreeDrag?.(false);
		}
	}, [design, writable, onTreeDrag]);
	const list: {
		pick: DesignPick;
		label: string;
		depth: number;
		folder: boolean;
		type?: Block;
		layout?: VisualProps["layout"];
		localLocked?: boolean;
		localHidden?: boolean;
		inheritedLocked?: boolean;
		inheritedHidden?: boolean;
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
					layout: props.layout,
					depth,
					folder: Boolean(props.children?.length),
					parent,
					hidden: hidden || props.hidden,
					locked: locked || props.locked,
					localHidden: props.hidden,
					localLocked: props.locked,
					inheritedLocked: locked,
					inheritedHidden: hidden,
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
		const parents = root
			? [...ascendants(board, root.props.id)].flatMap((id) => {
					const node = lookup(board.data.content, id)?.node;
					return node ? [node.props] : [];
				})
			: [];
		if (query || !collapsed.has(pickKey(pick)))
			scan(
				content,
				2,
				pickKey(pick),
				parents.some((p) => p.hidden),
				parents.some((p) => p.locked),
			);
	}
	const selectedKey = pickKey(selected);
	const availableRows = new Set(list.map(({ pick }) => pickKey(pick)));
	const focusKey =
		roving && availableRows.has(roving)
			? roving
			: availableRows.has(selectedKey)
				? selectedKey
				: pickKey(list[0]?.pick);
	useLayoutEffect(() => {
		if (selectedKey) setRoving(selectedKey);
	}, [selectedKey]);
	const selectedBoard = design.artboards.find(({ id }) => id === selected?.board);
	const selectedNode = selected?.node;
	useLayoutEffect(() => {
		if (!selectedBoard || !selectedNode || query) return;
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
	}, [selectedBoard, selectedNode, selectedKey, query]);
	const refocus = (key: string) => requestAnimationFrame(() => elements.current.get(key)?.focus());
	const chosen = new Set((selection?.items ?? []).flatMap(({ node }) => (node ? [node] : [])));
	const sourceFor = (pick: DesignPick) => ({
		board: pick.board,
		nodes: pick.node && chosen.has(pick.node) ? [...chosen] : pick.node ? [pick.node] : [],
	});
	const selectedFor = (pick: DesignPick, other?: string) =>
		!!other && (!!pick.node && chosen.has(pick.node) ? chosen.has(other) : pick.node === other);
	const buckets = new Map<string | undefined, typeof list>();
	for (const row of list) {
		const siblings = buckets.get(row.parent) ?? [];
		siblings.push(row);
		buckets.set(row.parent, siblings);
	}
	const expanded = (key: string, index: number) => (query ? list[index + 1]?.parent === key : !collapsed.has(key));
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
		if (!row || event.defaultPrevented || event.nativeEvent.isComposing || commandTakes(event.nativeEvent)) return;
		if (event.key === "F2" && writable && !row.locked) {
			event.preventDefault();
			event.stopPropagation();
			setRename(pickKey(row.pick));
			return;
		}
		if (event.altKey && writable && row.pick.node && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
			event.preventDefault();
			event.stopPropagation();
			const sameParent = buckets.get(row.parent)!;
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
				if (!query && row.folder && expanded(key, index)) toggle(key);
				else next = row.parent;
				break;
			case "ArrowRight":
				if (!query && row.folder && !expanded(key, index)) toggle(key);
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
				if (!(event.ctrlKey || event.metaKey) || event.shiftKey)
					onSelect(
						target,
						event.shiftKey ? "range" : "only",
						list.map(({ pick }) => pick),
					);
				elements.current.get(next)?.focus();
				onKeyboardFocus?.(target);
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
					const siblings = buckets.get(row.parent)!;
					const at = siblings.indexOf(row);
					const previousSiblings = siblings.slice(0, at).reverse();
					const nextSiblings = siblings.slice(at + 1);
					const before = previousSiblings.find((item) => item.pick.node && !selectedFor(row.pick, item.pick.node));
					const after = nextSiblings.find((item) => item.pick.node && !selectedFor(row.pick, item.pick.node));
					const inside = previousSiblings.find(
						(item) =>
							item.type &&
							isContainer(item.type) &&
							!item.locked &&
							item.pick.node &&
							!selectedFor(row.pick, item.pick.node),
					);
					const isExpanded = expanded(key, index);
					const canContain = !row.pick.node || (!!row.type && isContainer(row.type));
					const zone = (event: DragEvent<HTMLElement>) => (!row.pick.node ? "inside" : zoneOf(event, canContain));
					const renameOp = (name: string): Operation =>
						row.pick.node
							? { op: "set", board: row.pick.board, node: row.pick.node, patch: { name } }
							: { op: "set_board", board: row.pick.board, patch: { name } };
					const visibility = t(
						row.inheritedHidden
							? row.localHidden
								? "layerBothHidden"
								: "layerInheritedHidden"
							: row.localHidden
								? "layerHidden"
								: "layerVisible",
					);
					const lock = t(
						row.inheritedLocked
							? row.localLocked
								? "layerBothLocked"
								: "layerInheritedLocked"
							: row.localLocked
								? "layerLocked"
								: "layerUnlocked",
					);
					const disclose = t(isExpanded ? "collapseLayer" : "expandLayer", row.label);
					const actions = t("layerActions", row.label);
					const visibilityAction =
						!writable || row.inheritedHidden || row.locked
							? visibility
							: t(row.localHidden ? "showLayer" : "hideLayer");
					const lockAction =
						!writable || row.inheritedLocked ? lock : t(row.localLocked ? "unlockLayer" : "lockLayer");
					const changeState = (patch: { hidden?: boolean; locked?: boolean }) =>
						row.pick.node && edit({ op: "set", board: row.pick.board, node: row.pick.node, patch });
					return (
						<div
							className={styles.layerRow}
							role="none"
							key={key}
							style={{ "--layer-indent": `${Math.min(5, row.depth - 1) * 8}px` } as CSSProperties}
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
								onTreeDrag?.(false);
								const moved = onMove?.(source, row.pick, zone(event), source.design);
								refocus(pickKey({ board: moved ? row.pick.board : source.board, node: source.nodes[0] }));
							}}
						>
							{row.folder ? (
								<NavigationHint label={disclose}>
									<IconButton
										aria-label={disclose}
										disabled={!!query}
										focusableWhenDisabled
										aria-expanded={isExpanded}
										density="compact"
										hierarchy="tertiary"
										onClick={() => toggle(key)}
									>
										<PuckMark name={isExpanded ? "expanded" : "collapsed"} />
									</IconButton>
								</NavigationHint>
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
									onUnchanged={() => {
										setRename(undefined);
										refocus(key);
									}}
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
											row.pick.node ? visibility : null,
											row.locked ? lock : null,
											row.folder && row.type ? t("groupedLayer") : null,
										]
											.filter(Boolean)
											.join(", ") || undefined
									}
									title={row.label}
									aria-selected={(selection?.items ?? [selected]).some((entry) => sameLayer(entry, row.pick))}
									aria-expanded={row.folder ? isExpanded : undefined}
									tabIndex={key === focusKey ? 0 : -1}
									data-puck-layer={row.pick.node ?? row.pick.board}
									data-keyboard-marker={sameLayer(keyboardMarker, row.pick) || undefined}
									data-hidden={row.hidden}
									data-locked={row.locked}
									draggable={writable && !!row.pick.node && !row.locked}
									onDragStart={(event) => {
										drag.current = { ...sourceFor(row.pick), design };
										onTreeDrag?.(true);
										event.dataTransfer.effectAllowed = "move";
										event.dataTransfer.setData("text/plain", "Puck layer");
									}}
									onDragEnd={() => {
										if (drag.current) onTreeDrag?.(false);
										drag.current = undefined;
										setDrop(undefined);
									}}
									ref={(el) => {
										if (el) elements.current.set(key, el);
										else elements.current.delete(key);
									}}
									onFocus={() => setRoving(key)}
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
									<PuckMark name={layerMark(row.type, row.layout)} />
									<span className={styles.layerName}>{row.label}</span>
									{row.folder && row.type && isContainer(row.type) ? (
										<span role="img" aria-label={t("groupedLayer")}>
											<PuckMark name="group" />
										</span>
									) : null}
								</button>
							)}
							{row.pick.node && rename !== key ? (
								<>
									<NavigationHint label={t("layerActionName", visibilityAction, row.label)}>
										<IconButton
											aria-label={t("layerActionName", visibilityAction, row.label)}
											data-puck-visibility={
												row.inheritedHidden ? "inherited" : row.localHidden ? "local" : "visible"
											}
											aria-pressed={!!row.hidden}
											focusableWhenDisabled
											disabled={!writable || !!row.inheritedHidden || !!row.locked}
											density="compact"
											hierarchy="tertiary"
											onClick={() => changeState({ hidden: !row.localHidden })}
										>
											<PuckMark
												name={
													row.inheritedHidden ? "inheritedHidden" : row.localHidden ? "hidden" : "visible"
												}
											/>
										</IconButton>
									</NavigationHint>
									<NavigationHint label={t("layerActionName", lockAction, row.label)}>
										<IconButton
											aria-label={t("layerActionName", lockAction, row.label)}
											data-puck-lock={
												row.inheritedLocked ? "inherited" : row.localLocked ? "local" : "unlocked"
											}
											aria-pressed={!!row.locked}
											focusableWhenDisabled
											disabled={!writable || !!row.inheritedLocked}
											density="compact"
											hierarchy="tertiary"
											onClick={() => changeState({ locked: !row.localLocked })}
										>
											<PuckMark
												name={
													row.inheritedLocked ? "inheritedLock" : row.localLocked ? "locked" : "unlocked"
												}
											/>
										</IconButton>
									</NavigationHint>
								</>
							) : (
								<>
									<span className={styles.layerSpacer} />
									<span className={styles.layerSpacer} />
								</>
							)}

							{writable && rename !== key && (
								<Menu.Root>
									<NavigationHint label={actions}>
										<Menu.Trigger
											render={<IconButton aria-label={actions} density="compact" hierarchy="tertiary" />}
										>
											<PuckMark name="more" />
										</Menu.Trigger>
									</NavigationHint>
									<Menu.Portal>
										<Menu.Positioner align="end" sideOffset={4}>
											<Menu.Popup>
												<Menu.Item disabled={!!row.locked} onClick={() => setRename(key)}>
													<PuckMark name="rename" /> {t("renameLayer")}
												</Menu.Item>
												<Menu.Item
													disabled={!!row.locked}
													onClick={() => {
														const id = freshId(row.pick.node ? "layer" : "board");
														if (
															structure?.({
																kind: "duplicate",
																board: row.pick.board,
																node: row.pick.node,
																id,
															})
														)
															refocus(
																row.pick.node
																	? pickKey({ board: row.pick.board, node: id })
																	: pickKey({ board: id }),
															);
													}}
												>
													<PuckMark name="duplicate" /> {t("duplicate")}
												</Menu.Item>
												<Menu.Item
													disabled={!!row.locked || (!row.pick.node && design.artboards.length === 1)}
													onClick={() => {
														const next =
															after?.pick ??
															before?.pick ??
															list.find((item) => pickKey(item.pick) === row.parent)?.pick ??
															list[index + 1]?.pick ??
															list[index - 1]?.pick;
														if (
															structure?.(
																row.pick.node
																	? {
																			kind: "remove",
																			board: row.pick.board,
																			nodes: sourceFor(row.pick).nodes,
																		}
																	: { kind: "remove-board", board: row.pick.board },
															) &&
															next
														)
															refocus(pickKey(next));
													}}
												>
													<PuckMark name="remove" /> {t("remove")}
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
															<PuckMark name={row.localHidden ? "visible" : "hidden"} />{" "}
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
															<PuckMark name="locked" />{" "}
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
																<PuckMark
																	name={
																		zone === "before" ? "up" : zone === "after" ? "down" : "moveTo"
																	}
																/>{" "}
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
	commitsPaused?: () => boolean;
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
	return { value, latest, set, discard: () => set(saved), commitsPaused: store?.commitsPaused };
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
	onUnchanged,
	placeholder,
	validateText,
	previewColor,
	hint,
	resetLabel,
	resetText,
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
	onUnchanged?: () => void;
	placeholder?: string;
	validateText?: (raw: string) => string | undefined;
	hint?: string;
	resetLabel?: string;
	resetText?: string;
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
			if (disabled || draft.commitsPaused?.() || validateText?.(next)) return;
			if (next === saved) {
				onUnchanged?.();
				return;
			}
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
					<span data-puck-paint-sample="" style={{ backgroundColor: paint }} />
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
			{problem ? (
				<output className={styles.fieldNotice}>{problem}</output>
			) : hint ? (
				<Field.Description>{hint}</Field.Description>
			) : null}
			{resetLabel && draft.value !== saved && (
				<Button
					density="compact"
					hierarchy="tertiary"
					disabled={disabled}
					aria-label={resetLabel}
					onMouseDown={(event) => event.preventDefault()}
					onClick={draft.discard}
				>
					{resetText ?? resetLabel}
				</Button>
			)}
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
		<div className={styles.paintField} data-puck-paint-field="">
			<FieldValue
				draftKey={keyName}
				label={label}
				value={value}
				placeholder={placeholder}
				disabled={disabled}
				max={token ? 9 : 65}
				commit={commit}
				validateText={validateText}
				resetLabel={t("resetPaint", label)}
				resetText={t("resetDraft")}
				previewColor={(raw) => (!validateText(raw) ? resolvePaint(design, raw) : undefined)}
			/>
			{!token && design.tokens.length > 0 && (
				<TargetPicker
					label={t("chooseToken", label)}
					placeholder={t("tokens")}
					disabled={disabled}
					value={value.startsWith("$") ? value : null}
					items={design.tokens.map(({ name }) => ({ value: `$${name}`, label: `$${name}` }))}
					onChange={(paint) => {
						if (commit(paint)) drafts?.set(keyName, undefined);
					}}
				/>
			)}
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
				<PuckMark name="moveTo" /> {t("moveTo")}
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

export function Inspector({ design, selected, selection, writable, edit, onMove, structure, onExport }: Editor) {
	const { t } = useMessages(messages);
	const fieldLabel = (key: InspectorField) => t("fieldLabel", key);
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
								label={fieldLabel(key)}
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
								label={fieldLabel(key)}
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
		key: keyof VisualProps & Parameters<typeof fieldLabel>[0],
		value: string | number,
		numeric?: boolean,
		min?: number,
		max?: number,
	) => (
		<FieldValue
			key={key}
			draftKey={draftKey(key)}
			label={fieldLabel(key)}
			disabled={disabled}
			value={value}
			numeric={numeric}
			hint={
				numeric && min !== undefined && max !== undefined
					? t("fieldRange", min, max, ["columns", "opacity"].includes(key) ? "" : "px")
					: undefined
			}
			validateText={
				numeric && min !== undefined && max !== undefined
					? (raw) => {
							const number = Number(raw);
							return raw.trim() &&
								Number.isFinite(number) &&
								number >= min &&
								number <= max &&
								(key !== "columns" || Number.isInteger(number))
								? undefined
								: t(key === "columns" ? "integerRange" : "numericRange", min, max);
						}
					: undefined
			}
			commit={(raw) => patch({ [key]: numeric ? Number(raw) : raw })}
		/>
	);
	const choice = (
		key: keyof VisualProps & Parameters<typeof fieldLabel>[0],
		value: string,
		values: readonly string[],
	) => {
		const marks: Record<string, Mark> = {
			free: "outline",
			row: "row",
			column: "flow",
			grid: "grid",
			start: "start",
			center: "center",
			end: "end",
			stretch: "stretch",
		};
		return (
			<div key={key} className={styles.choice}>
				<span>
					{fieldLabel(key)}
					{key === "layout" || key === "align" ? ` · ${t("optionLabel", value)}` : ""}
				</span>
				<SegmentedControl.Root
					aria-label={fieldLabel(key)}
					density="compact"
					disabled={disabled}
					value={[value]}
					onValueChange={([next]) => {
						if (next) patch({ [key]: next });
					}}
				>
					{values.map((option) => (
						<SegmentedControl.Item
							key={option}
							value={option}
							aria-label={t("optionLabel", option)}
							title={t("optionLabel", option)}
						>
							{marks[option] ? <PuckMark name={marks[option]} /> : t("optionLabel", option)}
						</SegmentedControl.Item>
					))}
				</SegmentedControl.Root>
			</div>
		);
	};
	const toggle = (
		key: keyof VisualProps & Parameters<typeof fieldLabel>[0],
		value: boolean | undefined,
		locked = disabled,
	) => (
		<SelectionControlAndLabel
			key={key}
			control={
				<Checkbox.Root
					checked={value ?? false}
					disabled={locked}
					onCheckedChange={(next) => patch({ [key]: next })}
				>
					<Checkbox.Indicator />
				</Checkbox.Root>
			}
		>
			{fieldLabel(key)}
		</SelectionControlAndLabel>
	);
	const siblings = found?.list;
	const boardOrNode = props ?? board;
	const path = board
		? [
				board.name,
				...(props
					? [...ascendants(board, props.id)]
							.reverse()
							.map((id) => lookup(board.data.content, id)?.node.props.name ?? id)
					: []),
			]
		: [];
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
					<header className={styles.inspectorHeading}>
						<strong>
							<PuckMark name={layerMark(node?.type, props?.layout)} />{" "}
							{node ? t("blockLabel", node.type) : t("artboard")}
						</strong>
						{node && <small title={t("ancestry")}>{path.join(" / ")}</small>}
					</header>
					<Group label={t("details")}>
						<FieldValue
							draftKey={draftKey("name")}
							label={t("name")}
							value={boardOrNode.name}
							disabled={disabled}
							max={120}
							commit={(name) => patch({ name })}
						/>
					</Group>
					{node &&
						props &&
						[
							"Heading",
							"Text",
							"Button",
							"Input",
							"Switch",
							"Checkbox",
							"MetricGrid",
							"TargetPicker",
							"Sparkline",
						].includes(node.type) && (
							<Group label={t("component")}>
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
										label={fieldLabel("text")}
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
										label={fieldLabel("values")}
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
							</Group>
						)}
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
										hierarchy={board.width === w && board.height === h ? "secondary" : "tertiary"}
										aria-pressed={board.width === w && board.height === h}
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
							{layoutOf(props) !== "free" && choice("align", props.align ?? "start", ALIGN)}
							<div className={styles.twoFields}>
								{layoutOf(props) !== "free" && field("gap", props.gap ?? 8, true, 0, 96)}
								{field("padding", props.padding ?? 8, true, 0, 96)}
								{props.layout === "grid" && field("columns", props.columns ?? 2, true, 1, 12)}
							</div>
							{(props.layout === "row" || props.layout === "column") && toggle("wrap", props.wrap)}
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
										label={fieldLabel(key)}
										value={props[key] ?? ""}
										disabled={disabled}
										commit={(paint) => patch({ [key]: paint })}
									/>
								))}
								<div className={styles.twoFields}>
									{field("borderWidth", props.borderWidth ?? 1, true, 0, 24)}
									{field("radius", props.radius ?? 0, true, 0, 128)}
									{field("opacity", props.opacity ?? 1, true, 0, 1)}
								</div>
								{toggle("shadow", props.shadow)}
							</>
						) : (
							<PaintField
								design={design}
								keyName={draftKey("background")}
								label={fieldLabel("background")}
								value={board.background ?? ""}
								disabled={disabled}
								commit={(background) => edit({ op: "set_board", board: board.id, patch: { background } })}
							/>
						)}
						{design.tokens.length > 0 && <p>{design.tokens.map((token) => `$${token.name}`).join(", ")}</p>}
					</Group>
					{props && node && !["Rectangle", "Ellipse", "Divider", "Svg", "Sparkline"].includes(node.type) && (
						<Group label={t("typography")}>
							{field("fontSize", props.fontSize ?? 14, true, 8, 96)}
							{toggle("bold", props.bold)}
						</Group>
					)}
					<Group label={t("structure")}>
						{props && toggle("hidden", props.hidden)}
						{props && toggle("locked", props.locked, !writable || Boolean(lockedParent))}

						<div className={styles.controls}>
							<Button
								disabled={disabled}
								density="compact"
								hierarchy="secondary"
								onClick={() =>
									structure?.({
										kind: "duplicate",
										board: board.id,
										node: node?.props.id,
										id: freshId(node ? "layer" : "board"),
									})
								}
							>
								<PuckMark name="duplicate" /> {t("duplicate")}
							</Button>
							<Button
								disabled={disabled || (!node && design.artboards.length === 1)}
								density="compact"
								hierarchy="secondary"
								semantic="negative"
								onClick={() =>
									structure?.(
										node
											? { kind: "remove", board: board.id, nodes: [node.props.id] }
											: { kind: "remove-board", board: board.id },
									)
								}
							>
								<PuckMark name="remove" /> {t("remove")}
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
											onClick={() => structure?.({ kind: "reorder-board", board: board.id, index })}
										>
											<PuckMark name={delta < 0 ? "up" : "down"} /> {t(delta < 0 ? "raise" : "lower")}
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
											structure?.({
												kind: "move",
												board: board.id,
												toBoard: board.id,
												nodes: [node.props.id],
												parent: found.parent?.props.id,
												index: found.position + delta,
											})
										}
									>
										<PuckMark name={delta < 0 ? "up" : "down"} /> {t(label)}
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
					</Group>
					{onExport && (
						<Group label={t("export")}>
							<Button density="compact" hierarchy="tertiary" onClick={() => onExport("json")}>
								<PuckMark name="export" /> {t("exportJson")}
							</Button>
							<Button density="compact" hierarchy="tertiary" onClick={() => onExport("html")}>
								<PuckMark name="export" /> {t("exportHtml")}
							</Button>
						</Group>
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
	const nameError = !name.value
		? undefined
		: !validId(name.value)
			? t("invalidTokenName")
			: design.tokens.some((token) => token.name === name.value)
				? t("duplicateTokenName")
				: undefined;
	const colorError = concreteColor.test(color.value) ? undefined : t("validColor");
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
									aria-label={t("tokenAction", t("replaceToken"), token.name)}
									onClick={() => setReplacement({ from: token.name })}
								>
									{t("replaceToken")}
								</Button>
							) : (
								<Button
									hierarchy="tertiary"
									density="compact"
									disabled={!writable}
									aria-label={t("tokenAction", t("removeToken"), token.name)}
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
										aria-label={
											replacement.to
												? t("confirmTokenReplace", token.name, replacement.to)
												: t("replaceToken")
										}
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
						<Field.Root>
							<Field.Label>{t("tokenName")}</Field.Label>
							<Input
								aria-label={t("tokenName")}
								aria-invalid={!!nameError}
								maxLength={64}
								value={name.value}
								onChange={(event) => name.set(event.target.value)}
							/>
							{nameError && <output className={styles.fieldNotice}>{nameError}</output>}
						</Field.Root>
						<Field.Root>
							<Field.Label>{t("tokenColour")}</Field.Label>
							<Input
								aria-label={t("tokenColour")}
								aria-invalid={!!colorError}
								maxLength={9}
								value={color.value}
								onChange={(event) => color.set(event.target.value)}
							/>
							{colorError && <output className={styles.fieldNotice}>{colorError}</output>}
						</Field.Root>
						<Button
							density="compact"
							hierarchy="secondary"
							disabled={!name.value || !!nameError || !!colorError}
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
