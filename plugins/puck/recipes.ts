// Editable recipes expand into ordinary v1 layers. There is no recipe state on disk or on a Thing.
import { type Block, isContainer, MAX_OPS, type Operation, type Patch, type VisualProps, validId } from "./model.ts";

type Layer = { block: Block; patch: Patch; children?: readonly Layer[] };
type Group = "shared" | "blueprints";
type Recipe = { group: Group; create: () => Layer };
const colors = { panel: "#64799826", line: "#73849b66", accent: "#427bc1", tint: "#5385c343" };
const layer = (block: Block, name: string, width: number, height: number, patch: Patch = {}): Layer => ({
	block,
	patch: { name, width, height, ...patch },
});
const text = (name: string, value: string, width: number, height = 20, patch: Patch = {}) =>
	layer("Text", name, width, height, { text: value, fontSize: 13, ...patch });
const button = (name: string, value: string, width: number, hierarchy: VisualProps["hierarchy"] = "secondary") =>
	layer("Button", name, width, 28, { text: value, hierarchy, density: "compact" });
const shape = (name: string, width: number, height: number, patch: Patch = {}) =>
	layer("Rectangle", name, width, height, { fill: colors.tint, radius: 4, ...patch });
const frame = (name: string, width: number, height: number, children: readonly Layer[], patch: Patch = {}): Layer => ({
	...layer("Frame", name, width, height, { layout: "free", gap: 0, padding: 0, ...patch }),
	children,
});
const stack = (
	name: string,
	width: number,
	height: number,
	layout: "row" | "column",
	children: readonly Layer[],
	patch: Patch = {},
): Layer => ({
	...layer("Stack", name, width, height, { layout, gap: 6, padding: 0, align: "start", ...patch }),
	children,
});
const grid = (
	name: string,
	width: number,
	height: number,
	columns: number,
	children: readonly Layer[],
	patch: Patch = {},
): Layer => ({
	...layer("Grid", name, width, height, { layout: "grid", columns, gap: 8, padding: 0, ...patch }),
	children,
});
const panel = (name: string, width: number, height: number, children: readonly Layer[]) =>
	stack(name, width, height, "column", children, { padding: 8, fill: colors.panel, border: colors.line, radius: 6 });
const at = (node: Layer, x: number, y: number): Layer => ({ ...node, patch: { ...node.patch, x, y } });

// Original small pictograms: images only, never whole controls or imported host artwork.
const paths = {
	send: "M2 3 L18 10 L2 17 L5 10 Z M5 10 H13",
	refresh: "M16 7 A7 7 0 1 0 17 13 M16 2 V7 H11",
	settings: "M3 5 H17 M3 10 H17 M3 15 H17 M7 3 V7 M13 8 V12 M6 13 V17",
	folder: "M2 5 H8 L10 7 H18 L16 16 H2 Z",
	help: "M6 6 Q10 1 14 6 Q16 9 10 12 V13 M10 16 V17",
	more: "M3 10 H4 M9 10 H11 M16 10 H17",
	search: "M13 13 L18 18 M8 14 A6 6 0 1 1 8 2 A6 6 0 1 1 8 14 Z",
	chevron: "M4 8 L10 14 L16 8",
	add: "M10 3 V17 M3 10 H17",
	remove: "M3 10 H17",
	fit: "M2 7 V2 H7 M13 2 H18 V7 M2 13 V18 H7 M13 18 H18 V13",
} as const;
const icon = (name: string, key: keyof typeof paths, size = 20) =>
	layer("Svg", name, size, size, {
		svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path d="${paths[key]}" fill="none" stroke="#6187b6" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
	});
const iconControl = (name: string, key: keyof typeof paths) =>
	frame(name, 28, 28, [at(icon(name, key, 16), 6, 6)], { fill: colors.panel, radius: 4 });

const metric = (label: string, value: string) =>
	stack(`${label} cell`, 96, 58, "column", [text("Label", label, 80), text("Value", value, 80, 22, { bold: true })], {
		padding: 6,
		fill: colors.panel,
		radius: 6,
		gap: 4,
	});
const metricGrid = () => grid("Metric grid", 200, 58, 2, [metric("Open", "12"), metric("Closed", "38")]);
const zoomStrip = () =>
	stack(
		"Zoom strip",
		168,
		32,
		"row",
		[
			iconControl("Zoom out", "remove"),
			text("Zoom value", "100%", 42),
			iconControl("Zoom in", "add"),
			iconControl("Fit", "fit"),
		],
		{ align: "center", padding: 2, gap: 6 },
	);
const targetPicker = () =>
	stack(
		"Target picker",
		198,
		37,
		"row",
		[text("Field label", "Host", 36), text("Choice", "This device", 112), icon("Open choices", "chevron", 16)],
		{ padding: 6, align: "center", fill: colors.panel, border: colors.line, radius: 3 },
	);
const searchField = () =>
	stack("Search field", 180, 32, "row", [icon("Search", "search", 16), text("Placeholder", "Find a file", 135)], {
		padding: 4,
		align: "center",
		fill: colors.panel,
		border: colors.line,
		radius: 4,
	});
const tabStrip = () =>
	stack(
		"Session tabs",
		222,
		34,
		"row",
		[
			button("Active tab", "Design", 76),
			button("Second tab", "Notes", 76, "tertiary"),
			iconControl("Add tab", "add"),
		],
		{ align: "center", fill: colors.panel },
	);
const segmented = (count: 2 | 3) =>
	stack(
		"Segmented control",
		64 * count,
		30,
		"row",
		[
			button("Selected segment", "Source", 62),
			button("Preview segment", "Preview", 62, "tertiary"),
			...(count === 3 ? [button("Reading segment", "Reading", 62, "tertiary")] : []),
		],
		{ gap: 2, fill: colors.panel, radius: 4 },
	);
const statusBadge = () =>
	stack(
		"Status badge",
		84,
		26,
		"row",
		[layer("Ellipse", "Status dot", 12, 12, { fill: colors.accent }), text("Status", "Saved", 52)],
		{ gap: 4, padding: 2, align: "center", fill: colors.panel, radius: 4 },
	);
const errorLine = () =>
	stack("Error line", 220, 32, "row", [icon("Notice", "help", 16), text("Error", "Check the connection", 190)], {
		align: "center",
		padding: 4,
		border: "#a6505c",
		radius: 4,
	});
const filePicker = () =>
	stack(
		"File picker bar",
		290,
		34,
		"row",
		[searchField(), button("Open file", "Open", 55), iconControl("Browse folder", "folder")],
		{ align: "center" },
	);
const minimap = () =>
	frame(
		"Overview minimap",
		164,
		86,
		[
			at(shape("Board one", 45, 40), 9, 22),
			at(shape("Board two", 56, 38), 86, 12),
			at(shape("Visible area", 70, 52, { fill: "", border: colors.accent }), 4, 12),
		],
		{ fill: colors.panel, border: colors.line },
	);
const editorFooter = () =>
	stack(
		"Editor footer",
		202,
		32,
		"row",
		[statusBadge(), iconControl("Send to Agent", "send"), button("Save draft", "Save", 62, "primary")],
		{ align: "center" },
	);
const graph = () =>
	frame(
		"System map",
		268,
		110,
		[
			at(shape("Connection", 105, 12, { fill: colors.line, radius: 0 }), 79, 47),
			at(panel("Source node", 85, 65, [text("Name", "Source", 65), text("Detail", "Orders", 65)]), 6, 20),
			at(panel("Target node", 85, 65, [text("Name", "Target", 65), text("Detail", "Archive", 65)]), 175, 20),
		],
		{ border: colors.line },
	);
const sunburst = () => {
	const slice = (name: string, path: string, fill: string) =>
		layer("Svg", name, 96, 96, {
			svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><path d="${path}" fill="${fill}"/></svg>`,
		});
	return panel("Storage chart", 220, 151, [
		stack("Breadcrumbs", 190, 26, "row", [
			button("Home crumb", "Home", 60),
			text("Separator", "›", 14),
			button("Folder crumb", "Designs", 76),
		]),
		frame("Slices", 200, 100, [
			at(slice("Images slice", "M48 48 L48 4 A44 44 0 0 1 92 48 Z", "#437f9c"), 0, 0),
			at(slice("Work slice", "M48 48 L92 48 A44 44 0 0 1 48 92 Z", "#5a9d79"), 0, 0),
			at(slice("Other slice", "M48 48 L48 92 A44 44 0 1 1 48 4 Z", "#8a79b7"), 0, 0),
			at(layer("Ellipse", "Centre", 32, 32, { fill: "#dadedf" }), 32, 32),
			at(text("Size", "12 GB", 90, 20, { bold: true }), 102, 38),
		]),
	]);
};
const property = (name: string, sample: string) =>
	stack(
		`${name} property`,
		236,
		24,
		"row",
		[
			icon("Property type", "settings", 15),
			text("Property key", name, 74),
			text("Property value", sample, 130, 20, { bold: true }),
		],
		{ align: "center" },
	);
const frontmatter = () =>
	panel("Document properties", 254, 156, [
		property("Title", "Project notes"),
		property("Count", "12"),
		property("Date", "2027-01-02"),
		property("Tags", "Design · Draft"),
		stack("Boolean property", 226, 24, "row", [
			text("Property key", "Reviewed", 80),
			layer("Switch", "Boolean value", 128, 22, { text: "On", checked: true }),
		]),
	]);
const table = () =>
	grid(
		"Editable table",
		246,
		100,
		2,
		["Item", "Status", "Notes", "Ready", "Sketch", "In review"].map((value, index) =>
			text(`Cell ${index + 1}`, value, 117, 25, { fill: colors.panel, border: colors.line, bold: index < 2 }),
		),
		{ gap: 3, padding: 4 },
	);
const markdown = () =>
	panel("Markdown sections", 246, 126, [
		layer("Heading", "Heading", 222, 28, { text: "Project notes" }),
		text("Paragraph", "A short paragraph of editable text.", 224, 38),
		layer("Checkbox", "Checklist item", 224, 26, { text: "Review draft" }),
	]);
const decisionChoices = () =>
	panel("Decision choices", 250, 146, [
		text("Question", "Which layout should we use?", 225, 24, { bold: true }),
		layer("Checkbox", "Choice 1", 224, 26, { text: "Compact", checked: true }),
		layer("Checkbox", "Choice 2", 224, 26, { text: "Detailed" }),
		button("Review decision", "Review", 80, "primary"),
	]);
const review = (name: string, prompt: string) =>
	panel(name, 250, 124, [
		text("Heading", name, 224, 23, { bold: true }),
		text("Reviewed text", prompt, 224, 35),
		stack("Review actions", 224, 28, "row", [
			button("Cancel action", "Cancel", 64),
			button("Confirm action", "Confirm", 82, "primary"),
		]),
	]);
const settings = () =>
	panel("Saved connection", 250, 146, [
		text("Section title", "Connection", 224, 23, { bold: true }),
		layer("Input", "Address", 225, 60, { text: "Address", detail: "https://example.test" }),
		stack("Controls", 225, 28, "row", [
			button("Test connection", "Test", 70),
			button("Save settings", "Save", 70, "primary"),
		]),
	]);
const terminal = () =>
	panel("Terminal", 258, 108, [
		stack("Terminal tabs", 236, 28, "row", [
			button("Session tab", "Session", 78),
			iconControl("New terminal", "add"),
		]),
		text("Prompt line", "$ git status", 228, 21),
		text("Output line", "Working tree clean", 228, 20),
	]);
const labelControl = (name: string) =>
	stack(name, 198, 32, "row", [text("Label", name, 136), iconControl("Action", "more")], { align: "center" });
const loading = () =>
	stack(
		"Loading status",
		182,
		26,
		"row",
		[
			layer("Ellipse", "Spinner placeholder", 14, 14, { fill: "", border: colors.accent, borderWidth: 2 }),
			text("Status text", "Loading…", 135),
		],
		{ align: "center" },
	);
const viewport = () =>
	frame("Viewport", 254, 150, [
		at(shape("Background artboard", 144, 86), 12, 14),
		at(zoomStrip(), 10, 111),
		at(minimap(), 81, 15),
	]);

const shared = (create: () => Layer): Recipe => ({ group: "shared", create });
const blueprint = (create: () => Layer): Recipe => ({ group: "blueprints", create });
export const RECIPES = {
	metricGrid: shared(metricGrid),
	zoomStrip: shared(zoomStrip),
	targetPicker: shared(targetPicker),
	sparkline: shared(() =>
		frame("Trend chart", 216, 84, [
			at(text("Label", "Last hour", 200), 6, 2),
			at(layer("Sparkline", "Trend data", 200, 48, { values: "4,7,6,10,13,9" }), 6, 26),
		]),
	),
	systemMap: shared(graph),
	sunburst: shared(sunburst),
	documentProperties: shared(frontmatter),
	markdownTable: shared(table),
	markdownSections: shared(markdown),
	decisionChoices: shared(decisionChoices),
	decisionReview: shared(() => review("Review decision", "Selected: compact layout.")),
	sendRecipient: shared(() => panel("Choose recipient", 230, 86, [searchField(), targetPicker()])),
	sendReview: shared(() => review("Send to Agent", "Review the selected excerpt before sending.")),
	savedConnection: shared(settings),
	terminal: shared(terminal),
	loading: shared(loading),
	viewport: shared(viewport),
	guidedNavigation: shared(() =>
		panel("Guidance", 236, 82, [
			text("Location", "Alex is looking at this board", 214, 20),
			stack("Navigation options", 218, 28, "row", [
				button("Go back", "Back", 58),
				button("Follow peer", "Follow", 72),
			]),
		]),
	),
	presenceCursor: shared(() =>
		stack(
			"Presence cursor",
			105,
			30,
			"row",
			[layer("Ellipse", "Cursor marker", 12, 12, { fill: colors.accent }), text("Person", "Alex", 72)],
			{ align: "center" },
		),
	),
	shortcutReference: shared(() =>
		panel("Keyboard shortcuts", 228, 104, [
			text("Heading", "Keyboard shortcuts", 208, 22, { bold: true }),
			labelControl("Open command menu"),
			labelControl("Return to draft"),
		]),
	),
	transferPicker: shared(() =>
		panel("Transfer picker", 262, 100, [
			text("Title", "Choose destination", 234),
			targetPicker(),
			button("Copy action", "Copy", 72, "primary"),
		]),
	),
	workspaceFinder: shared(filePicker),
	hostSideTabStrip: blueprint(tabStrip),
	sendAction: blueprint(() => iconControl("Send to Agent", "send")),
	refreshAction: blueprint(() => iconControl("Refresh", "refresh")),
	refreshBusyAction: blueprint(loading),
	settingsAction: blueprint(() => iconControl("Settings", "settings")),
	folderAction: blueprint(() => iconControl("Open folder", "folder")),
	helpAction: blueprint(() => iconControl("Help", "help")),
	moreAction: blueprint(() => iconControl("More", "more")),
	primaryButton: blueprint(() =>
		frame("Primary button", 94, 28, [at(button("Primary control", "Apply", 94, "primary"), 0, 0)]),
	),
	secondaryButton: blueprint(() =>
		frame("Secondary button", 94, 28, [at(button("Secondary control", "Cancel", 94), 0, 0)]),
	),
	tertiaryButton: blueprint(() =>
		frame("Tertiary button", 94, 28, [at(button("Tertiary control", "Reset", 94, "tertiary"), 0, 0)]),
	),
	segmentedTwo: blueprint(() => segmented(2)),
	segmentedThree: blueprint(() => segmented(3)),
	searchField: blueprint(searchField),
	filePickerBar: blueprint(filePicker),
	statusBadge: blueprint(statusBadge),
	errorLine: blueprint(errorLine),
	overviewMinimap: blueprint(minimap),
	editorFooter: blueprint(editorFooter),
	preferences: shared(() =>
		panel("Personal preferences", 250, 122, [
			text("Section title", "Preferences", 226, 24, { bold: true }),
			layer("Switch", "Show chart", 220, 32, { text: "Show chart", checked: true }),
			layer("Checkbox", "Compact mode", 220, 28, { text: "Compact mode" }),
		]),
	),
	widgetControls: shared(() =>
		stack(
			"Widget controls",
			264,
			38,
			"row",
			[zoomStrip(), iconControl("Settings", "settings"), iconControl("Help", "help")],
			{ padding: 3, align: "center" },
		),
	),
	dashboardWideLight: blueprint(() =>
		panel("Wide dashboard", 500, 190, [
			tabStrip(),
			stack("Dashboard toolbar", 360, 40, "row", [
				targetPicker(),
				iconControl("Refresh", "refresh"),
				iconControl("Settings", "settings"),
			]),
			metricGrid(),
		]),
	),
	dashboardNarrowLight: blueprint(() =>
		panel("Narrow dashboard", 310, 170, [targetPicker(), metricGrid(), statusBadge()]),
	),
	dashboardNarrowDark: blueprint(() => ({
		...panel("Narrow dashboard · dark", 310, 195, [targetPicker(), metricGrid(), errorLine()]),
		patch: {
			name: "Narrow dashboard · dark",
			layout: "column",
			width: 310,
			height: 195,
			fill: "#202937",
			ink: "#f4f6fc",
			gap: 8,
			padding: 10,
		},
	})),
	documentWideLight: blueprint(() => panel("Wide file editor", 510, 250, [filePicker(), markdown(), editorFooter()])),
	documentNarrowDark: blueprint(() => ({
		...panel("Narrow file editor · dark", 320, 284, [filePicker(), markdown(), editorFooter()]),
		patch: {
			name: "Narrow file editor · dark",
			layout: "column",
			width: 320,
			height: 284,
			fill: "#202937",
			ink: "#f4f6fc",
			gap: 8,
			padding: 10,
		},
	})),
	thingEditorNarrowLight: blueprint(() =>
		panel("Narrow Thing editor", 320, 234, [
			text("Thing title", "Design notes", 292, 25, { bold: true }),
			markdown(),
			editorFooter(),
		]),
	),
	spatialWideLight: blueprint(() =>
		panel("Wide spatial pane", 490, 210, [
			tabStrip(),
			stack("Spatial controls", 460, 32, "row", [zoomStrip(), iconControl("Help", "help")]),
			graph(),
		]),
	),
	thingMainDark: blueprint(() => ({
		...panel("Workspace Thing · dark", 444, 204, [
			text("Title row", "Workspace design", 412, 28, { bold: true }),
			metricGrid(),
			editorFooter(),
		]),
		patch: {
			name: "Workspace Thing · dark",
			layout: "column",
			width: 444,
			height: 204,
			fill: "#202937",
			ink: "#f4f6fc",
			gap: 8,
			padding: 10,
		},
	})),
} satisfies Record<string, Recipe>;
export type RecipeId = keyof typeof RECIPES;
export const RECIPE_IDS = Object.keys(RECIPES) as RecipeId[];
export function recipeTitle(id: RecipeId): string {
	return RECIPES[id].create().patch.name ?? id;
}
export const isRecipeId = (value: string): value is RecipeId => Object.hasOwn(RECIPES, value);
export function recipeOperations(
	recipe: RecipeId,
	target: { board: string; id: string; parent?: string; index?: number; x?: number; y?: number },
): Extract<Operation, { op: "add" }>[] {
	if (!validId(target.id)) throw new Error("Choose a valid layer ID for the recipe.");
	const operations: Extract<Operation, { op: "add" }>[] = [];
	const push = (node: Layer, parent: string | undefined, id: string, patch: Patch, index?: number) => {
		if (operations.length >= MAX_OPS) throw new Error(`A recipe may contain at most ${MAX_OPS} layers.`);
		if (node.children && !isContainer(node.block)) throw new Error("Invalid recipe container.");
		operations.push({
			op: "add",
			board: target.board,
			id,
			block: node.block,
			patch,
			...(parent ? { parent } : {}),
			...(index === undefined ? {} : { index }),
		});
		for (const child of node.children ?? [])
			push(child, id, `${target.id.slice(0, 60)}-${operations.length}`, child.patch);
	};
	const root = RECIPES[recipe].create();
	push(
		root,
		target.parent,
		target.id,
		{
			...root.patch,
			...(target.x === undefined ? {} : { x: target.x }),
			...(target.y === undefined ? {} : { y: target.y }),
		},
		target.index,
	);
	return operations;
}
