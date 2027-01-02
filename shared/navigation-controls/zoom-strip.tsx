import { Button, IconButton, Tooltip } from "@earendil-works/elanor-react";
import type { ReactElement, ReactNode } from "react";
import styles from "./navigation-controls.module.css";

export interface ZoomStripLabels {
	readonly group: string;
	readonly zoomIn: string;
	readonly zoomOut: string;
	readonly fit: string;
	readonly fitLabel?: string;
	readonly resetText?: string;
	readonly fitSelection?: string;
	readonly reset?: string;
}

/** Keep the actual button as the trigger so keyboard focus and the accessible name stay on it. */
export function NavigationHint({
	label,
	keys,
	children,
}: {
	label: string;
	keys?: string | undefined;
	children: ReactElement<Record<string, unknown>>;
}) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger render={children} />
			<Tooltip.Portal>
				<Tooltip.Positioner side="top">
					<Tooltip.Popup>
						{label}
						{keys && <kbd className={styles.keys}>{keys}</kbd>}
					</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

/** The consumer owns scale steps, rounding, keyboard bindings and the meaning of Fit. */
export function ZoomStrip({
	value,
	labels,
	onStep,
	onFit,
	onReset,
	onFitSelection,
	grid,
	canZoomIn = true,
	canZoomOut = true,
	focusableAtBounds = false,
}: {
	readonly value: string;
	readonly labels: ZoomStripLabels;
	readonly onStep: (direction: -1 | 1) => void;
	readonly onFit: () => void;
	readonly onReset?: () => void;
	readonly onFitSelection?: () => void;
	/** Floating canvas: supply domain actions and the actual local shortcut labels. */
	readonly grid?: { readonly actions: ReactNode; readonly keys: Record<"in" | "out" | "fit" | "reset", string> };
	readonly canZoomIn?: boolean;
	readonly canZoomOut?: boolean;
	/** Keep compact zoom buttons focused when a step reaches a bound. */
	readonly focusableAtBounds?: boolean;
}) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: this is a group of viewer actions, not a form.
		<div
			aria-label={labels.group}
			className={grid ? styles.grid : styles.strip}
			data-canvas-navigation=""
			role="group"
		>
			{grid?.actions}
			<NavigationHint label={labels.zoomOut} keys={grid?.keys.out}>
				{grid ? (
					<button
						className={styles.step}
						aria-label={labels.zoomOut}
						disabled={!canZoomOut}
						onClick={() => onStep(-1)}
						type="button"
					>
						−
					</button>
				) : (
					<IconButton
						aria-label={labels.zoomOut}
						disabled={!canZoomOut}
						focusableWhenDisabled={focusableAtBounds}
						onClick={() => onStep(-1)}
					>
						<span aria-hidden="true">−</span>
					</IconButton>
				)}
			</NavigationHint>
			{onReset && labels.reset && !labels.resetText ? (
				<NavigationHint label={labels.reset} keys={grid?.keys.reset}>
					{grid ? (
						<button type="button" className={styles.percent} aria-label={labels.reset} onClick={onReset}>
							{value}
						</button>
					) : (
						<Button aria-label={labels.reset} density="compact" hierarchy="tertiary" onClick={onReset}>
							{value}
						</Button>
					)}
				</NavigationHint>
			) : (
				<output className={styles.value}>{value}</output>
			)}
			<NavigationHint label={labels.zoomIn} keys={grid?.keys.in}>
				{grid ? (
					<button
						className={styles.step}
						aria-label={labels.zoomIn}
						disabled={!canZoomIn}
						onClick={() => onStep(1)}
						type="button"
					>
						+
					</button>
				) : (
					<IconButton
						aria-label={labels.zoomIn}
						disabled={!canZoomIn}
						focusableWhenDisabled={focusableAtBounds}
						onClick={() => onStep(1)}
					>
						<span aria-hidden="true">+</span>
					</IconButton>
				)}
			</NavigationHint>
			<NavigationHint label={labels.fitLabel ?? labels.fit} keys={grid?.keys.fit}>
				{grid ? (
					<button type="button" className={styles.percent} aria-label={labels.fitLabel} onClick={onFit}>
						{labels.fit}
					</button>
				) : (
					<Button aria-label={labels.fitLabel} density="compact" hierarchy="tertiary" onClick={onFit}>
						{labels.fit}
					</Button>
				)}
			</NavigationHint>
			{onReset && labels.resetText && labels.reset && (
				<Button aria-label={labels.reset} density="compact" hierarchy="tertiary" onClick={onReset}>
					{labels.resetText}
				</Button>
			)}
			{labels.fitSelection && (
				<Button
					density="compact"
					disabled={onFitSelection === undefined}
					hierarchy="tertiary"
					onClick={onFitSelection}
				>
					{labels.fitSelection}
				</Button>
			)}
		</div>
	);
}
