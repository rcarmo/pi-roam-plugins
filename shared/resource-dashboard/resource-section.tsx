import { IconButton } from "@earendil-works/elanor-react";
import { ChevronLeftIcon, ChevronRightIcon, ExpandMoreIcon, SearchField } from "@earendil-works/pi-roam/v1/web";
import { type ComponentProps, type ReactNode, useId, useState } from "react";
import styles from "./resource-dashboard.module.css";

type Data = Readonly<Record<`data-${string}`, string>>;
export type ResourceSectionLabels = {
	readonly collapse: string;
	readonly expand: string;
	readonly previous: string;
	readonly next: string;
	readonly matchCount: (matches: string, total: string) => string;
	readonly loading: string;
};

export function ResourceSection<T>({
	title,
	labels,
	items,
	searchText,
	placeholder,
	clearLabel,
	empty,
	render,
	controls,
	total = items.length,
	loading = false,
	unavailable,
	pageSize = 12,
	searchData,
	listData,
}: {
	title: string;
	labels: ResourceSectionLabels;
	items: readonly T[];
	searchText: (item: T) => string;
	placeholder: string;
	clearLabel: string;
	empty: string;
	render: (item: T) => ReactNode;
	controls?: (resetPage: () => void) => ReactNode;
	total?: number;
	loading?: boolean;
	unavailable?: string | undefined;
	pageSize?: number;
	searchData?: Data;
	listData?: Data;
}) {
	const id = useId();
	const [query, setQuery] = useState("");
	const [page, setPage] = useState(0);
	const [collapsed, setCollapsed] = useState(false);
	const terms = query.trim().toLowerCase().split(/\s+/);
	const matches = items.filter((item) => {
		const text = searchText(item).toLowerCase();
		return terms.every((term) => text.includes(term));
	});
	const pages = Math.ceil(matches.length / pageSize);
	const current = Math.max(0, Math.min(page, pages - 1));
	const start = current * pageSize;
	return (
		<section className={styles.section}>
			<div className={styles.filterRow}>
				<IconButton
					density="compact"
					hierarchy="tertiary"
					aria-label={collapsed ? labels.expand : labels.collapse}
					aria-expanded={!collapsed}
					aria-controls={id}
					onClick={() => setCollapsed(!collapsed)}
				>
					{collapsed ? <ChevronRightIcon /> : <ExpandMoreIcon />}
				</IconButton>
				<h3 className={styles.heading}>
					{title}{" "}
					<span className={styles.count} aria-live="polite">
						{loading
							? "…"
							: unavailable
								? "–"
								: matches.length === total
									? total
									: labels.matchCount(String(matches.length), String(total))}
					</span>
				</h3>
				{!collapsed && !unavailable ? (
					<>
						{controls?.(() => setPage(0))}
						<div className={styles.searchSlot}>
							<SearchField
								autoFocus={false}
								clearLabel={clearLabel}
								{...(searchData ? { data: searchData } : {})}
								onChange={(value) => {
									setQuery(value);
									setPage(0);
								}}
								placeholder={placeholder}
								value={query}
							/>
						</div>
					</>
				) : null}
			</div>
			<div className={styles.sectionBody} id={id} hidden={collapsed}>
				{collapsed ? null : pages > 1 && !loading && !unavailable ? (
					<div className={styles.pager}>
						<IconButton
							density="compact"
							hierarchy="tertiary"
							aria-label={labels.previous}
							disabled={!current}
							onClick={() => setPage(current - 1)}
						>
							<ChevronLeftIcon />
						</IconButton>
						<span>
							{start + 1}–{Math.min(start + pageSize, matches.length)} / {matches.length}
						</span>
						<IconButton
							density="compact"
							hierarchy="tertiary"
							aria-label={labels.next}
							disabled={current === pages - 1}
							onClick={() => setPage(current + 1)}
						>
							<ChevronRightIcon />
						</IconButton>
					</div>
				) : null}
				{collapsed ? null : loading || unavailable || !matches.length ? (
					<p className={styles.empty}>{loading ? labels.loading : (unavailable ?? empty)}</p>
				) : (
					<ul className={styles.cards} {...listData}>
						{matches.slice(start, start + pageSize).map(render)}
					</ul>
				)}
			</div>
		</section>
	);
}

export function ResourceCard({ className, ...props }: ComponentProps<"li">) {
	return <li {...props} className={className ? `${styles.card} ${className}` : styles.card} />;
}
