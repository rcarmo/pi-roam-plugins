import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { marked, type Tokens } from "marked";
import { isExportDeclaration, isImportDeclaration, isStringLiteral } from "typescript/ast/is";
import { API } from "typescript/async";
import type { Catalog } from "../sync-catalog.ts";
import { isComponentDirectory } from "./component-directories.ts";

const root = resolve(import.meta.dir, "../..");
const shared = join(root, "shared");
const tasks = {
	choose: "Find and choose",
	inspect: "Inspect resources",
	collaborate: "Edit and share",
	integrate: "Manage panes",
};
export type Example = { group: keyof typeof tasks; summary: string; entry: string; caption: string; html: string };

// Deliberate exceptions to the component-folder rule. Each guide may link to its own contract only.
const contracts = new Map([
	["folder-terminal", "folder-terminal.web.ts"],
	["plan-contract", "plan-contract.ts"],
	["steward-contract", "steward-contract.ts"],
	["usage-contract", "usage-contract.ts"],
]);
const contractNames = new Map([...contracts].map(([name, file]) => [file, name]));

// TypeScript source can use emitted JavaScript extensions in relative specifiers.
function resolveSource(file: string, specifier: string) {
	const target = resolve(dirname(file), specifier);
	const suffixes = target.endsWith(".jsx") ? [".tsx"] : target.endsWith(".js") ? [".ts", ".tsx"] : [];
	const stem = target.replace(/\.jsx?$/, "");
	return suffixes.map((suffix) => stem + suffix).find(existsSync) ?? target;
}

/** Follow facet imports and re-exports without evaluating plugin source. Count type dependencies too. */
export async function componentConsumers(cwd: string, plugins: readonly { slug: string; path: string }[]) {
	const usage = new Map<string, Set<string>>();
	const found = new Map<string, readonly string[]>();
	const scan = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };
	const api = new API();
	try {
		async function references(file: string) {
			const cached = found.get(file);
			if (cached) return cached;
			const source = readFileSync(file, "utf8");
			const parser = file.endsWith(".tsx") ? scan.tsx : scan.ts;
			// Bun’s standalone scanner rejects a shebang even though it is valid source.
			const scanSource = source.replace(/^#![^\r\n]*/, "");
			const refs = new Set(parser.scanImports(scanSource).map(({ path }) => path));
			// Bun does not report imports that vanish at emit (including type-only re-exports).
			const lease = await api.createSourceFile(file, source);
			try {
				for (const statement of lease.sourceFile.statements) {
					if (!isImportDeclaration(statement) && !isExportDeclaration(statement)) continue;
					const specifier = statement.moduleSpecifier;
					if (specifier && isStringLiteral(specifier)) refs.add(specifier.text);
				}
			} finally {
				await lease.dispose();
			}
			const local = [...refs].filter((path) => /^\.\.?\//.test(path));
			found.set(file, local);
			return local;
		}
		for (const plugin of plugins) {
			const seen = new Set<string>();
			async function visit(file: string) {
				if (seen.has(file) || !/\.tsx?$/.test(file)) return;
				seen.add(file);
				const path = relative(cwd, file);
				if (!/^(plugins|shared)\//.test(path)) return;
				if (path.startsWith("shared/")) {
					const [, name, folder] = path.split("/");
					if (folder === "preview") throw new Error(`Plugin ${plugin.slug} imports site-only ${path}`);
					if (name === "test" || folder === "test")
						throw new Error(`Plugin ${plugin.slug} imports test-only ${path}`);
					const key = folder ? name : contractNames.get(name!);
					if (key) {
						const users = usage.get(key) ?? new Set<string>();
						users.add(plugin.slug);
						usage.set(key, users);
					}
				}
				for (const ref of await references(file)) await visit(resolveSource(file, ref));
			}
			for (const facet of ["web.tsx", "server.ts", "worker.ts"]) {
				const file = join(cwd, plugin.path, facet);
				if (existsSync(file)) await visit(file);
			}
		}
		return usage;
	} finally {
		await api.close();
	}
}

function validateName(name: string) {
	if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`Invalid shared folder: ${name}`);
}

export function validateExample(name: string, example: Example) {
	validateName(name);
	for (const key of ["group", "summary", "entry", "caption", "html"] as const) {
		if (typeof example?.[key] !== "string" || !example[key].trim())
			throw new Error(`shared/${name}/preview/index.ts needs ${key}`);
	}
	if (!Object.hasOwn(tasks, example.group)) throw new Error(`Unknown task group for ${name}`);
	if (/<script\b|\son\w+\s*=/i.test(example.html))
		throw new Error(`Move inline script in ${name} to preview/client.ts`);
	let links = 0;
	marked.walkTokens(marked.lexer(example.entry), (token) => {
		if (token.type !== "link") return;
		const { href } = token as Tokens.Link;
		links++;
		const parent = join(shared, name);
		const [target, fragment, extra] = href.split("#");
		const normal =
			/^[\w.-]+(?:\/[\w.-]+)*$/.test(target!) &&
			!target!.split("/").some((segment) => segment === "." || segment === "..");
		const ownContract = contracts.get(name);
		const file = resolve(parent, target!);
		if (
			(!normal && (!ownContract || target !== `../${ownContract}`)) ||
			extra !== undefined ||
			(fragment !== undefined && !/^[\w.-]+$/.test(fragment)) ||
			!existsSync(file) ||
			!lstatSync(file).isFile() ||
			realpathSync(file) !== file
		)
			throw new Error(`Broken entry point for ${name}: ${token.href}`);
	});
	if (!links) throw new Error(`Missing entry link for ${name}`);
}

export async function collectComponents(plugins: Catalog["plugins"]) {
	const usage = await componentConsumers(root, plugins);
	const names = readdirSync(shared, { withFileTypes: true })
		.filter((item) => item.isDirectory() && isComponentDirectory(item.name))
		.map((item) => item.name)
		.sort();
	const entries = await Promise.all(
		names.map(async (name) => {
			validateName(name);
			const path = `shared/${name}/README.md`;
			const tokens = marked.lexer(readFileSync(join(root, path), "utf8"));
			const header = tokens.find((token): token is Tokens.Heading => token.type === "heading" && token.depth === 1);
			const intro = tokens.find((token) => token.type === "paragraph");
			if (!header || !intro) throw new Error(`Missing title or introduction in ${path}`);
			const dir = join(shared, name, "preview");
			const example: Example = (await import(join(dir, "index.ts"))).default;
			validateExample(name, example);
			return {
				name,
				path,
				title: header.text,
				intro: intro.raw,
				...example,
				users: plugins
					.filter((plugin) => usage.get(name)?.has(plugin.slug))
					.map(({ slug, title }) => ({ slug, title })),
				interactive: existsSync(join(dir, "client.ts")),
				css: existsSync(join(dir, "style.css")) ? `@import "./shared/${name}/preview/style.css";` : "",
			};
		}),
	);
	const groups = Object.entries(tasks)
		.map(([id, title]) => ({
			id,
			title,
			items: entries.filter((e) => e.group === id).sort((a, b) => a.title.localeCompare(b.title, "en")),
		}))
		.filter((g) => g.items.length);
	return { entries, groups };
}
export type Gallery = Awaited<ReturnType<typeof collectComponents>>;
export async function publishExamples(gallery: Gallery, out: string) {
	const clients = gallery.entries.filter((item) => item.interactive);
	const entry = join(import.meta.dir, "mount.ts");
	const bundle = await Bun.build({
		entrypoints: [entry],
		files: {
			[entry]: [
				'import "./examples.ts";',
				...clients.map(
					({ name }, i) =>
						`import mount${i} from "../../shared/${name}/preview/client.ts";
{
	const specimen = document.querySelector('[data-example="${name}"]');
	mount${i}(specimen);
	specimen.querySelector('fieldset.demo').disabled = false;
	specimen.querySelector('figcaption > strong').textContent = 'Try it';
}`,
				),
			].join("\n"),
		},
		target: "browser",
		format: "iife",
		banner: `/*!\n${readFileSync(join(shared, "kurowire-MIT.txt"), "utf8")}*/`,
		minify: true,
		naming: "examples-[hash].[ext]",
		outdir: join(out, "assets"),
	});
	if (!bundle.success) throw new AggregateError(bundle.logs, "Could not build component examples");
	const index = gallery.groups.flatMap((group) =>
		group.items.map(({ name, title, summary, entry, users, path, interactive }) => ({
			name,
			title,
			group: group.title,
			summary,
			entry,
			users: users.map((user) => user.slug),
			guide: path,
			interactive,
		})),
	);
	writeFileSync(join(out, "components/index.json"), `${JSON.stringify(index, null, 2)}\n`);
	return basename(bundle.outputs[0]!.path);
}

// Bundle the same CSS modules Bun resolves when rendering the examples at build time.
// Keep React, Base UI and the host out of the browser bundle.
export async function exampleStyles(gallery: Gallery) {
	const entry = join(root, "examples.css");
	const css = [
		'@import "@earendil-works/design-tokens/pi.css";',
		'@import "@earendil-works/elanor-react/elanor.min.css";',
		...gallery.entries.map((item) => item.css),
		'@import "./scripts/site/pane.css";',
	].join("\n");
	const bundle = await Bun.build({
		entrypoints: [entry],
		files: { [entry]: css },
		target: "browser",
		minify: { whitespace: true },
	});
	if (!bundle.success) throw new AggregateError(bundle.logs, "Could not build component styles");
	const notices = [
		"design-tokens/LICENSE",
		"elanor-react/LICENSE",
		"elanor-markdown/LICENSE",
		"elanor-icons-react/dist/NOTICE",
		"elanor-icons-react/dist/LICENSE",
	]
		.map((file) => readFileSync(join(root, "node_modules/@earendil-works", file), "utf8"))
		.join("\n");
	return `/*! ${notices} */\n${await bundle.outputs[0]!.text()}`;
}
