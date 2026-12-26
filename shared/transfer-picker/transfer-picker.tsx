import { IconButton, SearchableDropdown } from "@earendil-works/elanor-react";
import { ChevronLeftIcon, ChevronRightIcon, RowNote } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useMemo, useState } from "react";
import styles from "./transfer-picker.module.css";

export type TransferGroup<T> = { key: string; label: string; items: readonly T[] };
export type TransferSide<T> = {
	title: string;
	search: string;
	empty: string;
	badge?: string;
	groups: readonly TransferGroup<T>[];
	rank?: (query: string) => readonly T[] | undefined;
};
type Labels = {
	selectVisible: string;
	clearSelection: string;
	add: string;
	remove: string;
	noMatches: string;
	limit: string;
};
type Transfer<T> = (items: readonly T[]) => Promise<boolean>;
type Props<T> = {
	available: TransferSide<T>;
	allowed: TransferSide<T>;
	labels: Labels;
	pending: boolean;
	remaining: number;
	onAdd: Transfer<T>;
	onRemove: Transfer<T>;
	itemKey: (item: T) => string;
	itemLabel: (item: T) => string;
	renderOption?: (item: T, move: (item: T) => void) => ReactNode;
};

// Keep selection by stable identity, not by object reference or by the current search results.
function useSide<T>(side: TransferSide<T>, key: Props<T>["itemKey"], label: Props<T>["itemLabel"], move: Transfer<T>) {
	const [query, setQuery] = useState("");
	const [keys, setKeys] = useState<ReadonlySet<string>>(() => new Set());
	const all = useMemo(() => side.groups.flatMap((group) => group.items), [side.groups]);
	const selected = useMemo(() => all.filter((item) => keys.has(key(item))), [all, keys, key]);
	const matches = useMemo(() => {
		if (side.rank) return side.rank(query);
		const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
		return words.length
			? all.filter((item) => words.every((word) => label(item).toLowerCase().includes(word)))
			: undefined;
	}, [all, label, side.rank, query]);
	const found = matches ?? all;
	const allSelected = found.length > 0 && found.every((item) => keys.has(key(item)));
	function select(items: readonly T[]) {
		setKeys(new Set(items.map(key)));
	}
	function toggle() {
		if (!found.length) {
			select([]);
			return;
		}
		const next = new Set(keys);
		for (const item of found) {
			if (allSelected) next.delete(key(item));
			else next.add(key(item));
		}
		setKeys(next);
	}
	async function transfer(items: readonly T[]) {
		if (!items.length || !(await move(items))) return;
		setKeys((prev) => {
			const next = new Set(prev);
			for (const item of items) next.delete(key(item));
			return next;
		});
	}
	return {
		side,
		all,
		found,
		searching: matches !== undefined,
		query,
		setQuery,
		selected,
		select,
		toggle,
		clear: allSelected || found.length === 0,
		transfer,
	};
}

export function TransferPicker<T>({
	available,
	allowed,
	labels,
	itemKey,
	itemLabel,
	renderOption,
	pending,
	remaining,
	onAdd,
	onRemove,
}: Props<T>) {
	const left = useSide(available, itemKey, itemLabel, onAdd);
	const right = useSide(allowed, itemKey, itemLabel, onRemove);
	const over = left.selected.length > remaining;
	function pane(id: "available" | "allowed", state: typeof left) {
		const { side, all, found, query, selected, searching } = state;
		const move = (item: T) => {
			if (!pending && (id === "allowed" || remaining > 0)) void state.transfer([item]);
		};
		const option = (item: T) =>
			renderOption ? (
				renderOption(item, move)
			) : (
				<SearchableDropdown.Item key={itemKey(item)} value={item} onDoubleClick={() => move(item)}>
					<span className={styles.itemLabel}>{itemLabel(item)}</span>
					<SearchableDropdown.ItemIndicator />
				</SearchableDropdown.Item>
			);
		return (
			<section aria-label={side.title} className={styles.transferPane} data-transfer-pane={id}>
				<div className={styles.paneHeader}>
					<div className={styles.paneTitleGroup}>
						<span className={styles.paneTitle}>{side.title}</span>
						<span className={styles.countBadge}>{side.badge ?? all.length}</span>
					</div>
					{(found.length > 0 || selected.length > 0) && (
						<button
							type="button"
							className={styles.headerAction}
							data-transfer-select-toggle={id}
							onClick={state.toggle}
						>
							{state.clear ? labels.clearSelection : labels.selectVisible}
						</button>
					)}
				</div>
				{!all.length ? (
					<div className={styles.inlinePaneEmpty} data-transfer-empty={id}>
						{side.empty}
					</div>
				) : (
					<SearchableDropdown.Root<T, true>
						autoHighlight
						filteredItems={found}
						inline
						inputValue={query}
						isItemEqualToValue={(a, b) => itemKey(a) === itemKey(b)}
						items={all}
						itemToStringLabel={itemLabel}
						multiple
						open
						value={selected}
						onInputValueChange={(next, details) => {
							if (
								!details.isItemPress &&
								["input-change", "input-clear", "clear-press", "escape-key"].includes(details.reason)
							)
								state.setQuery(next);
						}}
						onValueChange={state.select}
					>
						<SearchableDropdown.InputGroup>
							<SearchableDropdown.Input
								aria-label={side.search}
								placeholder={side.search}
								data-transfer-search={id}
							/>
						</SearchableDropdown.InputGroup>
						<SearchableDropdown.Empty>{labels.noMatches}</SearchableDropdown.Empty>
						<SearchableDropdown.List aria-label={side.title} className={styles.inlineList}>
							{searching
								? found.map(option)
								: side.groups.map((group) => (
										<SearchableDropdown.Group key={group.key} data-transfer-group={group.key}>
											<SearchableDropdown.GroupLabel>{group.label}</SearchableDropdown.GroupLabel>
											{group.items.map(option)}
										</SearchableDropdown.Group>
									))}
						</SearchableDropdown.List>
					</SearchableDropdown.Root>
				)}
			</section>
		);
	}
	return (
		<div className={styles.container}>
			<div className={styles.transferGrid}>
				{pane("available", left)}
				<div className={styles.transferControls} data-transfer-controls="">
					<IconButton
						type="button"
						aria-label={labels.add}
						title={labels.add}
						data-transfer-add=""
						density="compact"
						hierarchy="secondary"
						disabled={pending || over || !left.selected.length}
						onClick={() => void left.transfer(left.selected)}
					>
						<ChevronRightIcon />
					</IconButton>
					<IconButton
						type="button"
						aria-label={labels.remove}
						title={labels.remove}
						data-transfer-remove=""
						density="compact"
						hierarchy="secondary"
						disabled={pending || !right.selected.length}
						onClick={() => void right.transfer(right.selected)}
					>
						<ChevronLeftIcon />
					</IconButton>
				</div>
				{pane("allowed", right)}
			</div>
			{(over || remaining === 0) && <RowNote>{labels.limit}</RowNote>}
		</div>
	);
}
