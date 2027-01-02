import { IconButton, Search } from "@earendil-works/elanor-react";
import { CloseSmallIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useRef } from "react";
import { ZoomStrip } from "../../shared/navigation-controls/zoom-strip.tsx";
import { messages } from "./messages.ts";
import styles from "./office.module.css";

export function OfficeFind({
	value,
	onChange,
}: {
	readonly value: string;
	readonly onChange: (value: string) => void;
}) {
	const { t } = useMessages(messages);
	const inputRef = useRef<HTMLInputElement>(null);
	const clear = () => {
		onChange("");
		inputRef.current?.focus();
	};

	// Use Elanor Search directly so long document or cell queries are not truncated.
	return (
		<Search
			aria-label={t("searchPlaceholder")}
			density="compact"
			endAdornment={
				value ? (
					<IconButton aria-label={t("clearSearch")} onClick={clear} title={t("clearSearch")}>
						<CloseSmallIcon />
					</IconButton>
				) : null
			}
			onKeyDown={(event) => {
				if (event.key === "Escape" && value && !event.nativeEvent.isComposing && !event.defaultPrevented) {
					event.preventDefault();
					event.stopPropagation();
					clear();
				}
			}}
			onValueChange={onChange}
			placeholder={t("searchPlaceholder")}
			ref={inputRef}
			rootClassName={styles.searchField}
			value={value}
		/>
	);
}

const ZOOM_STEP = 1.15;

export function OfficeZoom({
	scale,
	minScale,
	maxScale,
	onScaleChange,
	onFit,
	showReset = false,
}: {
	readonly scale: number;
	readonly minScale: number;
	readonly maxScale: number;
	readonly onScaleChange: (scale: number) => void;
	readonly onFit: () => void;
	readonly showReset?: boolean;
}) {
	const { t } = useMessages(messages);
	return (
		<ZoomStrip
			canZoomIn={scale < maxScale}
			canZoomOut={scale > minScale}
			focusableAtBounds
			value={`${Math.round(scale * 100)}%`}
			labels={{
				group: t("zoomControls"),
				zoomOut: t("zoomOut"),
				zoomIn: t("zoomIn"),
				fit: t("zoomFit"),
				fitLabel: t("zoomFitLabel"),
				reset: t("zoomResetLabel"),
				resetText: t("zoomReset"),
			}}
			onStep={(dir) =>
				onScaleChange(Math.max(minScale, Math.min(maxScale, Number((scale * ZOOM_STEP ** dir).toFixed(2)))))
			}
			onFit={onFit}
			onReset={showReset ? () => onScaleChange(1) : undefined}
		/>
	);
}
