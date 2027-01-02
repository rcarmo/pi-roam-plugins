import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { parser } from "@lezer/javascript";

type ModuleFiles = ReadonlySet<string>;
export type Edge = { kind: string; path: string };
export type Manifest = { name?: string; exports?: Record<string, string | { import?: string; default?: string }> };
type Owner = { area: "plugin"; slug: string } | { area: "shared" };
const ts = new Bun.Transpiler({ loader: "ts" });
const tsx = new Bun.Transpiler({ loader: "tsx" });
const tsParser = parser.configure({ dialect: "ts" });
const tsxParser = parser.configure({ dialect: "ts jsx" });

export const sourceFile = /\.tsx?$/;
const excluded = /(?:^|\/)(?:test|tests|fixtures|vendor|scripts|preview|dist|node_modules)\/|\.(?:test|spec|d)\.tsx?$/;
const isTest = (path: string) => /(?:^|\/)(?:test|tests|fixtures)(?:\/|$)|\.(?:test|spec)\.[jt]sx?$/.test(path);
export const production = (file: string) =>
	sourceFile.test(file) && !excluded.test(file) && (file.startsWith("plugins/") || file.startsWith("shared/"));
function owner(file: string): Owner | undefined {
	const parts = file.split("/", 3);
	if (parts[0] === "plugins" && parts[1]) return { area: "plugin", slug: parts[1] };
	if (parts[0] === "shared") return { area: "shared" };
	return undefined;
}
function nonWeb(file: string) {
	return /^(?:server|worker|messages|plugin|contract(?:\.(?!web(?:\.|$))[a-z0-9.-]+)?)\.ts$/.test(
		posix.basename(file),
	);
}
const webModule = /(?:^|\/)web(?:\/|\.|$)|\.web(?:\/|\.|$)/;
const webPackage = /^(?:react(?:-dom)?(?:\/|$)|@earendil-works\/elanor-[^/]+(?:\/|$))/;
const pluginExport = /^\.\/contract(?:\.[a-z0-9-]+)*$/;

function fileTarget(path: string, files: ModuleFiles) {
	if (files.has(path)) return path;
	const suffix = posix.extname(path);
	const base = suffix === ".js" || suffix === ".jsx" ? path.slice(0, -suffix.length) : path;
	for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
		if (files.has(candidate)) return candidate;
	}
	return undefined;
}
function barePackage(name: string) {
	const tokens = name.split("/");
	const count = name.startsWith("@") ? 2 : 1;
	return {
		pkg: tokens.slice(0, count).join("/"),
		subpath: tokens.length > count ? `./${tokens.slice(count).join("/")}` : ".",
	};
}

function boundaryPolicy(manifests: ReadonlyMap<string, Manifest>, inventory: ModuleFiles) {
	const byPackage = new Map(
		[...manifests].flatMap(([slug, manifest]) => (manifest.name ? [[manifest.name, slug] as const] : [])),
	);
	function check(from: string, specifier: string) {
		const importer = owner(from);
		const relative =
			specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..";
		const physical = relative ? posix.normalize(posix.join(posix.dirname(from), specifier)) : undefined;
		const address = physical === undefined ? barePackage(specifier) : undefined;
		const packageSlug = address ? byPackage.get(address.pkg) : undefined;
		const record = packageSlug && address && manifests.get(packageSlug)?.exports?.[address.subpath];
		const exportPath = typeof record === "string" ? record : record ? (record.import ?? record.default) : undefined;
		const packagePath =
			packageSlug && exportPath ? posix.normalize(posix.join("plugins", packageSlug, exportPath)) : undefined;
		const packageFile = packagePath?.startsWith(`plugins/${packageSlug}/`)
			? fileTarget(packagePath, inventory)
			: undefined;
		const publicAddress =
			!!address &&
			!!packageFile &&
			pluginExport.test(address.subpath) &&
			Object.hasOwn(manifests.get(packageSlug ?? "")?.exports ?? {}, address.subpath);
		const resolved = physical ? fileTarget(physical, inventory) : publicAddress ? packageFile : undefined;
		const target = (resolved ?? physical) || specifier;
		const destination = physical
			? owner(target)
			: packageSlug
				? ({ area: "plugin", slug: packageSlug } as const)
				: undefined;
		const publicPhysical =
			physical &&
			importer?.area === "plugin" &&
			destination?.area === "plugin" &&
			importer.slug !== destination.slug &&
			Object.entries(manifests.get(destination.slug)?.exports ?? {}).some(([key, value]) => {
				if (!pluginExport.test(key)) return false;
				for (const path of typeof value === "string" ? [value] : [value.import, value.default]) {
					if (
						path &&
						fileTarget(posix.join("plugins", destination.slug, path), inventory) === resolved &&
						resolved !== undefined
					)
						return true;
				}
				return false;
			});
		const publicExport = publicAddress || publicPhysical;
		let problem: string | undefined;
		if (/^@earendil-works\/[^/]+\/dist(?:\/|$)/.test(specifier)) problem = "deep SDK import";
		else if (importer?.area === "shared" && destination?.area === "plugin")
			problem = "shared source imports a plugin";
		else if (
			importer?.area === "plugin" &&
			destination?.area === "plugin" &&
			importer.slug !== destination.slug &&
			!publicExport
		)
			problem = "private cross-plugin import";
		else if ((physical || resolved) && isTest(target)) problem = "production source imports a test or fixture";
		else if (
			importer?.area === "plugin" &&
			nonWeb(from) &&
			(webPackage.test(specifier) ||
				((physical || resolved || specifier.startsWith("@earendil-works/")) && webModule.test(target)) ||
				(publicAddress && !!address && webModule.test(address.subpath)))
		)
			problem = "non-web entry imports a web module";
		return { problem, resolved };
	}
	return { byPackage, check };
}

export function graphCheck(
	sources: ReadonlyMap<string, string>,
	manifests: ReadonlyMap<string, Manifest>,
	inventory: ModuleFiles,
	collect: (file: string, text: string, scan: Edge[]) => void,
) {
	const files = [...sources.keys()].filter(production);
	const { byPackage, check } = boundaryPolicy(manifests, inventory);
	const barePrefixes = ["react", ...[...byPackage.keys()].filter((name) => !name.startsWith("@"))].map((name) =>
		name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
	);
	const possibleLiteral = new RegExp(
		String.raw`(?=(["'])((?:\.\.?\/|@|${barePrefixes.join("|")})[^"'\\\r\n]*)\1)`,
		"g",
	);
	const diagnostics: string[] = [];
	const graph = new Map<string, Set<string>>();
	const recover = new Set<string>();
	for (const file of files) {
		const original = sources.get(file)!;
		const s = original.replace(/^#![^\r\n]*/, (line) => " ".repeat(line.length));
		const isTsx = file.endsWith(".tsx");
		const scanner = isTsx ? tsx : ts;
		let scan: Edge[];
		try {
			scan = scanner.scanImports(s);
		} catch (error) {
			throw new Error(`${file}: could not scan module imports`, { cause: error });
		}
		collect(file, s, scan);
		const outgoing = new Set<string>();
		const reported = new Set<string>();
		function inspect(specifier: string, kind: string) {
			const { problem, resolved } = check(file, specifier);
			if (problem && !reported.has(specifier)) {
				reported.add(specifier);
				diagnostics.push(`${file}: ${problem}: ${specifier}`);
			}
			// A literal import() must still obey ownership/facet policy but does not make an eager cycle.
			if (kind !== "dynamic-import" && kind !== "type" && resolved && production(resolved)) outgoing.add(resolved);
		}
		const knownRuntime = new Set<string>();
		for (const edge of scan) {
			inspect(edge.path, edge.kind);
			knownRuntime.add(edge.path);
		}
		if (!s.includes("type") && !/\bimport(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*\(/.test(s)) {
			graph.set(file, outgoing);
			continue;
		}
		// Bun's runtime graph omits types. Search for possible boundary-crossing literals anywhere (not just
		// line starts); a real TS syntax pass below decides which of those literals are module usages.
		let possible = false;
		for (const match of s.matchAll(possibleLiteral)) {
			if (match[2] && !knownRuntime.has(match[2]) && check(file, match[2]).problem) {
				possible = true;
				break;
			}
		}
		if (!possible && s.includes("\\")) {
			for (const match of s.matchAll(
				/(?=("(?:[^"\\\r\n]|\\(?:\r\n|[\s\S]))*"|'(?:[^'\\\r\n]|\\(?:\r\n|[\s\S]))*'))/g,
			)) {
				const quoted = match[1];
				if (!quoted?.includes("\\")) continue;
				try {
					const edge = scanner.scanImports(`import ${quoted};`)[0];
					if (edge && !knownRuntime.has(edge.path) && check(file, edge.path).problem) {
						possible = true;
						break;
					}
				} catch {
					/* An overlapping quote in comments or other source text need not form a JS literal. */
				}
			}
		}
		if (possible) {
			const syntax = (isTsx ? tsxParser : tsParser).parse(s);
			let malformed = false;
			const members: string[] = [];
			syntax.iterate({
				enter(cursor) {
					malformed ||= cursor.type.isError;
					if (!["ImportDeclaration", "ExportDeclaration", "ImportType", "DynamicImport"].includes(cursor.name))
						return;
					const literal = cursor.node.getChild("String");
					if (!literal) return;
					const edge = scanner.scanImports(`import ${s.slice(literal.from, literal.to)};`)[0];
					if (edge) members.push(edge.path);
				},
			});
			if (malformed) recover.add(file);
			else for (const member of members) inspect(member, "type");
		}
		graph.set(file, outgoing);
	}
	return { diagnostics, graph, recover };
}

export function recoveryDiagnostics(
	resolved: ReadonlyMap<string, ReadonlySet<string>>,
	manifests: ReadonlyMap<string, Manifest>,
	inventory: ModuleFiles,
) {
	const { check } = boundaryPolicy(manifests, inventory);
	const diagnostics: string[] = [];
	for (const [file, specifiers] of resolved) {
		for (const path of specifiers) {
			const { problem } = check(file, path);
			if (problem) diagnostics.push(`${file}: ${problem}: ${path}`);
		}
	}
	return diagnostics;
}

/** A deterministic witness per strongly connected component, alongside any singleton self-edge. */
export function cycleWitnesses(graph: ReadonlyMap<string, ReadonlySet<string>>) {
	const pending: string[] = [];
	const inStack = new Set<string>();
	const numbers = new Map<string, number>();
	const low = new Map<string, number>();
	const cycles: string[][] = [];
	function follow(from: string, sequence: number) {
		numbers.set(from, sequence);
		low.set(from, sequence);
		pending.push(from);
		inStack.add(from);
		for (const target of [...(graph.get(from) ?? [])].sort()) {
			const number = numbers.get(target);
			if (number === undefined) {
				follow(target, numbers.size);
				low.set(from, Math.min(low.get(from)!, low.get(target)!));
			} else if (inStack.has(target)) low.set(from, Math.min(low.get(from)!, number));
		}
		if (low.get(from) !== sequence) return;
		const members = new Set<string>();
		for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
			members.add(item);
			inStack.delete(item);
			if (item === from) break;
		}
		const head = [...members].sort()[0]!;
		if (members.size === 1 && !graph.get(head)?.has(head)) return;
		const seen = new Set([head]);
		function chain(at: string): string[] | undefined {
			for (const next of [...(graph.get(at) ?? [])].sort()) {
				if (next === head) return [at, next];
				if (!members.has(next) || seen.has(next)) continue;
				seen.add(next);
				const tail = chain(next);
				if (tail) return [at, ...tail];
			}
			return undefined;
		}
		const cycle = chain(head);
		if (cycle) cycles.push(cycle);
	}
	for (const file of [...graph.keys()].sort()) if (!numbers.has(file)) follow(file, numbers.size);
	return cycles.sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
}

export function repoSources(root: string) {
	const git = spawnSync(
		"git",
		["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "plugins", "shared"],
		{ cwd: root, encoding: "utf8" },
	);
	if (git.status !== 0) throw new Error(git.stderr || git.error?.message);
	const paths = [...new Set(git.stdout.toString().split("\0"))];
	const sources = new Map(
		paths
			.filter((file) => sourceFile.test(file))
			.map((file) => [file, production(file) ? readFileSync(join(root, file), "utf8") : ""]),
	);
	const manifests = new Map(
		paths.flatMap((file) => {
			const slug = /^plugins\/([^/]+)\/package\.json$/.exec(file)?.[1];
			return slug ? [[slug, JSON.parse(readFileSync(join(root, file), "utf8")) as Manifest] as const] : [];
		}),
	);
	return { sources, manifests };
}
