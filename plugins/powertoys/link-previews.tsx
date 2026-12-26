import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { useHeld } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type LinkPreview, LinkPreviewsPreference, LocalImagesPreference, PowertoysLinkPreviews } from "./contract.ts";
import styles from "./link-previews.module.css";
import { LocalFiles, localPaths } from "./local-images.tsx";
import { PreviewTooltip } from "./preview-tooltip.tsx";
import { previewUrl } from "./preview-url.ts";

// Pi has a replaceable answer footer, but no equivalent for ordinary people's messages.
// Share one read-only row observer without replacing either renderer or its copy actions.
const ROW = '[data-transcript-user="own"], [data-transcript-user="person"], [data-transcript-answer="final"]';
const MAX_LINKS = 3;
const EMPTY = [] as const;

export function rowLinks(row: Element): string[] {
	const links = new Set<string>();
	function add(raw: string) {
		const url = previewUrl(raw);
		if (url && url.hostname !== window.location.hostname) links.add(url.href);
	}
	if (
		!row.matches(ROW) ||
		!row.closest("[data-transcript]") ||
		row.matches("[data-pending]") ||
		row.querySelector("[data-transcript-note]")
	)
		return [];
	if (row.hasAttribute("data-transcript-answer")) {
		if (!row.querySelector("[data-transcript-answer-foot]")) return [];
		for (const a of row.querySelectorAll("[data-transcript-markdown] a[href]")) {
			if (!a.closest("pre,code,blockquote,[data-transcript-handover]")) add(a.getAttribute("href") ?? "");
			if (links.size === MAX_LINKS) break;
		}
	} else {
		// SaidText is plain text (including Markdown image syntax); quotes and mentions are separate nodes.
		for (const paragraph of row.querySelectorAll("p")) {
			if (paragraph.closest("[data-transcript-quoted],[data-transcript-drawn],[data-transcript-agent-output]"))
				continue;
			const text = Array.from(paragraph.childNodes, (n) => (n.nodeType === 3 ? n.textContent : " "))
				.join("")
				.slice(0, 65536);
			const prose = text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`]*(?:`|$)/g, " ");
			for (const [raw] of prose.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
				let url = raw.replace(/[.,;:!?\]}]+$/, "");
				if (url.endsWith(")") && url.split(")").length > url.split("(").length) url = url.slice(0, -1);
				add(url);
				if (links.size === MAX_LINKS) return [...links];
			}
		}
	}
	return [...links];
}

type Target = { row: Element; id: number; links: string[]; files: HTMLButtonElement[]; height?: number };
// Discover only newly mounted rows and rescan changed ones (virtualisation, edited messages and completed answers).
function watchRows(update: (targets: Target[]) => void, remote: boolean, local: boolean) {
	const tracked = new Map<Element, Target>();
	const visible = new Set<Element>();
	let serial = 0;
	let changed = false;
	function flush() {
		if (changed)
			update([...tracked.values()].filter((target) => target.height || target.links.length || target.files.length));
		changed = false;
	}
	function scan(row: Element) {
		const previous = tracked.get(row);
		if (!previous || !visible.has(row)) return;
		const links = remote ? rowLinks(row) : [];
		const files = local ? localPaths(row) : [];
		if (!previous.height && previous.links.join("\n") === links.join("\n") && !files.length && !previous.files.length)
			return;
		tracked.set(row, { row, id: previous.id, links, files });
		changed = true;
	}
	const intersection =
		typeof IntersectionObserver === "undefined"
			? undefined
			: new IntersectionObserver((entries) => {
					for (const { target, isIntersecting } of entries) {
						if (!tracked.has(target)) continue;
						if (isIntersecting) {
							visible.add(target);
							scan(target);
						} else {
							visible.delete(target);
							// Retain the measured row height to avoid scroll jumps, not the file bytes or holds.
							const old = tracked.get(target);
							if (old && (old.links.length || old.files.length)) {
								const group = target.querySelector<HTMLElement>(":scope > [data-powertoys-previews]");
								tracked.set(target, {
									row: target,
									id: old.id,
									links: [],
									files: [],
									height: group?.offsetHeight ?? 0,
								});
								changed = true;
							}
						}
					}
					flush();
				});
	function watch(row: Element) {
		if (tracked.has(row) || !row.closest("[data-transcript]")) return;
		tracked.set(row, { row, id: serial++, links: [], files: [] });
		if (intersection) intersection.observe(row);
		else {
			visible.add(row);
			scan(row);
		}
	}
	const observer = new MutationObserver((records) => {
		const dirty = new Set<Element>();
		for (const record of records) {
			const target = record.target instanceof Element ? record.target : record.target.parentElement;
			if (target?.closest("[data-powertoys-previews]")) continue;
			if (
				record.type === "childList" &&
				[...record.addedNodes, ...record.removedNodes].every(
					(node) => node instanceof Element && node.matches("[data-powertoys-previews]"),
				)
			)
				continue;
			const row = target?.closest(ROW);
			if (row) {
				watch(row);
				dirty.add(row);
			}
			for (const node of record.addedNodes) {
				if (!(node instanceof Element)) continue;
				if (node.matches(ROW)) watch(node);
				for (const child of node.querySelectorAll(ROW)) watch(child);
			}
		}
		if (records.some((record) => record.removedNodes.length || record.type === "attributes"))
			for (const row of tracked.keys()) {
				if (row.isConnected && row.matches(ROW) && row.closest("[data-transcript]")) continue;
				intersection?.unobserve(row);
				visible.delete(row);
				tracked.delete(row);
				changed = true;
			}
		for (const row of dirty) scan(row);
		flush();
	});
	observer.observe(document.body, {
		subtree: true,
		childList: true,
		characterData: true,
		attributeFilter: ["href", "data-pending", "data-transcript-answer", "data-transcript-user"],
	});
	for (const row of document.querySelectorAll(ROW)) watch(row);
	flush();
	return () => {
		observer.disconnect();
		intersection?.disconnect();
		tracked.clear();
		visible.clear();
	};
}

// Several page roots can briefly share one document. Keep exactly one observer and
// one portal per row, transferring ownership if that root unmounts first.
const roots = new Set<() => void>();
export function LinkPreviews({ owner }: { owner: boolean }) {
	const [active, setActive] = useState(false);
	useEffect(() => {
		const claim = () => setActive(true);
		roots.add(claim);
		setActive(roots.size === 1);
		return () => {
			const first = roots.values().next().value === claim;
			roots.delete(claim);
			if (first) roots.values().next().value?.();
		};
	}, []);
	return active ? <PreviewPreferences owner={owner} /> : null;
}
function PreviewPreferences({ owner }: { owner: boolean }) {
	const [enabled] = usePreference(LinkPreviewsPreference);
	const [local] = usePreference(LocalImagesPreference);
	const remote = owner && enabled;
	useEffect(() => {
		if (!local) return;
		const root = document.documentElement;
		root.dataset.powertoysLocalImages = "";
		return () => {
			delete root.dataset.powertoysLocalImages;
		};
	}, [local]);
	return remote || local ? <ActivePreviews key={`${remote}:${local}`} remote={remote} local={local} /> : null;
}

function ActivePreviews({ remote, local }: { remote: boolean; local: boolean }) {
	const hold = useHeld(PowertoysLinkPreviews, remote ? {} : undefined, EMPTY);
	const client = hold.kind === "ready" ? hold.held.plain : undefined;
	const [targets, setTargets] = useState<Target[]>([]);
	useEffect(() => watchRows(setTargets, remote, local), [remote, local]);
	const [results, setResults] = useState(new Map<string, LinkPreview | null>());
	const current = useRef(results);
	useEffect(() => {
		if (!client) return;
		const controller = new AbortController();
		const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
		const wanted = new Set(targets.flatMap(({ links }) => links));
		current.current = new Map([...current.current].filter(([key]) => wanted.has(key)));
		setResults(current.current);
		const waiting = [...wanted].filter((key) => !current.current.has(key));
		async function run() {
			while (client && !controller.signal.aborted) {
				const url = waiting.shift();
				if (!url) break;
				const result = await client.read({ url }, ctx).catch(() => null);
				if (!controller.signal.aborted) {
					current.current = new Map(current.current).set(url, result);
					setResults(current.current);
				}
			}
		}
		void run();
		void run();
		return () => controller.abort();
	}, [client, targets]);
	return targets.map(({ row, id, links, files, height }) =>
		createPortal(
			<div
				data-powertoys-previews=""
				className={styles.group}
				style={height ? { height, display: "block" } : undefined}
			>
				{files.length ? <LocalFiles row={row} files={files} /> : null}
				{links.map((url) => {
					const preview = results.get(url);
					return preview ? <LinkCard key={url} url={url} preview={preview} /> : null;
				})}
			</div>,
			row,
			id,
		),
	);
}

export function LinkCard({ url, preview }: { url: string; preview: LinkPreview }) {
	const host = new URL(url).hostname;
	const hasImage = preview.image !== null && /^data:image\/(png|jpeg|webp);base64,/.test(preview.image);
	const cover = hasImage && preview.cover;
	return (
		<PreviewTooltip
			description={preview.description}
			image={hasImage ? preview.imageMetadata : undefined}
			title={preview.title || host}
			trigger={
				<a
					className={cover ? `${styles.card} ${styles.coverCard}` : styles.card}
					href={url}
					rel="noopener noreferrer"
					target="_blank"
					referrerPolicy="no-referrer"
				>
					{hasImage ? (
						<img
							className={cover ? styles.coverImage : styles.thumbnail}
							src={preview.image ?? undefined}
							alt=""
							decoding="async"
							onError={(e) => {
								e.currentTarget.hidden = true;
							}}
						/>
					) : null}
					<span className={styles.body}>
						<span className={styles.host}>{host}</span>
						{preview.title ? <strong dir="auto">{preview.title}</strong> : null}
						{preview.description ? <span dir="auto">{preview.description}</span> : null}
					</span>
				</a>
			}
			url={url}
		/>
	);
}
