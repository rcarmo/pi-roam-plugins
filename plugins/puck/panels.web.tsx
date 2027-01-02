import { Button, Checkbox, Field, Input, TextArea } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	createContext,
	type KeyboardEvent,
	type ReactNode,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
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
	SPEC,
	TONES,
	type VisualProps,
} from "./model.ts";
import styles from "./puck.module.css";

type Editor = {
	design: Design;
	selected?: DesignPick;
	onSelect: (pick: DesignPick) => void;
	edit: (op: Operation) => boolean;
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

export function Palette({ add, disabled }: { add: (block: Block) => void; disabled: boolean }) {
	const { t } = useMessages(messages);
	return (
		<section className={styles.palette} aria-label={t("components")}>
			{GROUPS.map((group) => (
				<details key={group} open>
					<summary>{group}</summary>
					<div className={styles.tiles}>
						{BLOCKS.filter((block) => SPEC[block][0] === group && block !== "Svg").map((block) => (
							<Button
								key={block}
								type="button"
								className={styles.tile}
								density="compact"
								hierarchy="secondary"
								disabled={disabled}
								onClick={() => add(block)}
							>
								<span>
									{block === "MetricGrid"
										? "Metric grid"
										: block === "TargetPicker"
											? "Target picker"
											: block === "ZoomStrip"
												? "Zoom strip"
												: block}
								</span>
							</Button>
						))}
					</div>
				</details>
			))}
		</section>
	);
}

export function LayerTree({ design, selected, onSelect }: Editor) {
	const { t } = useMessages(messages);
	const [query, setQuery] = useState("");
	const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
	const elements = useRef(new Map<string, HTMLButtonElement>());
	const list: {
		pick: DesignPick;
		label: string;
		depth: number;
		folder: boolean;
		parent?: string;
		hidden?: boolean;
		locked?: boolean;
	}[] = [];
	for (const board of design.artboards) {
		const scan = (content: typeof board.data.content, depth: number, parent: string) => {
			for (const { props, type } of content) {
				const pick = { board: board.id, node: props.id };
				if (!query || `${props.name} ${props.id} ${type}`.toLowerCase().includes(query.toLowerCase()))
					list.push({
						pick,
						label: props.name || type,
						depth,
						folder: Boolean(props.children?.length),
						parent,
						hidden: props.hidden,
						locked: props.locked,
					});
				if (query || !collapsed.has(pickKey(pick))) scan(props.children ?? [], depth + 1, pickKey(pick));
			}
		};
		const pick = { board: board.id };
		if (!query || board.name.toLowerCase().includes(query.toLowerCase()))
			list.push({ pick, label: board.name, depth: 1, folder: board.data.content.length > 0 });
		if (query || !collapsed.has(pickKey(pick))) scan(board.data.content, 2, pickKey(pick));
	}
	const selectedKey = pickKey(selected);
	const focusKey = list.some((row) => pickKey(row.pick) === selectedKey) ? selectedKey : pickKey(list[0]?.pick);
	const toggle = (id: string) =>
		setCollapsed((previous) => {
			const next = new Set(previous);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	const keydown = (event: KeyboardEvent, index: number) => {
		const row = list[index];
		if (!row || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const key = pickKey(row.pick);
		let next: string | undefined;
		switch (event.key) {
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
				onSelect(target);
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
			<div role="tree" aria-label={t("layers")} className={styles.layers}>
				{list.map((row, index) => {
					const key = pickKey(row.pick);
					return (
						<button
							key={key}
							type="button"
							role="treeitem"
							aria-level={row.depth}
							aria-selected={key === selectedKey}
							aria-expanded={row.folder ? !collapsed.has(key) : undefined}
							tabIndex={key === focusKey ? 0 : -1}
							data-puck-layer={row.pick.node ?? row.pick.board}
							data-hidden={row.hidden}
							data-locked={row.locked}
							ref={(el) => {
								if (el) elements.current.set(key, el);
								else elements.current.delete(key);
							}}
							style={{ paddingInlineStart: 5 + (row.depth - 1) * 13 }}
							onClick={() => onSelect(row.pick)}
							onDoubleClick={() => {
								if (row.folder) toggle(key);
							}}
							onKeyDown={(event) => keydown(event, index)}
						>
							<span aria-hidden="true">
								{row.folder ? (collapsed.has(key) ? "▸" : "▾") : row.pick.node ? "·" : "▦"}
							</span>
							<span>{row.label}</span>
							{row.hidden ? (
								<span role="img" aria-label="Hidden">
									−
								</span>
							) : null}
							{row.locked ? (
								<span role="img" aria-label="Locked">
									◆
								</span>
							) : null}
						</button>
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
}: {
	draftKey: string;
	label: string;
	value: string | number;
	disabled: boolean;
	commit: (value: string) => boolean;
	numeric?: boolean;
	multiline?: boolean;
	max?: number;
}) {
	const saved = String(value);
	const draft = useDraftValue(draftKey, saved);
	const shared = {
		value: draft.value,
		disabled,
		maxLength: max,
		onBlur: () => {
			const next = draft.latest.current;
			if (disabled || next === saved) return;
			if (numeric && (!next.trim() || !Number.isFinite(Number(next)))) return;
			// Keep the pane's copy if admission changed or the operation was refused.
			if (commit(next)) draft.discard();
		},
		onChange: (event: { target: { value: string } }) => draft.set(event.target.value),
	};
	const discard = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
		if (event.key !== "Escape" || draft.latest.current === saved) return;
		event.preventDefault();
		event.stopPropagation();
		draft.discard();
	};
	return (
		<Field.Root>
			<Field.Label>{label}</Field.Label>
			{multiline ? (
				<TextArea {...shared} rows={3} onKeyDown={discard} />
			) : (
				<Input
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
		</Field.Root>
	);
}
const Group = ({ label, children }: { label: string; children: ReactNode }) => (
	<fieldset className={styles.fields}>
		<legend>{label}</legend>
		{children}
	</fieldset>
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

export function Inspector({ design, selected, writable, edit, onSelect }: Editor) {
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
	const targets: { value: string; label: string; board: string; parent?: string }[] = [];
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
							{field("x", boardOrNode.x, true, -COORD, COORD)}
							{field("y", boardOrNode.y, true, -COORD, COORD)}
							{field("width", boardOrNode.width, true, MIN_EXTENT, MAX_EXTENT)}
							{field("height", boardOrNode.height, true, MIN_EXTENT, MAX_EXTENT)}
						</div>
						{!node && (
							<div className={styles.controls}>
								{[
									["Phone", 390, 844],
									["Tablet", 768, 1024],
									["Desktop", 1440, 900],
								].map(([label, w, h]) => (
									<Button
										key={label}
										density="compact"
										hierarchy="tertiary"
										disabled={disabled}
										onClick={() => patch({ width: Number(w), height: Number(h) })}
									>
										{label}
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
								{(["fill", "ink", "border"] as const).map((key) => field(key, props[key] ?? ""))}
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
							<FieldValue
								draftKey={draftKey("background")}
								label={keys.background}
								value={board.background ?? ""}
								disabled={disabled}
								max={65}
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
								);
								onSelect(node ? { board: board.id, node: id } : { board: id });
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
						<TargetPicker
							placeholder={t("moveTo")}
							label={t("moveTo")}
							disabled={disabled}
							items={targets}
							value={null}
							onChange={(id) => {
								const to = targets.find((item) => item.value === id);
								if (!to) return;
								edit({
									op: "move",
									board: board.id,
									node: node.props.id,
									toBoard: to.board,
									parent: to.parent,
								});
								onSelect({ board: to.board, node: node.props.id });
							}}
						/>
					)}
				</div>
			)}
			<DesignSettings design={design} edit={edit} writable={writable} />
		</>
	);
}

function DesignSettings({ design, edit, writable }: Pick<Editor, "design" | "edit" | "writable">) {
	const { t } = useMessages(messages);
	const name = useDraftValue("new-token-name", "");
	const color = useDraftValue("new-token-colour", "#4682b4");
	return (
		<details className={styles.settings}>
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
				{design.tokens.map((token) => (
					<div key={token.name} className={styles.controls}>
						<FieldValue
							draftKey={`token:${token.name}`}
							label={`$${token.name}`}
							value={token.color}
							disabled={!writable}
							max={9}
							commit={(color) => edit({ op: "token", name: token.name, color })}
						/>
						<Button
							hierarchy="tertiary"
							density="compact"
							disabled={!writable}
							onClick={() => edit({ op: "token", name: token.name })}
						>
							{t("removeToken")}
						</Button>
					</div>
				))}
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
