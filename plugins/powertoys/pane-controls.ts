// Desktop pane-bar quick controls (`Zoom / Restore`, `Split right`, `Split down`, and directional
// `Move pane`) + `Shift+Mod+Enter` zoom toggle for `rcarmo.powertoys`.
// Operates cleanly over `pi.layout`'s native `[data-pane-layout][data-form="split"]` DOM and
// `commandsAt` / `runCommand` (`@earendil-works/pi-roam/v1/web/kit`), removing all injected controls
// immediately when disabled in `Your preferences -> PowerToys`.

import { commandsAt, runCommand } from "@earendil-works/pi-roam/v1/web/kit";
import { changesSubtree } from "../../shared/dom-observer/changes.ts";
import { isShiftModEnter, LAYOUT_COMMANDS, type PaneMoveDirection } from "./pane-controls-math.ts";

export { isShiftModEnter, LAYOUT_COMMANDS, type PaneMoveDirection } from "./pane-controls-math.ts";

export interface PaneControlsLabels {
	readonly zoomPane: string;
	readonly restorePane: string;
	readonly restoreBadge: string;
	readonly splitRight: string;
	readonly splitDown: string;
	readonly moveLeft: string;
	readonly moveRight: string;
	readonly moveUp: string;
	readonly moveDown: string;
}

const DIRECTIONS: readonly PaneMoveDirection[] = ["left", "right", "up", "down"];

function createSvgIcon(doc: Document, paths: readonly string[]): SVGSVGElement {
	const ns = "http://www.w3.org/2000/svg";
	const svg = doc.createElementNS(ns, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("width", "14");
	svg.setAttribute("height", "14");
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "1.5");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("aria-hidden", "true");
	for (const d of paths) {
		const p = doc.createElementNS(ns, "path");
		p.setAttribute("d", d);
		svg.appendChild(p);
	}
	return svg;
}

function invokeLayoutCommandAt(anchor: Element | null, commandId: string): boolean {
	const handled = commandsAt(anchor).find((entry) => entry.command === commandId);
	if (!handled) return false;
	runCommand(commandId, () => handled.handler.run(undefined), undefined);
	return true;
}

function focusBandIfNeededAndRun(bandEl: HTMLElement, layoutEl: HTMLElement, commandId: string): void {
	const activePaneEl =
		bandEl.querySelector<HTMLElement>("[data-pane-tab][data-active] button") ??
		bandEl.querySelector<HTMLElement>("[data-pane-tab] button");
	const activeTabSpan =
		bandEl.querySelector<HTMLElement>("[data-pane-tab][data-active]") ??
		bandEl.querySelector<HTMLElement>("[data-pane-tab]");
	const paneId = activeTabSpan?.getAttribute("data-pane-tab");
	const bodyEl = paneId
		? Array.from(layoutEl.querySelectorAll<HTMLElement>("[data-pane-body][data-pane]")).find(
				(el) => el.dataset.pane === paneId && el.closest("[data-pane-layout]") === layoutEl,
			)
		: undefined;

	if (!bandEl.hasAttribute("data-focused") && activePaneEl) {
		activePaneEl.click();
		queueMicrotask(() => {
			const target = bodyEl ?? activePaneEl;
			invokeLayoutCommandAt(target, commandId);
		});
		return;
	}

	const target = bodyEl ?? activePaneEl ?? layoutEl;
	invokeLayoutCommandAt(target, commandId);
}

const PANE_STRUCTURE = "[data-pane-layout], [data-pane-group], [data-pane-tabs], [data-pane-tab], [data-zoomed]";

function affectsPaneControls(record: MutationRecord): boolean {
	if (record.type === "childList") return changesSubtree(record, PANE_STRUCTURE);
	const target = record.target;
	if (!(target instanceof Element)) return false;
	switch (record.attributeName) {
		case "data-focused":
			return target.hasAttribute("data-pane-tabs");
		case "data-active":
			return target.hasAttribute("data-pane-tab");
		case "data-form":
			return target.hasAttribute("data-pane-layout");
		case "data-zoomed":
			return target.matches("[data-pane-group], [data-pane-layout] > *");
		default:
			return true;
	}
}

const activePaneControlRoots = new WeakSet<HTMLElement>();

export function mountPaneControlsController(root: HTMLElement, labels: PaneControlsLabels): () => void {
	if (activePaneControlRoots.has(root)) return () => {};
	activePaneControlRoots.add(root);
	const doc = root.ownerDocument;
	let raf = 0;

	const syncAll = () => {
		raf = 0;
		const layouts = Array.from(root.querySelectorAll<HTMLElement>('[data-pane-layout][data-form="split"]'));
		const bands = layouts.length ? Array.from(doc.querySelectorAll<HTMLElement>("[data-pane-tabs]")) : [];
		const seenContainers = new Set<HTMLElement>();

		for (const layout of layouts) {
			const ownGroups = Array.from(layout.querySelectorAll<HTMLElement>("[data-pane-group]")).filter(
				(g) => g.closest("[data-pane-layout]") === layout,
			);
			const anyZoomed =
				layout.querySelector(":scope > [data-zoomed]") !== null ||
				ownGroups.some((g) => g.hasAttribute("data-zoomed"));
			const multiGroup = ownGroups.length >= 2 || anyZoomed;

			const ownBands = bands.filter((band) => {
				const enclosingLayout = band.closest("[data-pane-layout]");
				if (enclosingLayout) return enclosingLayout === layout;
				// Top-bar portalled band: match by its first `[data-pane-tab]` belonging to one of `ownGroups`.
				const firstTab = band.querySelector<HTMLElement>("[data-pane-tab]")?.getAttribute("data-pane-tab");
				if (!firstTab) return false;
				return ownGroups.some((g) => g.querySelector(`[data-pane-tab="${CSS.escape(firstTab)}"]`) !== null);
			});

			for (const band of ownBands) {
				const tabCount = band.querySelectorAll("[data-pane-tab]").length;
				const groupEl = band.closest<HTMLElement>("[data-pane-group]");
				const isZoomed = groupEl ? groupEl.hasAttribute("data-zoomed") : anyZoomed;
				const isFocusedBand = band.hasAttribute("data-focused");

				const probeEl =
					(isFocusedBand ? doc.activeElement : null) ??
					band.querySelector<HTMLElement>("[data-pane-tab]") ??
					layout;
				const availableCommands = isFocusedBand
					? new Set(commandsAt(probeEl).map((c) => c.command))
					: new Set<string>();

				const showZoom = multiGroup;
				const showSplit = tabCount >= 2;
				const availableMoves = isFocusedBand
					? DIRECTIONS.filter((d) => availableCommands.has(LAYOUT_COMMANDS.move[d]))
					: [];

				if (!showZoom && !showSplit && availableMoves.length === 0) {
					band.querySelector(":scope > [data-powertoys-pane-controls]")?.remove();
					continue;
				}

				let bar = band.querySelector<HTMLSpanElement>(":scope > [data-powertoys-pane-controls]");
				if (!bar) {
					bar = doc.createElement("span");
					bar.className = "rcarmo-pt-pane-controls";
					bar.setAttribute("data-powertoys-pane-controls", "");
					const menuTrigger = band.querySelector(":scope > [data-pane-group-menu]");
					if (menuTrigger) {
						band.insertBefore(bar, menuTrigger);
					} else {
						band.appendChild(bar);
					}
				}
				seenContainers.add(bar);

				const sig = `${showZoom ? (isZoomed ? "Z1" : "Z0") : ""}|${showSplit ? "S" : ""}|${availableMoves.join(",")}`;
				if (bar.dataset.ptSig === sig) continue;
				bar.dataset.ptSig = sig;
				bar.replaceChildren();

				if (showSplit) {
					const splitRightBtn = doc.createElement("button");
					splitRightBtn.type = "button";
					splitRightBtn.className = "rcarmo-pt-pane-btn";
					splitRightBtn.setAttribute("data-powertoys-split-right", "");
					splitRightBtn.title = labels.splitRight;
					splitRightBtn.setAttribute("aria-label", labels.splitRight);
					splitRightBtn.appendChild(createSvgIcon(doc, ["M2.5 3h11v10h-11z", "M8.5 3v10"]));
					splitRightBtn.addEventListener("click", (ev) => {
						ev.stopPropagation();
						focusBandIfNeededAndRun(band, layout, LAYOUT_COMMANDS.splitRight);
					});

					const splitDownBtn = doc.createElement("button");
					splitDownBtn.type = "button";
					splitDownBtn.className = "rcarmo-pt-pane-btn";
					splitDownBtn.setAttribute("data-powertoys-split-down", "");
					splitDownBtn.title = labels.splitDown;
					splitDownBtn.setAttribute("aria-label", labels.splitDown);
					splitDownBtn.appendChild(createSvgIcon(doc, ["M2.5 3h11v10h-11z", "M2.5 8h11"]));
					splitDownBtn.addEventListener("click", (ev) => {
						ev.stopPropagation();
						focusBandIfNeededAndRun(band, layout, LAYOUT_COMMANDS.splitDown);
					});

					bar.append(splitRightBtn, splitDownBtn);
				}

				for (const dir of availableMoves) {
					const moveBtn = doc.createElement("button");
					moveBtn.type = "button";
					moveBtn.className = "rcarmo-pt-pane-btn";
					moveBtn.setAttribute(`data-powertoys-move-${dir}`, "");
					const dirLabel =
						dir === "left"
							? labels.moveLeft
							: dir === "right"
								? labels.moveRight
								: dir === "up"
									? labels.moveUp
									: labels.moveDown;
					moveBtn.title = dirLabel;
					moveBtn.setAttribute("aria-label", dirLabel);
					const arrowPath =
						dir === "left"
							? ["M12.5 8h-9", "M7 4.5L3.5 8 7 11.5"]
							: dir === "right"
								? ["M3.5 8h9", "M9 4.5L12.5 8 9 11.5"]
								: dir === "up"
									? ["M8 12.5v-9", "M4.5 7L8 3.5 11.5 7"]
									: ["M8 3.5v9", "M4.5 9L8 12.5 11.5 9"];
					moveBtn.appendChild(createSvgIcon(doc, arrowPath));
					moveBtn.addEventListener("click", (ev) => {
						ev.stopPropagation();
						focusBandIfNeededAndRun(band, layout, LAYOUT_COMMANDS.move[dir]);
					});
					bar.appendChild(moveBtn);
				}

				if (showZoom) {
					const zoomBtn = doc.createElement("button");
					zoomBtn.type = "button";
					zoomBtn.className = isZoomed ? "rcarmo-pt-pane-btn rcarmo-pt-pane-btn-restore" : "rcarmo-pt-pane-btn";
					zoomBtn.setAttribute("data-powertoys-pane-zoom", "");
					zoomBtn.setAttribute("aria-pressed", String(isZoomed));
					const zLabel = isZoomed ? labels.restorePane : labels.zoomPane;
					zoomBtn.title = zLabel;
					zoomBtn.setAttribute("aria-label", zLabel);
					zoomBtn.appendChild(
						createSvgIcon(
							doc,
							isZoomed
								? ["M6 2.5v3.5H2.5", "M10 2.5v3.5h3.5", "M6 13.5V10H2.5", "M10 13.5V10h3.5"]
								: ["M2.5 6V2.5H6", "M13.5 6V2.5H10", "M2.5 10v3.5H6", "M13.5 10v3.5H10"],
						),
					);
					if (isZoomed) {
						const txt = doc.createElement("span");
						txt.className = "rcarmo-pt-restore-label";
						txt.textContent = labels.restoreBadge;
						zoomBtn.appendChild(txt);
					}
					zoomBtn.addEventListener("click", (ev) => {
						ev.stopPropagation();
						focusBandIfNeededAndRun(band, layout, LAYOUT_COMMANDS.zoom);
					});
					bar.appendChild(zoomBtn);
				}
			}
		}

		for (const stale of doc.querySelectorAll<HTMLElement>("[data-powertoys-pane-controls]")) {
			if (!seenContainers.has(stale)) {
				stale.remove();
			}
		}
	};

	const schedule = () => {
		if (raf === 0 && doc.defaultView) {
			raf = doc.defaultView.requestAnimationFrame(syncAll);
		}
	};

	const onKeyDown = (ev: KeyboardEvent) => {
		if (!isShiftModEnter(ev)) return;
		const target = (ev.target as Element | null) ?? doc.activeElement;
		if (invokeLayoutCommandAt(target, LAYOUT_COMMANDS.zoom)) {
			ev.preventDefault();
			ev.stopPropagation();
			schedule();
		}
	};

	syncAll();
	const observer = new MutationObserver((records) => {
		if (!raf && records.some(affectsPaneControls)) schedule();
	});
	observer.observe(root, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: [
			"data-focused",
			"data-zoomed",
			"data-form",
			"data-active",
			"data-pane-layout",
			"data-pane-group",
			"data-pane-tabs",
			"data-pane-tab",
		],
	});
	doc.addEventListener("focusin", schedule);
	doc.defaultView?.addEventListener("keydown", onKeyDown, true);

	return () => {
		activePaneControlRoots.delete(root);
		observer.disconnect();
		doc.removeEventListener("focusin", schedule);
		doc.defaultView?.removeEventListener("keydown", onKeyDown, true);
		if (raf !== 0 && doc.defaultView) {
			doc.defaultView.cancelAnimationFrame(raf);
		}
		for (const el of doc.querySelectorAll("[data-powertoys-pane-controls]")) {
			el.remove();
		}
	};
}
