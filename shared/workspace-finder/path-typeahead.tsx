import { Button } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type Context, type WorkspaceId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { DescriptionIcon, FolderIcon, SearchIcon } from "@earendil-works/pi-roam/v1/web";
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import styles from "./path-typeahead.module.css";
import type { FindFilesInput, FindFilesResult } from "./schema.ts";
import {
	LruQueryCache,
	narrowCachedCandidates,
	splitHighlightedLabel,
	TYPEAHEAD_DEBOUNCE_MS,
	TYPEAHEAD_LIMIT_DEFAULT,
	type TypeaheadCandidate,
} from "./typeahead.ts";

interface SearchResults {
	readonly query: string;
	readonly items: readonly TypeaheadCandidate[];
	readonly machine: MachineId;
}

interface WorkspacePathFinderProps {
	readonly findFiles?: ((args: FindFilesInput, context: Context) => Promise<FindFilesResult>) | undefined;
	readonly workspace: WorkspaceId;
	readonly machine: MachineId | undefined;
	readonly folder: string | undefined;
	readonly value: string;
	readonly placeholder: string;
	readonly openLabel: string;
	readonly noMatchesLabel: string;
	readonly onChange: (next: string) => void;
	readonly onOpenFile: (path: string, resolvedMachine?: MachineId) => void;
}

/** Debounced, cached workspace file combobox. The consumer supplies its own authorised search and open actions. */
export function WorkspacePathFinder(props: WorkspacePathFinderProps) {
	const { workspace, machine, folder } = props;
	// Never display or reuse results after the workspace or machine changes.
	return <ScopedPathFinder key={`${workspace}\0${machine ?? ""}\0${folder ?? ""}`} {...props} />;
}

function ScopedPathFinder({
	findFiles,
	workspace,
	machine,
	folder,
	value,
	placeholder,
	openLabel,
	noMatchesLabel,
	onChange,
	onOpenFile,
}: WorkspacePathFinderProps) {
	const listboxId = useId();
	const [open, setOpen] = useState(false);
	const [items, setItems] = useState<readonly TypeaheadCandidate[]>([]);
	const [activeIndex, setActiveIndex] = useState(0);
	const [resolvedMachine, setResolvedMachine] = useState<MachineId | undefined>(machine);
	const [cache] = useState(() => new LruQueryCache<SearchResults>());
	const latestResultsRef = useRef<SearchResults | undefined>(undefined);
	const abortRef = useRef<AbortController | null>(null);
	const timerRef = useRef<number | null>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const draftRef = useRef(value);
	const showList = open && (items.length > 0 || value.trim().length > 0);

	const showResults = useCallback((results: SearchResults | undefined) => {
		setResolvedMachine(results?.machine);
		setItems(results?.items ?? []);
		setActiveIndex(0);
	}, []);

	const cancelPending = useCallback(() => {
		if (timerRef.current !== null) {
			window.clearTimeout(timerRef.current);
			timerRef.current = null;
		}
		if (abortRef.current !== null) {
			abortRef.current.abort();
			abortRef.current = null;
		}
	}, []);

	const executeSearch = useCallback(
		(query: string, immediate: boolean) => {
			cancelPending();
			const normalizedQuery = query.trim();
			// Direct paths can be longer than a finder query.
			if (!findFiles || normalizedQuery.length > 512) {
				showResults(undefined);
				return;
			}
			const cached = cache.get(normalizedQuery);
			if (cached !== undefined) {
				latestResultsRef.current = cached;
				showResults(cached);
				return;
			}

			const latest = latestResultsRef.current;
			const narrowed =
				!immediate && latest && normalizedQuery && normalizedQuery.startsWith(latest.query)
					? narrowCachedCandidates(latest.items, normalizedQuery)
					: [];
			showResults(latest && narrowed.length > 0 ? { ...latest, items: narrowed } : undefined);
			const runRpc = async () => {
				timerRef.current = null;
				const controller = new AbortController();
				abortRef.current = controller;
				try {
					const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
					const res = await findFiles(
						{
							workspace,
							...(machine !== undefined ? { machine } : {}),
							...(folder !== undefined ? { folder } : {}),
							query: normalizedQuery,
							limit: TYPEAHEAD_LIMIT_DEFAULT,
						},
						ctx,
					);
					if (controller.signal.aborted) return;
					const results = { query: normalizedQuery, machine: res.machine, items: res.items };
					cache.set(normalizedQuery, results);
					latestResultsRef.current = results;
					showResults(results);
				} catch {
					if (!controller.signal.aborted) showResults(undefined);
				} finally {
					if (abortRef.current === controller) abortRef.current = null;
				}
			};

			if (immediate) {
				void runRpc();
			} else {
				timerRef.current = window.setTimeout(() => {
					void runRpc();
				}, TYPEAHEAD_DEBOUNCE_MS);
			}
		},
		[cache, cancelPending, findFiles, folder, machine, showResults, workspace],
	);

	useEffect(() => () => cancelPending(), [cancelPending]);
	useEffect(() => {
		if (draftRef.current === value) return;
		// A route or slot replaced the value rather than the person typing it.
		draftRef.current = value;
		cancelPending();
		setOpen(false);
	}, [value, cancelPending]);

	const changeDraft = (next: string) => {
		draftRef.current = next;
		onChange(next);
	};

	const chooseCandidate = (candidate: TypeaheadCandidate) => {
		if (candidate.kind === "directory") {
			const nextDir = candidate.displayPath.endsWith("/") ? candidate.displayPath : `${candidate.displayPath}/`;
			changeDraft(nextDir);
			setOpen(true);
			executeSearch(nextDir, true);
			return;
		}
		changeDraft(candidate.displayPath);
		setOpen(false);
		cancelPending();
		onOpenFile(candidate.path, resolvedMachine);
	};

	const handleInputChange = (nextVal: string) => {
		changeDraft(nextVal);
		setOpen(true);
		executeSearch(nextVal, nextVal.endsWith("/"));
	};

	const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Escape") {
			if (open) {
				e.preventDefault();
				setOpen(false);
				cancelPending();
			}
			return;
		}
		if (e.key === "ArrowDown") {
			e.preventDefault();
			if (!open) {
				setOpen(true);
				executeSearch(value, true);
				return;
			}
			if (items.length > 0) {
				setActiveIndex((idx) => (idx + 1) % items.length);
			}
			return;
		}
		if (e.key === "ArrowUp") {
			e.preventDefault();
			if (open && items.length > 0) {
				setActiveIndex((idx) => (idx - 1 + items.length) % items.length);
			}
			return;
		}
		if (e.key === "Tab" && open && items.length > 0) {
			const picked = items[activeIndex];
			if (picked) {
				e.preventDefault();
				const nextText =
					picked.kind === "directory" && !picked.displayPath.endsWith("/")
						? `${picked.displayPath}/`
						: picked.displayPath;
				changeDraft(nextText);
				if (picked.kind === "directory") {
					executeSearch(nextText, true);
				}
			}
			return;
		}
		if (e.key === "Enter" && open && items.length > 0) {
			const picked = items[activeIndex];
			if (picked && (picked.displayPath === value.trim() || value.trim() !== picked.path)) {
				e.preventDefault();
				chooseCandidate(picked);
			}
		}
	};

	const handleSubmit = (e: FormEvent) => {
		e.preventDefault();
		const trimmed = value.trim();
		if (!trimmed) return;
		setOpen(false);
		cancelPending();
		// A direct open uses the current target machine, independent of any previous query.
		onOpenFile(trimmed, machine);
	};

	return (
		<div className={styles.typeaheadWrap} ref={containerRef}>
			<form className={styles.pathBar} onSubmit={handleSubmit}>
				<div className={styles.inputShell}>
					<span aria-hidden="true" className={styles.inputIcon}>
						<SearchIcon />
					</span>
					<input
						aria-activedescendant={showList && items[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined}
						aria-autocomplete="list"
						aria-controls={showList ? listboxId : undefined}
						aria-expanded={showList}
						aria-label={placeholder}
						autoComplete="off"
						className={styles.pathInput}
						data-workspace-finder-input=""
						onBlur={(e) => {
							if (!containerRef.current?.contains(e.relatedTarget as Node | null)) {
								setOpen(false);
								cancelPending();
							}
						}}
						onChange={(e) => handleInputChange(e.target.value)}
						onFocus={() => {
							setOpen(true);
							executeSearch(value, true);
						}}
						onKeyDown={handleKeyDown}
						placeholder={placeholder}
						role="combobox"
						spellCheck={false}
						value={value}
					/>
				</div>
				<span data-workspace-finder-open="" style={{ display: "contents" }}>
					<Button density="compact" disabled={!value.trim()} hierarchy="secondary" type="submit">
						{openLabel}
					</Button>
				</span>
			</form>

			{showList ? (
				<div className={styles.dropdown} data-workspace-finder-list="" id={listboxId} role="listbox" tabIndex={-1}>
					{items.length === 0 ? (
						<div className={styles.dropdownEmpty}>{noMatchesLabel}</div>
					) : (
						items.map((item, idx) => {
							const active = idx === activeIndex;
							const segments = splitHighlightedLabel(item.displayPath, item.marks);
							return (
								<div
									aria-selected={active}
									className={active ? `${styles.option} ${styles.optionActive}` : styles.option}
									data-workspace-finder-option={item.displayPath}
									id={`${listboxId}-opt-${idx}`}
									key={item.path}
									onMouseDown={(e) => {
										e.preventDefault();
										chooseCandidate(item);
									}}
									onMouseEnter={() => setActiveIndex(idx)}
									role="option"
									tabIndex={-1}
								>
									<span
										aria-hidden="true"
										className={
											item.kind === "directory"
												? `${styles.optionIcon} ${styles.optionFolderIcon}`
												: styles.optionIcon
										}
									>
										{item.kind === "directory" ? <FolderIcon /> : <DescriptionIcon />}
									</span>
									<span className={styles.optionLabel}>
										{segments.map((seg) =>
											seg.highlighted ? (
												<mark className={styles.matchMark} key={seg.start}>
													{seg.text}
												</mark>
											) : (
												<span key={seg.start}>{seg.text}</span>
											),
										)}
									</span>
									{item.kind === "directory" ? <span className={styles.optionMeta}>folder</span> : null}
								</div>
							);
						})
					)}
				</div>
			) : null}
		</div>
	);
}
