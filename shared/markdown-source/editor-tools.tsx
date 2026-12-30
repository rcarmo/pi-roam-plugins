import { Button, IconButton, Stack } from "@earendil-works/elanor-react";
import { SearchIcon } from "@earendil-works/pi-roam/v1/web";
import styles from "./editor-tools.module.css";
export function EditorTools({
	owner,
	t,
	lineWrap,
	vimMode,
	toggleWrap,
	toggleVim,
	findLabel,
	onFind,
}: {
	readonly owner: "editor" | "flint";
	readonly t: (
		key: "wrapToggleTitle" | "wrapToggleLabel" | "vimToggleTitle" | "vimToggleLabel" | "searchButton",
	) => string;
	readonly lineWrap: boolean;
	readonly vimMode: boolean;
	readonly toggleWrap: () => void;
	readonly toggleVim: () => void;
	readonly findLabel?: string | undefined;
	readonly onFind: () => void;
}) {
	return (
		<Stack direction="row" gap="xSmall" align="center" wrap="wrap" className={styles.headTools}>
			<Button
				density="compact"
				hierarchy={lineWrap ? "secondary" : "tertiary"}
				className={styles.preference}
				aria-pressed={lineWrap}
				{...{ [`data-${owner}-toggle-wrap`]: "" }}
				onClick={toggleWrap}
				title={t("wrapToggleTitle")}
			>
				{t("wrapToggleLabel")}
			</Button>
			<Button
				density="compact"
				hierarchy={vimMode ? "secondary" : "tertiary"}
				className={styles.preference}
				aria-pressed={vimMode}
				{...{ [`data-${owner}-toggle-vim`]: "" }}
				data-editor-vim-badge={owner === "editor" && vimMode ? "" : undefined}
				onClick={toggleVim}
				title={t("vimToggleTitle")}
			>
				{t("vimToggleLabel")}
			</Button>
			<IconButton
				{...{ [`data-${owner}-find`]: "" }}
				density="compact"
				hierarchy="tertiary"
				aria-label={findLabel ?? t("searchButton")}
				title={findLabel ?? t("searchButton")}
				onClick={onFind}
			>
				<SearchIcon />
			</IconButton>
		</Stack>
	);
}
