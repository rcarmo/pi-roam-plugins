import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { marked, type Tokens } from "marked";
import type { Catalog } from "../sync-catalog.ts";

const root = resolve(import.meta.dir, "../..");
const shared = join(root, "shared");
const tasks = {
	choose: "Find and choose",
	inspect: "Inspect resources",
	collaborate: "Edit and share",
	integrate: "Manage panes",
};
export type Example = { group: keyof typeof tasks; summary: string; entry: string; caption: string; html: string };

// Follow relative imports across shared helpers, without importing or executing a plugin.
function consumers(plugins: Catalog["plugins"]) {
	const usage = new Map<string, Set<string>>();
	const scan = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };
	for (const plugin of plugins) {
		const seen = new Set<string>();
		function visit(file: string) {
			if (seen.has(file) || (!file.endsWith(".ts") && !file.endsWith(".tsx"))) return;
			seen.add(file);
			const path = relative(root, file);
			if (path.startsWith("shared/")) {
				const [, name, folder] = path.split("/");
				if (folder === "preview") throw new Error(`Plugin ${plugin.slug} imports site-only ${path}`);
				if (!usage.has(name!)) usage.set(name!, new Set());
				usage.get(name!)!.add(plugin.slug);
			}
			const parser = file.endsWith(".tsx") ? scan.tsx : scan.ts;
			for (const ref of parser.scanImports(readFileSync(file, "utf8"))) {
				if (ref.path.startsWith(".")) visit(resolve(dirname(file), ref.path));
			}
		}
		for (const facet of ["web.tsx", "server.ts", "worker.ts"]) {
			const file = join(root, plugin.path, facet);
			if (existsSync(file)) visit(file);
		}
	}
	return usage;
}

export function validateExample(name: string, example: Example) {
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
		links++;
		const parent = join(shared, name);
		const file = resolve(parent, token.href.split("#")[0]!);
		if (!file.startsWith(`${parent}/`) || !existsSync(file))
			throw new Error(`Broken entry point for ${name}: ${token.href}`);
	});
	if (!links) throw new Error(`Missing entry link for ${name}`);
}

export async function collectComponents(plugins: Catalog["plugins"]) {
	const usage = consumers(plugins);
	const names = readdirSync(shared, { withFileTypes: true })
		.filter((item) => item.isDirectory() && !item.name.startsWith(".") && item.name !== "node_modules")
		.map((item) => item.name)
		.sort();
	const entries = await Promise.all(
		names.map(async (name) => {
			if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`Invalid shared folder: ${name}`);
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
				css: existsSync(join(dir, "style.css")) ? readFileSync(join(dir, "style.css"), "utf8") : "",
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
						`import mount${i} from "../../shared/${name}/preview/client.ts";\nmount${i}(document.querySelector('[data-example="${name}"]'));`,
				),
			].join("\n"),
		},
		target: "browser",
		format: "iife",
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
