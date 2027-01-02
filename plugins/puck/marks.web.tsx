import {
	AddIcon,
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	ChatBubbleIcon,
	CheckIcon,
	ChevronRightIcon,
	ComputerIcon,
	DeleteIcon,
	DownloadIcon,
	EditIcon,
	ExpandMoreIcon,
	FolderOpenIcon,
	ImageIcon,
	InfoIcon,
	LayersIcon,
	LockIcon,
	MoreHorizIcon,
	RedoIcon,
	RefreshIcon,
	SettingsIcon,
	TitleIcon,
	UndoIcon,
	UploadFileIcon,
	VisibilityIcon,
	VisibilityOffIcon,
	WarningIcon,
} from "@earendil-works/pi-roam/v1/web";
import type { Block, VisualProps } from "./model.ts";
import type { RecipeId } from "./recipes.ts";

const glyphs = {
	select: "M4 2 L16 11 H10 L8 17 Z",
	pan: "M6 11V5a1 1 0 0 1 2 0v4-6a1 1 0 0 1 2 0v6-5a1 1 0 0 1 2 0v5-2a1 1 0 0 1 2 0v5a4 4 0 0 1-4 4H9l-5-5a1 1 0 0 1 1.4-1.4L6 11Z",
	paste: "M8 3H4v14h12V3h-4 M7 2h6v4H7z M7 11h6",
	outline: "M3 3h14v14H3z",
	phone: "M6 2h8v16H6z M9 16h2",
	tablet: "M4 2h12v16H4z M9 16h2",
	text: "M3 4h14 M3 8h14 M3 12h14 M3 16h8",
	ellipse: "M10 3a7 7 0 1 1 0 14 7 7 0 1 1 0-14z",
	divider: "M3 10h14",
	button: "M3 6h14v8H3z M7 10h6",
	input: "M3 6h14v8H3z M6 8v4",
	switch: "M5 7h10a3 3 0 0 1 0 6H5a3 3 0 0 1 0-6z M12 7v6",
	checkbox: "M4 4h12v12H4z m3 6 2 2 4-4",
	trend: "M3 15l4-5 3 2 6-7",
	target: "M3 6h14v8H3z m8 3 2 2 2-2",
	zoom: "M3 10h4 M9 10h2 M13 10h4 M15 8v4",
	group: "M2 5h11v11H2z M7 2h11v11 M7 5V2 M13 13h5",
	ungroup: "M2 2h7v7H2z M11 11h7v7h-7z M12 4h4v4 M4 12v4h4",
	frame: "M3 3h14v14H3z M3 7h14",
	card: "M3 4h14v12H3z M6 8h8 M6 12h4",
	row: "M3 4h3v12H3z M9 4h3v12H9z M15 4h2v12h-2z",
	metric: "M3 3h6v14H3z M11 3h6v14h-6z M5 10h2 M13 7h2",
	duplicate: "M3 3h10v10H3z M7 15v2h10V7h-2",
	start: "M3 4v12 M6 5h10 M6 10h6 M6 15h8",
	center: "M10 3v14 M4 6h12 M6 10h8 M5 14h10",
	end: "M17 4v12 M4 5h10 M8 10h6 M6 15h8",
	stretch: "M3 4v12 M17 4v12 M6 10h8 M8 8l-2 2 2 2 M12 8l2 2-2 2",
	flow: "M4 3h12v3H4z M4 9h12v3H4z M4 15h12v2H4z",
	grid: "M3 3h14v14H3z M10 3v14 M3 10h14",
	board: "M2 4h16v12H2z M2 7h16",
	addBoard: "M11 4H2v12h16v-4 M2 7h6 M15 2v8 M11 6h8",
	moveTo: "M3 4h5v12H3z M12 4h5v12h-5 M6 10h9 m-3-3 3 3-3 3",
	unlocked: "M5 9h10v8H5z M7 9V6a3 3 0 0 1 6 0 M10 12v2",
	inspector: "M3 5h14 M3 10h14 M3 15h14 M7 3v4 M13 8v4 M8 13v4",
	inheritedLock: "M3 9h10v8H3z M5 9V6a3 3 0 0 1 6 0v3 M8 12v2 M14 3h4v5 m-2-2 2 2 2-2",
	inheritedHidden: "M2 3l13 13 M3 7a8 8 0 0 0-1 3 9 9 0 0 0 9 5 M7 6a10 10 0 0 1 10 4l-2 2 M14 2h4v5 m-2-2 2 2 2-2",
} as const;

const host = {
	add: AddIcon,
	art: ImageIcon,
	layer: LayersIcon,
	heading: TitleIcon,
	undo: UndoIcon,
	redo: RedoIcon,
	import: UploadFileIcon,
	desktop: ComputerIcon,
	hidden: VisibilityOffIcon,
	visible: VisibilityIcon,
	locked: LockIcon,
	collapsed: ChevronRightIcon,
	expanded: ExpandMoreIcon,
	more: MoreHorizIcon,
	send: ChatBubbleIcon,
	refresh: RefreshIcon,
	settings: SettingsIcon,
	folder: FolderOpenIcon,
	help: InfoIcon,
	rename: EditIcon,
	up: ArrowUpwardIcon,
	down: ArrowDownwardIcon,
	remove: DeleteIcon,
	export: DownloadIcon,
	saved: CheckIcon,
	warning: WarningIcon,
} as const;
export type Mark = keyof typeof glyphs | keyof typeof host;
export function PuckMark({ name, size = 16 }: { name: Mark; size?: number }) {
	if (Object.hasOwn(host, name)) {
		const Icon = host[name as keyof typeof host];
		return <Icon size={size} aria-hidden="true" />;
	}
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 20 20"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.4"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			<path d={glyphs[name as keyof typeof glyphs]} />
		</svg>
	);
}

export const blockMark = {
	Frame: "frame",
	Stack: "flow",
	Grid: "grid",
	Card: "card",
	Heading: "heading",
	Text: "text",
	Rectangle: "outline",
	Ellipse: "ellipse",
	Divider: "divider",
	Svg: "art",
	Button: "button",
	Input: "input",
	Switch: "switch",
	Checkbox: "checkbox",
	Sparkline: "trend",
	MetricGrid: "metric",
	TargetPicker: "target",
	ZoomStrip: "zoom",
} as const;

export function layerMark(block?: Block, layout?: VisualProps["layout"]): Mark {
	return block === "Stack" && layout === "row" ? "row" : block ? blockMark[block] : "board";
}

export const recipeMark = {
	metricGrid: "metric",
	zoomStrip: "zoom",
	targetPicker: "target",
	sparkline: "trend",
	systemMap: "group",
	sunburst: "ellipse",
	documentProperties: "text",
	frontmatterFieldIcons: "text",
	thingTabLabel: "layer",
	workspaceMachinePicker: "desktop",
	markdownTable: "grid",
	markdownSections: "text",
	decisionChoices: "checkbox",
	decisionReview: "saved",
	sendRecipient: "target",
	sendReview: "text",
	savedConnection: "locked",
	terminal: "input",
	loading: "ellipse",
	viewport: "outline",
	documentThingEditor: "text",
	editorTools: "row",
	connectionSelector: "target",
	connectionPreferencesAction: "locked",
	guidedNavigation: "select",
	presenceCursor: "select",
	shortcutReference: "text",
	transferPicker: "row",
	workspaceFinder: "input",
	modelOrder: "flow",
	thingEditorPicker: "target",
	refreshMinutes: "input",
	freshness: "warning",
	resourceCard: "card",
	resourceSection: "grid",
	sparklineInspector: "trend",
	codeMirrorSource: "text",
	documentViewPreference: "target",
	systemMapWidget: "group",
	navigationHint: "text",
	folderTerminalAction: "input",
	hostSideTabStrip: "row",
	sendAction: "send",
	refreshAction: "refresh",
	refreshBusyAction: "ellipse",
	settingsAction: "settings",
	folderAction: "folder",
	helpAction: "help",
	moreAction: "more",
	primaryButton: "button",
	secondaryButton: "button",
	tertiaryButton: "button",
	segmentedTwo: "row",
	segmentedThree: "row",
	searchField: "input",
	filePickerBar: "input",
	statusBadge: "saved",
	errorLine: "warning",
	overviewMinimap: "outline",
	editorFooter: "row",
	preferences: "switch",
	widgetControls: "more",
	dashboardWideLight: "metric",
	dashboardNarrowLight: "metric",
	dashboardNarrowDark: "metric",
	documentWideLight: "text",
	documentNarrowDark: "text",
	thingEditorNarrowLight: "text",
	spatialWideLight: "group",
	thingMainDark: "card",
} as const satisfies Record<RecipeId, Mark>;
