// Build the opaque-origin widget from the same React entry and tokens used in web facets.
// Run from the repository root with `bun scripts/build-system-map-widget.mjs /tmp/system-map.html`.
import { readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const output = process.argv[2];
if (!output) throw Error("Pass the destination HTML path");
const { outputFiles } = await build({
	entryPoints: ["shared/system-map/widget.tsx"],
	bundle: true,
	platform: "browser",
	write: false,
	outfile: "widget.js",
	minify: true,
	jsx: "automatic",
	legalComments: "inline",
	define: { "process.env.NODE_ENV": '"production"' },
});
const source = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text;
const fonts = "node_modules/@earendil-works/elanor-fonts";
const face = async (name, file, weights) =>
	`@font-face{font-family:"Niphra ${name}";src:url(data:font/woff2;base64,${await readFile(`${fonts}/files/Niphra${file}.woff2`, "base64")}) format('woff2');font-weight:${weights};font-display:swap}`;
const notices = await Promise.all(
	[
		`${fonts}/licenses/niphra-sans.txt`,
		`${fonts}/licenses/niphra-mono.txt`,
		...["react", "react-dom", "@base-ui/react", "@earendil-works/elanor-react"].map(
			(p) => `node_modules/${p}/LICENSE`,
		),
	].map((path) => readFile(path, "utf8")),
);
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>System Map</title><style>@layer reset,elanor;${await face("Sans", "Sans-latin", "200 800")}${await face("Mono", "Mono-latin", "200 700")}${source(".css")}</style></head><body><div id="app"></div><script>${source(".js").replace(/<\/script/gi, "<\\/script")}</script><!--${notices.join("\n").replaceAll("--", "- -")}--></body></html>`;
if (Buffer.byteLength(html) > 2097152) throw Error("Exceeds the Pi Roam widget limit");
await writeFile(output, html);
