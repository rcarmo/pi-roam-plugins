import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx, idOf, Workspace } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { ids, type owner, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { resolveWorkspaceMachine } from "../workspace-finder/machine-target.ts";

const kind = ids.kind("rcarmo.remotefixture.machine");

// A real native Machine interface and keeper, with a second isolated filesystem root at the adapter boundary.
export async function stageRemoteMachine(root: string) {
	const remoteHome = join(root, "tao", "workspace");
	const fixture = join(root, "fixture");
	await mkdir(fixture);
	await mkdir(join(remoteHome, "tmp"), { recursive: true });
	await writeFile(
		join(fixture, "plugin.json"),
		JSON.stringify({
			name: "rcarmo.remotefixture",
			title: "Remote machine fixture",
			description: "An isolated machine for editor pane tests.",
			version: "0.0.1",
			requires: ["pi.environments", "pi.harness"],
			default: "off",
		}),
	);
	await writeFile(
		join(fixture, "contract.ts"),
		`
import { editor, obj, plugin } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
export const fixture = plugin("rcarmo.remotefixture");
export const Kind = fixture.thing("machine", { implements: Machine, version: 1, input: obj({}), ticks: {}, make: { atLeast: editor, for: "people" } });
`,
	);
	await writeFile(
		join(fixture, "worker.ts"),
		`
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { Kind } from "./contract.ts";
export default defineFacet((_host, self) => thingHarness(self, Kind));
`,
	);
	await writeFile(
		join(fixture, "server.ts"),
		`
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv, thingServer } from "@earendil-works/pi-roam/v1/server";
import { MachineHosts, machineGone, machineStatus } from "@earendil-works/pi-roam/v1/server/environments";
import { fixture, Kind } from "./contract.ts";
const home = ${JSON.stringify(remoteHome)};
export default defineFacet((host) => {
	thingServer(host, Kind, { implement: ({ thing, self }) => ({ status: machineStatus(self, thing) }), deleted: (machine, ctx) => machineGone(machine, ctx) });
	contribute(host, fixture.id("connector"), (self) => self.contribute(MachineHosts, { kind: Kind.name, connect: async () => ({ host: {
		env: new NodeExecutionEnv({ cwd: home }), home, hidden: [], platform: "posix", uploads: home + "/uploads",
		fetch: () => Promise.reject(new Error("No network in the editor fixture")),
	}, close: () => {} }) }));
});
`,
	);
	return { fixture, remoteHome };
}

export async function makeFixtureMachine(server: TestServer, as: Awaited<ReturnType<typeof owner>>) {
	const pi = await server.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
	const admin = await server.client(as, ctx);
	const { ordinary, tao } = await admin.root(async (c) => {
		const ordinary = await resolveWorkspaceMachine(pi, "This device", c);
		const root = await c.get(Workspace, { workspace: pi });
		const { thing } = await root.makeThing!({ kind, name: "tao", input: {} }, c);
		const tao = idOf(Machine, { thing, kind, implements: Machine.name });
		assert.ok(tao);
		return { ordinary, tao };
	}, ctx);
	return { admin, ordinary, pi, tao };
}
