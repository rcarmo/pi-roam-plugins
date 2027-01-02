import { readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const shared = join(root, "shared");
const components = [
	"viewport",
	"canvas-gestures",
	"navigation-controls",
	"guided-navigation",
	"decision-form",
	"decision-request",
	"system-map",
	"thing-editor",
	"document-editor",
	"shortcut-reference",
];
const files = components.flatMap((name) =>
	readdirSync(join(shared, name), { recursive: true, encoding: "utf8" })
		.filter((file) => /\.test\.tsx?$/u.test(file))
		.sort()
		.map((file) => join(shared, name, file)),
);
if (!files.length) throw Error("No shared component tests found");
files.push(join(shared, "resource-dashboard/refresh-action.test.tsx"));
const proc = Bun.spawn(
	[
		process.env.PI_NODE_BIN ?? "node",
		"--disable-warning=ExperimentalWarning",
		"--import",
		"@earendil-works/pi-roam/v1/testing/register",
		"--test",
		"--test-force-exit",
		"--test-concurrency=1",
		"--test-timeout=120000",
		...files,
	],
	{ cwd: root, stdout: "inherit", stderr: "inherit" },
);
process.exit(await proc.exited);
