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
	fieldText: "M4 6 V3 H16 V6 M10 3 V17 M7 17 H13",
	fieldTags: "M3 3 H10 L18 11 L11 18 L3 10 Z M7 7 H7.5",
	fieldList: "M7 5 H18 M7 10 H18 M7 15 H18 M3 5 H3.4 M3 10 H3.4 M3 15 H3.4",
	fieldDate: "M3 5 H17 V17 H3 Z M3 9 H17 M7 3 V6 M13 3 V6 M7 13 H8",
	fieldDatetime: "M10 2 A8 8 0 1 1 10 18 A8 8 0 1 1 10 2 Z M10 5 V10 L14 12",
	fieldCheckbox: "M3 3 H17 V17 H3 Z M6 10 L9 13 L14 7",
	fieldNumber: "M3 7 H18 M2 13 H17 M8 3 L5 17 M15 3 L12 17",
	fieldLink: "M9 12 L12 9 M8 5 L10 3 A4 4 0 0 1 16 9 L13 12 M12 15 L10 17 A4 4 0 0 1 4 11 L7 8",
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
		count === 2 ? "Segmented control · two options" : "Segmented control · three options",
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
	stack("Error line", 230, 32, "row", [icon("Notice", "help", 16), text("Error", "Check the connection", 190)], {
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
	return panel("Storage chart", 220, 154, [
		stack("Breadcrumbs", 190, 28, "row", [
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
const propertyKinds = {
	Text: "fieldText",
	Tags: "fieldTags",
	List: "fieldList",
	Date: "fieldDate",
	"Date and time": "fieldDatetime",
	Checkbox: "fieldCheckbox",
	Number: "fieldNumber",
	Link: "fieldLink",
} as const;
type PropertyKind = keyof typeof propertyKinds;
const fieldMark = (kind: PropertyKind) => icon(`${kind} field icon`, propertyKinds[kind], 15);
const property = (name: string, sample: string, kind: PropertyKind = "Text") =>
	stack(
		`${name} property`,
		236,
		24,
		"row",
		[fieldMark(kind), text("Property key", name, 74), text("Property value", sample, 130, 20, { bold: true })],
		{ align: "center" },
	);
const frontmatter = () =>
	panel("Document properties", 254, 225, [
		property("Title", "Project notes"),
		property("Count", "12", "Number"),
		property("Date", "2027-01-02", "Date"),
		property("Tags", "Design · Draft", "Tags"),
		property("Schedule", "2027-01-02 09:30", "Date and time"),
		property("Topics", "Layouts · Tokens", "List"),
		stack(
			"Boolean property",
			236,
			24,
			"row",
			[
				fieldMark("Checkbox"),
				text("Property key", "Reviewed", 74),
				layer("Checkbox", "Boolean value", 130, 22, { text: "On", checked: true }),
			],
			{ align: "center" },
		),
	]);
const propertyIcons = () =>
	panel(
		"Frontmatter property icons",
		206,
		219,
		(Object.keys(propertyKinds) as PropertyKind[]).map((kind) =>
			stack(`${kind} type`, 180, 19, "row", [fieldMark(kind), text("Field type", kind, 145, 18)], {
				align: "center",
			}),
		),
	);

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
	panel("Saved connection", 332, 182, [
		text("Destination label", "Destination", 308, 19),
		text("Endpoint value", "https://example.test", 308, 22, { bold: true }),
		text("Shared scope note", "Changes apply wherever this connection is used.", 308, 20),
		layer("Checkbox", "Skip certificate verification", 306, 26, { text: "Skip certificate verification" }),
		text("Verification note", "For trusted local networks only.", 308, 18),
		button("Test connection", "Test connection", 110),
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

const picker = (name: string, label: string, value: string, width: number) =>
	stack(
		name,
		width,
		32,
		"row",
		[text("Field label", label, 96), text("Selected value", value, width - 142), icon("Open choices", "chevron", 16)],
		{ padding: 5, align: "center", fill: colors.panel, border: colors.line, radius: 4 },
	);
const findField = (name: string, placeholder: string, width: number) =>
	stack(name, width, 32, "row", [icon("Search icon", "search", 16), text("Search text", placeholder, width - 36)], {
		padding: 4,
		align: "center",
		fill: colors.panel,
		border: colors.line,
		radius: 4,
	});
const modelRow = (rank: string, title: string, details: string, badge: string) =>
	stack(
		`${title} row`,
		430,
		54,
		"row",
		[
			text("Drag handle", "⠿", 16),
			text("Rank", rank, 24),
			stack(
				"Model details",
				170,
				44,
				"column",
				[text("Model name", title, 170, 20, { bold: true }), text("Provider and hints", details, 170, 18)],
				{ gap: 2 },
			),
			text("Order chip", badge, 86, 20, { fill: colors.panel, radius: 4 }),
			button("Move model up", "↑", 32, "tertiary"),
			button("Move model down", "↓", 32, "tertiary"),
		],
		{ align: "center", border: colors.line, gap: 8, padding: 4 },
	);
const modelOrder = () =>
	panel("Model order", 450, 224, [
		text("Section title", "Model order", 420, 22, { bold: true }),
		modelRow("1", "Swift", "Provider A · Text · $", "Least"),
		modelRow("2", "Balanced", "Provider A · Image · $$", "Fallback"),
		modelRow("3", "Deep", "Provider B · Text · $$$", "Most"),
	]);
const transferSide = (name: string, count: string, first: string, second: string, checked: boolean) =>
	panel(name, 214, 188, [
		stack("Pane heading", 194, 22, "row", [
			text("Pane title", name, 128, 22, { bold: true }),
			text("Result count", count, 52),
		]),
		findField(`${name} search`, `Search ${name.toLowerCase()}…`, 194),
		button("Select visible", "Select visible", 100, "tertiary"),
		text("Group label", "Provider A", 194, 18, { bold: true }),
		layer("Checkbox", "First option", 194, 20, { text: first, checked }),
		layer("Checkbox", "Second option", 194, 20, { text: second }),
	]);
const transferPicker = () =>
	stack(
		"Transfer picker",
		522,
		188,
		"row",
		[
			transferSide("Available", "2", "Swift", "Deep", true),
			stack("Transfer actions", 74, 68, "column", [
				button("Add selected", "Add →", 72),
				button("Remove selected", "← Remove", 72),
			]),
			transferSide("Allowed", "2", "Balanced", "Local", false),
		],
		{ align: "center" },
	);
const thingPicker = () =>
	stack(
		"Thing editor picker",
		354,
		34,
		"row",
		[picker("Choose a Thing", "Thing", "Design notes", 260), button("Make Thing", "Make", 76)],
		{ align: "center" },
	);
const refreshMinutes = () =>
	panel("Refresh interval", 332, 134, [
		text("Field label", "Refresh interval (minutes)", 306, 20, { bold: true }),
		stack("Minute input", 210, 32, "row", [
			text("Minutes value", "5", 112, 28, { fill: colors.panel, border: colors.line }),
			button("Decrease minutes", "−", 38),
			button("Increase minutes", "+", 38),
		]),
		text("Help", "How often to refresh readings automatically.", 306, 20),
		text("Validation message", "Enter a whole number from 1 to 60.", 306, 20, { ink: "#b45c67" }),
	]);
const freshness = () =>
	panel("Freshness", 248, 86, [
		stack(
			"Stale reading",
			226,
			24,
			"row",
			[
				layer("Ellipse", "Stale dot", 12, 12, { fill: "#b79b48" }),
				text("Time since update", "Updated 18 minutes ago", 202, 20),
			],
			{ align: "center" },
		),
		text("Exact time tooltip", "Last updated 09:42:16", 226, 24, { fill: colors.panel, radius: 4 }),
	]);
const trend = () => layer("Sparkline", "Trend data", 244, 72, { values: "4,7,6,10,13,9" });
const resourceCard = () =>
	panel("Resource card", 306, 160, [
		stack(
			"Resource header",
			286,
			32,
			"row",
			[
				text("Resource name", "Build host", 90, 20, { bold: true }),
				text("Link status", "Direct", 68),
				iconControl("Refresh resource", "refresh"),
				iconControl("Resource settings", "settings"),
			],
			{ align: "center" },
		),
		trend(),
		stack("Chart readings", 284, 22, "row", [
			text("Series label", "Median latency", 150),
			text("Reading", "18 ms", 80),
		]),
	]);
const sparklineInspector = () =>
	frame("Sparkline inspector", 264, 118, [
		at(trend(), 8, 32),
		at(text("Crosshair", "│", 12, 70, { ink: colors.accent, fontSize: 48 }), 155, 32),
		at(layer("Ellipse", "Inspected point", 12, 12, { fill: colors.accent }), 151, 57),
		at(
			panel("Reading tooltip", 100, 54, [
				text("Sample time", "09:42", 82, 15),
				text("Sample reading", "13 ms", 82, 15, { bold: true }),
			]),
			158,
			4,
		),
	]);
const sourceBuffer = () =>
	panel("CodeMirror source", 320, 137, [
		text("Buffer label", "Markdown source", 296, 19, { bold: true }),
		...[
			["1", "# Project notes"],
			["2", ""],
			["3", "- [ ] Review draft"],
		].map(([line, value]) =>
			stack(
				`Source line ${line}`,
				296,
				24,
				"row",
				[text("Line number", line!, 25, 24, { fill: colors.panel }), text("Source text", value!, 260, 24)],
				{ gap: 4 },
			),
		),
	]);
const documentView = () =>
	panel("Document view preference", 294, 176, [
		picker("Document view", "Document view", "Automatic", 272),
		panel("Open choices", 256, 116, [
			text("Automatic option", "✓  Automatic", 232),
			text("Built-in option", "Built-in", 232),
			text("Editor option", "Editor", 232),
			text("Flint option", "Flint", 232),
		]),
	]);
const documentThing = () =>
	panel("Document Thing editor", 342, 340, [
		stack("Document toolbar", 320, 30, "row", [
			button("Source mode", "Source", 63, "tertiary"),
			button("Live mode", "Live", 46),
			button("Reading mode", "Reading", 68, "tertiary"),
			button("Add comment", "Comment", 66, "tertiary"),
			iconControl("Send to Agent", "send"),
		]),
		panel("Visible properties", 320, 92, [property("Title", "Project notes"), property("Tags", "Design · Draft")]),
		markdown(),
	]);
const editorTools = () =>
	stack(
		"Editor tools",
		175,
		32,
		"row",
		[
			button("Line wrapping", "Wrap", 62),
			button("Vim mode", "Vim", 54, "tertiary"),
			iconControl("Find in document", "search"),
		],
		{ align: "center" },
	);
const connectionSelector = () =>
	panel("Connection selector", 332, 88, [
		text("Section heading", "Connections", 306, 22, { bold: true }),
		picker("Choose saved connection", "Connections", "Build host · This Pi", 308),
	]);
const guideBar = () =>
	panel("Guided navigation", 322, 92, [
		text("Guide text", "Alex is looking at this board", 298, 22),
		stack("Offered actions", 296, 30, "row", [
			button("Show view", "Show", 62, "primary"),
			button("Follow peer", "Follow Alex", 88),
			button("Dismiss offer", "Dismiss", 64, "tertiary"),
			button("Back to my view", "Back", 56, "tertiary"),
		]),
	]);
const shortcutRow = (action: string, keys: string) =>
	stack(`${action} row`, 256, 24, "row", [
		text("Action label", action, 156),
		text("Shortcut key", keys, 88, 20, { fill: colors.panel, radius: 4 }),
	]);
const shortcutReference = () =>
	panel("Keyboard shortcuts", 282, 180, [
		stack(
			"Shortcut header",
			256,
			28,
			"row",
			[
				text("Heading", "Keyboard shortcuts", 206, 22, { bold: true }),
				button("Close shortcuts", "×", 32, "tertiary"),
			],
			{ align: "center" },
		),
		text("Section heading", "Design", 256, 20, { bold: true }),
		shortcutRow("Open command menu", "Mod+K"),
		shortcutRow("Return to draft", "Unassigned"),
		text("Shortcut note", "Default keys apply until remapped.", 256, 20),
	]);
const systemMapWidget = () =>
	panel("System map widget", 588, 224, [
		stack("Map toolbar", 564, 34, "row", [
			picker("Example system", "Example system", "Deployment", 240),
			picker("Focus loop", "Loop", "All paths", 192),
			button("Open map spec", "Spec", 50),
			button("Copy SVG", "SVG", 50),
		]),
		stack("Map and spec panel", 564, 118, "row", [
			graph(),
			panel("Map spec panel", 270, 118, [
				text("Panel title", "Map spec · JSON", 244, 20, { bold: true }),
				stack("Spec actions", 244, 28, "row", [
					button("Format JSON", "Format", 74),
					button("Reset JSON", "Reset", 62),
					button("Close spec", "×", 32, "tertiary"),
				]),
				text("Spec source", '{ "title": "Deployment" }', 242, 36, { fill: colors.panel }),
			]),
		]),
		stack("Selection footer", 560, 28, "row", [
			text("Selection status", "Source · 2 cards · 1 connection", 250),
			button("Clear highlights", "Clear", 56),
			button("Send map selection", "Send to Agent", 106),
		]),
	]);
const sendRecipient = () =>
	panel("Choose recipient", 282, 154, [
		text("Heading", "Recipient", 255, 20, { bold: true }),
		findField("Search sessions", "Search sessions", 258),
		picker("Session picker", "Session", "Design review", 258),
		picker("Conversation picker", "Conversation", "Main conversation", 258),
	]);
const workspaceFinder = () =>
	panel("Workspace path finder", 300, 135, [
		findField("Path query", "docs/des", 278),
		text("Selected result", "docs/design.md", 278, 24, { fill: colors.panel, bold: true }),
		text("Second result", "docs/design-tokens.md", 278, 24),
		text("Result hint", "↑ ↓ Move   ↵ Select", 278, 17),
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
	frontmatterFieldIcons: shared(propertyIcons),
	markdownTable: shared(table),
	markdownSections: shared(markdown),
	decisionChoices: shared(decisionChoices),
	decisionReview: shared(() => review("Review decision", "Selected: compact layout.")),
	sendRecipient: shared(sendRecipient),
	sendReview: shared(() => review("Send to Agent review", "Review the selected excerpt before sending.")),
	savedConnection: shared(settings),
	terminal: shared(terminal),
	loading: shared(loading),
	viewport: shared(viewport),
	guidedNavigation: shared(guideBar),
	documentThingEditor: shared(documentThing),
	editorTools: shared(editorTools),
	connectionSelector: shared(connectionSelector),
	connectionPreferencesAction: shared(() =>
		frame("Connection preferences action", 140, 28, [
			at(button("Open connection preferences", "Connection settings", 140), 0, 0),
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
	shortcutReference: shared(shortcutReference),
	transferPicker: shared(transferPicker),
	workspaceFinder: shared(workspaceFinder),
	modelOrder: shared(modelOrder),
	thingEditorPicker: shared(thingPicker),
	thingTabLabel: shared(() =>
		stack(
			"Thing tab label",
			168,
			32,
			"row",
			[
				icon("Thing icon", "fieldText", 16),
				text("Thing title", "Design notes", 100),
				icon("Close tab", "remove", 16),
			],
			{ align: "center", padding: 4, fill: colors.panel, border: colors.line, radius: 4 },
		),
	),
	workspaceMachinePicker: shared(() => picker("Workspace machine picker", "Machine", "This device", 234)),
	refreshMinutes: shared(refreshMinutes),
	freshness: shared(freshness),
	resourceCard: shared(resourceCard),
	resourceSection: shared(() =>
		panel("Resource section", 646, 220, [
			text("Section heading", "Link resources", 620, 24, { bold: true }),
			grid("Resource list", 620, 160, 2, [
				resourceCard(),
				panel("Unreachable resource", 306, 160, [
					text("Resource name", "Archive host", 286, 22, { bold: true }),
					text("Link status", "Unavailable", 286),
					iconControl("Refresh resource", "refresh"),
				]),
			]),
		]),
	),
	sparklineInspector: shared(sparklineInspector),
	codeMirrorSource: shared(sourceBuffer),
	documentViewPreference: shared(documentView),
	systemMapWidget: shared(systemMapWidget),
	navigationHint: shared(() =>
		panel("Navigation hint", 176, 64, [
			text("Action label", "Fit view", 150),
			text("Shortcut key", "F", 34, 18, { fill: colors.panel }),
		]),
	),
	folderTerminalAction: shared(() =>
		frame("Folder terminal action", 126, 28, [at(button("Open terminal", "Open terminal", 126, "tertiary"), 0, 0)]),
	),
	hostSideTabStrip: blueprint(tabStrip),
	sendAction: blueprint(() => iconControl("Send to Agent action", "send")),
	refreshAction: blueprint(() => iconControl("Refresh", "refresh")),
	refreshBusyAction: blueprint(() =>
		frame(
			"Refresh · busy",
			28,
			28,
			[at(layer("Ellipse", "Busy marker", 16, 16, { fill: "", border: colors.accent, borderWidth: 2 }), 6, 6)],
			{ fill: colors.panel, radius: 4 },
		),
	),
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
const titles = new Map(RECIPE_IDS.map((id) => [id, RECIPES[id].create().patch.name ?? id]));
export function recipeTitle(id: RecipeId): string {
	return titles.get(id) ?? id;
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
		for (const child of node.children ?? []) {
			const suffix = `-${operations.length}`;
			// A truncated root can itself end with an ordinal. Never reuse that name for its child.
			const childId = `${target.id.slice(0, 64 - suffix.length)}${suffix}`;
			push(
				child,
				id,
				childId === target.id ? `${target.id.slice(0, 62 - suffix.length)}-c${suffix}` : childId,
				child.patch,
			);
		}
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
