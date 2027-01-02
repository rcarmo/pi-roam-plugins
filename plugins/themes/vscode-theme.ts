// Adapted from the MIT-licensed w3cj/pi-roam-themes converter used with
// pi-roam-styles. See THIRD_PARTY_LICENSES.txt for the pinned source.
import type { ThemeMode, ThemePalette } from "./catalogue.ts";
import { mixHex, themeContrast } from "./derive.ts";

type RecordValue = Readonly<Record<string, unknown>>;
const record = (value: unknown): RecordValue | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? (value as RecordValue) : undefined;

/** Remove JSONC comments and trailing commas without changing their spelling inside a string. */
export function parseThemeJsonc(text: string): unknown {
	const string = String.raw`"(?:\\.|[^"\\])*"?`;
	try {
		return JSON.parse(
			text
				.replace(/^\uFEFF/, "")
				.replace(
					new RegExp(String.raw`(${string})|//[^\n\r]*|/\*[\s\S]*?(?:\*/|$)`, "g"),
					(_match, quoted) => quoted ?? " ",
				)
				.replace(new RegExp(String.raw`(${string})|,(?=\s*[}\]])`, "g"), "$1"),
		);
	} catch {
		return undefined;
	}
}

function hex(value: unknown): string | undefined {
	if (typeof value !== "string" || !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) return undefined;
	const digits = value.slice(1).toLowerCase();
	return `#${digits.length <= 4 ? [...digits].map((digit) => digit.repeat(2)).join("") : digits}`;
}

function over(value: unknown, ground: string): string | undefined {
	const color = hex(value);
	if (color === undefined || color.length === 7) return color;
	return mixHex(ground, color.slice(0, 7), Number.parseInt(color.slice(7), 16) / 255);
}

const scopes = {
	comment: ["comment.line.double-slash.ts"],
	function: ["meta.function-call.ts entity.name.function.ts", "support.function.ts"],
	keyword: ["keyword.control.ts", "storage.type.ts"],
	operator: ["keyword.operator.ts"],
	number: ["constant.numeric.decimal.ts", "constant.language.ts"],
	punctuation: ["punctuation.separator.comma.ts"],
	string: ["string.quoted.double.ts"],
	type: ["entity.name.type.ts", "support.type.ts", "entity.name.class.ts"],
	variable: ["variable.other.readwrite.ts"],
};

export function convertVSCodeTheme(
	file: RecordValue,
):
	| { mode: ThemeMode; name: string; palette: ThemePalette; dropped: string[] }
	| { error: string; reason: "external" | "vscode-colours" } {
	if ("include" in file || typeof file.tokenColors === "string") {
		return {
			reason: "external",
			error: "VS Code import needs a self-contained theme; merge its include or external token file first",
		};
	}
	const colors = record(file.colors) ?? {};
	const tokens = Array.isArray(file.tokenColors) ? file.tokenColors : [];
	const global = record(
		record(tokens.find((token) => record(token)?.scope === undefined && record(record(token)?.settings)))?.settings,
	);
	const type = file.type;
	const declared =
		type === "light" || type === "hcLight" || type === "hc-light"
			? "light"
			: type === "dark" || type === "hc" || type === "hcDark" || type === "hc-black"
				? "dark"
				: undefined;
	const sourceBackground = hex(colors["editor.background"]) ?? hex(global?.background);
	if (!sourceBackground && (!declared || (Object.keys(colors).length === 0 && tokens.length === 0))) {
		return { reason: "vscode-colours", error: "VS Code import needs an editor background or explicit theme type" };
	}
	const mode =
		declared ??
		(themeContrast(sourceBackground!.slice(0, 7), "#ffffff") >=
		themeContrast(sourceBackground!.slice(0, 7), "#000000")
			? "dark"
			: "light");
	const bgPrimary =
		over(sourceBackground, mode === "dark" ? "#1e1e1e" : "#ffffff") ?? (mode === "dark" ? "#1e1e1e" : "#ffffff");
	const used = new Set<string>();
	const pick = (...keys: string[]) => {
		for (const key of keys) {
			const color = over(colors[key], bgPrimary);
			if (color !== undefined) {
				used.add(key);
				return color;
			}
		}
		return undefined;
	};
	if (hex(colors["editor.background"])) used.add("editor.background");
	const textPrimary =
		pick("editor.foreground", "foreground") ??
		over(global?.foreground, bgPrimary) ??
		(mode === "dark" ? "#ffffff" : "#000000");
	const bgSecondary =
		pick("editorWidget.background", "menu.background", "sideBar.background") ?? mixHex(bgPrimary, textPrimary, 0.04);
	const rules = colorRules(tokens, bgPrimary);
	const syntax: Record<string, string> = {};
	for (const [role, examples] of Object.entries(scopes)) {
		const color = examples
			.map((example) => colorOf(rules, ["source.ts", ...example.split(" ")]))
			.find((value) => value !== undefined);
		if (color !== undefined) syntax[role] = color;
	}
	const terminal: Record<string, string> = {};
	for (const name of ["Black", "Red", "Green", "Yellow", "Blue", "Magenta", "Cyan", "White"]) {
		const normal = pick(`terminal.ansi${name}`);
		const bright = pick(`terminal.ansiBright${name}`);
		if (normal !== undefined) terminal[name.toLowerCase()] = normal;
		if (bright !== undefined) terminal[`bright-${name.toLowerCase()}`] = bright;
	}
	const palette: ThemePalette = {
		bgPrimary,
		bgSecondary,
		bgHover: pick("list.inactiveSelectionBackground", "list.hoverBackground"),
		textPrimary,
		textSecondary: pick("descriptionForeground", "sideBar.foreground") ?? mixHex(textPrimary, bgPrimary, 0.25),
		borderColor:
			pick("panel.border", "sideBar.border", "editorWidget.border") ?? mixHex(bgPrimary, textPrimary, 0.16),
		accent:
			pick("textLink.foreground", "editorInfo.foreground", "button.background") ?? syntax.keyword ?? textPrimary,
		accentHover: pick("textLink.activeForeground"),
		danger:
			pick("editorError.foreground", "errorForeground") ?? terminal.red ?? (mode === "dark" ? "#f48771" : "#c72e2e"),
		success:
			pick("gitDecoration.addedResourceForeground") ?? terminal.green ?? (mode === "dark" ? "#89d185" : "#2f7d32"),
		warning: pick("editorWarning.foreground") ?? terminal.yellow,
		codeBackground: bgPrimary,
		codeForeground: textPrimary,
		syntax,
		terminal,
	};
	return {
		mode,
		palette,
		name: typeof file.name === "string" ? file.name.trim() : "",
		dropped: [
			...Object.keys(file).filter((key) => !["$schema", "name", "type", "colors", "tokenColors"].includes(key)),
			...Object.keys(colors)
				.filter((key) => !used.has(key))
				.map((key) => `colors.${key}`),
		],
	};
}
type Rule = { readonly scope: string; readonly parents: readonly string[]; readonly color: string };

/** The theme's rules that set a text color, in its order. Entries that aren't rules are left out. */
function colorRules(tokenColors: readonly unknown[], ground: string): readonly Rule[] {
	return tokenColors.flatMap((entry) => {
		if (typeof entry !== "object" || entry === null) return [];
		const { scope, settings } = entry as { scope?: unknown; settings?: { foreground?: unknown } | null };
		const color = over(settings?.foreground, ground);
		if (color === undefined) return [];
		const selectors = Array.isArray(scope) ? scope : typeof scope === "string" ? scope.split(",") : [];
		return selectors.flatMap((selector) => {
			if (typeof selector !== "string") return [];
			const parents = selector
				.trim()
				.split(/\s+/)
				.filter((part) => part !== ">");
			const leaf = parents.pop();
			return leaf === undefined || leaf === "" ? [] : [{ scope: leaf, parents, color }];
		});
	});
}

/** The color of code whose scopes are `stack`, the outermost first; `undefined`: the theme names none. */
function colorOf(rules: readonly Rule[], stack: readonly string[]): string | undefined {
	for (let depth = stack.length - 1; depth >= 0; depth -= 1) {
		const scope = stack[depth] ?? "";
		let best: Rule | undefined;
		for (const rule of rules) {
			if (!within(scope, rule.scope) || !parentsMatch(rule.parents, stack.slice(0, depth))) continue;
			if (best === undefined || compare(rule, best) >= 0) best = rule;
		}
		if (best !== undefined) return best.color;
	}
	return undefined;
}

function within(scope: string, selector: string): boolean {
	return scope === selector || scope.startsWith(`${selector}.`);
}

function parentsMatch(parents: readonly string[], stack: readonly string[]): boolean {
	let left = parents.length;
	for (let i = stack.length - 1; i >= 0 && left > 0; i -= 1)
		if (within(stack[i] ?? "", parents[left - 1] ?? "")) left -= 1;
	return left === 0;
}

function compare(a: Rule, b: Rule): number {
	const depth = a.scope.split(".").length - b.scope.split(".").length;
	if (depth !== 0) return depth;
	for (let i = 1; i <= Math.min(a.parents.length, b.parents.length); i += 1) {
		const length = (a.parents.at(-i)?.length ?? 0) - (b.parents.at(-i)?.length ?? 0);
		if (length !== 0) return length;
	}
	return a.parents.length - b.parents.length;
}
