import { Button, IconButton, Search } from "@earendil-works/elanor-react";
import { CloseSmallIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useRef } from "react";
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
		// biome-ignore lint/a11y/useSemanticElements: this is a group of viewer actions, not a form fieldset.
		<div aria-label={t("zoomControls")} className={styles.toolbarGroup} role="group">
			<IconButton
				aria-label={t("zoomOut")}
				onClick={() => onScaleChange(Math.max(minScale, Number((scale / ZOOM_STEP).toFixed(2))))}
				title={t("zoomOut")}
			>
				<span aria-hidden="true">−</span>
			</IconButton>
			<span className={styles.zoomLabel}>{Math.round(scale * 100)}%</span>
			<IconButton
				aria-label={t("zoomIn")}
				onClick={() => onScaleChange(Math.min(maxScale, Number((scale * ZOOM_STEP).toFixed(2))))}
				title={t("zoomIn")}
			>
				<span aria-hidden="true">+</span>
			</IconButton>
			<Button aria-label={t("zoomFitLabel")} density="compact" onClick={onFit}>
				{t("zoomFit")}
			</Button>
			{showReset ? (
				<Button aria-label={t("zoomResetLabel")} density="compact" onClick={() => onScaleChange(1)}>
					{t("zoomReset")}
				</Button>
			) : null}
		</div>
	);
}
