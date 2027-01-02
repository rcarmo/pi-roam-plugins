// Test-only. Parse source declarations without loading production facets or evaluating their exports.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type BindingName,
	canHaveModifiers,
	isClassDeclaration,
	isEnumDeclaration,
	isExportAssignment,
	isExportDeclaration,
	isFunctionDeclaration,
	isIdentifier,
	isNamedExports,
	isNamespaceExport,
	isOmittedExpression,
	isStringLiteral,
	isVariableDeclaration,
	isVariableStatement,
	type Node,
	NodeFlags,
	SyntaxKind,
} from "typescript/ast";
import { API } from "typescript/async";

function names(binding: BindingName | undefined): string[] {
	if (!binding) return [];
	if (isIdentifier(binding)) return [binding.text];
	return binding.elements.flatMap((item) => (isOmittedExpression(item) ? [] : names(item.name)));
}

export async function readPuckSources(root: string) {
	const result: Record<string, { exports: string[]; declared: string[]; visuals: string[] }> = {};
	const api = new API();
	try {
		for (const path of readdirSync(join(root, "shared"), { recursive: true, encoding: "utf8" }).sort()) {
			if (!/\.tsx?$/.test(path) || /(?:^|\/)(?:preview|test)\/|\.test\./.test(path)) continue;
			const file = join(root, "shared", path);
			const parse = await api.createSourceFile(file, readFileSync(file, "utf8"));
			try {
				const exports = new Set<string>();
				const declared = new Set<string>();
				const visuals = new Set<string>();
				const source = parse.sourceFile;
				const addExport = (name: string) => {
					if (exports.has(name)) throw new Error(`Duplicate value export ${path}#${name}`);
					exports.add(name);
				};
				function visit(node: typeof source | Node) {
					if (node.flags & NodeFlags.ThisNodeHasError) throw new Error(`Could not parse ${path}`);
					if ((isFunctionDeclaration(node) || isClassDeclaration(node) || isEnumDeclaration(node)) && node.name)
						declared.add(node.name.text);
					if (isVariableDeclaration(node)) for (const name of names(node.name)) declared.add(name);
					node.forEachChild(visit);
				}
				visit(source);
				for (const stmt of source.statements) {
					if (isExportDeclaration(stmt)) {
						if (stmt.isTypeOnly) continue;
						const clause = stmt.exportClause;
						const spec =
							stmt.moduleSpecifier && isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : "";
						if (!clause) addExport(`* from ${spec}`);
						else if (isNamespaceExport(clause)) addExport(`${clause.name.text}=* from ${spec}`);
						else if (isNamedExports(clause))
							for (const part of clause.elements) {
								if (part.isTypeOnly) continue;
								const name = part.name.text;
								const original = part.propertyName?.text ?? name;
								addExport(
									spec ? `${name}=${original} from ${spec}` : name === original ? name : `${name}=${original}`,
								);
								// A visual alias has its own public name even when the declaration name differs.
								if (
									/^[A-Z]/.test(name) &&
									/\.tsx?$/.test(path) &&
									(path.endsWith(".tsx") || /\.tsx$/.test(spec))
								)
									visuals.add(name);
							}
						continue;
					}
					if (isExportAssignment(stmt)) {
						addExport("default");
						continue;
					}
					const modifiers = canHaveModifiers(stmt) ? stmt.modifiers : undefined;
					if (
						!modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword) ||
						modifiers.some(({ kind }) => kind === SyntaxKind.DeclareKeyword)
					)
						continue;
					const exported = isVariableStatement(stmt)
						? stmt.declarationList.declarations.flatMap((item) => names(item.name))
						: isClassDeclaration(stmt) || isFunctionDeclaration(stmt) || isEnumDeclaration(stmt)
							? stmt.name
								? [stmt.name.text]
								: []
							: [];
					const defaulted = modifiers.some(({ kind }) => kind === SyntaxKind.DefaultKeyword);
					if (defaulted) addExport("default");
					for (const name of exported) {
						if (!defaulted) addExport(name);
						if (path.endsWith(".tsx") && /^[A-Z][a-zA-Z0-9]*[a-z]/.test(name)) visuals.add(name);
					}
				}
				result[`shared/${path}`] = {
					exports: [...exports].sort(),
					declared: [...declared].sort(),
					visuals: [...visuals].sort(),
				};
			} finally {
				await parse.dispose();
			}
		}
	} finally {
		await api.close();
	}
	return result;
}

/** Account for every top-level declaration; reject forms this inventory does not understand. */
export function elyxFrames(source: string, exported: boolean): string[] {
	const clean = source.replace(/"(?:[^"\\]|\\.)*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (token) =>
		token.startsWith('"') ? '""' : token.replace(/[^\n]/g, " "),
	);
	const frame = exported ? /export\s+(\w+)\s*=\s*frame\s*\{/y : /(\w+)\s*=\s*frame\s*\{/y;
	const directive = /(?:import "" as \w+|@with-context\([\w=-]+\))(?=\s|$)/y;
	const white = /\s+/y;
	const braces = /[{}]/g;
	const names = new Set<string>();
	for (let at = 0; at < clean.length; ) {
		white.lastIndex = directive.lastIndex = frame.lastIndex = at;
		if (white.test(clean)) {
			at = white.lastIndex;
			continue;
		}
		if (directive.test(clean)) {
			at = directive.lastIndex;
			continue;
		}
		const name = frame.exec(clean)?.[1];
		if (!name || names.has(name))
			throw new Error(`Unclassified or duplicate Elyx declaration: ${clean.slice(at, at + 80)}`);
		names.add(name);
		braces.lastIndex = frame.lastIndex;
		let depth = 1;
		while (depth) {
			const brace = braces.exec(clean)?.[0];
			if (!brace) throw new Error("Unbalanced Elyx frames");
			depth += brace === "{" ? 1 : -1;
		}
		at = braces.lastIndex;
	}
	if (!names.size) throw new Error("Missing Elyx frames");
	return [...names].sort();
}

function frameDirectory(root: string, kind: "components" | "blueprints"): string[] {
	const directory = join(root, "shared/elyx", kind);
	const files = readdirSync(directory, { recursive: true, encoding: "utf8", withFileTypes: true });
	return files
		.filter((entry) => entry.isFile() && entry.name.endsWith(".elyx"))
		.flatMap((entry) => {
			const file = join(entry.parentPath, entry.name);
			try {
				return elyxFrames(readFileSync(file, "utf8"), kind === "components");
			} catch (error) {
				throw new Error(`Could not classify ${file}`, { cause: error });
			}
		});
}

type CoverageEntry = {
	file: string;
	exports: string[];
	infrastructure?: string;
	components?: ({ symbol: string } & ({ recipe: string } | { infrastructure: string }))[];
};

export async function assertPuckCoverage(root: string, recipeIds: readonly string[]) {
	const coverage = JSON.parse(readFileSync(join(root, "plugins/puck/test/fixtures/recipe-coverage.json"), "utf8")) as {
		inventory: CoverageEntry[];
		controls: string[];
		presets: string[];
	};
	const source = await readPuckSources(root);
	const seen = new Set<string>();
	const sorted = (names: readonly string[]) => JSON.stringify([...names].sort());
	for (const item of coverage.inventory) {
		if (seen.has(item.file)) throw new Error(`Duplicate Puck classification for ${item.file}`);
		seen.add(item.file);
		const actual = Object.hasOwn(source, item.file) ? source[item.file] : undefined;
		if (!actual) throw new Error(`Stale Puck inventory path ${item.file}`);
		if (sorted(item.exports) !== sorted(actual.exports))
			throw new Error(`Puck catalogue value exports changed in ${item.file}: ${actual.exports.join(", ")}`);
		const mapped = new Set<string>();
		if (item.infrastructure !== undefined) {
			if (item.infrastructure.trim().length < 20 || item.components)
				throw new Error(`Invalid infrastructure classification for ${item.file}`);
		} else if (!item.components?.length) throw new Error(`No Puck visual mapping in ${item.file}`);
		for (const component of item.components ?? []) {
			const name = `${item.file}#${component.symbol}`;
			if (mapped.has(component.symbol)) throw new Error(`Duplicate Puck symbol ${name}`);
			if (!actual.declared.includes(component.symbol) && !actual.visuals.includes(component.symbol))
				throw new Error(`Stale Puck symbol ${name}`);
			if ("infrastructure" in component) {
				if (component.infrastructure.trim().length < 20)
					throw new Error(`Invalid infrastructure classification for ${name}`);
			} else if (!recipeIds.includes(component.recipe))
				throw new Error(`Missing recipe ${component.recipe} for ${name}`);
			mapped.add(component.symbol);
		}
		for (const symbol of actual.visuals)
			if (!mapped.has(symbol)) throw new Error(`Missing Puck recipe for ${item.file}#${symbol}`);
	}
	for (const file of Object.keys(source)) if (!seen.has(file)) throw new Error(`Missing Puck inventory for ${file}`);
	const controls = frameDirectory(root, "components");
	const presets = frameDirectory(root, "blueprints");
	if (sorted(coverage.controls) !== sorted(controls)) throw new Error("Elyx control catalogue changed");
	if (sorted(coverage.presets) !== sorted(presets)) throw new Error("Elyx pane presets changed");
	for (const id of [...controls, ...presets])
		if (!recipeIds.includes(id)) throw new Error(`Missing Elyx recipe ${id}`);
}
