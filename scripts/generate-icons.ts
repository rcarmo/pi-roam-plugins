#!/usr/bin/env bun
/**
 * Deterministic generator for the `pi-roam-plugins` "Pi Mosaic & Wire" SVG icon system.
 *
 * Emits both Light (light background + dark lines) and Dark (dark background + light lines)
 * variants plus adaptive standalone SVGs:
 *  - `assets/icons/<slug>.svg`       (adaptive light/dark via CSS custom properties)
 *  - `assets/icons/light/<slug>.svg` (explicit static light icon: light tile + dark lines)
 *  - `assets/icons/dark/<slug>.svg`  (explicit static dark icon: dark tile + light lines)
 *  - `assets/icons/manifest.json`    (metadata & Pi Roam manifest icon mapping)
 *  - `assets/icons/contact-sheet.svg` (dual-surface dark + light reference sheet)
 *  - `plugins/<slug>/icon.svg`       (adaptive SVG synced into each implemented plugin)
 */

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type CellColor = "coral" | "blue" | "yellow" | "cyan" | "green" | "violet" | "claw";
export type TierId = "brand" | "starter" | "tier1" | "tier2" | "tier3" | "tier4" | "tier5";
export type IconColorScheme = "light" | "dark" | "adaptive";

export interface IconThemeTokens {
	tileBg: string;
	tileStroke: string;
	wireStroke: string;
	cells: Record<CellColor, string>;
}

/** Light mode: warm Elanor paper-graphite tile + crisp dark slate-charcoal lines. */
export const LIGHT_ICON_THEME: IconThemeTokens = {
	tileBg: "#F7F7F5",
	tileStroke: "#D4D7DF",
	wireStroke: "#1D2330",
	cells: {
		coral: "#E26B63",
		blue: "#3683AA",
		yellow: "#DC9D26",
		cyan: "#45A3AE",
		green: "#469B6E",
		violet: "#8471BE",
		claw: "#D64D3B",
	},
};

/** Dark mode: deep graphite-slate tile + crisp silver-slate lines. */
export const DARK_ICON_THEME: IconThemeTokens = {
	tileBg: "#16181F",
	tileStroke: "#2B3240",
	wireStroke: "#B8C4D6",
	cells: {
		coral: "#F08F88",
		blue: "#4D9ABF",
		yellow: "#F1BE58",
		cyan: "#83CCD2",
		green: "#6AB98E",
		violet: "#A798D6",
		claw: "#E05A47",
	},
};

export interface IconManifestItem {
	slug: string;
	title: string;
	pluginName: string | null;
	issueNumber: number | null;
	tier: TierId;
	tierLabel: string;
	roamManifestIcon: string | null;
	subtitle: string;
	summary: string;
	assetPath: string;
	lightAssetPath: string;
	darkAssetPath: string;
}

export const DEFAULT_ICON_SLUG = "_default";

function itemPaths(slug: string) {
	return {
		assetPath: `assets/icons/${slug}.svg`,
		lightAssetPath: `assets/icons/light/${slug}.svg`,
		darkAssetPath: `assets/icons/dark/${slug}.svg`,
	};
}

export const ICON_ITEMS: readonly IconManifestItem[] = [
	{
		slug: "brand",
		title: "pi-roam-plugins",
		pluginName: null,
		issueNumber: null,
		tier: "brand",
		tierLabel: "BRAND",
		roamManifestIcon: null,
		subtitle: "Catalog & Suite Mark",
		summary: "Suite emblem pairing a plugin socket wireframe with Pi Roam’s 4×4 intro-blocks mosaic.",
		...itemPaths("brand"),
	},
	{
		slug: "sample",
		title: "Sample counter",
		pluginName: "rcarmo.sample",
		issueNumber: null,
		tier: "starter",
		tierLabel: "SEED",
		roamManifestIcon: "plug_connect",
		subtitle: "Reference Plugin",
		summary:
			"Starter reference plugin demonstrating a Pi Roam thing kind, live server state, React view, and automated tests.",
		...itemPaths("sample"),
	},
	{
		slug: "scheduler",
		title: "Scheduler",
		pluginName: "rcarmo.scheduler",
		issueNumber: 1,
		tier: "tier1",
		tierLabel: "CORE",
		roamManifestIcon: "calendar_month",
		subtitle: "Cron & Durable Tasks",
		summary: "Cron expressions, interval timers, quiet-hour gates, and durable task dispatches across workspaces.",
		...itemPaths("scheduler"),
	},
	{
		slug: "dream",
		title: "Dream",
		pluginName: "rcarmo.dream",
		issueNumber: 2,
		tier: "tier1",
		tierLabel: "CORE",
		roamManifestIcon: "neurology",
		subtitle: "Nightly Consolidation",
		summary: "Off-hours memory consolidation, transcript distillation, and durable workspace journal synthesis.",
		...itemPaths("dream"),
	},
	{
		slug: "goals",
		title: "Goals",
		pluginName: "rcarmo.goals",
		issueNumber: 3,
		tier: "tier1",
		tierLabel: "CORE",
		roamManifestIcon: "task_alt",
		subtitle: "Goal Loops & Budgets",
		summary: "Bounded autonomous goal continuation loops with token/time budgets and no-progress circuit breakers.",
		...itemPaths("goals"),
	},
	{
		slug: "plan",
		title: "Plan",
		pluginName: "rcarmo.plan",
		issueNumber: 24,
		tier: "tier1",
		tierLabel: "CORE",
		roamManifestIcon: "view_agenda",
		subtitle: "Session Plan Checklist",
		summary:
			"Live 3-state session checklist, side-pane editor, read/write/edit/patch/update tool, and prefix-safe context.",
		...itemPaths("plan"),
	},
	{
		slug: "decisions",
		title: "Decision requests",
		pluginName: "rcarmo.decisions",
		issueNumber: null,
		tier: "tier1",
		tierLabel: "CORE",
		roamManifestIcon: "how_to_vote",
		subtitle: "A decision in chat",
		summary: "Review choices and answer in the originating conversation or Inbox.",
		...itemPaths("decisions"),
	},
	{
		slug: "notify",
		title: "Notify",
		pluginName: "rcarmo.notify",
		issueNumber: 4,
		tier: "tier1",
		tierLabel: "CORE",
		roamManifestIcon: "bolt",
		subtitle: "Alerts & Quiet Hours",
		summary:
			"Multi-channel operator notifications, Web Push / webhook fan-out, priority routing, and quiet-hour suppression.",
		...itemPaths("notify"),
	},
	{
		slug: "webhooks",
		title: "Webhooks",
		pluginName: "rcarmo.webhooks",
		issueNumber: null,
		tier: "tier5",
		tierLabel: "BRIDGE",
		roamManifestIcon: "subdirectory_arrow_right",
		subtitle: "Incoming Requests",
		summary: "Token-gated incoming webhooks that run an optional sandboxed script and start work in their session.",
		...itemPaths("webhooks"),
	},
	{
		slug: "github",
		title: "GitHub Tracker",
		pluginName: "rcarmo.github",
		issueNumber: 159,
		tier: "tier2",
		tierLabel: "OBS",
		roamManifestIcon: "published_with_changes",
		subtitle: "Repository activity",
		summary: "Recent issues and pull requests with daily stars and activity charts.",
		...itemPaths("github"),
	},
	{
		slug: "gitea",
		title: "Gitea Tracker",
		pluginName: "rcarmo.gitea",
		issueNumber: 293,
		tier: "tier2",
		tierLabel: "OBS",
		roamManifestIcon: "cloud_sync",
		subtitle: "Self-hosted repository activity",
		summary:
			"Recent issues and pull requests, daily observations, and confirmed repository changes on a configured Gitea instance.",
		...itemPaths("gitea"),
	},
	{
		slug: "usage",
		title: "Usage",
		pluginName: "rcarmo.usage",
		issueNumber: 5,
		tier: "tier2",
		tierLabel: "OBS",
		roamManifestIcon: "monitoring",
		subtitle: "Tokens & Cost Burn",
		summary: "Per-provider token accounting, cache-hit efficiency, budget burn charts, and workspace cost rollups.",
		...itemPaths("usage"),
	},
	{
		slug: "daisy",
		title: "Daisy",
		pluginName: "rcarmo.daisy",
		issueNumber: null,
		tier: "tier2",
		tierLabel: "OBS",
		roamManifestIcon: "folder_open",
		subtitle: "Storage Sunburst",
		summary: "Scan storage use on This device and every connected machine, drawn as an interactive sunburst.",
		...itemPaths("daisy"),
	},
	{
		slug: "subscriptions",
		title: "Subscriptions",
		pluginName: "rcarmo.subscriptions",
		issueNumber: 30,
		tier: "tier2",
		tierLabel: "OBS",
		roamManifestIcon: "dock_to_right",
		subtitle: "Subscription & Credit Meters",
		summary: "Provider subscription windows, pace markers, reset forecasts, and multi-account credit balances.",
		...itemPaths("subscriptions"),
	},
	{
		slug: "telemetry",
		title: "Telemetry",
		pluginName: "rcarmo.telemetry",
		issueNumber: 6,
		tier: "tier2",
		tierLabel: "OBS",
		roamManifestIcon: "steps",
		subtitle: "Turn & Tool Spans",
		summary: "Waterfall execution traces for agent turns, tool latency histograms, error rates, and OTLP export.",
		...itemPaths("telemetry"),
	},
	{
		slug: "editor",
		title: "Editor",
		pluginName: "rcarmo.editor",
		issueNumber: 7,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "code",
		subtitle: "Workspace Code IDE",
		summary:
			"Embedded CodeMirror 6 workspace file browser and multi-buffer code editor synchronized with agent edits.",
		...itemPaths("editor"),
	},
	{
		slug: "flint",
		title: "Flint",
		pluginName: "rcarmo.flint",
		issueNumber: null,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "edit_square",
		subtitle: "Markdown vault editor",
		summary:
			"Obsidian-style live preview, typed properties, wikilinks, editable tables, image editing, outline, backlinks and autosave for Markdown vaults.",
		...itemPaths("flint"),
	},
	{
		slug: "office",
		title: "Office",
		pluginName: "rcarmo.office",
		issueNumber: 8,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "description",
		subtitle: "DOCX · XLSX · PDF",
		summary:
			"Rich document, spreadsheet, and slide deck viewer plus structured extraction tools for DOCX, XLSX, PPTX, and PDF.",
		...itemPaths("office"),
	},
	{
		slug: "drawio",
		title: "Draw.io",
		pluginName: "rcarmo.drawio",
		issueNumber: 9,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "draw",
		subtitle: "Diagram Studio",
		summary:
			"Interactive `.drawio` / `.dio.svg` architecture diagram studio with live bidirectional agent XML editing.",
		...itemPaths("drawio"),
	},
	{
		slug: "puck",
		title: "Puck",
		pluginName: "rcarmo.puck",
		issueNumber: 488,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "dock_to_right",
		subtitle: "Design artboards",
		summary: "Build editable artboards with Elanor components, SVG artwork, and scoped agent tools.",
		...itemPaths("puck"),
	},
	{
		slug: "kanban",
		title: "Kanban",
		pluginName: "rcarmo.kanban",
		issueNumber: 155,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "view_column_2",
		subtitle: "Markdown board editor",
		summary: "Open .kanban.md boards, edit cards, and move them between lanes. Save changes to the Markdown file.",
		...itemPaths("kanban"),
	},
	{
		slug: "mindmap",
		title: "Mindmap",
		pluginName: "rcarmo.mindmap",
		issueNumber: 156,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "call_split",
		subtitle: "YAML mind map editor",
		summary:
			"Open .mindmap.yaml and .mindmap.yml files. Edit nodes and cross-references, switch layouts, and save to YAML.",
		...itemPaths("mindmap"),
	},
	{
		slug: "images",
		title: "Images",
		pluginName: "rcarmo.images",
		issueNumber: 10,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "image",
		subtitle: "Offline image tools",
		summary: "Inspect, edit and convert workspace images, rasterise SVG and create GIFs with ImageMagick WASM.",
		...itemPaths("images"),
	},
	{
		slug: "themes",
		title: "Themes",
		pluginName: "rcarmo.themes",
		issueNumber: null,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "visibility",
		subtitle: "56 Palettes & Accent Tint",
		summary: "Fifty-six UI, syntax, and terminal colour palettes with custom Default accent tinting.",
		...itemPaths("themes"),
	},
	{
		slug: "steward",
		title: "Steward",
		pluginName: "rcarmo.steward",
		issueNumber: null,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "visibility_off",
		subtitle: "Whitelist & Auto Routing",
		summary:
			"Wrap an upstream model provider in a place, hide it there, and expose only a whitelist of its models, with optional Auto routing.",
		...itemPaths("steward"),
	},
	{
		slug: "powertoys",
		title: "PowerToys",
		pluginName: "rcarmo.powertoys",
		issueNumber: 27,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "build",
		subtitle: "Composer Resize & UX Tweaks",
		summary:
			"Opt-in Pi Roam UX enhancements gated by personal preferences, starting with a vertically resizable compose box.",
		...itemPaths("powertoys"),
	},
	{
		slug: "viewer",
		title: "Viewer",
		pluginName: "rcarmo.viewer",
		issueNumber: 67,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "open_in_full",
		subtitle: "CAD · SVG · Live Scenes",
		summary:
			"3D STEP/IGES/STL & glTF viewport, vector SVG stage, capability-confined Three.js HTML scenes, and live file watch.",
		...itemPaths("viewer"),
	},
	{
		slug: "webterm",
		title: "Webterm",
		pluginName: "rcarmo.webterm",
		issueNumber: 70,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "terminal",
		subtitle: "Ghostty & Kitty Terminal",
		summary:
			"Persistent Ghostty WASM terminal pane with Kitty inline graphics, regex scrollback search, OSC 133 prompts, and HTML/VT export.",
		...itemPaths("webterm"),
	},
	{
		slug: "systemmap",
		title: "System Map",
		pluginName: "rcarmo.systemmap",
		issueNumber: null,
		tier: "tier3",
		tierLabel: "STUDIO",
		roamManifestIcon: "lan",
		subtitle: "Paths & Feedback Loops",
		summary: "Trace connections on shared system maps with live cursors, highlights and agent tools.",
		...itemPaths("systemmap"),
	},
	{
		slug: "hydra",
		title: "Hydra",
		pluginName: "rcarmo.hydra",
		issueNumber: null,
		tier: "tier4",
		tierLabel: "INFRA",
		roamManifestIcon: "settings_ethernet",
		subtitle: "Remote machines",
		summary: "Connect Linux machines to Pi Roam over Iroh with a single-use installation command.",
		...itemPaths("hydra"),
	},
	{
		slug: "proxmox",
		title: "Proxmox",
		pluginName: "rcarmo.proxmox",
		issueNumber: 11,
		tier: "tier4",
		tierLabel: "INFRA",
		roamManifestIcon: "computer",
		subtitle: "PVE Cluster & VMs",
		summary:
			"Proxmox VE cluster status dashboard, QEMU/LXC lifecycle controls, snapshot management, and safety-gated tools.",
		...itemPaths("proxmox"),
	},
	{
		slug: "portainer",
		title: "Portainer",
		pluginName: "rcarmo.portainer",
		issueNumber: 12,
		tier: "tier4",
		tierLabel: "INFRA",
		roamManifestIcon: "layers",
		subtitle: "Docker & Stacks",
		summary:
			"Container fleet overview, Compose stack inspection, streaming container logs, and controlled stack redeploys.",
		...itemPaths("portainer"),
	},
	{
		slug: "syncthing",
		title: "Syncthing",
		pluginName: "rcarmo.syncthing",
		issueNumber: null,
		tier: "tier4",
		tierLabel: "INFRA",
		roamManifestIcon: "folder",
		subtitle: "Folder synchronisation",
		summary: "Pair devices, share local folders and keep earlier versions with a managed Syncthing daemon.",
		...itemPaths("syncthing"),
	},
	{
		slug: "restic",
		title: "Restic",
		pluginName: "rcarmo.restic",
		issueNumber: 13,
		tier: "tier4",
		tierLabel: "INFRA",
		roamManifestIcon: "archive",
		subtitle: "Encrypted Backups",
		summary:
			"Encrypted Restic repository browser, snapshot diffing, retention policy checks, and verifiable restore drills.",
		...itemPaths("restic"),
	},
	{
		slug: "keepass",
		title: "KeePass",
		pluginName: "rcarmo.keepass",
		issueNumber: 25,
		tier: "tier4",
		tierLabel: "INFRA",
		roamManifestIcon: "key",
		subtitle: "KDBX Vault & OTP",
		summary:
			"Wrapper for keepass-mcp providing pi.secrets-unlocked .kdbx lookup, live TOTP codes, and SSH key inspection.",
		...itemPaths("keepass"),
	},
	{
		slug: "turnstile",
		title: "Turnstile",
		pluginName: "rcarmo.turnstile",
		issueNumber: null,
		tier: "tier4",
		tierLabel: "INFRA",
		roamManifestIcon: "lock",
		subtitle: "Passkeys and authenticator codes",
		summary: "Passkey and authenticator-code sign-in for existing Pi accounts.",
		...itemPaths("turnstile"),
	},
	{
		slug: "browser",
		title: "Browser",
		pluginName: "rcarmo.browser",
		issueNumber: 14,
		tier: "tier4",
		tierLabel: "INFRA",
		roamManifestIcon: "public",
		subtitle: "CDP Automation",
		summary:
			"Managed Chromium CDP session controller, accessibility tree snapshots, visual viewport preview, and web actions.",
		...itemPaths("browser"),
	},
	{
		slug: "telegram",
		title: "Telegram",
		pluginName: "rcarmo.telegram",
		issueNumber: 15,
		tier: "tier5",
		tierLabel: "BRIDGE",
		roamManifestIcon: "forum",
		subtitle: "Forum Topic Bridge",
		summary:
			"Bidirectional Telegram Bot & supergroup forum-topic bridge mapping threads cleanly to Pi Roam sessions.",
		...itemPaths("telegram"),
	},
	{
		slug: "crm",
		title: "CRM",
		pluginName: "rcarmo.crm",
		issueNumber: 360,
		tier: "tier5",
		tierLabel: "BRIDGE",
		roamManifestIcon: "group",
		subtitle: "Contacts & Email Archive",
		summary:
			"Workspace-scoped contacts, organisations and pipelines with original MIME and bounded attachment downloads.",
		...itemPaths("crm"),
	},
	{
		slug: "mail",
		title: "Mail",
		pluginName: "rcarmo.mail",
		issueNumber: 16,
		tier: "tier5",
		tierLabel: "BRIDGE",
		roamManifestIcon: "inbox",
		subtitle: "EML & Outbound Mail",
		summary:
			"Inbound `.eml` / IMAP triage thing view, attachment extraction, and human-approved outbound SMTP/API dispatch.",
		...itemPaths("mail"),
	},
	{
		slug: "astgrep",
		title: "AST-Grep",
		pluginName: "rcarmo.astgrep",
		issueNumber: 17,
		tier: "tier5",
		tierLabel: "DEV",
		roamManifestIcon: "search",
		subtitle: "Structural AST Rewrite",
		summary:
			"Syntax-aware structural code search, rule linting, and previewable multi-file AST rewrites powered by ast-grep.",
		...itemPaths("astgrep"),
	},
	{
		slug: "autoresearch",
		title: "Autoresearch",
		pluginName: "rcarmo.autoresearch",
		issueNumber: 18,
		tier: "tier5",
		tierLabel: "LAB",
		roamManifestIcon: "auto_awesome",
		subtitle: "Experiment Loops",
		summary:
			"Hypothesis-driven benchmark loops, metric scorecards, keep/revert branch gates, and experiment lab notebooks.",
		...itemPaths("autoresearch"),
	},
];

export const TIER_COLOR_TOKEN: Record<TierId, CellColor> = {
	brand: "claw",
	starter: "cyan",
	tier1: "coral",
	tier2: "yellow",
	tier3: "blue",
	tier4: "green",
	tier5: "violet",
};

interface CellSpec {
	originX: number;
	originY: number;
	cellSize: number;
	cells: readonly (readonly [number, number, CellColor])[];
}

interface IconGeometrySpec {
	componentName?: string;
	/** Render the cropped geometry in a native monochrome 24×24 viewBox at UI sizes. */
	nativeMonochrome?: boolean;
	wire: readonly string[];
	groups: readonly CellSpec[];
	polygons?: readonly (readonly [string, CellColor])[];
}

function fmtCoord(n: number): string {
	return Number(n.toFixed(2)).toString();
}

/**
 * Projects a 2x2 grid of mosaic squares onto an isometric parallelogram face
 * defined by `origin` and edge vectors `u` and `v`, preserving crisp inter-cell
 * and wireframe gaps in 3D perspective.
 */
function isoFaceQuads(
	origin: readonly [number, number],
	u: readonly [number, number],
	v: readonly [number, number],
	cells: readonly (readonly [number, number, CellColor])[],
): readonly (readonly [string, CellColor])[] {
	const bands: readonly [number, number][] = [
		[0.18, 0.46],
		[0.54, 0.82],
	];
	const pt = (s: number, t: number) =>
		`${fmtCoord(origin[0] + s * u[0] + t * v[0])},${fmtCoord(origin[1] + s * u[1] + t * v[1])}`;
	return cells.map(([col, row, color]) => {
		const [s0, s1] = bands[col]!;
		const [t0, t1] = bands[row]!;
		return [[pt(s0, t0), pt(s1, t0), pt(s1, t1), pt(s0, t1)].join(" "), color] as const;
	});
}

const PACKAGE_CUBE_SPEC: IconGeometrySpec = {
	wire: [
		`<polygon points="32,13 49,22.5 49,41.5 32,51 15,41.5 15,22.5"/>`,
		`<path d="M15 22.5L32 32L49 22.5M32 32V51"/>`,
	],
	groups: [],
	polygons: [
		...isoFaceQuads(
			[32, 13],
			[17, 9.5],
			[-17, 9.5],
			[
				[0, 0, "yellow"],
				[1, 0, "coral"],
				[1, 1, "yellow"],
			],
		),
		...isoFaceQuads(
			[15, 22.5],
			[17, 9.5],
			[0, 19],
			[
				[0, 0, "blue"],
				[1, 0, "cyan"],
				[0, 1, "green"],
				[1, 1, "blue"],
			],
		),
		...isoFaceQuads(
			[32, 32],
			[17, -9.5],
			[0, 19],
			[
				[0, 0, "coral"],
				[1, 0, "green"],
				[0, 1, "yellow"],
			],
		),
	],
};

export const ICON_SPECS: Record<string, IconGeometrySpec> = {
	_default: PACKAGE_CUBE_SPEC,
	brand: {
		wire: [`<rect x="14" y="14" width="36" height="36" rx="6"/>`, `<path d="M26 14V10M38 14V10M50 26H54M50 38H54"/>`],
		groups: [
			{
				originX: 20,
				originY: 20,
				cellSize: 5,
				cells: [
					[0, 0, "coral"],
					[0, 1, "coral"],
					[0, 2, "coral"],
					[1, 0, "blue"],
					[1, 2, "coral"],
					[2, 0, "blue"],
					[2, 1, "blue"],
					[2, 3, "yellow"],
					[3, 0, "blue"],
					[3, 3, "yellow"],
				],
			},
		],
	},
	sample: {
		wire: [`<rect x="15" y="15" width="34" height="34" rx="5" stroke-dasharray="4 3"/>`],
		groups: [
			{
				originX: 23.5,
				originY: 23.5,
				cellSize: 5,
				cells: [
					[0, 1, "cyan"],
					[1, 0, "blue"],
					[1, 1, "coral"],
					[1, 2, "cyan"],
					[2, 1, "yellow"],
				],
			},
		],
	},
	scheduler: {
		wire: [
			`<circle cx="32" cy="33" r="17"/>`,
			`<path d="M27 12H37M32 12V16"/>`,
			`<polyline points="32,23 32,33 39,38"/>`,
		],
		groups: [
			{
				originX: 35,
				originY: 22,
				cellSize: 3.8,
				cells: [
					[0, 0, "coral"],
					[0, 1, "yellow"],
					[1, 0, "cyan"],
					[1, 1, "coral"],
				],
			},
		],
	},
	dream: {
		wire: [
			`<path d="M39 42.5C30.5 42.5 23.5 35.5 23.5 27C23.5 22.8 25.2 19 28 16.2C20.8 17.8 15.5 24.2 15.5 31.8C15.5 40.7 22.8 48 31.7 48C37.6 48 42.8 44.8 45.6 40.1C43.6 41.6 41.4 42.5 39 42.5Z"/>`,
		],
		groups: [
			{
				originX: 32,
				originY: 16,
				cellSize: 4.5,
				cells: [
					[0, 1, "yellow"],
					[1, 0, "coral"],
					[1, 2, "cyan"],
					[2, 1, "blue"],
				],
			},
		],
	},
	goals: {
		wire: [`<circle cx="32" cy="32" r="17"/>`, `<path d="M32 11V16M32 48V53M11 32H16M48 32H53"/>`],
		groups: [
			{
				originX: 23.5,
				originY: 23.5,
				cellSize: 5,
				cells: [
					[0, 1, "blue"],
					[1, 0, "cyan"],
					[1, 1, "coral"],
					[1, 2, "cyan"],
					[2, 1, "yellow"],
				],
			},
		],
	},
	decisions: {
		wire: [
			`<path d="M16 17h32a4 4 0 0 1 4 4v19a4 4 0 0 1-4 4H29l-10 7v-7h-3a4 4 0 0 1-4-4V21a4 4 0 0 1 4-4Z"/>`,
			`<path d="m18 28 3 3 5-6M18 37l6 0"/>`,
		],
		groups: [
			{
				originX: 30,
				originY: 25,
				cellSize: 5,
				cells: [
					[0, 0, "green"],
					[0, 1, "green"],
					[0, 2, "cyan"],
				],
			},
			{
				originX: 30,
				originY: 34.5,
				cellSize: 5,
				cells: [
					[0, 0, "blue"],
					[0, 1, "blue"],
				],
			},
		],
	},
	plan: {
		wire: [
			`<rect x="25" y="12" width="14" height="5" rx="2"/>`,
			`<path d="M25 14.5H18.5C16.6 14.5 15 16.1 15 18V47.5C15 49.4 16.6 51 18.5 51H45.5C47.4 51 49 49.4 49 47.5V18C49 16.1 47.4 14.5 45.5 14.5H39"/>`,
			`<rect x="20" y="40" width="4.8" height="4.8" rx="0.9"/>`,
			`<line x1="28.5" y1="42.4" x2="41.5" y2="42.4"/>`,
		],
		groups: [
			{ originX: 20, originY: 22, cellSize: 4.8, cells: [[0, 0, "green"]] },
			{
				originX: 28.5,
				originY: 22,
				cellSize: 4.8,
				cells: [
					[0, 0, "blue"],
					[0, 1, "blue"],
					[0, 2, "cyan"],
				],
			},
			{ originX: 20, originY: 31, cellSize: 4.8, cells: [[0, 0, "coral"]] },
			{
				originX: 28.5,
				originY: 31,
				cellSize: 4.8,
				cells: [
					[0, 0, "yellow"],
					[0, 1, "yellow"],
				],
			},
		],
	},
	notify: {
		wire: [
			`<path d="M29 16C22.5 16 18 21 18 27.5V38H40V27.5C40 21 35.5 16 29 16Z"/>`,
			`<path d="M14 38H44M25 42A4 4 0 0 0 33 42"/>`,
		],
		groups: [
			{
				originX: 37,
				originY: 14,
				cellSize: 4.5,
				cells: [
					[0, 1, "claw"],
					[0, 2, "yellow"],
					[1, 0, "coral"],
					[1, 1, "coral"],
				],
			},
		],
	},
	webhooks: {
		wire: [
			`<path d="M13 41C13 31 20 24 30 24H35"/>`,
			`<polyline points="31,19 36,24 31,29"/>`,
			`<circle cx="44" cy="24" r="5.5"/>`,
			`<path d="M44 29.5V39C44 44.5 40 48 35 48C30 48 27 45 27 41"/>`,
		],
		groups: [
			{
				originX: 13,
				originY: 44,
				cellSize: 4.2,
				cells: [
					[0, 0, "violet"],
					[0, 1, "coral"],
					[1, 0, "yellow"],
				],
			},
		],
	},
	github: {
		wire: [
			`<path d="M20 22V42M20 38C20 29 44 37 44 24V22"/>`,
			`<circle cx="20" cy="17" r="5"/>`,
			`<circle cx="44" cy="17" r="5"/>`,
			`<circle cx="20" cy="47" r="5"/>`,
		],
		groups: [
			{
				originX: 31,
				originY: 37,
				cellSize: 6,
				cells: [
					[1, 0, "blue"],
					[1, 1, "cyan"],
					[1, 2, "green"],
					[0, 2, "green"],
				],
			},
		],
	},
	gitea: {
		wire: [
			`<path d="M15 20H40V34A10 10 0 0 1 30 44H25A10 10 0 0 1 15 34ZM40 24H46A6 6 0 0 1 46 36H40M14 48H42"/>`,
			`<path d="M22.5 29V37M22.5 33H32.5V29"/>`,
		],
		groups: [
			{
				originX: 20.5,
				originY: 25,
				cellSize: 4,
				cells: [
					[0, 0, "green"],
					[0, 2, "cyan"],
					[2, 0, "green"],
				],
			},
		],
	},
	usage: {
		wire: [`<path d="M15 16V48H49"/>`, `<path d="M18 24L29 19L44 15" stroke-dasharray="2 3"/>`],
		groups: [
			{
				originX: 19,
				originY: 22,
				cellSize: 5,
				cells: [
					[3, 0, "blue"],
					[2, 1, "cyan"],
					[3, 1, "cyan"],
					[1, 2, "yellow"],
					[2, 2, "yellow"],
					[3, 2, "yellow"],
					[0, 3, "coral"],
					[1, 3, "coral"],
					[2, 3, "coral"],
					[3, 3, "coral"],
				],
			},
		],
	},
	daisy: {
		wire: [
			`<circle cx="32" cy="32" r="20"/>`,
			`<circle cx="32" cy="32" r="13"/>`,
			`<circle cx="32" cy="32" r="6"/>`,
			`<path d="M32 12V26M52 32H39M22 49L25 44M15 22L20 25"/>`,
		],
		groups: [],
		polygons: [
			["32,12 42,15 49,22 52,32 49,42 44,39 46,32 44,25 39,20 32,18", "coral"],
			["49,42 42,49 32,52 22,49 25,44 32,46 39,44 44,39", "yellow"],
			["22,49 15,42 12,32 15,22 20,25 18,32 20,39 25,44", "green"],
			["15,22 22,15 32,12 32,18 25,20 20,25", "blue"],
			["32,19 38,21 43,26 45,32 39,32 38,28 36,26 32,25", "cyan"],
			["45,32 43,38 38,43 32,45 26,43 28,38 32,39 36,38 38,36 39,32", "violet"],
			["26,43 21,38 19,32 21,26 25,21 32,19 32,25 28,26 26,28 25,32 26,36 28,38", "coral"],
		],
	},
	subscriptions: {
		wire: [`<rect x="14" y="15" width="36" height="34" rx="4"/>`, `<path d="M25 15V49M29 25H46M29 35H46M29 45H46"/>`],
		groups: [
			{
				originX: 17.5,
				originY: 20,
				cellSize: 4.5,
				cells: [
					[0, 0, "blue"],
					[1, 0, "cyan"],
				],
			},
			{
				originX: 29,
				originY: 18.5,
				cellSize: 4.4,
				cells: [
					[0, 0, "green"],
					[0, 1, "green"],
					[0, 2, "cyan"],
				],
			},
			{
				originX: 29,
				originY: 28.5,
				cellSize: 4.4,
				cells: [
					[0, 0, "blue"],
					[0, 1, "yellow"],
					[0, 2, "coral"],
				],
			},
			{
				originX: 29,
				originY: 38.5,
				cellSize: 4.4,
				cells: [
					[0, 0, "green"],
					[0, 1, "cyan"],
				],
			},
		],
	},
	telemetry: {
		wire: [`<rect x="14" y="15" width="36" height="34" rx="4"/>`, `<line x1="20" y1="15" x2="20" y2="49"/>`],
		groups: [
			{
				originX: 23,
				originY: 20,
				cellSize: 4.8,
				cells: [
					[0, 0, "blue"],
					[0, 1, "blue"],
					[0, 2, "cyan"],
					[1, 1, "yellow"],
					[1, 2, "yellow"],
					[1, 3, "yellow"],
					[2, 2, "coral"],
					[2, 3, "coral"],
					[3, 0, "green"],
					[3, 1, "green"],
				],
			},
		],
	},
	editor: {
		wire: [`<rect x="11" y="15" width="42" height="34" rx="4"/>`, `<line x1="11" y1="22" x2="53" y2="22"/>`],
		groups: [
			{
				originX: 16,
				originY: 26,
				cellSize: 2.8,
				cells: [
					[0, 2, "coral"],
					[1, 1, "coral"],
					[2, 0, "coral"],
					[3, 1, "coral"],
					[4, 2, "coral"],
					[0, 5, "yellow"],
					[1, 5, "yellow"],
					[2, 4, "yellow"],
					[3, 3, "yellow"],
					[4, 3, "yellow"],
					[0, 6, "blue"],
					[1, 7, "blue"],
					[2, 8, "blue"],
					[3, 7, "blue"],
					[4, 6, "blue"],
				],
			},
		],
	},
	flint: {
		wire: [
			`<path d="M19 13H39L46 20V51H19V13Z"/>`,
			`<polyline points="39,13 39,20 46,20"/>`,
			`<path d="M25 45L32 36L39 45M28.5 42H35.5"/>`,
		],
		groups: [
			{
				originX: 24,
				originY: 24,
				cellSize: 3.6,
				cells: [
					[0, 0, "violet"],
					[0, 1, "blue"],
					[0, 2, "cyan"],
					[1, 0, "coral"],
					[1, 1, "blue"],
					[1, 2, "cyan"],
				],
			},
		],
	},
	office: {
		wire: [`<path d="M18 13H38L46 21V50H18V13Z"/>`, `<polyline points="38,13 38,21 46,21"/>`],
		groups: [
			{
				originX: 23,
				originY: 25,
				cellSize: 5,
				cells: [
					[0, 0, "coral"],
					[0, 1, "coral"],
					[0, 2, "blue"],
					[1, 0, "yellow"],
					[1, 1, "yellow"],
					[1, 2, "cyan"],
					[2, 0, "blue"],
					[2, 1, "cyan"],
					[2, 2, "green"],
				],
			},
		],
	},
	drawio: {
		wire: [`<path d="M32 23V34M21 34H43M21 34V39M43 34V39"/>`],
		groups: [
			{
				originX: 26.5,
				originY: 14,
				cellSize: 5,
				cells: [
					[0, 0, "coral"],
					[0, 1, "coral"],
				],
			},
			{
				originX: 15.5,
				originY: 40,
				cellSize: 5,
				cells: [
					[0, 0, "yellow"],
					[0, 1, "yellow"],
				],
			},
			{
				originX: 37.5,
				originY: 40,
				cellSize: 5,
				cells: [
					[0, 0, "blue"],
					[0, 1, "cyan"],
				],
			},
		],
	},
	puck: {
		wire: [
			`<rect x="12" y="19" width="17" height="27" rx="2"/><rect x="35" y="14" width="17" height="37" rx="2"/><path d="M16 33H25M39 30H48M39 42H48"/>`,
		],
		groups: [
			{
				originX: 16,
				originY: 23,
				cellSize: 4,
				cells: [
					[0, 0, "blue"],
					[0, 1, "cyan"],
				],
			},
			{
				originX: 39,
				originY: 19,
				cellSize: 4,
				cells: [
					[0, 0, "yellow"],
					[1, 0, "coral"],
				],
			},
		],
	},
	kanban: {
		wire: [`<rect x="12" y="14" width="40" height="36" rx="4"/>`, `<path d="M12 23H52M25 14V50M39 14V50"/>`],
		groups: [
			{
				originX: 16,
				originY: 28,
				cellSize: 5,
				cells: [
					[0, 0, "blue"],
					[1, 0, "blue"],
					[2, 0, "blue"],
				],
			},
			{
				originX: 29.5,
				originY: 28,
				cellSize: 5,
				cells: [
					[0, 0, "coral"],
					[1, 0, "coral"],
				],
			},
			{ originX: 43, originY: 28, cellSize: 5, cells: [[0, 0, "green"]] },
		],
	},
	mindmap: {
		wire: [
			`<path d="M23 32H31M39 18H31V46H39"/>`,
			`<rect x="12" y="26.5" width="11" height="11" rx="3"/>`,
			`<rect x="39" y="12.5" width="13" height="11" rx="3"/>`,
			`<rect x="39" y="40.5" width="13" height="11" rx="3"/>`,
		],
		groups: [
			{ originX: 15, originY: 29.5, cellSize: 5, cells: [[0, 0, "coral"]] },
			{ originX: 43, originY: 15.5, cellSize: 5, cells: [[0, 0, "blue"]] },
			{ originX: 43, originY: 43.5, cellSize: 5, cells: [[0, 0, "cyan"]] },
		],
	},
	images: {
		wire: [`<rect x="14" y="16" width="36" height="32" rx="4"/>`, `<circle cx="23" cy="25" r="3.2"/>`],
		groups: [
			{
				originX: 20,
				originY: 29,
				cellSize: 4.5,
				cells: [
					[2, 0, "blue"],
					[1, 1, "cyan"],
					[2, 1, "blue"],
					[2, 2, "cyan"],
					[0, 3, "coral"],
					[1, 2, "coral"],
					[1, 3, "coral"],
					[1, 4, "yellow"],
					[2, 3, "coral"],
					[2, 4, "yellow"],
				],
			},
		],
	},
	themes: {
		wire: [
			`<rect x="14" y="15" width="36" height="34" rx="5"/>`,
			`<path d="M14 23H50"/>`,
			`<circle cx="19" cy="19" r="1.2"/>`,
		],
		groups: [
			{
				originX: 20,
				originY: 26.5,
				cellSize: 6.2,
				cells: [
					[0, 0, "coral"],
					[0, 1, "yellow"],
					[0, 2, "green"],
					[1, 0, "blue"],
					[1, 1, "cyan"],
					[1, 2, "violet"],
					[2, 0, "claw"],
					[2, 1, "yellow"],
					[2, 2, "blue"],
				],
			},
		],
	},
	steward: {
		wire: [
			`<path d="M14 32c5-8 11-12 18-12s13 4 18 12c-5 8-11 12-18 12S19 40 14 32Z"/>`,
			`<circle cx="32" cy="32" r="5"/>`,
			`<path d="M16 48L48 16"/>`,
		],
		groups: [
			{
				originX: 27,
				originY: 27,
				cellSize: 4.5,
				cells: [
					[0, 0, "coral"],
					[1, 1, "blue"],
				],
			},
		],
	},
	powertoys: {
		wire: [
			`<path d="M39.5 16.5A9.5 9.5 0 0 0 28.2 28.8L17.8 39.2A3.8 3.8 0 0 0 23.2 44.6L33.6 34.2A9.5 9.5 0 0 0 45.9 22.9L40.6 28.2L36.2 27.2L35.2 22.8Z"/>`,
		],
		groups: [
			{
				originX: 16.5,
				originY: 16.5,
				cellSize: 4.5,
				cells: [
					[0, 0, "yellow"],
					[0, 1, "coral"],
					[1, 0, "blue"],
				],
			},
			{
				originX: 36,
				originY: 36,
				cellSize: 5,
				cells: [
					[0, 0, "coral"],
					[0, 1, "yellow"],
					[1, 0, "blue"],
					[1, 1, "green"],
				],
			},
		],
	},
	viewer: {
		wire: [
			`<path d="M14 22V15H21M43 15H50V22M14 42V49H21M43 49H50V42"/>`,
			`<polygon points="32,17 45,24.5 45,39.5 32,47 19,39.5 19,24.5"/>`,
			`<path d="M19 24.5L32 32L45 24.5M32 32V47"/>`,
		],
		groups: [],
		polygons: [
			...isoFaceQuads(
				[32, 17],
				[13, 7.5],
				[-13, 7.5],
				[
					[0, 0, "cyan"],
					[1, 0, "blue"],
					[1, 1, "cyan"],
				],
			),
			...isoFaceQuads(
				[19, 24.5],
				[13, 7.5],
				[0, 15],
				[
					[0, 0, "blue"],
					[1, 0, "cyan"],
					[0, 1, "blue"],
					[1, 1, "coral"],
				],
			),
			...isoFaceQuads(
				[32, 32],
				[13, -7.5],
				[0, 15],
				[
					[0, 0, "coral"],
					[1, 0, "yellow"],
					[0, 1, "yellow"],
				],
			),
		],
	},
	webterm: {
		wire: [
			`<rect x="13" y="15" width="38" height="34" rx="4.5"/>`,
			`<path d="M13 22.5H51"/>`,
			`<circle cx="18" cy="18.8" r="1.1"/>`,
			`<polyline points="18,29.5 23.5,34.5 18,39.5"/>`,
			`<line x1="25" y1="40.5" x2="29.5" y2="40.5"/>`,
		],
		groups: [
			{
				originX: 33,
				originY: 28.5,
				cellSize: 4.2,
				cells: [
					[0, 0, "cyan"],
					[0, 1, "blue"],
					[1, 0, "blue"],
					[1, 1, "coral"],
					[1, 2, "yellow"],
					[2, 1, "yellow"],
					[2, 2, "coral"],
				],
			},
		],
	},
	systemmap: {
		componentName: "SystemMapIcon",
		wire: [
			`<path d="M16 26V21Q16 16 21 16H22.5M41.5 16H43Q48 16 48 21V26"/>`,
			`<path d="M22 32H26M38 32H42"/>`,
			`<path d="M16 38V43Q16 48 21 48H22.5M41.5 48H43Q48 48 48 43V38"/>`,
		],
		groups: [
			{
				originX: 25.5,
				originY: 13,
				cellSize: 6,
				cells: [
					[0, 0, "blue"],
					[0, 1, "blue"],
				],
			},
			{ originX: 13, originY: 29, cellSize: 6, cells: [[0, 0, "cyan"]] },
			{ originX: 29, originY: 29, cellSize: 6, cells: [[0, 0, "coral"]] },
			{ originX: 45, originY: 29, cellSize: 6, cells: [[0, 0, "cyan"]] },
			{
				originX: 25.5,
				originY: 45,
				cellSize: 6,
				cells: [
					[0, 0, "blue"],
					[0, 1, "blue"],
				],
			},
		],
	},
	hydra: {
		wire: [`<path d="M16 21V27L32 36L48 27V21M32 21V43"/>`, `<rect x="22" y="43" width="20" height="8" rx="2"/>`],
		groups: [
			{ originX: 12, originY: 13, cellSize: 8, cells: [[0, 0, "cyan"]] },
			{ originX: 28, originY: 13, cellSize: 8, cells: [[0, 0, "blue"]] },
			{ originX: 44, originY: 13, cellSize: 8, cells: [[0, 0, "coral"]] },
		],
	},
	proxmox: {
		wire: [
			`<rect x="14" y="14" width="36" height="14" rx="3"/>`,
			`<rect x="14" y="36" width="36" height="14" rx="3"/>`,
			`<path d="M26 28L38 36M38 28L26 36"/>`,
		],
		groups: [
			{
				originX: 18,
				originY: 18.5,
				cellSize: 5,
				cells: [
					[0, 0, "coral"],
					[0, 1, "yellow"],
					[0, 2, "blue"],
				],
			},
			{
				originX: 18,
				originY: 40.5,
				cellSize: 5,
				cells: [
					[0, 0, "green"],
					[0, 1, "cyan"],
					[0, 2, "blue"],
				],
			},
		],
	},
	portainer: {
		wire: [`<path d="M13 36H51L46 47H18L13 36Z"/>`, `<path d="M42 20V36M36 20H46"/>`],
		groups: [
			{
				originX: 17,
				originY: 17,
				cellSize: 5,
				cells: [
					[0, 1, "coral"],
					[0, 2, "yellow"],
					[1, 0, "blue"],
					[1, 1, "cyan"],
					[1, 2, "green"],
					[2, 0, "blue"],
					[2, 1, "cyan"],
					[2, 2, "yellow"],
				],
			},
		],
	},
	syncthing: {
		wire: [
			`<path d="M14 30A18 18 0 0 1 47 22L49 25M49 16V25H40"/>`,
			`<path d="M50 34A18 18 0 0 1 17 42L15 39M15 48V39H24"/>`,
		],
		groups: [
			{
				originX: 24,
				originY: 24,
				cellSize: 4.7,
				cells: [
					[0, 0, "green"],
					[0, 1, "green"],
					[1, 1, "cyan"],
					[2, 1, "blue"],
					[2, 2, "blue"],
				],
			},
		],
	},
	restic: PACKAGE_CUBE_SPEC,
	keepass: {
		wire: [`<path d="M22 27V21A10 10 0 0 1 42 21V27"/>`, `<rect x="16" y="27" width="32" height="22" rx="4"/>`],
		groups: [
			{
				originX: 23.5,
				originY: 32.5,
				cellSize: 5,
				cells: [
					[0, 0, "green"],
					[0, 1, "yellow"],
					[0, 2, "green"],
					[1, 0, "cyan"],
					[1, 1, "coral"],
					[1, 2, "cyan"],
				],
			},
		],
	},
	turnstile: {
		nativeMonochrome: true,
		wire: [
			`<path d="M22 28V22a6 6 0 0 1 6-6h8a6 6 0 0 1 6 6v6"/>`,
			`<rect x="14" y="28" width="36" height="20" rx="4"/>`,
		],
		groups: [
			{
				originX: 23.5,
				originY: 35.5,
				cellSize: 5,
				cells: [
					[0, 0, "green"],
					[0, 2, "cyan"],
				],
			},
		],
	},
	browser: {
		wire: [
			`<rect x="13" y="15" width="38" height="34" rx="4"/>`,
			`<line x1="13" y1="23" x2="51" y2="23"/>`,
			`<polygon points="35,31 46,36 40.5,38.5 38,44"/>`,
		],
		groups: [
			{
				originX: 18,
				originY: 27,
				cellSize: 5,
				cells: [
					[0, 0, "coral"],
					[0, 1, "yellow"],
					[1, 0, "blue"],
					[1, 1, "cyan"],
					[2, 0, "blue"],
				],
			},
		],
	},
	telegram: {
		wire: [`<polygon points="14,30 49,16 39,48 29,37"/>`, `<line x1="29" y1="37" x2="49" y2="16"/>`],
		groups: [
			{
				originX: 15,
				originY: 39,
				cellSize: 4.5,
				cells: [
					[0, 0, "cyan"],
					[0, 1, "blue"],
					[1, 0, "coral"],
					[1, 1, "yellow"],
				],
			},
		],
	},
	crm: {
		wire: [
			`<rect x="15" y="16" width="34" height="32" rx="4"/>`,
			`<circle cx="25" cy="26" r="4"/>`,
			`<path d="M19 36C19 31 22 29 25 29C28 29 31 31 31 36"/>`,
			`<path d="M36 25H44M36 32H44M36 39H44"/>`,
		],
		groups: [
			{
				originX: 23.5,
				originY: 44,
				cellSize: 4,
				cells: [
					[0, 0, "coral"],
					[0, 1, "blue"],
					[0, 2, "yellow"],
					[0, 3, "cyan"],
				],
			},
		],
	},
	mail: {
		wire: [`<rect x="13" y="18" width="38" height="28" rx="4"/>`, `<polyline points="14,19 32,33 50,19"/>`],
		groups: [
			{
				originX: 23.5,
				originY: 34,
				cellSize: 5,
				cells: [
					[0, 1, "coral"],
					[1, 0, "blue"],
					[1, 1, "yellow"],
					[1, 2, "cyan"],
				],
			},
		],
	},
	astgrep: {
		wire: [
			`<circle cx="40" cy="40" r="8.5"/>`,
			`<line x1="46" y1="46" x2="51" y2="51"/>`,
			`<path d="M28 22L20 34M31 22L36 32"/>`,
		],
		groups: [
			{ originX: 27, originY: 14, cellSize: 6, cells: [[0, 0, "coral"]] },
			{
				originX: 15.5,
				originY: 35,
				cellSize: 5,
				cells: [
					[0, 0, "blue"],
					[0, 1, "cyan"],
				],
			},
			{ originX: 37.75, originY: 37.75, cellSize: 4.5, cells: [[0, 0, "yellow"]] },
		],
	},
	autoresearch: {
		wire: [`<path d="M26 14H38M29 14V23L19 43C18.2 44.8 19.5 47 21.5 47H42.5C44.5 47 45.8 44.8 45 43L35 23V14"/>`],
		groups: [
			{
				originX: 24.2,
				originY: 31,
				cellSize: 4.5,
				cells: [
					[0, 1, "cyan"],
					[1, 0, "coral"],
					[1, 1, "yellow"],
					[1, 2, "violet"],
					[2, 0, "coral"],
					[2, 1, "coral"],
					[2, 2, "yellow"],
				],
			},
		],
	},
};

function fmtNum(n: number): string {
	return Number(n.toFixed(2)).toString();
}

function resolveColorMap(scheme: IconColorScheme): {
	tileBg: string;
	tileStroke: string;
	wireStroke: string;
	cell: (c: CellColor) => string;
} {
	if (scheme === "light") {
		return {
			tileBg: LIGHT_ICON_THEME.tileBg,
			tileStroke: LIGHT_ICON_THEME.tileStroke,
			wireStroke: LIGHT_ICON_THEME.wireStroke,
			cell: (c) => LIGHT_ICON_THEME.cells[c],
		};
	}
	if (scheme === "dark") {
		return {
			tileBg: DARK_ICON_THEME.tileBg,
			tileStroke: DARK_ICON_THEME.tileStroke,
			wireStroke: DARK_ICON_THEME.wireStroke,
			cell: (c) => DARK_ICON_THEME.cells[c],
		};
	}
	return {
		tileBg: `var(--pmw-bg, ${LIGHT_ICON_THEME.tileBg})`,
		tileStroke: `var(--pmw-frame, ${LIGHT_ICON_THEME.tileStroke})`,
		wireStroke: `var(--pmw-wire, ${LIGHT_ICON_THEME.wireStroke})`,
		cell: (c) => `var(--pmw-${c}, ${LIGHT_ICON_THEME.cells[c]})`,
	};
}

/** Compact CSS custom property block used only inside standalone adaptive `.svg` files. */
export const ADAPTIVE_SVG_STYLE = `<style>:root{color-scheme:light dark;--pmw-bg:${LIGHT_ICON_THEME.tileBg};--pmw-frame:${LIGHT_ICON_THEME.tileStroke};--pmw-wire:${LIGHT_ICON_THEME.wireStroke};--pmw-coral:${LIGHT_ICON_THEME.cells.coral};--pmw-blue:${LIGHT_ICON_THEME.cells.blue};--pmw-yellow:${LIGHT_ICON_THEME.cells.yellow};--pmw-cyan:${LIGHT_ICON_THEME.cells.cyan};--pmw-green:${LIGHT_ICON_THEME.cells.green};--pmw-violet:${LIGHT_ICON_THEME.cells.violet};--pmw-claw:${LIGHT_ICON_THEME.cells.claw}}@media(prefers-color-scheme:dark){:root{--pmw-bg:${DARK_ICON_THEME.tileBg};--pmw-frame:${DARK_ICON_THEME.tileStroke};--pmw-wire:${DARK_ICON_THEME.wireStroke};--pmw-coral:${DARK_ICON_THEME.cells.coral};--pmw-blue:${DARK_ICON_THEME.cells.blue};--pmw-yellow:${DARK_ICON_THEME.cells.yellow};--pmw-cyan:${DARK_ICON_THEME.cells.cyan};--pmw-green:${DARK_ICON_THEME.cells.green};--pmw-violet:${DARK_ICON_THEME.cells.violet};--pmw-claw:${DARK_ICON_THEME.cells.claw}}}</style>`;

function renderCells(
	spec: IconGeometrySpec,
	cellColorFn: (c: CellColor) => string,
	indent = "  ",
	nativeJsx = false,
): string {
	const element = (tag: string, attrs: string[], color: CellColor) => {
		const fill = cellColorFn(color);
		return nativeJsx
			? [
					`${indent}<${tag}`,
					...attrs.map((attr) => `${indent}\t${attr}`),
					`${indent}\tfill={compact ? "currentColor" : "${fill}"}`,
					`${indent}/>`,
				].join("\n")
			: `${indent}<${tag} ${attrs.join(" ")} fill="${fill}"/>`;
	};
	const elements: string[] = [];
	for (const g of spec.groups) {
		const pitch = g.cellSize + 1;
		for (const [row, col, color] of g.cells) {
			const x = fmtNum(g.originX + col * pitch);
			const y = fmtNum(g.originY + row * pitch);
			const s = fmtNum(g.cellSize);
			elements.push(element("rect", [`x="${x}"`, `y="${y}"`, `width="${s}"`, `height="${s}"`, 'rx="0.8"'], color));
		}
	}
	for (const [points, color] of spec.polygons ?? []) {
		elements.push(element("polygon", [`points="${points}"`], color));
	}
	return elements.join("\n");
}

/**
 * Renders the 4 inner layers of a Pi Mosaic & Wire icon:
 *  - `"light"`: static light background (`#F7F7F5`) + dark lines (`#1D2330`)
 *  - `"dark"`: static dark background (`#16181F`) + light lines (`#B8C4D6`)
 *  - `"adaptive"`: CSS custom-property (`--pmw-*`) layers with light fallbacks (zero `<style>` tag, ideal for inline HTML)
 */
export function renderMosaicIconInner(slug: string, scheme: IconColorScheme = "adaptive"): string {
	const spec = ICON_SPECS[slug] ?? ICON_SPECS[DEFAULT_ICON_SLUG];
	if (!spec) throw new Error(`Unknown icon slug: ${slug}`);
	const colors = resolveColorMap(scheme);
	return [
		`  <rect x="2" y="2" width="60" height="60" rx="14" fill="${colors.tileBg}" stroke="${colors.tileStroke}" stroke-width="1.5"/>`,
		`  <path d="M10 13V10H13M54 13V10H51M10 51V54H13M54 51V54H51" stroke="${colors.tileStroke}" stroke-width="1.2" stroke-linecap="round"/>`,
		`  <g stroke="${colors.wireStroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none">`,
		...spec.wire.map((w) => `    ${w}`),
		`  </g>`,
		renderCells(spec, colors.cell, "  "),
	].join("\n");
}

/**
 * Renders only the inner wireframe + mosaic cells (no outer squircle pill outline or corner ticks),
 * used at small icon sizes (`<= 24px`) with `viewBox="8 8 48 48"` so small icons match native UI icons.
 */
export function renderMosaicGlyphInner(slug: string, scheme: IconColorScheme = "adaptive"): string {
	const spec = ICON_SPECS[slug] ?? ICON_SPECS[DEFAULT_ICON_SLUG];
	if (!spec) throw new Error(`Unknown icon slug: ${slug}`);
	const colors = resolveColorMap(scheme);
	return [
		`  <g stroke="${colors.wireStroke}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none">`,
		...spec.wire.map((w) => `    ${w}`),
		`  </g>`,
		renderCells(spec, colors.cell, "  "),
	].join("\n");
}

/**
 * Renders a complete standalone `<svg>` document.
 * `"adaptive"` embeds the `:root` / `@media (prefers-color-scheme: dark)` token block;
 * `"light"` and `"dark"` emit pure static attribute-only SVGs.
 */
export function renderMosaicIcon(slug: string, scheme: IconColorScheme = "adaptive"): string {
	const styleLine = scheme === "adaptive" ? `  ${ADAPTIVE_SVG_STYLE}\n` : "";
	return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none">\n${styleLine}${renderMosaicIconInner(slug, scheme)}\n</svg>\n`;
}

function svgElementToJsx(xml: string, indent: string): string {
	const jsx = xml
		.replaceAll("stroke-width=", "strokeWidth=")
		.replaceAll("stroke-linecap=", "strokeLinecap=")
		.replaceAll("stroke-linejoin=", "strokeLinejoin=")
		.replaceAll("stroke-dasharray=", "strokeDasharray=");
	return `${indent}${jsx}`;
}

/**
 * Emits a React TSX component matching Elanor’s `ElanorIcon` contract (`size = 20` default,
 * `width`/`height` overrideable, `aria-hidden` unless labeled) and binding to Pi Roam’s
 * native `--semantic-color-*` light/dark tokens as well as catalog `--pmw-*` variables.
 */
export function renderPluginIconTsx(
	slug: string,
	componentName = ICON_SPECS[slug]?.componentName ?? `${slug[0]!.toUpperCase()}${slug.slice(1)}Icon`,
): string {
	const spec = ICON_SPECS[slug] ?? ICON_SPECS[DEFAULT_ICON_SLUG];
	if (!spec) throw new Error(`Unknown icon slug: ${slug}`);
	const native = spec.nativeMonochrome;
	const fallback = (light: string, dark: string) => (native ? `light-dark(${light}, ${dark})` : light);
	const wireLines = spec.wire.map((w) => svgElementToJsx(w, "\t\t\t\t")).join("\n");
	const cellLines = renderCells(
		spec,
		(c) => `var(--pmw-${c}, ${fallback(LIGHT_ICON_THEME.cells[c], DARK_ICON_THEME.cells[c])})`,
		"\t\t\t",
		native,
	);
	const tileBg = fallback(LIGHT_ICON_THEME.tileBg, DARK_ICON_THEME.tileBg);
	const tileFrame = fallback(LIGHT_ICON_THEME.tileStroke, DARK_ICON_THEME.tileStroke);
	const tileWire = fallback(LIGHT_ICON_THEME.wireStroke, DARK_ICON_THEME.wireStroke);
	const glyph = `			<g
				stroke={
					compact
						? "${native ? "currentColor" : "var(--pmw-wire, currentColor)"}"
						: "var(--pmw-wire, var(--semantic-color-text-primary, ${tileWire}))"
				}
				strokeWidth={compact ? "${native ? "3.5" : "2.2"}" : "1.8"}
				strokeLinecap="round"
				strokeLinejoin="round"
				fill="none"
			>
${wireLines.replaceAll("/>", " />")}
			</g>
${native ? cellLines : cellLines.replaceAll("/>", " />")}`;
	// Move the same 8..56 crop to 0..24 without duplicating the tile geometry.
	const foreground = native
		? `\t\t\t<g transform={compact ? "translate(-4 -4) scale(0.5)" : undefined}>\n${glyph.replace(/^/gm, "\t")}\n\t\t\t</g>`
		: glyph;
	return `// Generated theme-adaptive Pi Mosaic & Wire icon component for \`${slug}\` (see DESIGN.md).
import type { SVGProps } from "react";

export interface ${componentName}Props extends SVGProps<SVGSVGElement> {
	readonly size?: number | string;
}

export function ${componentName}({ size = 20, ...props }: ${componentName}Props) {
	const named = props["aria-label"] != null || props["aria-labelledby"] != null;
	const rawSize = props.width ?? size;
	const numericSize = typeof rawSize === "number" ? rawSize : Number.parseFloat(String(rawSize));
	const compact = Number.isFinite(numericSize) && numericSize <= 24;
	return (
		<svg
			{...props}
			xmlns="http://www.w3.org/2000/svg"
			viewBox={compact ? "${native ? "0 0 24 24" : "8 8 48 48"}" : "0 0 64 64"}
			width={rawSize}
			height={props.height ?? size}
			fill="none"
			role={props.role ?? (named ? "img" : undefined)}
			aria-hidden={props["aria-hidden"] ?? (named ? undefined : true)}
			focusable={props.focusable ?? "false"}
			data-${slug}-icon=""
		>
			{compact ? null : (
				<>
					<rect
						x="2"
						y="2"
						width="60"
						height="60"
						rx="14"
						fill="var(--pmw-bg, var(--semantic-color-background-surface, ${tileBg}))"
						stroke="var(--pmw-frame, var(--semantic-color-border-secondary, ${tileFrame}))"
						strokeWidth="1.5"
					/>
					<path
						d="M10 13V10H13M54 13V10H51M10 51V54H13M54 51V54H51"
						stroke="var(--pmw-frame, var(--semantic-color-border-secondary, ${tileFrame}))"
						strokeWidth="1.2"
						strokeLinecap="round"
					/>
				</>
			)}
${foreground}
		</svg>
	);
}
`;
}

function escapeXml(s: string): string {
	return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Builds the reference contact sheet.
 * The sheet frame and typography adapt to system light/dark preferences via CSS variables,
 * while each card displays both explicit DARK and LIGHT icon specimen wells side-by-side.
 */
export function renderContactSheet(): string {
	const W = 1240;
	const cols = 5;
	const cardW = 216;
	const cardH = 178;
	const gapX = 20;
	const gapY = 18;
	const startX = 40;
	const startY = 148;
	const totalRows = Math.ceil(ICON_ITEMS.length / cols);
	const H = startY + totalRows * cardH + Math.max(0, totalRows - 1) * gapY + 36;

	const sheetStyle = `<style>:root{color-scheme:light dark;--cs-bg:#F6F6F3;--cs-card:#FFFFFF;--cs-border:#E2E2DE;--cs-fg:#171716;--cs-muted:#5E5E5A;--cs-subtle:#787873}@media(prefers-color-scheme:dark){:root{--cs-bg:#141413;--cs-card:#1C1C1B;--cs-border:#2E2E2C;--cs-fg:#F3F3F1;--cs-muted:#A6A6A1;--cs-subtle:#7D7D78}}</style>`;

	const cards = ICON_ITEMS.map((item, idx) => {
		const col = idx % cols;
		const row = Math.floor(idx / cols);
		const x = startX + col * (cardW + gapX);
		const y = startY + row * (cardH + gapY);
		const darkInner = renderMosaicIconInner(item.slug, "dark");
		const lightInner = renderMosaicIconInner(item.slug, "light");
		const smallGlyphInner = renderMosaicGlyphInner(item.slug, "light");
		const accent = LIGHT_ICON_THEME.cells[TIER_COLOR_TOKEN[item.tier]];
		const issueText = item.issueNumber !== null ? `#${item.issueNumber}` : item.slug === "brand" ? "REPO" : "v0.1";

		return `  <g transform="translate(${x}, ${y})">
    <rect width="${cardW}" height="${cardH}" rx="14" fill="var(--cs-card, #FFFFFF)" stroke="var(--cs-border, #E2E2DE)" stroke-width="1"/>
    <rect x="12" y="12" width="92" height="86" rx="11" fill="#18191E" stroke="#2A2E39" stroke-width="1"/>
    <rect x="112" y="12" width="92" height="86" rx="11" fill="#FCFCFA" stroke="#E4E4E0" stroke-width="1"/>
    <text x="58" y="24" font-size="8" font-weight="600" fill="#8E96A4" text-anchor="middle" letter-spacing="0.08em" font-family="system-ui, -apple-system, BlinkMacSystemFont, sans-serif">DARK</text>
    <text x="158" y="24" font-size="8" font-weight="600" fill="#6E6E6A" text-anchor="middle" letter-spacing="0.08em" font-family="system-ui, -apple-system, BlinkMacSystemFont, sans-serif">LIGHT</text>
    <svg x="27" y="29" width="62" height="62" viewBox="0 0 64 64" fill="none">
${darkInner}
    </svg>
    <svg x="119" y="30" width="52" height="52" viewBox="0 0 64 64" fill="none">
${lightInner}
    </svg>
    <svg x="176" y="60" width="22" height="22" viewBox="8 8 48 48" fill="none">
${smallGlyphInner}
    </svg>
    <rect x="14" y="108" width="46" height="16" rx="4" fill="${accent}" fill-opacity="0.15"/>
    <text x="37" y="119" font-size="9" font-weight="600" fill="${accent}" text-anchor="middle" letter-spacing="0.07em" font-family="system-ui, -apple-system, BlinkMacSystemFont, sans-serif">${escapeXml(item.tierLabel)}</text>
    <text x="66" y="119" font-size="10" font-weight="500" fill="var(--cs-subtle, #787873)" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(issueText)}</text>
    <text x="14" y="143" font-size="15.5" font-weight="400" fill="var(--cs-fg, #171716)" font-family="Iowan Old Style, Palatino Linotype, Charter, Georgia, serif">${escapeXml(item.title)}</text>
    <text x="14" y="161" font-size="11" fill="var(--cs-muted, #5E5E5A)" font-family="system-ui, -apple-system, BlinkMacSystemFont, sans-serif">${escapeXml(item.subtitle)}</text>
  </g>`;
	}).join("\n");

	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  ${sheetStyle}
  <rect width="${W}" height="${H}" fill="var(--cs-bg, #F6F6F3)"/>
  <rect x="40" y="32" width="${W - 80}" height="92" rx="16" fill="var(--cs-card, #FFFFFF)" stroke="var(--cs-border, #E2E2DE)"/>
  <rect x="66" y="57" width="9" height="9" rx="1.5" fill="${LIGHT_ICON_THEME.cells.coral}"/>
  <rect x="77" y="57" width="9" height="9" rx="1.5" fill="${LIGHT_ICON_THEME.cells.yellow}"/>
  <rect x="88" y="57" width="9" height="9" rx="1.5" fill="${LIGHT_ICON_THEME.cells.blue}"/>
  <rect x="99" y="57" width="9" height="9" rx="1.5" fill="${LIGHT_ICON_THEME.cells.cyan}"/>
  <text x="122" y="67" font-size="24" font-weight="400" fill="var(--cs-fg, #171716)" font-family="Iowan Old Style, Palatino Linotype, Charter, Georgia, serif">Pi Mosaic &amp; Wire — Dark &amp; Light Icon Sheet</text>
  <text x="122" y="94" font-size="12.5" fill="var(--cs-muted, #5E5E5A)" font-family="system-ui, -apple-system, BlinkMacSystemFont, sans-serif">System-adaptive vector assets · Light (#F7F7F5 tile + #1D2330 lines) &amp; Dark (#16181F tile + #B8C4D6 lines)</text>
  <text x="${W - 64}" y="66" font-size="10.5" font-weight="600" fill="var(--cs-muted, #5E5E5A)" text-anchor="end" letter-spacing="0.07em" font-family="system-ui, -apple-system, BlinkMacSystemFont, sans-serif">${ICON_ITEMS.length} ICONS · LIGHT &amp; DARK</text>
  <text x="${W - 64}" y="92" font-size="11" fill="var(--cs-subtle, #787873)" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">rcarmo/pi-roam-plugins</text>
${cards}
</svg>\n`;
}

if (import.meta.main) {
	const repoRoot = resolve(import.meta.dir, "..");
	const iconsDir = join(repoRoot, "assets", "icons");
	const lightDir = join(iconsDir, "light");
	const darkDir = join(iconsDir, "dark");
	mkdirSync(lightDir, { recursive: true });
	mkdirSync(darkDir, { recursive: true });

	for (const item of ICON_ITEMS) {
		writeFileSync(join(iconsDir, `${item.slug}.svg`), renderMosaicIcon(item.slug, "adaptive"), "utf8");
		writeFileSync(join(lightDir, `${item.slug}.svg`), renderMosaicIcon(item.slug, "light"), "utf8");
		writeFileSync(join(darkDir, `${item.slug}.svg`), renderMosaicIcon(item.slug, "dark"), "utf8");
	}
	writeFileSync(join(iconsDir, `${DEFAULT_ICON_SLUG}.svg`), renderMosaicIcon(DEFAULT_ICON_SLUG, "adaptive"), "utf8");
	writeFileSync(join(lightDir, `${DEFAULT_ICON_SLUG}.svg`), renderMosaicIcon(DEFAULT_ICON_SLUG, "light"), "utf8");
	writeFileSync(join(darkDir, `${DEFAULT_ICON_SLUG}.svg`), renderMosaicIcon(DEFAULT_ICON_SLUG, "dark"), "utf8");

	const manifest = {
		version: 2,
		designSystem: "pi-mosaic-wire",
		themes: {
			light: LIGHT_ICON_THEME,
			dark: DARK_ICON_THEME,
		},
		icons: ICON_ITEMS,
	};
	writeFileSync(join(iconsDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
	writeFileSync(join(iconsDir, "contact-sheet.svg"), renderContactSheet(), "utf8");

	const pluginsDir = join(repoRoot, "plugins");
	if (existsSync(pluginsDir)) {
		for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
			if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
			const specSlug = ICON_SPECS[entry.name] ? entry.name : DEFAULT_ICON_SLUG;
			writeFileSync(join(pluginsDir, entry.name, "icon.svg"), renderMosaicIcon(specSlug, "adaptive"), "utf8");
			const tsxPath = join(pluginsDir, entry.name, "icon.tsx");
			const hasWebFacet =
				existsSync(tsxPath) ||
				existsSync(join(pluginsDir, entry.name, "web.tsx")) ||
				existsSync(join(pluginsDir, entry.name, "web.ts"));
			if (hasWebFacet) {
				writeFileSync(tsxPath, renderPluginIconTsx(entry.name), "utf8");
			}
		}
	}

	console.log(`Generated ${ICON_ITEMS.length} adaptive + light + dark Pi Mosaic & Wire icons + contact-sheet.svg`);
}
