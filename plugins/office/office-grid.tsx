import { Button } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import { type GridSortState, splitSearchHighlights } from "./csv-grid.ts";
import { messages } from "./messages.ts";
import styles from "./office.module.css";

const INITIAL_ROW_LIMIT = 500;
const ROW_PAGE_STEP = 500;

export function useOfficeGridControls() {
	const [searchQuery, setSearchQuery] = useState("");
	const [sortState, setSortState] = useState<GridSortState>();
	const [rowLimit, setRowLimit] = useState(INITIAL_ROW_LIMIT);

	return {
		searchQuery,
		sortState,
		rowLimit,
		changeQuery(query: string) {
			setSearchQuery(query);
			setRowLimit(INITIAL_ROW_LIMIT);
		},
		toggleSortColumn(column: number) {
			setSortState((previous) => {
				if (previous?.column !== column) return { column, direction: "asc" };
				if (previous.direction === "asc") return { column, direction: "desc" };
				return undefined;
			});
		},
		loadMore() {
			setRowLimit((limit) => limit + ROW_PAGE_STEP);
		},
		resetGridView() {
			setRowLimit(INITIAL_ROW_LIMIT);
			setSortState(undefined);
		},
	};
}

export function OfficeGridHead({
	columns,
	sort,
	onSort,
}: {
	readonly columns: readonly string[];
	readonly sort: GridSortState | undefined;
	readonly onSort: (column: number) => void;
}) {
	const { t } = useMessages(messages);
	return (
		<thead>
			<tr>
				<th className={`${styles.gridHeaderCell} ${styles.gridCornerCell}`} scope="col">
					#
				</th>
				{columns.map((label, index) => {
					const direction = sort?.column === index ? sort.direction : undefined;
					return (
						<th
							aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : undefined}
							className={styles.gridHeaderCell}
							key={`${index}:${label}`}
							scope="col"
						>
							<Button
								aria-label={t("sortColumn", label)}
								className={styles.sortHeaderBtn}
								density="compact"
								hierarchy="tertiary"
								onClick={() => onSort(index)}
							>
								{label}
								{direction ? (
									<span aria-hidden="true" className={styles.sortIndicator}>
										{direction === "asc" ? "▲" : "▼"}
									</span>
								) : null}
							</Button>
						</th>
					);
				})}
			</tr>
		</thead>
	);
}

export function OfficeGridLoadMore({
	remaining,
	onLoadMore,
}: {
	readonly remaining: number;
	readonly onLoadMore: () => void;
}) {
	const { t } = useMessages(messages);
	if (remaining <= 0) return null;
	return (
		<div className={styles.loadMoreBar}>
			<Button density="compact" onClick={onLoadMore}>
				{t("loadMoreRows", remaining)}
			</Button>
		</div>
	);
}

export function HighlightedOfficeText({ text, query }: { readonly text: string; readonly query: string }) {
	const segments = useMemo(() => splitSearchHighlights(text, query), [text, query]);
	if (segments.length === 1 && !segments[0]!.match) {
		return <>{text}</>;
	}
	return (
		<>
			{segments.map((seg, idx) =>
				seg.match ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: deterministic split segments
					<mark className={styles.matchMark} key={idx}>
						{seg.text}
					</mark>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: deterministic split segments
					<span key={idx}>{seg.text}</span>
				),
			)}
		</>
	);
}
