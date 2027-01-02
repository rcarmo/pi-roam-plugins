import assert from "node:assert/strict";
import { cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	type Ctx,
	BACKGROUND_CONTEXT as ctx,
	idOf,
	type JsonValue,
	type PiRoamPrincipal,
	SIGN_IN_STORAGE,
	sessionOf,
	ThingsList,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { makeThing, makeWorkspace, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	Browser,
	DESKTOP,
	ids,
	openPage,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	targetPath,
	testModelProvider,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { planOperationCursorTargets, walkMindmapEdit } from "../agent-cursor.ts";
import {
	MindmapFileEditorRole,
	type MindmapOperation,
	MindmapRoom,
	MindmapService,
	MindmapToolsKind,
	parseMindmapYaml,
} from "../contract.ts";
import { MindmapPane, mindmapPaneRoute } from "../contract.web.ts";
import { persistedNodeIds } from "../mindmap-diff.ts";
import { mindmapPlugin } from "../plugin.ts";
import { stageMindmap } from "./stage.ts";

const keyCodes = {
	ArrowLeft: 37,
	ArrowUp: 38,
	Enter: 13,
	Escape: 27,
	Tab: 9,
	Space: 32,
	a: 65,
	g: 71,
	h: 72,
	v: 86,
	"-": 189,
};
async function press(browser: Browser, key: keyof typeof keyCodes, modifiers = 0) {
	const code = key === "-" ? "Minus" : key.length === 1 ? `Key${key.toUpperCase()}` : key;
	for (const type of ["keyDown", "keyUp"])
		await browser.call("Input.dispatchKeyEvent", {
			type,
			key: key === "Space" ? " " : key,
			code,
			windowsVirtualKeyCode: keyCodes[key],
			modifiers,
		});
}

// Keep the physical Escape down across focus changes and pointer release.
function escapeKey(browser: Browser, phase: "down" | "repeat" | "up") {
	return browser.call("Input.dispatchKeyEvent", {
		type: phase === "up" ? "keyUp" : "keyDown",
		key: "Escape",
		code: "Escape",
		windowsVirtualKeyCode: 27,
		autoRepeat: phase === "repeat",
	});
}

async function sharedMindmap(t: TestContext, starter: string, keys?: JsonValue, switchable = false) {
	const staging = await stageMindmap();
	let closePage: (() => Promise<void>) | undefined;
	let closeSecond: (() => Promise<void>) | undefined;
	t.after(async () => {
		try {
			await closeSecond?.();
		} finally {
			try {
				await closePage?.();
			} finally {
				await staging.close();
			}
		}
	});
	const first = await openPage(
		{
			plugins: [...(switchable ? [] : [staging.root]), TEST_MODEL_PROVIDER, TEST_PLACES],
			as: owner,
			viewport: DESKTOP,
			...(switchable ? { ownServer: "Switch Mindmap off and on in a live Files pane" } : {}),
		},
		ctx,
	);
	closePage = () => first.close(ctx);
	const second = await Browser.start();
	closeSecond = () => second.close();

	const { server, browser } = first;

	const toggle = async (on: boolean) => {
		const { plugins } = (await server.host.registry(ServerRuntime, ctx)).value;
		const result = await plugins.change({ kind: "switch", request: { plugins: ["rcarmo.mindmap"], on } }, ctx);
		assert.equal(result.kind, "delivered", JSON.stringify(result));
	};
	if (switchable) {
		// The test runner's compulsory plugins cannot be disabled. Install as a normal user source.
		await cp(staging.root, join(server.userRoot, "maps"), { recursive: true });
		const applied = await server.apply(ctx);
		for (const step of applied.steps)
			for (const host of step.hosts) if (host.kind === "reloaded") assert.deepEqual(host.report.failed, []);
		await toggle(true);
	}
	if (keys) {
		const client = await server.client(first.as, ctx);
		try {
			await client.root(async (c) => {
				const pref = await c.get(MyPreferences, { key: "pi.commands.keys" });
				await pref.set({ version: 1, value: keys }, c);
			}, ctx);
		} finally {
			await client.close(ctx);
		}
	}
	const pi = await server.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
	const path = join(server.home, "shared.mindmap.yaml");
	await writeFile(path, starter);
	const by = { kind: "person", person: first.as.person } as const;
	const provider = await testModelProvider(server, { workspace: pi, by: first.as }, ctx);
	const { workspace, machine, thing } = await server.host.root(async (c) => {
		const devices = await c.get(ThingsList, { workspace: pi, kind: Machine.name, from: "" });
		const rows = await devices.list.watch(c);
		const machine = rows.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
		await rows.stop();
		assert.ok(machine);
		const things = await c.get(Things, {});
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: pi,
				name: "Shared map",
				by,
				input: {
					shared: true,
					location: { kind: "folder", location: { machine, folder: server.home } },
					model: { provider, model: ids.model("faux-1"), thinking: "off" },
				},
			},
			c,
		);
		const { thing } = await makeThing(
			things,
			MindmapToolsKind,
			{ workspace, name: "Board tools", by, input: { disabled: [] } },
			c,
		);
		return { workspace, machine, thing };
	}, ctx);
	const session = sessionOf(workspace);
	const peer = await person(server, { name: "Second mapper", in: [workspace], role: "editor" }, ctx);
	const store = await thingsStore(server.host, ctx);
	const personRole = (role: "none" | "editor") =>
		store.setRole(
			{
				workspace,
				thing: machine,
				party: { kind: "person", person: peer.person },
				by,
				source: { kind: "manual" },
				role,
			},
			ctx,
		);
	await personRole("editor");
	await store.setRole(
		{
			workspace,
			thing,
			party: { kind: "agent", session },
			by,
			source: { kind: "manual" },
			role: "editor",
			extras: [MindmapFileEditorRole.name],
		},
		ctx,
	);
	const signed = await server.host.root(
		async (c) =>
			(await c.get(SignIns, {})).issue(
				{
					person: peer.person,
					name: peer.name,
					provider: "test",
					subject: peer.person,
					label: "Second browser",
					kind: "browser",
				},
				c,
			),
		ctx,
	);
	await second.size({ width: 850, height: 720, phone: false });
	await second.colorScheme("dark");
	await second.open(`${first.origin}/_pi-roam/signed-in`);
	await second.evaluate(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)},${JSON.stringify(signed.token)})`);
	const uri = targetPath([pi, workspace], { kind: "workspace", workspace }, undefined, [
		"~side",
		MindmapPane.part,
		...mindmapPaneRoute.format({ machine, path }),
	]);
	await first.open(uri);
	await second.open(first.origin + uri);
	for (const pane of [browser, second])
		await pane.wait(`document.querySelector('[data-mindmap-viewport] [role="treeitem"][aria-level="1"]')`);
	const spot = { workspace, machine, path };
	const worker = <T>(fn: (c: Ctx<PiRoamPrincipal>) => Promise<T>) =>
		server.host.root(fn, ctx, { principal: { kind: "worker", session } });
	const read = () => worker(async (c) => (await c.get(MindmapService, {})).readFile(spot, c));
	const readRoom = () => worker(async (c) => withTicks(await c.get(MindmapRoom, spot), "worker")!.inspect({}, c));
	const change = async (operations: MindmapOperation[]) => {
		const snap = await read();
		return worker(async (c) =>
			(await c.get(MindmapService, {})).changeMap({ ...spot, expectedRevision: snap.revision, operations }, c),
		);
	};
	return {
		toggle,
		browser,
		second,
		read,
		readRoom,
		openFile: (file: string, part: string = "pi.files.file") =>
			first.open(
				targetPath([pi, workspace], { kind: "workspace", workspace }, undefined, [
					"~side",
					part,
					...mindmapPaneRoute.format({ machine, path: file }),
				]),
			),
		firstPerson: first.as.person,
		secondPerson: peer.person,
		path,
		spot,
		worker,
		personRole,
		change,
	};
}

const starter = "title: Plan\nchildren:\n  - title: Alpha\n  - title: Beta\n";
const browserCase = { skip: BROWSER_SKIP, timeout: 85000 };
it(
	"syncs two independent Mindmap viewers, translates saved shorthand IDs and keeps a private form",
	browserCase,
	async (t) => {
		const { browser, second, read, readRoom, firstPerson, path, spot, worker, personRole } = await sharedMindmap(
			t,
			starter,
		);

		const initial = await read();
		const before = parseMindmapYaml(initial.content);
		assert.ok(before.ok);
		const betaBefore = before.document.root.children[1]!.id;
		await browser.evaluate(`document.querySelector('[aria-label="Beta"][role="treeitem"]').focus()`);
		await press(browser, "ArrowUp", 1);
		// The server correctly rejects reads that race a file replacement. Wait for this editor’s save acknowledgement.
		await browser.wait(`document.querySelector('[data-mindmap-status="saved"]')`);
		const saved = await read();
		assert.notEqual(saved.revision, initial.revision);
		const reopened = parseMindmapYaml(saved.content);
		assert.ok(reopened.ok);
		assert.equal(reopened.document.root.children[0]?.text, "Beta");
		const beta = reopened.document.root.children[0]!.id;
		assert.notEqual(beta, betaBefore);
		let views = (await readRoom()).here;
		for (
			let tryNo = 0;
			tryNo < 20 &&
			!views.some(
				(v) =>
					v.by.kind === "person" &&
					v.by.person === firstPerson &&
					v.selectedNodeId === beta &&
					v.revision === saved.revision,
			);
			tryNo++
		) {
			await delay(150);
			views = (await readRoom()).here;
		}
		assert.ok(
			views.some(
				(v) =>
					v.by.kind === "person" &&
					v.by.person === firstPerson &&
					v.selectedNodeId === beta &&
					v.revision === saved.revision,
			),
		);
		assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('aria-label')`), "Beta");
		await browser.click('[aria-label="Send to Agent"]');
		await browser.wait(`document.body.innerText.includes(${JSON.stringify(`Selected node (${beta}): Beta`)})`);
		await press(browser, "Escape");

		const guide = {
			revision: saved.revision,
			point: beta,
			highlights: [beta],
			callouts: [{ nodeId: beta, label: "Inspect Beta" }],
		};
		await worker(async (c) => withTicks(await c.get(MindmapRoom, spot), "worker")!.guide(guide, c));
		for (const pane of [browser, second])
			await pane.wait(
				`document.querySelector('[aria-label="Beta"][data-live-highlight]') && document.querySelector('[data-mindmap-guide-trigger]')`,
			);
		await browser.click("[data-mindmap-people]");
		await browser.wait(
			`Array.from(document.querySelectorAll('button[data-mindmap-follow]')).some(el=>el.textContent.includes('Second mapper'))`,
		);
		await browser.evaluate(
			`Array.from(document.querySelectorAll('button[data-mindmap-follow]')).find(el=>el.textContent.includes('Second mapper')).click()`,
		);
		await browser.wait(
			`Array.from(document.querySelectorAll('button')).some(el=>el.textContent.trim()==='Stop following')`,
		);
		await press(browser, "Tab");
		await browser.wait(
			`!Array.from(document.querySelectorAll('button')).some(el=>el.textContent.trim()==='Stop following')`,
		);
		// The other browser starts an inline draft. The agent may update the saved file, not the draft.
		await second.evaluate(`document.querySelector('[aria-label="Beta"][role="treeitem"]').focus()`);
		await press(second, "Enter");
		await second.wait(`document.querySelector('[data-node-editor]')`);
		await second.type("[data-node-editor]", " — private browser draft");
		await browser.click('[aria-label="Send to Agent"]');
		await browser.wait(`document.querySelector('[data-pane-send-preview]')`);
		await browser.type('[aria-label="Optional note"]', "Keep this note private");
		await browser.call("Emulation.setEmulatedMedia", {
			features: [{ name: "prefers-reduced-motion", value: "reduce" }],
		});

		const operations = [
			{ op: "updateNode" as const, id: beta, text: "Published Beta" },
			{ op: "reorderNode" as const, id: beta, index: 1 },
		];
		await worker(async (c) => {
			const service = await c.get(MindmapService, {});
			const result = await walkMindmapEdit({
				...spot,
				revision: saved.revision,
				targets: planOperationCursorTargets(reopened.document, operations),
				animate: true,
				ctx: c,
				commit: () => service.changeMap({ ...spot, expectedRevision: saved.revision, operations }, c),
			});
			assert.ok(result.ok);
			assert.ok(result.idRemaps.some(({ from, to }) => from === beta && to === betaBefore));
		});
		await browser.wait(`document.querySelector('[aria-label="Published Beta"][aria-selected="true"]')`);
		await browser.wait(
			`(()=>{const arrow=document.querySelector('[data-presence-cursor][data-shape="arrow"]'),node=document.querySelector('[aria-label="Published Beta"][role="treeitem"]');if(!arrow||!node)return false;const a=arrow.getBoundingClientRect(),n=node.getBoundingClientRect();return a.x>=n.left-8&&a.x<=n.right+8&&a.y>=n.top-8&&a.y<=n.bottom+8;})()`,
		);
		await browser.wait(`document.querySelector('[data-mindmap-live-announcement]').textContent.includes('Agent')`);
		assert.match(
			await browser.evaluate<string>(`document.querySelector('[data-pane-send-preview]').textContent`),
			/Selected node.*Beta/,
		);
		assert.equal(
			await browser.evaluate(`document.querySelector('[aria-label="Optional note"]').value`),
			"Keep this note private",
		);
		await browser.evaluate(
			`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Send').click()`,
		);
		await browser.wait(`document.body.innerText.includes('Mind map changed or is no longer readable')`);
		await press(browser, "Escape");

		await second.wait(`document.querySelector('[data-mindmap-live-change]')`);
		assert.match(
			await second.evaluate<string>(`document.querySelector('[data-node-editor]')?.value??''`),
			/private browser draft/,
		);
		assert.doesNotMatch(await readFile(path, "utf8"), /private browser draft/);
		await browser.click("[data-mindmap-activity]");
		await browser.wait(`document.querySelector('[data-mindmap-activity-item]:not(:disabled)')`);
		await browser.click("[data-mindmap-activity-item]:not(:disabled)");
		await browser.wait(`document.querySelector('[aria-label="Published Beta"][data-live-highlight]')`);
		await personRole("none");
		await second.wait(`document.querySelector('[data-node-editor]')?.readOnly`);
		assert.match(
			await second.evaluate<string>(`document.querySelector('[data-node-editor]')?.value??''`),
			/private browser draft/,
		);
		await browser.colorScheme("dark");
		await second.colorScheme("light");
		await second.size(DESKTOP);
		assert.match(
			await second.evaluate<string>(`document.querySelector('[data-node-editor]')?.value??''`),
			/private browser draft/,
		);
		assert.deepEqual(browser.errors, []);
		assert.deepEqual(second.errors, []);
	},
);

async function whenFile(path: string, check: (yaml: string) => boolean) {
	for (let i = 0; i < 42; i++) {
		const yaml = await readFile(path, "utf8");
		if (check(yaml)) return yaml;
		await delay(120);
	}
	assert.fail("Timed out waiting for the saved map to reach the expected state.");
}

const card = (label: string) => `[role="treeitem"][aria-label=${JSON.stringify(label)}]`;
async function select(browser: Browser, label: string) {
	await browser.click(card(label));
}
async function edit(browser: Browser, label: string, text: string) {
	await browser.evaluate(`document.querySelector(${JSON.stringify(card(label))}).focus()`);
	await press(browser, "Enter");
	await browser.wait(`document.querySelector('[data-node-editor]')`);
	await browser.type("[data-node-editor]", text);
	await press(browser, "Enter");
}

it("does not select or send a different implicit node that reuses a deleted explicit ID", browserCase, async (t) => {
	const raw = starter.replace("  - title: Alpha", "  - id: node-1\n    title: Alpha");
	const { browser, second, change, readRoom, path, firstPerson } = await sharedMindmap(t, raw);
	await select(browser, "Alpha");
	const result = await change([{ op: "deleteNode", id: "node-1" }]);
	assert.ok(result.ok);
	assert.deepEqual(result.removedNodeIds, ["node-1"]);
	assert.deepEqual(result.idRemaps, [{ from: "node-2", to: "node-1" }]);
	await second.wait(`!document.querySelector(${JSON.stringify(card("Alpha"))})`);
	await browser.wait(`document.querySelector('[aria-label="Plan"][aria-selected="true"]')`);
	await browser.click('[aria-label="Send to Agent"]');
	await browser.wait(
		`document.querySelector('[data-pane-send-preview]')?.textContent.includes('Selected node (root): Plan')`,
	);
	assert.doesNotMatch(
		await browser.evaluate<string>(`document.querySelector('[data-pane-send-preview]').textContent`),
		/Beta/,
	);
	await press(browser, "Escape");
	for (let i = 0; i < 30; i++) {
		if (
			(await readRoom()).here.some(
				(v) =>
					v.by.kind === "person" &&
					v.by.person === firstPerson &&
					v.revision === result.revision &&
					v.selectedNodeId === "root",
			)
		)
			break;
		assert.ok(i < 29, "The new revision must publish the fallback selection");
		await delay(120);
	}
	// An external writer can also replace a former explicit node with a fresh positional node.
	await writeFile(path, raw);
	await browser.wait(`document.querySelector(${JSON.stringify(card("Alpha"))})`);
	await select(browser, "Alpha");
	await writeFile(path, starter.replace("Alpha", "Impostor"));
	await browser.wait(
		`document.querySelector('[aria-label="Impostor"]') && document.querySelector('[aria-label="Plan"][aria-selected="true"]')`,
	);
});

it("keeps an ID materialised by a link through removal and older undo/redo snapshots", browserCase, async (t) => {
	const { browser, second, path } = await sharedMindmap(t, starter);
	await select(browser, "Plan");
	await browser.click("[data-mindmap-links-trigger]");
	await browser.wait(`document.querySelector('[data-mindmap-add-link]:not(:disabled)')`);
	await browser.click("[data-mindmap-add-link]");
	const linked = await whenFile(path, (s) => s.includes("links:"));
	assert.match(linked, /id: node-1\n {4}title: Alpha/);
	await browser.wait(`document.querySelector('[data-mindmap-remove-link]')`);
	await browser.click("[data-mindmap-remove-link]");
	const removed = await whenFile(path, (s) => !s.includes("links:"));
	assert.match(removed, /id: node-1\n {4}title: Alpha/);
	await press(browser, "Escape");
	await browser.click("[data-mindmap-undo]");
	await whenFile(path, (s) => s.includes("links:"));
	await browser.click("[data-mindmap-undo]");
	assert.match(await whenFile(path, (s) => !s.includes("links:")), /id: node-1\n {4}title: Alpha/);
	await browser.click("[data-mindmap-redo]");
	assert.match(await whenFile(path, (s) => s.includes("links:")), /id: node-1\n {4}title: Alpha/);
	await second.wait(`document.querySelector(${JSON.stringify(card("Alpha"))})`);
});

it("keeps read-only layouts and branch previews out of saves after granting Use again", browserCase, async (t) => {
	const raw = starter.replace("  - title: Alpha", "  - title: Alpha\n    children:\n      - title: Child");
	const { second, personRole, path } = await sharedMindmap(t, raw);
	const contextRequest = `document.querySelector(${JSON.stringify(card("Alpha"))}).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:240,clientY:240}))`;
	await second.evaluate(contextRequest);
	await second.wait(`document.querySelector('[data-mindmap-context-menu]')`);
	await personRole("none");
	await second.wait(`!document.querySelector('[data-mindmap-add-child],[data-mindmap-context-menu]')`);
	assert.ok(await second.evaluate(contextRequest), "read-only context requests stay with the browser");
	await second.evaluate(`document.querySelector(${JSON.stringify(card("Alpha"))}).focus()`);
	await press(second, "Enter");
	assert.ok(await second.evaluate(`!document.querySelector('[data-node-editor],[data-mindmap-context-menu]')`));
	await second.click('[aria-label="Layout"][role="combobox"]');
	await second.wait(`Array.from(document.querySelectorAll('[role="option"]')).some(el=>el.textContent==='Radial')`);
	await second.evaluate(
		`Array.from(document.querySelectorAll('[role="option"]')).find(el=>el.textContent==='Radial').click()`,
	);
	await second.wait(`document.querySelector('[data-mindmap-layout="radial"]')`);
	await second.evaluate(`document.querySelector(${JSON.stringify(card("Alpha"))}).focus()`);
	await press(second, "Space");
	await second.wait(`document.querySelector('[aria-label="Alpha"][aria-expanded="false"]')`);
	assert.equal(await readFile(path, "utf8"), raw);
	await personRole("editor");
	await second.wait(
		`document.querySelector('[data-mindmap-add-child]') && document.querySelector('[data-mindmap-layout="horizontal-tree"]') && document.querySelector('[aria-label="Child"]')`,
	);
	await edit(second, "Beta", " updated");
	const saved = await whenFile(path, (yaml) => yaml !== raw);
	assert.doesNotMatch(saved, /layout: radial|collapsed:/);
	assert.match(saved, /title: Child/);
	assert.match(saved, /updated/);
});

it("retains retry and overwrite through access loss before autosave and during a conflict", browserCase, async (t) => {
	const { second, personRole, path, change } = await sharedMindmap(t, starter);
	// Hold the editor's debounce, not any file I/O, so revocation arrives before a request can start.
	await second.evaluate(
		`(()=>{const real=window.setTimeout;window.setTimeout=(fn,ms,...a)=>real(fn,ms===220?60000:ms,...a);window.restoreMindmapTimer=()=>{window.setTimeout=real;};})()`,
	);
	await edit(second, "Beta", " debounce-draft");
	await second.wait(`document.querySelector('[data-mindmap-status="unsaved"]')`);
	await personRole("none");
	await second.wait(`document.querySelector('[data-mindmap-save-refused] [data-mindmap-retry-save]:disabled')`);
	assert.equal(await readFile(path, "utf8"), starter);
	await second.evaluate(`window.restoreMindmapTimer()`);
	await personRole("editor");
	await second.wait(`document.querySelector('[data-mindmap-retry-save]:not(:disabled)')`);
	await second.click("[data-mindmap-retry-save]");
	const saved = await whenFile(path, (s) => s.includes("debounce-draft"));
	// A private inline edit blocks refresh while the agent writes from the same base.
	await second.evaluate(`document.querySelector(${JSON.stringify(card("Alpha"))}).focus()`);
	await press(second, "Enter");
	await second.wait(`document.querySelector('[data-node-editor]')`);
	await second.type("[data-node-editor]", " pending-overwrite");
	const parsed = parseMindmapYaml(saved);
	assert.ok(parsed.ok);
	const beta = parsed.document.root.children[1]!.id;
	assert.ok((await change([{ op: "updateNode", id: beta, text: "External candidate" }])).ok);
	await press(second, "Enter");
	await second.wait(`document.querySelector('[data-mindmap-overwrite-disk]:not(:disabled)')`);
	await personRole("none");
	await second.wait(`document.querySelector('[data-mindmap-overwrite-disk]:disabled')`);
	await second.evaluate(`document.querySelector('[data-mindmap-overwrite-disk]').click()`);
	assert.match(await readFile(path, "utf8"), /External candidate/);
	await personRole("editor");
	await second.wait(`document.querySelector('[data-mindmap-overwrite-disk]:not(:disabled)')`);
	await second.click("[data-mindmap-overwrite-disk]");
	assert.match(await whenFile(path, (s) => s.includes("pending-overwrite")), /debounce-draft/);
});

it("reconciles a read-only exposed child before enabling edit controls, presence and Send", browserCase, async (t) => {
	const raw = starter.replace(
		"  - title: Alpha",
		"  - id: alpha\n    title: Alpha\n    collapsed: true\n    children:\n      - id: child\n        title: Child",
	);
	const { browser, second, secondPerson, personRole, readRoom, path } = await sharedMindmap(t, raw);
	await personRole("none");
	await second.wait(`!document.querySelector('[data-mindmap-add-child]')`);
	await second.evaluate(`document.querySelector(${JSON.stringify(card("Alpha"))}).focus()`);
	await press(second, "Space");
	await second.wait(`document.querySelector(${JSON.stringify(card("Child"))})`);
	await second.evaluate(
		`window.previousChild=document.querySelector(${JSON.stringify(card("Child"))});window.previousChild.focus()`,
	);
	await second.wait(
		`document.activeElement?.getAttribute('data-node-id')==='child' && document.activeElement?.getAttribute('aria-selected')==='true'`,
	);
	await personRole("editor");
	await second.wait(
		`document.querySelector('[data-mindmap-delete-node]:not(:disabled)') && !document.querySelector('[data-node-id="child"]') && document.activeElement?.getAttribute('data-node-id')==='alpha'`,
	);
	assert.deepEqual(
		await second.evaluate(
			`Array.from(document.querySelectorAll('[role="treeitem"][aria-selected="true"], [role="treeitem"][tabindex="0"]')).map(el=>[el.dataset.nodeId,el.getAttribute('aria-selected'),el.tabIndex])`,
		),
		[["alpha", "true", 0]],
	);
	for (let i = 0; i < 30; i++) {
		const peerViews = (await readRoom()).here.filter((v) => v.by.kind === "person" && v.by.person === secondPerson);
		assert.ok(
			peerViews.every((v) => v.selectedNodeId !== "child"),
			"The restored room must not publish the hidden child",
		);
		if (peerViews.some((v) => v.selectedNodeId === "alpha")) break;
		assert.ok(i < 29, "The restored room did not publish the visible ancestor");
		await delay(120);
	}
	await second.click('[aria-label="Send to Agent"]');
	await second.wait(
		`document.querySelector('[data-pane-send-preview]')?.textContent.includes('Selected node (alpha): Alpha')`,
	);
	assert.doesNotMatch(
		await second.evaluate<string>(`document.querySelector('[data-pane-send-preview]').textContent`),
		/Child/,
	);
	await press(second, "Escape");
	await second.evaluate(
		`window.previousChild.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true}))`,
	);
	assert.equal(await readFile(path, "utf8"), raw);
	// Delete acts on the selected, visible branch, not on its former hidden selection.
	await second.click("[data-mindmap-delete-node]");
	const after = await whenFile(path, (s) => s !== raw);
	assert.doesNotMatch(after, /title: Alpha|title: Child/);
	assert.match(after, /title: Beta/);
	await browser.wait(`!document.querySelector('[data-node-id="alpha"]')`);
});

it(
	"keeps long, duplicate and collapsed-target callouts readable in a keyboard-scrollable list",
	browserCase,
	async (t) => {
		const raw = starter.replace(
			"  - title: Alpha",
			"  - title: Alpha\n    collapsed: true\n    children:\n      - id: hidden\n        title: Hidden target",
		);
		const { browser, second, read, worker, spot } = await sharedMindmap(t, raw);
		const snap = await read();
		const parsed = parseMindmapYaml(snap.content);
		assert.ok(parsed.ok);
		const nodeId = parsed.document.root.children[1]!.id;
		await worker(async (c) =>
			withTicks(await c.get(MindmapRoom, spot), "worker")!.guide(
				{
					revision: snap.revision,
					callouts: [
						{ nodeId, label: "Q".repeat(150), detail: "D".repeat(390), tone: "warning" },
						{ nodeId, label: "Second callout", tone: "danger" },
						{ nodeId: "hidden", label: "Collapsed branch callout", tone: "ok" },
					],
				},
				c,
			),
		);
		await second.size({ width: 374, height: 680, phone: true });
		for (const pane of [browser, second]) {
			await pane.wait(`document.querySelector('[data-mindmap-guide-trigger]')`);
			await pane.click("[data-mindmap-guide-trigger]");
			await pane.wait(`document.querySelectorAll('[data-mindmap-guide-callout]').length===3`);
			const measured = await pane.evaluate<{
				stacked: boolean;
				text: string;
				inside: boolean;
				scrollable: boolean;
				tones: string[];
			}>(`(()=>{
    const panel=document.querySelector('[data-mindmap-guide-panel]'), list=panel.querySelector('ul');
    const items=[...list.children], rect=panel.getBoundingClientRect();
    return {stacked:items.every((item,i)=>i===0||items[i-1].getBoundingClientRect().bottom<=item.getBoundingClientRect().top),
     text:list.textContent, inside:rect.left>=-1&&rect.right<=innerWidth+1&&rect.top>=0&&rect.bottom<=innerHeight+1,
     scrollable:list.tabIndex===0&&(list.scrollHeight>list.clientHeight||innerWidth>500),tones:items.map(x=>x.dataset.tone)};
  })()`);
			assert.ok(measured.stacked && measured.inside && measured.scrollable, JSON.stringify(measured));
			assert.ok(measured.text.includes("D".repeat(390)));
			assert.match(measured.text, /Hidden target.*Success.*Collapsed branch callout/);
			assert.deepEqual(measured.tones, ["warning", "danger", "ok"]);
			await press(pane, "Escape");
			await pane.wait(`!document.querySelector('[data-mindmap-guide-panel]')`);
			assert.equal(await pane.evaluate(`document.activeElement?.hasAttribute('data-mindmap-guide-trigger')`), true);
		}
	},
);

it(
	"edits mixed-ID YAML and accepts formatting changes on live reload without rewriting until save",
	browserCase,
	async (t) => {
		const raw = `version: 1
layout: horizontal-tree
root:
  id: root
  text: "Project"
  children:
    - id: alpha
      text: "Alpha"
    - text: "Beta"
links:
  - from: root
    to: alpha
    label: "Next"
`;
		const initial = raw.replace("id: alpha", "id:   'alpha'").trimEnd();
		const { browser, second, read, path } = await sharedMindmap(t, initial);
		assert.equal((await read()).writable, true);
		assert.equal(await readFile(path, "utf8"), initial);
		await second.evaluate(`document.querySelector('[aria-label="Beta"][role="treeitem"]').focus()`);
		await press(second, "Enter");
		await second.wait(`document.activeElement?.hasAttribute('data-node-editor')`);
		await second.call("Input.insertText", { text: "Revised" });
		await press(second, "Enter");
		assert.equal(await whenFile(path, (s) => s !== initial), raw.replace('"Beta"', '"Revised"'));
		await browser.wait(`document.querySelector('[aria-label="Revised"][role="treeitem"]')`);
		const noncanonical = `\n${raw.replace('text: "Beta"', 'text:   "New leaf"')}\n`;
		await writeFile(path, noncanonical);
		for (const pane of [browser, second]) {
			await pane.wait(
				`document.querySelector('[aria-label="New leaf"][role="treeitem"]') && document.querySelector('[data-mindmap-edit-node]')`,
			);
			assert.equal(await pane.evaluate(`document.querySelector('[data-mindmap-readonly-reason]') === null`), true);
		}
		assert.equal((await read()).writable, true);
		await second.click("[data-mindmap-source-toggle]");
		await second.wait(`document.querySelector('[data-mindmap-source]')`);
		assert.equal(await second.evaluate(`document.querySelector('[data-mindmap-source]').textContent`), noncanonical);
		assert.equal(await readFile(path, "utf8"), noncanonical);
		await second.evaluate(`document.querySelector('[aria-label="New leaf"][role="treeitem"]').focus()`);
		await press(second, "Enter");
		await second.wait(`document.activeElement?.hasAttribute('data-node-editor')`);
		await second.call("Input.insertText", { text: "Saved leaf" });
		await press(second, "Enter");
		assert.equal(await whenFile(path, (s) => s !== noncanonical), raw.replace('"Beta"', '"Saved leaf"'));
		await browser.wait(`document.querySelector('[aria-label="Saved leaf"][role="treeitem"]')`);
	},
);

// Optional local regression: seed the isolated server with a copy. Never write to the supplied path.
const localFixture = process.env.PI_ROAM_MINDMAP_FIXTURE;
if (localFixture)
	it("edits a copy of the supplied map and reopens it without losing node or link data", browserCase, async (t) => {
		const raw = await readFile(localFixture, "utf8");
		const before = parseMindmapYaml(raw);
		assert.ok(before.ok);
		const { browser, read, path } = await sharedMindmap(t, raw);
		assert.ok((await read()).writable);
		await browser.evaluate(
			`document.querySelector('[data-mindmap-viewport] [role="treeitem"][aria-level="1"]').focus()`,
		);
		await press(browser, "Enter");
		await browser.wait(`document.activeElement?.hasAttribute('data-node-editor')`);
		assert.ok((await readFile(path, "utf8")) === raw);
		const text = "Edited root in isolated test";
		await browser.call("Input.insertText", { text });
		await press(browser, "Enter");
		const after = parseMindmapYaml(await whenFile(path, (s) => s !== raw));
		assert.ok(after.ok);
		persistedNodeIds({ ...before.document, root: { ...before.document.root, text } }, after.document);
		assert.ok((await readFile(localFixture, "utf8")) === raw);
	});

// PI_ROAM_BROWSER_TESTS=1 PI_ROAM_SHOTS=/tmp/shots node --import @earendil-works/pi-roam/v1/testing/register --test --test-name-pattern='catalogue pair' plugins/mindmap/test/collaboration.test.ts
if (process.env.PI_ROAM_SHOTS)
	it("captures the Mindmap catalogue pair", browserCase, async (t) => {
		const raw = `title: "**Release plan**"
children:
  - title: Testing
    children:
      - title: Alpha
      - title: Beta
      - title: Regression
  - title: Preparation
    children:
      - title: Scope
      - title: Owners
  - title: Rollout
    children:
      - title: Pilot
      - title: Monitoring
  - title: Docs
    children:
      - title: Examples
      - title: Change log
`;
		const { browser } = await sharedMindmap(t, raw);
		await browser.size({ width: 2640, height: 800, phone: false });
		const directory = process.env.PI_ROAM_SHOTS!;
		await mkdir(directory, { recursive: true });
		await browser.wait(
			`document.querySelector('[data-mindmap-edit-node]') && document.querySelector('[data-mindmap-editor]').clientWidth>800`,
		);
		await browser.wait(`document.querySelector('[aria-label="Map overview"]')`);
		// The permission check can finish after the map paints. Capture the complete toolbar in both schemes.
		await browser.wait(`document.querySelector('[data-mindmap-editor] [aria-label="Send to Agent"]')`);
		for (const scheme of ["light", "dark"] as const) {
			await browser.colorScheme(scheme);
			await browser.wait(`document.querySelector('[data-mindmap-scheme="${scheme}"]')`);
			await browser.evaluate(`document.fonts.ready.then(()=>true)`);
			await delay(400);
			const clip = await browser.evaluate(
				`(()=>{const {x,y,width,height}=document.querySelector('[data-mindmap-editor]').getBoundingClientRect();return {x,y,width,height,scale:2}})()`,
			);
			const image = (await browser.call("Page.captureScreenshot", { format: "png", clip })) as { data: string };
			await writeFile(
				join(directory, scheme === "dark" ? "mindmap-pane-dark.png" : "mindmap-pane.png"),
				Buffer.from(image.data, "base64"),
			);
		}
	});

it(
	"Tab reveals a panned card and clears the overview without losing zoom or a private draft",
	browserCase,
	async (t) => {
		const { browser, read } = await sharedMindmap(t, starter);
		const revision = (await read()).revision;
		await browser.size({ width: 390, height: 740, phone: true });
		const stage = "[data-mindmap-viewport]";
		const root = `${stage} [data-node-id="root"]`;
		const overview = '[aria-label="Map overview"]';
		const previous = '[aria-label="Centre Plan at 100%"]';
		const box = (selector: string) =>
			browser.evaluate<{ left: number; top: number; right: number; bottom: number; width: number; height: number }>(
				`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`,
			);
		const pan = async (dx: number, dy: number) => {
			const view = await box(stage);
			const start = { x: view.left + 8, y: view.top + 8 };
			assert.ok(await browser.evaluate(`document.elementFromPoint(${start.x},${start.y}).matches('${stage}')`));
			await browser.call("Input.dispatchMouseEvent", {
				type: "mousePressed",
				...start,
				button: "left",
				buttons: 1,
				clickCount: 1,
			});
			const end = { x: start.x + dx, y: start.y + dy };
			await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", ...end, button: "left", buttons: 1 });
			await browser.call("Input.dispatchMouseEvent", {
				type: "mouseReleased",
				...end,
				button: "left",
				buttons: 0,
				clickCount: 1,
			});
		};
		const tabToRoot = async () => {
			await browser.evaluate(`document.querySelector('${previous}').focus()`);
			await press(browser, "Tab");
			await browser.wait(`document.activeElement?.matches('${root}:focus-visible')`);
			const view = await box(stage),
				card = await box(root);
			assert.ok(
				card.left >= view.left && card.top >= view.top && card.right <= view.right && card.bottom <= view.bottom,
				`Tab left card ${JSON.stringify(card)} outside ${JSON.stringify(view)}`,
			);
			return card;
		};
		await browser.wait(
			`document.querySelector('${stage}').clientWidth < 390 && document.querySelector('${previous}')`,
		);
		await browser.evaluate(`document.querySelector('${root}').focus()`);
		for (const type of ["keyDown", "keyUp"])
			await browser.call("Input.dispatchKeyEvent", { type, key: "h", code: "KeyH", windowsVirtualKeyCode: 72 });
		await browser.wait(`document.querySelector('${stage}').hasAttribute('data-moving')`);
		await browser.click(previous);
		const view = await box(stage);
		await pan(view.width - 20, 0);
		assert.ok((await box(root)).left > view.right);
		await tabToRoot();
		await browser.click(previous);
		await browser.click('[aria-label="Toggle map overview"]');
		await browser.wait(`document.querySelector('${overview}')`);
		const map = await box(overview),
			before = await box(root);
		await pan(
			(map.left + map.right - before.left - before.right) / 2,
			(map.top + map.bottom - before.top - before.bottom) / 2,
		);
		const hidden = await box(root);
		assert.ok(
			hidden.right > map.left &&
				hidden.bottom > map.top &&
				hidden.right <= view.right &&
				hidden.bottom <= view.bottom,
		);
		const revealed = await tabToRoot();
		assert.ok(
			revealed.right <= map.left || revealed.bottom <= map.top,
			`Tab left card ${JSON.stringify(revealed)} behind ${JSON.stringify(map)}`,
		);
		assert.equal(revealed.width, before.width);
		const camera = () =>
			browser.evaluate(`document.querySelector('[data-mindmap-zoom-layer]').getAttribute('transform')`);
		const held = await camera();
		await press(browser, "Enter");
		await browser.wait(`document.activeElement?.hasAttribute('data-node-editor')`);
		await browser.call("Input.insertText", { text: "Private draft" });
		for (const scheme of ["dark", "light"] as const) {
			await browser.colorScheme(scheme);
			await browser.wait(`document.querySelector('[data-mindmap-scheme="${scheme}"]')`);
			assert.equal(await camera(), held);
			assert.equal(await browser.evaluate(`document.activeElement?.value`), "Private draft");
		}
		await press(browser, "Escape");
		assert.equal((await read()).revision, revision);
	},
);

it(
	"Files previews .myaml and opens the verified map on stock Pi Roam without disturbing a split draft",
	{ skip: BROWSER_SKIP, timeout: 160000 },
	async (t) => {
		const { browser, path, openFile, toggle } = await sharedMindmap(t, starter, undefined, true);
		const file = path.replace(".mindmap.yaml", ".MYAML");
		const previewBytes = `\uFEFF${starter.replace("Plan", "Preview")}`;
		await writeFile(file, previewBytes);
		await openFile(file);
		await browser.wait(`document.querySelector('[data-mindmap-preview] img[alt="Preview"]')?.naturalWidth > 0`);
		// openFile navigates the test browser. Start the private edit only once both splits have mounted.
		await browser.wait(`document.querySelector('[data-mindmap-editor] [role=treeitem]')`);
		await browser.evaluate(`document.querySelector('[data-mindmap-editor] [role=treeitem]').focus()`);
		await press(browser, "Enter");
		await browser.wait(`document.activeElement?.hasAttribute("data-node-editor")`);
		await browser.call("Input.insertText", { text: "Private draft" });
		const edit = `[data-mindmap-preview] button`;
		assert.equal(
			await browser.evaluate(
				`[...document.querySelectorAll('[data-mindmap-editor]')].some(x=>x.textContent.includes("Preview"))`,
			),
			false,
		);

		await browser.wait(`document.querySelector('${edit}')?.textContent.includes('Edit in Mindmap')`);
		await browser.click(edit);
		await browser.wait(
			`[...document.querySelectorAll('[data-mindmap-editor] [role=treeitem]')].some(x=>x.textContent.includes("Preview"))`,
		);

		assert.equal(await browser.evaluate(`document.querySelector('[data-node-editor]')?.value`), "Private draft");
		// Opening a map that is already being edited focuses the existing tab without resetting it.
		const target = `document.querySelector('[data-mindmap-editor] [role=treeitem][aria-label="Preview"]')`;
		await browser.evaluate(`${target}.focus()`);
		await press(browser, "Enter");
		await browser.wait(`document.activeElement?.hasAttribute('data-node-editor')`);
		await browser.call("Input.insertText", { text: "Unsent title" });
		await browser.evaluate(
			`${target}.closest('[data-mindmap-editor]').querySelector('[data-mindmap-open-files]').click()`,
		);
		await browser.wait(`document.querySelector('${edit}')?.getClientRects().length`);
		await browser.click(edit);
		await browser.wait(
			`document.querySelector('[data-mindmap-editor] [data-node-editor]') && [...document.querySelectorAll('[data-node-editor]')].some(x=>x.value==='Unsent title'&&x.getClientRects().length)`,
		);
		assert.deepEqual(
			await browser.evaluate(`[...document.querySelectorAll('[data-node-editor]')].map(x=>x.value).sort()`),
			["Private draft", "Unsent title"],
		);
		const bad = `${file}.myaml`;
		await writeFile(bad, "title: Bad\nunsupported: true\n");
		await openFile(bad);
		await browser.wait(
			`document.querySelector('[data-files-status=failed]')?.textContent.includes('Check the YAML')`,
		);
		assert.ok(await browser.evaluate(`document.querySelector('${edit}')===null`));
		assert.equal(await readFile(file, "utf8"), previewBytes);
		const large = `${file}.large.myaml`;
		await writeFile(large, starter.padEnd(1100000, "\n"));
		await openFile(large);
		await browser.wait(`document.querySelector('[data-files-status=failed]')?.textContent.includes('1 MiB')`);
		assert.ok(await browser.evaluate(`document.querySelector('${edit}')===null`));
		// Exercise the host's normal plugin switches on a disposable running server.
		await openFile(file);
		await browser.wait(`document.querySelector('${edit}')`);
		await toggle(false);
		await browser.wait(
			`!document.querySelector('[data-mindmap-preview]') && document.querySelector('[data-files-text]')`,
		);
		await browser.size({ width: 390, height: 844, phone: true });
		await toggle(true);
		await browser.wait(`document.querySelector('[data-coding-strip-body] ${edit}')`);
		assert.equal(await readFile(file, "utf8"), previewBytes);
	},
);

it("uses two real touch contacts for navigation, never a node edit", browserCase, async (t) => {
	const { browser, read } = await sharedMindmap(t, starter);
	const before = (await read()).revision;
	await browser.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 3 });
	const { x, y } = await browser.evaluate<{ x: number; y: number }>(
		`(()=>{const r=document.querySelector('[role=treeitem]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
	);
	const scale = `parseFloat(document.querySelector('[aria-label="Zoom to 100%"]').textContent)`;
	const zoom = await browser.evaluate<number>(scale);
	const touch = (type: string, dx: number) =>
		browser.call("Input.dispatchTouchEvent", {
			type,
			touchPoints: dx
				? [
						{ id: 1, x, y },
						{ id: 2, x: x + dx, y: y + 8 },
					]
				: [],
		});
	await touch("touchStart", 38);
	await touch("touchMove", 68);
	await touch("touchMove", 84);
	await touch("touchEnd", 0);
	await browser.wait(`${scale}>${zoom * 1.5}`);
	await delay(500);
	assert.equal((await read()).revision, before);
});

it("pans a short swipe over a card and moves it only after a hold", browserCase, async (t) => {
	const { browser, read } = await sharedMindmap(t, starter);
	const before = (await read()).revision;
	await browser.size({ width: 390, height: 840, phone: true });
	await browser.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 3 });
	await browser.wait(`document.querySelector('[data-mindmap-viewport]').clientWidth<390`);
	await delay(350);
	const centre = () =>
		browser.evaluate<{ x: number; y: number }>(
			`(()=>{const r=document.querySelector('[role=treeitem]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
		);
	const swipe = async (hold: number) => {
		const { x, y } = await centre();
		const touch = (type: string, dy: number) =>
			browser.call("Input.dispatchTouchEvent", {
				type,
				touchPoints: type === "touchEnd" ? [] : [{ id: 1, x: x + dy / 2, y: y - dy }],
			});
		await touch("touchStart", 0);
		if (hold) await delay(hold);
		await touch("touchMove", 32);
		await touch("touchMove", 60);
		await delay(100);
		await touch("touchEnd", 0);
		await delay(650);
	};
	assert.ok(
		await browser.evaluate(
			`matchMedia('(pointer:coarse)').matches && !document.querySelector('[aria-label="Move around"]').getClientRects().length && document.querySelector('[data-mindmap-edit-node]').getClientRects().length>0`,
		),
	);
	const start = await centre();
	await swipe(0);
	assert.equal((await read()).revision, before, "a card swipe must never persist a position");
	assert.ok((await centre()).y < start.y - 20, "the card moved with the camera");
	await browser.click('[aria-label="Fit to view"]');
	await delay(450);
	await swipe(450);
	const after = await read();
	assert.notEqual(after.revision, before);
	const parsed = parseMindmapYaml(after.content);
	assert.ok(parsed.ok && parsed.document.root.position);
});

it("fits all cards clear of the measured overview and tools on a phone", browserCase, async (t) => {
	const yaml = `title: Plan\nchildren:\n${Array.from({ length: 14 }, (_, i) => `  - title: Card ${i}`).join("\n")}\n`;
	const { browser } = await sharedMindmap(t, yaml);
	await browser.size({ width: 390, height: 840, phone: true });
	await browser.wait(`document.querySelector('[data-mindmap-viewport]').clientWidth<390`);
	await browser.click('[aria-label="Toggle map overview"]');
	await browser.wait(`document.querySelector('[aria-label="Map overview"]')`);
	for (const width of [390, 2640]) {
		if (width > 390) {
			await browser.size({ width, height: 840, phone: false });
			await browser.wait(`document.querySelector('[data-mindmap-viewport]').clientWidth>780`);
		}
		for (const scheme of ["dark", "light"] as const) {
			await browser.colorScheme(scheme);
			await browser.wait(`document.querySelector('[data-mindmap-scheme="${scheme}"]')`);
			await browser.click('[aria-label="Fit to view"]');
			await delay(550);
			assert.equal(await browser.evaluate(`document.querySelectorAll('[role=treeitem][data-node-id]').length`), 15);
			const clipped = await browser.evaluate<string[]>(`(()=>{
 const rect=s=>document.querySelector(s).getBoundingClientRect();
 const v=rect('[data-mindmap-viewport]'),bars=[rect('[data-mindmap-zoom-controls]'),rect('[data-mindmap-tools]')];
 return [...document.querySelectorAll('[role=treeitem][data-node-id]')].filter(e=>{const r=e.getBoundingClientRect();return r.top<v.top||r.left<v.left||r.right>v.right||r.bottom>v.bottom||bars.some(b=>r.right>b.left&&r.left<b.right&&r.bottom>b.top&&r.top<b.bottom)}).map(e=>e.getAttribute('aria-label'))})()`);
			assert.deepEqual(clipped, []);
		}
	}
});

it("takes a second touch over a collapse button away from a held drag without writing", browserCase, async (t) => {
	const raw = "title: Plan\nchildren:\n  - title: Branch\n    children:\n      - title: Leaf\n";
	const { browser, read, path } = await sharedMindmap(t, raw);
	await browser.size({ width: 390, height: 840, phone: true });
	await browser.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 3 });
	await browser.wait(`document.querySelector('[data-mindmap-viewport]').clientWidth<390`);
	await delay(350);
	const start = await read();
	const file = await stat(path, { bigint: true });
	const scale = `parseFloat(document.querySelector('[aria-label="Zoom to 100%"]').textContent)`;
	const zoom = await browser.evaluate<number>(scale);
	const centre = async (selector: string, id: number) =>
		browser.evaluate<{ x: number; y: number; id: number }>(
			`(()=>{const e=document.querySelector('${selector}');const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error('control not hit: ${selector}');return {x,y,id:${id}}})()`,
		);
	const root = await centre('[role=treeitem][aria-level="1"]', 1);
	const touch = (type: string, ...touchPoints: (typeof root)[]) =>
		browser.call("Input.dispatchTouchEvent", { type, touchPoints });
	const moved = { ...root, y: root.y - 32 };
	const hold = async () => {
		await touch("touchStart", root);
		await delay(450);
		await touch("touchMove", moved);
		await browser.wait(
			`(()=>{const r=document.querySelector('[role=treeitem][aria-level="1"]').getBoundingClientRect();return r.top+r.height/2 < ${root.y - 24}})()`,
		);
	};
	await hold();
	await touch("touchCancel");
	await delay(350);
	assert.equal((await read()).revision, start.revision);
	await hold();
	const other = await centre("[data-node-collapse]", 2);
	await touch("touchStart", moved, other);
	assert.ok(await browser.evaluate(`!document.querySelector('[data-held],[data-mindmap-context-menu]')`));
	await touch("touchMove", { ...moved, y: moved.y - 55 }, { ...other, y: other.y + 60 });
	await touch("touchEnd");
	await delay(650);
	const after = await read();
	assert.equal(after.revision, start.revision);
	assert.equal(after.content, raw);
	const end = await stat(path, { bigint: true });
	assert.equal(end.mtimeNs, file.mtimeNs);
	assert.equal(end.ino, file.ino);
	assert.ok(await browser.evaluate(`${scale}>${zoom}`), "the second contact took over for pinch");
	assert.ok(await browser.evaluate(`document.querySelector('[role=treeitem][aria-label="Leaf"]')!==null`));
	await browser.click('[aria-label="Fit to view"]');
	await delay(450);
	const button = await centre("[data-node-collapse]", 1);
	await touch("touchStart", button);
	await touch("touchEnd");
	await browser.wait(`document.querySelector('[data-node-collapse]')?.getAttribute('aria-label')==='Expand branch'`);
});

for (const binding of ["chord", "fit", "zoom-in"] as const) {
	const pending = binding === "chord";
	it(
		`Escape cancels a group drag before ${pending ? "a pending G H chord" : binding === "fit" ? "a direct Fit binding" : "a repeating Zoom in binding"}`,
		browserCase,
		async (t) => {
			const { browser, read, path, second } = await sharedMindmap(
				t,
				starter,
				pending
					? { [mindmapPlugin.id("hand")]: { remove: ["h"], add: ["g h"] } }
					: { [mindmapPlugin.id(binding)]: { add: ["escape"] } },
			);
			await browser.size({ width: 2640, height: 840, phone: false });
			await browser.wait(`document.querySelector('[data-mindmap-viewport]').clientWidth>780`);
			const before = await read();
			const stamp = await stat(path, { bigint: true });
			const plan = '[role=treeitem][aria-label="Plan"]';
			const hand = `document.querySelector('[data-mindmap-viewport]').hasAttribute('data-moving')`;
			const camera = `document.querySelector('[data-mindmap-zoom-layer]').getAttribute('transform')`;
			const paths = `Array.from(document.querySelectorAll('[data-tree-edge]'),e=>e.getAttribute('d'))`;
			const overlay = `document.querySelector('[data-moving-group],[data-snap-guide]')`;
			await browser.click(plan);
			await press(browser, "a", 2);
			await browser.wait(`document.querySelectorAll('[role=treeitem][aria-selected=true]').length===3`);
			// Make Fit and Zoom in observable. It must not also run on the cancelling press.
			const fit = await browser.evaluate(camera);
			await press(browser, "-");
			await browser.wait(`${camera}!==${JSON.stringify(fit)}`);
			await delay(400);
			const zoomed = await browser.evaluate(camera);
			const original = await browser.evaluate(paths);
			const from = await browser.evaluate<{ x: number; y: number }>(
				`(()=>{const r=document.querySelector('${plan}').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
			);
			const to = { x: from.x + 40, y: from.y + 48 };
			const mouse = (type: string, p: typeof from) =>
				browser.call("Input.dispatchMouseEvent", {
					type,
					...p,
					button: "left",
					buttons: type === "mouseReleased" ? 0 : 1,
					clickCount: 1,
				});
			await mouse("mousePressed", from);
			await mouse("mouseMoved", to);
			await browser.wait(`document.querySelector('[data-moving-group="3"]')`);
			assert.notDeepEqual(await browser.evaluate(paths), original);
			if (pending) await press(browser, "g");
			await escapeKey(browser, "down");
			// Check before pointer-up: a release always clears the preview, even on a bad save.
			const cleared = await browser.evaluate(`!${overlay}`);
			const restored = await browser.evaluate(paths);
			if (pending) await press(browser, "h");
			await escapeKey(browser, "repeat");
			await mouse("mouseReleased", to);
			await escapeKey(browser, "repeat");
			await escapeKey(browser, "up");
			await delay(600);
			assert.equal((await read()).revision, before.revision, "release after Escape must not save");
			assert.equal(await readFile(path, "utf8"), starter);
			const after = await stat(path, { bigint: true });
			assert.equal(after.mtimeNs, stamp.mtimeNs);
			assert.equal(after.ino, stamp.ino);
			assert.ok(cleared, "Escape clears the preview before release");
			assert.deepEqual(restored, original, "Escape restores connectors before release");
			assert.equal(
				await browser.evaluate(camera),
				zoomed,
				"neither the cancelling Escape nor its repeats may move the camera",
			);
			assert.equal(await browser.evaluate(hand), false, "H cannot complete the cancelled chord");
			assert.ok(await second.evaluate(`!${overlay}`));
			// The remap still works when no drag is active.
			if (pending) {
				await press(browser, "g");
				await press(browser, "h");
				await browser.wait(hand);
				await press(browser, "v");
				await browser.wait(`!${hand}`);
			} else {
				await escapeKey(browser, "down");
				await browser.wait(`${camera}!==${JSON.stringify(zoomed)}`);
				if (binding === "zoom-in") {
					const once = await browser.evaluate(camera);
					await escapeKey(browser, "repeat");
					await browser.wait(`${camera}!==${JSON.stringify(once)}`);
				}
				await escapeKey(browser, "up");
			}
			await press(browser, "Enter");
			await browser.wait(`document.activeElement?.matches('[data-node-editor]')`);
			assert.equal(await browser.evaluate("document.activeElement.value"), "Plan");
			await press(browser, "Escape");
			await browser.wait(`!document.querySelector('[data-node-editor]')`);
			assert.equal((await read()).revision, before.revision);
		},
	);
}

it("Escape cancels a held move in one split without discarding the other split’s draft", browserCase, async (t) => {
	const { browser, openFile, path, spot, worker } = await sharedMindmap(t, starter);
	const other = path.replace("shared.mindmap.yaml", "other.mindmap.yaml");
	await writeFile(other, starter.replace("Plan", "Other"));
	await browser.size({ width: 3200, height: 940, phone: false });
	await openFile(other, MindmapPane.part);
	const root = (title: string) => `document.querySelector('${card(title)}')`;
	await browser.wait(`${root("Other")}?.getBoundingClientRect().width>0`);
	const both = `['Plan','Other'].every(label=>document.querySelector('[role=treeitem][aria-label="'+label+'"]')?.getBoundingClientRect().width>0)`;
	if (!(await browser.evaluate(both))) {
		await select(browser, "Other");
		for (const [key, code, windowsVirtualKeyCode, modifiers] of [
			[";", "Semicolon", 186, 2],
			["\\", "Backslash", 220, 0],
		] as const)
			for (const type of ["keyDown", "keyUp"])
				await browser.call("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, modifiers });
	}
	await browser.wait(both);
	await delay(400);
	const files = () =>
		Promise.all(
			[path, other].map(async (file) => {
				const snap = await worker(async (c) =>
					(await c.get(MindmapService, {})).readFile({ ...spot, path: file }, c),
				);
				const { mtimeNs, ino } = await stat(file, { bigint: true });
				return { revision: snap.revision, bytes: await readFile(file, "utf8"), mtimeNs, ino };
			}),
		);
	const before = await files();
	const field = `document.querySelector('[data-node-editor]')`;
	const overlay = `document.querySelector('[data-moving-group]')`;
	const begin = async (moving: string, touch = false) => {
		await select(browser, moving);
		await press(browser, "a", 2);
		await browser.wait(
			`${root(moving)}.closest('[data-mindmap-viewport]').querySelectorAll('[role=treeitem][aria-selected=true]').length===3`,
		);
		const from = await browser.evaluate<{ x: number; y: number }>(
			`(()=>{const r=${root(moving)}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
		);
		const mouse = (type: string, dx: number) =>
			browser.call("Input.dispatchMouseEvent", {
				type,
				x: from.x + dx,
				y: from.y + dx,
				button: "left",
				buttons: type === "mouseReleased" ? 0 : 1,
				clickCount: 1,
			});
		const finger = (type: string, dx = 0) =>
			browser.call("Input.dispatchTouchEvent", {
				type,
				touchPoints: type === "touchEnd" ? [] : [{ ...from, id: 1, x: from.x + dx, y: from.y + dx }],
			});
		if (touch) {
			await finger("touchStart");
			await browser.wait(`document.querySelector('[data-held]')`);
			await finger("touchMove", 44);
		} else {
			await mouse("mousePressed", 0);
			await mouse("mouseMoved", 44);
		}
		await browser.wait(`${overlay}?.dataset.movingGroup==='3'`);
		return () => (touch ? finger("touchEnd") : mouse("mouseReleased", 44));
	};
	const cancel = async () => {
		// Even a portal must let every prevented key reach Pi's window dispatcher.
		await browser.evaluate(`(()=>{
 document.body.dataset.escapeKeys='';
 const observe=e=>{if(e.key==='Escape' && e.isTrusted && e.defaultPrevented)document.body.dataset.escapeKeys+=e.repeat?'R':'D'};
 window.addEventListener('keydown',observe);
 window.addEventListener('keyup',()=>window.removeEventListener('keydown',observe),{capture:true,once:true});
 })()`);
		await escapeKey(browser, "down");
		assert.ok(
			await browser.evaluate(`document.body.dataset.escapeKeys==='D' && !${overlay}`),
			"only the drag consumes Escape before release",
		);
	};
	const finish = async (release: () => Promise<unknown>) => {
		await escapeKey(browser, "repeat");
		await release();
		await escapeKey(browser, "repeat");
		await escapeKey(browser, "up");
		await delay(400);
		assert.equal(
			await browser.evaluate("document.body.dataset.escapeKeys"),
			"DRR",
			"both trusted repeats are prevented and reach Pi",
		);
	};
	// Reverse the roles so both orders of the two panes’ cancellation callbacks are exercised.
	for (const [draft, moving, touch] of [
		["Plan", "Other", false],
		["Other", "Plan", false],
		["Plan", "Other", true],
	] as const) {
		await select(browser, draft);
		await press(browser, "Enter");
		await browser.wait(`document.activeElement===${field}`);
		await browser.call("Input.insertText", { text: "Private draft" });
		if (touch) await browser.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 3 });
		const release = await begin(moving, touch);
		await browser.evaluate(`${field}.focus();${field}.setSelectionRange(2,7)`);
		const intact = `document.activeElement===${field}&&${field}.value==='Private draft'&&${field}.selectionStart===2&&${field}.selectionEnd===7`;
		assert.ok(await browser.evaluate(intact));
		await cancel();
		assert.ok(await browser.evaluate(intact), "the cancelling Escape leaves the focused draft and selection intact");
		await finish(release);
		if (touch) await browser.call("Emulation.setTouchEmulationEnabled", { enabled: false });
		assert.ok(await browser.evaluate(intact), "release cannot retarget focus or commit the draft");
		assert.deepEqual(await files(), before);
		await press(browser, "Escape");
		await browser.wait(`!${field}`);
		assert.ok(await browser.evaluate(`document.activeElement===${root(draft)}`));
		assert.deepEqual(await files(), before);
	}
	// Chromium clears a native search on an unprevented repeat, even if React ignores it.
	const endSearchDrag = await begin("Other");
	const finder = `${root("Plan")}.closest('[data-mindmap-editor]').querySelector('[aria-label="Find visible nodes"]')`;
	await browser.evaluate(`${finder}.focus();${finder}.click()`);
	const search = `document.querySelector('input[type="search"][aria-label="Find visible nodes"]')`;
	await browser.wait(`${search}`);
	await browser.evaluate(`${search}.focus()`);
	await browser.call("Input.insertText", { text: "Alpha" });
	await browser.evaluate(`${search}.setSelectionRange(1,4)`);
	await cancel();
	await finish(endSearchDrag);
	assert.ok(
		await browser.evaluate(
			`document.activeElement===${search}&&${search}?.value==='Alpha'&&${search}.selectionStart===1&&${search}.selectionEnd===4`,
		),
		"native search and selection survive held Escape",
	);
	await press(browser, "Escape");
	await browser.wait(`${search}?.value===''`);
	await press(browser, "Escape");
	await browser.wait(`!${search}`);
	assert.deepEqual(await files(), before);
	// Activate the portal without an outside pointer press, which would dismiss it.
	const release = await begin("Other");
	const send = `${root("Plan")}.closest('[data-mindmap-editor]').querySelector('[aria-label="Send to Agent"]')`;
	await browser.evaluate(`${send}.focus();${send}.click()`);
	const note = `document.querySelector('[aria-label="Optional note"]')`;
	await browser.wait(`${note}`);
	await browser.evaluate(`${note}.focus()`);
	await browser.call("Input.insertText", { text: "Unsent" });
	await cancel();
	await finish(release);
	assert.ok(
		await browser.evaluate(`!${overlay}&&${note}?.value==='Unsent'&&document.activeElement===${note}`),
		"the cancelling Escape leaves the review note alone",
	);
	await press(browser, "Escape");
	await browser.wait(`!${note}`);
	assert.deepEqual(await files(), before);
});

it("Escape disarms held edits after Tab to a branch button or outside the canvas", browserCase, async (t) => {
	const raw = "title: Plan\nchildren:\n  - title: Branch\n    children:\n      - title: Leaf\n  - title: Beta\n";
	const { browser, read, path, second } = await sharedMindmap(t, raw);
	await browser.size({ width: 2640, height: 840, phone: false });
	await browser.wait(`document.querySelector('[data-mindmap-viewport]').clientWidth>780`);
	await delay(350);
	const start = await read(),
		stamp = await stat(path, { bigint: true });
	const plan = '[role=treeitem][aria-label="Plan"]';
	const centre = (title: string) =>
		browser.evaluate<{ x: number; y: number }>(
			`(()=>{const r=document.querySelector('[role=treeitem][aria-label="${title}"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
		);
	const mouse = (type: string, p: { x: number; y: number }, modifiers = 0) =>
		browser.call("Input.dispatchMouseEvent", {
			type,
			...p,
			button: "left",
			buttons: type === "mouseReleased" ? 0 : 1,
			modifiers,
			clickCount: 1,
		});
	const preview = `document.querySelector('[data-moving-group],[data-snap-guide],[data-creating-link=true],[data-link-target]')`;
	const begin = async () => {
		await browser.click(plan);
		await press(browser, "a", 2);
		await browser.wait(`document.querySelectorAll('[role=treeitem][aria-selected=true]').length===4`);
		const from = await centre("Plan");
		const to = { x: from.x + 40, y: from.y - 46 };
		await mouse("mousePressed", from);
		await mouse("mouseMoved", to);
		await browser.wait(`document.querySelector('[data-moving-group="4"]')`);
		return to;
	};
	const cancel = async (to: { x: number; y: number }, focus: "button" | "toolbar" | "field") => {
		// A separate input models a sibling pane that handles its own Escape events.
		if (focus === "field")
			await browser.evaluate(
				`(()=>{const input=document.createElement('input'); input.id='outside-draft';input.type='search';input.value='draft'; input.addEventListener('keydown',e=>{input.dataset.prevented=String(e.defaultPrevented);e.stopPropagation()});document.body.append(input);input.focus()})()`,
			);
		else await press(browser, "Tab", focus === "toolbar" ? 8 : 0);
		const focused =
			focus === "field"
				? `document.activeElement.id==='outside-draft'`
				: focus === "toolbar"
					? `document.activeElement!==document.body&&!document.activeElement.closest('[data-mindmap-viewport]')`
					: `document.activeElement.matches('[data-node-collapse][aria-label="Collapse branch"]')`;
		assert.ok(await browser.evaluate(focused), `focus reaches the ${focus} during the drag`);
		await escapeKey(browser, "down");
		const cleared = await browser.evaluate(`!${preview}`);
		// The button is still down. A later move must not restart the cancelled drop.
		await mouse("mouseMoved", { ...to, y: to.y + 2 });
		await mouse("mouseReleased", to);
		await escapeKey(browser, "repeat");
		await escapeKey(browser, "up");
		await delay(600);
		assert.equal((await read()).revision, start.revision, "release after moving focus must not save");
		assert.equal(await readFile(path, "utf8"), raw);
		const after = await stat(path, { bigint: true });
		assert.equal(after.mtimeNs, stamp.mtimeNs);
		assert.equal(after.ino, stamp.ino);
		assert.ok(cleared, "Escape clears the preview before pointer-up");
		assert.ok(await browser.evaluate(focused), "cancellation leaves focus on the control");
		assert.ok(await browser.evaluate(`!${preview}&&!document.querySelector('[data-mindmap-context-menu]')`));
	};
	await cancel(await begin(), "button");
	await cancel(await begin(), "toolbar");
	// A link with a valid target must not survive the same focus change either.
	await mouse("mousePressed", await centre("Plan"), 2);
	const target = await centre("Leaf");
	await mouse("mouseMoved", target, 2);
	await browser.wait(`document.querySelector('[data-link-target=true]')`);
	await cancel(target, "field");
	assert.ok(
		await browser.evaluate(
			`document.activeElement.dataset.prevented==='true'&&document.activeElement.value==='draft'`,
		),
	);
	await press(browser, "Escape");
	assert.ok(
		await browser.evaluate(`document.activeElement.dataset.prevented==='false'`),
		"idle input receives its own Escape",
	);
	await browser.evaluate(`document.getElementById('outside-draft').remove()`);
	// The next deliberate drag still commits, reaches the other viewer and can be undone.
	const peerLeft = `document.querySelector('${plan}').style.left`;
	const peerBefore = await second.evaluate(peerLeft);
	await mouse("mouseReleased", await begin());
	await browser.wait(`document.querySelector('[data-mindmap-status=saved]')`);
	const saved = await read();
	assert.notEqual(saved.revision, start.revision);
	const parsed = parseMindmapYaml(saved.content);
	assert.ok(parsed.ok);
	const { root } = parsed.document;
	assert.ok(
		root.position &&
			root.children[0]?.position &&
			root.children[0]?.children[0]?.position &&
			root.children[1]?.position,
	);
	assert.equal(parsed.document.links.length, 0);
	await second.wait(`${peerLeft}!==${JSON.stringify(peerBefore)}`);
	await browser.click("[data-mindmap-undo]");
	await second.wait(`${peerLeft}===${JSON.stringify(peerBefore)}`);
	await delay(650);
	assert.equal(await readFile(path, "utf8"), raw);
	assert.ok(await second.evaluate(`document.querySelector('[aria-label="Leaf"][role=treeitem]')&&!${preview}`));
});

it("pans by middle button and moves only a deliberate selection in one undoable save", browserCase, async (t) => {
	const { browser, read, readRoom, path } = await sharedMindmap(t, starter);
	await browser.size({ width: 2640, height: 840, phone: false });
	await browser.wait(`document.querySelector('[data-mindmap-viewport]').clientWidth>780`);
	await delay(400);
	const start = await read();
	const centre = (title: string) =>
		browser.evaluate<{ x: number; y: number }>(
			`(()=>{const r=document.querySelector('[role=treeitem][aria-label="${title}"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
		);
	const mouse = (type: string, point: { x: number; y: number }, button: "middle" | "left", modifiers = 0) =>
		browser.call("Input.dispatchMouseEvent", {
			type,
			...point,
			button,
			buttons: type === "mouseReleased" ? 0 : button === "left" ? 1 : 4,
			modifiers,
			clickCount: 1,
		});
	// Host command-menu dispatch must resolve the canvas that had focus before the menu opened.
	await browser.click('[role=treeitem][aria-label="Plan"]');
	for (const type of ["keyDown", "keyUp"])
		await browser.call("Input.dispatchKeyEvent", {
			type,
			key: "k",
			code: "KeyK",
			windowsVirtualKeyCode: 75,
			modifiers: 2,
		});
	await browser.wait(`document.activeElement?.matches('input')`);
	await browser.call("Input.insertText", { text: "Select all visible nodes" });
	await browser.wait(
		`[...document.querySelectorAll('button,[role=option],[role=menuitem]')].some(row=>row.textContent.includes('Select all visible nodes'))`,
	);
	await press(browser, "Enter");
	await browser.wait(`document.querySelectorAll('[role=treeitem][aria-selected=true]').length===3`);
	const first = await centre("Plan");
	const pan = { x: first.x + 35, y: first.y - 26 };
	await mouse("mousePressed", first, "middle");
	await mouse("mouseMoved", pan, "middle");
	await mouse("mouseReleased", pan, "middle");
	await delay(400);
	assert.ok(Math.abs((await centre("Plan")).x - pan.x) < 2);
	assert.equal(await browser.evaluate(`document.querySelectorAll('[role=treeitem][aria-selected=true]').length`), 3);
	assert.equal((await read()).revision, start.revision);
	const choose = async () => {
		await browser.click('[role=treeitem][aria-label="Plan"]');
		const other = await centre("Alpha");
		await mouse("mousePressed", other, "left", 8);
		await mouse("mouseReleased", other, "left", 8);
		await browser.wait(`document.querySelectorAll('[role=treeitem][aria-selected=true]').length===2`);
	};
	await choose();
	const from = await centre("Plan"),
		to = { x: from.x + 40, y: from.y + 55 };
	const drag = async () => {
		await mouse("mousePressed", from, "left");
		await mouse("mouseMoved", to, "left");
		await browser.wait(`document.querySelector('[data-moving-group="2"]')`);
	};
	const paths = () =>
		browser.evaluate<string[]>(`Array.from(document.querySelectorAll('[data-tree-edge]'),e=>e.getAttribute('d'))`);
	const original = await paths();
	await mouse("mousePressed", from, "left");
	await mouse("mouseMoved", { x: to.x, y: from.y + 3 }, "left");
	await browser.wait(`document.querySelector('[data-snap-guide="y"]')`);
	assert.ok(Math.abs((await centre("Plan")).y - from.y) < 1);
	assert.notDeepEqual(await paths(), original);
	await press(browser, "Escape");
	await mouse("mouseReleased", to, "left");
	await delay(400);
	assert.equal((await read()).revision, start.revision);
	assert.deepEqual(await paths(), original);
	assert.ok(await browser.evaluate(`!document.querySelector('[data-snap-guide]')`));
	await choose();
	await drag();
	// The preview snaps as one rectangle (Alt bypasses alignment in the endpoint test).
	const preview = await centre("Plan");
	assert.ok(Math.abs(preview.y - to.y) <= 11);
	assert.equal(Math.round((await centre("Alpha")).y), Math.round(preview.y));
	assert.equal((await read()).revision, start.revision);
	await mouse("mouseReleased", to, "left");
	await browser.wait(`document.querySelector('[data-mindmap-status="saved"]')`);
	const after = await read();
	const parsed = parseMindmapYaml(after.content);
	assert.ok(parsed.ok);
	const { root } = parsed.document;
	assert.ok(root.position && root.children[0]?.position);
	assert.equal(root.children[0].position.y, root.position.y);
	assert.equal(root.children[1]?.position, undefined);
	const activity = (await readRoom()).activity;
	assert.equal(
		activity.filter((e) => e.previousRevision === start.revision && e.revision === after.revision).length,
		1,
	);
	await browser.click("[data-mindmap-undo]");
	await delay(600);
	assert.equal(await readFile(path, "utf8"), starter);
	// While a second move is only a preview, a new authoritative document cancels the drop.
	await choose();
	await drag();
	const newer = starter.replace("Beta", "Externally edited");
	await writeFile(path, newer);
	await browser.wait(
		`document.querySelector('[role=treeitem][aria-label="Externally edited"]')&&!document.querySelector('[data-moving-group]')`,
	);
	await mouse("mouseReleased", to, "left");
	await delay(450);
	assert.equal(await readFile(path, "utf8"), newer);
});

it(
	"retains the focused primary when dragging a different group member and previews both connector ends",
	browserCase,
	async (t) => {
		const { browser, read } = await sharedMindmap(t, starter);
		await browser.size({ width: 2640, height: 840, phone: false });
		await browser.wait(`document.querySelector('[data-mindmap-viewport]').clientWidth>780`);
		await delay(400);
		const start = await read();
		const plan = '[role=treeitem][aria-label="Plan"]';
		await browser.click(plan);
		for (const type of ["keyDown", "keyUp"])
			await browser.call("Input.dispatchKeyEvent", {
				type,
				key: "a",
				code: "KeyA",
				windowsVirtualKeyCode: 65,
				modifiers: 2,
			});
		const selected = `document.querySelectorAll('[role=treeitem][aria-selected=true]').length`;
		await browser.wait(`${selected}===3`);
		const position = () =>
			browser.evaluate<{ x: number; y: number }>(
				`(()=>{const r=document.querySelector('[role=treeitem][aria-label="Alpha"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
			);
		const from = await position(),
			to = { x: from.x + 34, y: from.y + 47 };
		const mouse = (type: string, p: typeof from) =>
			browser.call("Input.dispatchMouseEvent", {
				type,
				...p,
				button: "left",
				buttons: type === "mouseReleased" ? 0 : 1,
				modifiers: 1,
				clickCount: 1,
			});
		const drag = async () => {
			await mouse("mousePressed", from);
			await mouse("mouseMoved", to);
			await browser.wait(`document.querySelector('[data-moving-group="3"]')`);
		};
		const ends = () =>
			browser.evaluate<number[]>(
				`[...document.querySelectorAll('[data-tree-edge]')].flatMap(p=>[0,p.getTotalLength()].flatMap(l=>{const pt=p.getPointAtLength(l).matrixTransform(p.getScreenCTM());return [pt.x,pt.y]}))`,
			);
		const before = await ends();
		assert.equal(before.length, 8);
		await drag();
		const preview = await ends();
		await mouse("mouseReleased", to);
		await browser.wait(`document.querySelector('[data-mindmap-status="saved"]')`);
		const focused = `document.activeElement===document.querySelector('${plan}')&&document.activeElement.tabIndex===0`;
		assert.ok(await browser.evaluate(focused), "focused Plan remains the primary card");
		assert.equal(await browser.evaluate(selected), 3);
		await press(browser, "Enter");
		await browser.wait(`document.activeElement?.matches('[data-node-editor]')`);
		assert.equal(await browser.evaluate("document.activeElement.value"), "Plan");
		await press(browser, "Escape");
		for (const [i, n] of preview.entries())
			assert.ok(Math.abs(n - before[i]! - (i % 2 ? 47 : 34)) < 0.7, "every connector endpoint moves with the cards");
		assert.notEqual((await read()).revision, start.revision);
	},
);

it("lifts on a stationary hold, opens the card menu only on release and never saves", browserCase, async (t) => {
	const { browser, read, path } = await sharedMindmap(t, starter);
	const start = await read();
	const stamp = await stat(path, { bigint: true });
	await browser.size({ width: 390, height: 840, phone: true });
	await browser.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 3 });
	await delay(400);
	const centre = async (title: string, id: number) =>
		browser.evaluate<{ x: number; y: number; id: number }>(
			`(()=>{const e=document.querySelector('[role=treeitem][aria-label="${title}"]');const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,id:${id}}})()`,
		);
	const touch = (type: string, ...touchPoints: { x: number; y: number; id: number }[]) =>
		browser.call("Input.dispatchTouchEvent", { type, touchPoints });
	const menu = `document.querySelector('[data-mindmap-context-menu]')`;
	const held = `document.querySelector('[data-held]')`;
	const hold = async () => {
		const p = await centre("Alpha", 1);
		await touch("touchStart", p);
		await delay(620);
		assert.ok(
			await browser.evaluate(`${held}?.getAttribute('aria-label')==='Alpha'&&!${menu}`),
			"lift on hold, without opening",
		);
		return p;
	};
	await hold();
	await touch("touchCancel");
	await delay(250);
	assert.ok(await browser.evaluate(`!${held}&&!${menu}`));
	// A held contact can outlive keyboard focus. Escape cancels the lift and its release menu.
	const outside = '[aria-label="Fit to view"]';
	await browser.evaluate(`document.querySelector('${outside}').focus()`);
	await hold();
	await press(browser, "Escape");
	await touch("touchEnd");
	await delay(250);
	assert.ok(await browser.evaluate(`!${held}&&!${menu}`), "no menu after Escape outside the stage");
	const drag = await hold();
	await touch("touchMove", { ...drag, y: drag.y - 40 });
	await browser.wait(`(()=>{const r=${held}.getBoundingClientRect();return r.top+r.height/2 < ${drag.y - 20}})()`);
	await browser.evaluate(`document.querySelector('${outside}').focus()`);
	assert.ok(await browser.evaluate(`document.activeElement.matches('${outside}')`));
	await press(browser, "Escape");
	assert.ok(await browser.evaluate(`!${held}`), "Escape drops the card before touch release");
	await touch("touchEnd");
	await delay(500);
	assert.equal((await read()).revision, start.revision, "no move after Escape outside the stage");
	assert.ok(await browser.evaluate(`!${held}&&!${menu}`));
	const first = await hold();
	const second = await centre("Beta", 2);
	await touch("touchStart", first, second);
	await touch("touchMove", { ...first, y: first.y - 40 }, { ...second, y: second.y + 35 });
	await touch("touchEnd");
	await delay(300);
	assert.ok(await browser.evaluate(`!${held}&&!${menu}`));
	await browser.click('[aria-label="Fit to view"]');
	await delay(400);
	await hold();
	await touch("touchEnd");
	await browser.wait(`${menu}?.textContent.includes('Centre Alpha')&&!${held}`);
	await browser.colorScheme("dark");
	await browser.wait(`document.querySelector('[data-mindmap-scheme="dark"]')&&${menu}`);
	await press(browser, "Escape");
	await browser.wait(`!${menu}`);
	await browser.size({ width: 2640, height: 840, phone: false });
	await browser.call("Emulation.setTouchEmulationEnabled", { enabled: false });
	await delay(400);
	const beta = await centre("Beta", 1);
	for (const type of ["mousePressed", "mouseReleased"])
		await browser.call("Input.dispatchMouseEvent", {
			type,
			x: beta.x,
			y: beta.y,
			button: "right",
			buttons: type === "mousePressed" ? 2 : 0,
			clickCount: 1,
		});
	await browser.wait(`${menu}?.textContent.includes('Centre Beta')`);
	await browser.click("[data-mindmap-context-menu] [role=menuitem]");
	await browser.wait(`document.activeElement?.matches('[data-node-editor]')`);
	assert.equal(await browser.evaluate("document.activeElement.value"), "Beta");
	assert.ok(
		await browser.evaluate(
			`document.activeElement.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))`,
		),
	);
	await press(browser, "Escape");
	await delay(450);
	assert.ok(await browser.evaluate(`!${held}&&!${menu}`));
	assert.equal((await read()).revision, start.revision);
	const after = await stat(path, { bigint: true });
	assert.equal(after.mtimeNs, stamp.mtimeNs);
	assert.equal(after.ino, stamp.ino);
});

it(
	"opens Link to from a touch hold and the keyboard context menu without saving",
	{ ...browserCase, timeout: 140_000 },
	async (t) => {
		const { browser, read } = await sharedMindmap(t, starter);
		const before = await read();
		const node = '[role="treeitem"][aria-label="Alpha"]';
		const menu = "[data-mindmap-context-menu]";
		const composer = "[data-mindmap-link-composer]";
		const action = `${menu} [role="menuitem"]:nth-child(2)`;
		const documentQuery = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
		const centre = (selector: string) =>
			browser.evaluate<{ x: number; y: number; id: number }>(
				`(()=>{const r=${documentQuery(selector)}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,id:1}})()`,
			);
		const touch = (type: string, ...touchPoints: { x: number; y: number; id: number }[]) =>
			browser.call("Input.dispatchTouchEvent", { type, touchPoints });
		const assertComposer = () =>
			browser.wait(
				`${documentQuery(composer)}?.textContent.includes('Link from Alpha') && document.activeElement?.matches('select')`,
			);
		const close = async () => {
			await press(browser, "Escape");
			await browser.wait(
				`!${documentQuery(composer)} && document.activeElement?.matches('[role="treeitem"][tabindex="0"][aria-selected="true"]')`,
			);
		};

		await browser.size({ width: 390, height: 840, phone: true });
		await browser.wait(`document.querySelector('[data-mindmap-viewport]').clientWidth < 390`);
		await browser.click('[aria-label="Fit to view"]');
		await delay(400);
		const primary = '[role="treeitem"][aria-label="Plan"]';
		await browser.evaluate(`${documentQuery(primary)}.focus()`);
		await press(browser, "a", 2);
		const selected = `document.querySelectorAll('[role="treeitem"][aria-selected="true"]').length`;
		await browser.wait(`${selected} === 3`);
		const stage = "[data-mindmap-viewport]";
		const blank = await browser.evaluate<{ x: number; y: number; id: number }>(`(()=>{
			const stage=${documentQuery(stage)},r=stage.getBoundingClientRect();
			for(const x of [r.left+10,r.right-10])for(const y of [r.top+24,r.bottom-120]) {
				if(document.elementFromPoint(x,y)===stage)return {x,y,id:1};
			}
			throw Error('No blank canvas point');
		})()`);
		const time = Date.now() / 1000;
		await browser.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [blank], timestamp: time });
		await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [], timestamp: time + 0.05 });
		await browser.wait(`document.querySelector('[data-mindmap-keyboard-highlight-dismissed]') !== null`);
		assert.equal(await browser.evaluate(selected), 3, "a blank tap keeps the selected group");
		assert.equal((await read()).revision, before.revision);

		await touch("touchStart", await centre(node));
		await browser.wait(`${documentQuery(`${node}[data-held]`)} && !${documentQuery(menu)}`);
		await touch("touchEnd");
		await browser.wait(`${documentQuery(action)}?.textContent === 'Link to…'`);
		await touch("touchStart", await centre(action));
		await touch("touchEnd");
		await assertComposer();
		await close();
		const primaryTitle = await browser.evaluate<string>(`document.activeElement.getAttribute('aria-label')`);
		assert.notEqual(primaryTitle, "Alpha", "a touch menu leaves the previous primary node selected");
		await press(browser, "Enter");
		await browser.wait(`document.activeElement?.matches('[data-node-editor]')`);
		assert.equal(await browser.evaluate("document.activeElement.value"), primaryTitle);
		await press(browser, "Escape");

		await browser.size({ width: 2640, height: 840, phone: false });
		await browser.wait(
			`${documentQuery(node)} && document.querySelector("[data-mindmap-viewport]")?.clientWidth > 780`,
		);
		await browser.evaluate(`${documentQuery(node)}.focus()`);
		for (const type of ["keyDown", "keyUp"])
			await browser.call("Input.dispatchKeyEvent", {
				type,
				key: "F10",
				code: "F10",
				windowsVirtualKeyCode: 121,
				modifiers: 8,
			});
		await browser.wait(`${documentQuery(action)}?.textContent === 'Link to…'`);
		await browser.evaluate(`${documentQuery(action)}.focus()`);
		await press(browser, "Enter");
		await assertComposer();
		await close();
		assert.equal(await browser.evaluate(`document.activeElement === ${documentQuery(node)}`), true);
		assert.equal((await read()).revision, before.revision);
	},
);

it(
	"opens a centred shortcut reference in the focused Mindmap without changing the map",
	{ ...browserCase, timeout: 140000 },
	async (t) => {
		const { browser, second, path, read, openFile, personRole } = await sharedMindmap(t, starter, {
			[mindmapPlugin.id("fit")]: { remove: ["shift+1", "f"], add: ["g h"] },
			[mindmapPlugin.id("fit-selection")]: { remove: ["shift+2", "b"] },
			[mindmapPlugin.id("zoom-in")]: { add: ["escape"] },
			[mindmapPlugin.id("hand")]: { add: ["shift+[KeyQ]", "g [IntlBackslash]"] },
		});
		const popup = "[data-mindmap-shortcuts][data-open]";
		const dialog = `document.querySelector(${JSON.stringify(popup)})`;
		const region = `${dialog}?.querySelector('section')`;
		const trigger = (title: string) =>
			`${root(title)}.closest('[data-mindmap-editor]').querySelector('[aria-label="Keyboard shortcuts"]')`;
		const root = (title: string) => `document.querySelector(${JSON.stringify(card(title))})`;
		const focus = (title: string) => browser.evaluate(`${root(title)}.focus()`);
		const question = async (target: Browser = browser, code = "Slash", modifiers = 8, key = "?") => {
			for (const type of ["keyDown", "keyUp"])
				await target.call("Input.dispatchKeyEvent", {
					type,
					key,
					code,
					modifiers,
					windowsVirtualKeyCode: code === "KeyQ" ? 81 : 191,
					...(type === "keyDown" ? { text: key } : {}),
				});
		};
		const waitOpen = (target: Browser = browser) =>
			target.wait(
				`document.activeElement===${region} && ${dialog}?.getBoundingClientRect().width>0 && getComputedStyle(${dialog}).opacity==='1'`,
			);
		const waitClosed = (target: Browser = browser) => target.wait(`!${dialog}`);
		const bounds = (title: string) => `(()=>{
		const pane=${root(title)}?.closest('[data-mindmap-pane]'); const box=${dialog};
		if(!pane?.contains(box))return false;
		const a=pane.getBoundingClientRect(), b=box.getBoundingClientRect();
		return b.width>0 && b.height>0 && b.left>=a.left+6 && b.right<=a.right-6 && b.top>=a.top+6 && b.bottom<=a.bottom-6 &&
		Math.abs((b.left+b.right-a.left-a.right)/2)<3 && Math.abs((b.top+b.bottom-a.top-a.bottom)/2)<3;
	})()`;
		const saved = await read();
		const info = await stat(path, { bigint: true });
		await browser.size({ width: 1440, height: 900, phone: false });
		await focus("Plan");
		await press(browser, "a", 2);
		await browser.wait(`document.querySelectorAll('[data-mindmap-viewport] [aria-selected=true]').length===3`);
		const state = `JSON.stringify([document.querySelector('[data-mindmap-zoom-layer]').getAttribute('transform'),
		[...document.querySelectorAll('[data-mindmap-viewport] [aria-selected=true]')].map(e=>e.dataset.nodeId)])`;
		const before = await browser.evaluate(state);
		await question(browser, "KeyQ"); // A binding for this press wins even though its literal text is '?'.
		await browser.wait(`document.querySelector('[data-mindmap-viewport]').hasAttribute('data-moving')`);
		assert.ok(await browser.evaluate(`!${dialog}`));
		await press(browser, "v");
		await press(browser, "g");
		await question(browser, "IntlBackslash", 0); // A pending two-step command also wins.
		await browser.wait(`document.querySelector('[data-mindmap-viewport]').hasAttribute('data-moving')`);
		assert.ok(await browser.evaluate(`!${dialog}`));
		await press(browser, "v");
		await question(browser, "Slash", 0, "/");
		assert.ok(await browser.evaluate(`!${dialog}`));
		for (const detail of [
			{ isComposing: true },
			{ keyCode: 229 },
			{ repeat: true },
			{ altKey: true },
			{ ctrlKey: true },
			{ metaKey: true },
		]) {
			await browser.evaluate(
				`${root("Plan")}.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key: "?", bubbles: true, cancelable: true, ...detail })}))`,
			);
			assert.ok(await browser.evaluate(`!${dialog}`));
		}
		await browser.evaluate(
			`(()=>{const e=new KeyboardEvent('keydown',{key:'?',bubbles:true,cancelable:true});e.preventDefault();${root("Plan")}.dispatchEvent(e)})()`,
		);
		assert.ok(await browser.evaluate(`!${dialog}`));
		await question();
		await waitOpen();
		await browser.wait(bounds("Plan"));
		if (process.env.MINDMAP_SHORTCUT_SHOTS)
			await browser.screenshot(join(process.env.MINDMAP_SHORTCUT_SHOTS, "reference-light.png"));
		assert.deepEqual(await browser.evaluate(`[...${dialog}.querySelectorAll('thead th')].map(e=>e.textContent)`), [
			"Action",
			"Shortcut",
		]);
		assert.equal(
			await browser.evaluate(`${dialog}.querySelector('[data-shortcut-row=fit] kbd')?.textContent`),
			"G H",
		);
		assert.equal(
			await browser.evaluate(
				`${dialog}.querySelector('[data-shortcut-row=branch] [data-shortcut-current]')?.textContent`,
			),
			"Unassigned",
		);
		const defaults = (row: string) =>
			browser.evaluate<string[]>(
				`[...${dialog}.querySelectorAll('[data-shortcut-row=${row}] [data-shortcut-defaults] kbd')].map(e=>e.textContent)`,
			);
		assert.deepEqual(await defaults("fit"), ["Shift+1", "F"]);
		assert.deepEqual(await defaults("branch"), ["Shift+2", "B"]);
		assert.deepEqual(await defaults("edit"), ["F2"]);
		assert.ok((await defaults("zoomIn")).includes("Shift+= (+)"));
		assert.ok((await defaults("zoomOut")).includes("-"));
		assert.ok((await defaults("reset")).includes("0"));
		assert.ok(
			await browser.evaluate(
				`${dialog}.querySelector('[data-shortcut-defaults]').textContent.startsWith('Other defaults:')`,
			),
		);

		await press(browser, "Tab");
		await browser.wait(`document.activeElement?.hasAttribute('data-mindmap-shortcut-settings')`);
		await press(browser, "Tab");
		await browser.wait(`document.activeElement?.getAttribute('aria-label')==='Close keyboard shortcuts'`);
		await press(browser, "Tab");
		await browser.wait(`document.activeElement===${region}`);
		await press(browser, "ArrowLeft");
		await browser.evaluate(`${region}.scrollTo({top:160,behavior:"instant"})`);
		const scrollTop = await browser.evaluate<number>(`${region}.scrollTop`);
		assert.ok(scrollTop > 0);
		await browser.colorScheme("dark");
		await browser.wait(`${root("Plan")}.closest('[data-mindmap-scheme]').dataset.mindmapScheme==='dark'`);
		assert.ok(await browser.evaluate(`document.activeElement===${region}`));
		assert.equal(await browser.evaluate(`${region}.scrollTop`), scrollTop);
		await browser.wait(bounds("Plan"));
		for (const detail of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
			await browser.evaluate(
				`${region}.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key: "Escape", bubbles: true, cancelable: true, ...detail })}))`,
			);
			assert.ok(await browser.evaluate(`!!${dialog}`));
		}
		await escapeKey(browser, "down");
		await waitClosed();
		await browser.wait(`document.activeElement===${root("Plan")}`);
		await escapeKey(browser, "repeat");
		await escapeKey(browser, "up");
		assert.equal(await browser.evaluate(state), before);
		// The viewport is a distinct, programmatically focusable target. Close must restore it exactly.
		const viewport = `${root("Plan")}.closest('[data-mindmap-viewport]')`;
		await browser.evaluate(`${viewport}.focus()`);
		await question(browser, "IntlBackslash", 0);
		await waitOpen();
		await browser.click(`${popup} [aria-label="Close keyboard shortcuts"]`);
		await waitClosed();
		await browser.wait(`document.activeElement===${viewport}`);
		assert.equal(await browser.evaluate(state), before);

		const other = path.replace("shared.mindmap.yaml", "other.mindmap.yaml");
		const otherBytes = starter.replace("Plan", "Other");
		await writeFile(other, otherBytes);
		await openFile(other, MindmapPane.part);
		await browser.wait(`!!${root("Other")}`);
		const both = `[${root("Plan")}, ${root("Other")}].every(e=>e?.getBoundingClientRect().width>0)`;
		if (!(await browser.evaluate(both))) {
			await focus("Other");
			for (const [key, code, windowsVirtualKeyCode, modifiers] of [
				[";", "Semicolon", 186, 2],
				["\\", "Backslash", 220, 0],
			] as const)
				for (const type of ["keyDown", "keyUp"])
					await browser.call("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, modifiers });
		}
		await browser.wait(both);
		await focus("Other");
		await question();
		await waitOpen();
		await browser.wait(bounds("Other"));
		if (process.env.MINDMAP_SHORTCUT_SHOTS)
			await browser.screenshot(join(process.env.MINDMAP_SHORTCUT_SHOTS, "reference-split-dark.png"));
		assert.ok(await browser.evaluate(`${root("Other")}.closest('[data-mindmap-pane]').clientWidth<650`));
		// A pointer press in the other split may take focus. The popup must not return it to its invoker.
		const otherInput = `${root("Plan")}.closest('[data-mindmap-pane]').querySelector('input')`;
		await browser.evaluate(`${otherInput}.setAttribute('data-test-outside-field','')`);
		await browser.click("[data-test-outside-field]");
		await waitClosed();
		await browser.wait(`document.activeElement===${otherInput}`);
		await question();
		assert.ok(await browser.evaluate(`!${dialog}&&${otherInput}.value.includes('?')`));
		await focus("Plan");
		await press(browser, "Enter");
		await browser.wait(`document.activeElement?.matches('[data-node-editor]')`);
		await question();
		assert.ok(await browser.evaluate(`!${dialog} && document.activeElement.value==='?'`));
		await press(browser, "Escape");
		await browser.wait(`!document.querySelector('[data-node-editor]')`);

		// These forms own their literal text even when the map has a node selected.
		for (const [button, field] of [
			['[aria-label="Find visible nodes"]', 'input[type="search"][aria-label="Find visible nodes"]'],
			["[data-mindmap-links-trigger]", "[data-mindmap-link-label-input]"],
			['[aria-label="Send to Agent"]', '[aria-label="Optional note"]'],
		] as const) {
			const open = `${root("Plan")}.closest('[data-mindmap-editor]').querySelector(${JSON.stringify(button)})`;
			const input = `document.querySelector(${JSON.stringify(field)})`;
			await browser.evaluate(`${open}.focus();${open}.click()`);
			await browser.wait(input);
			await browser.evaluate(`${input}.focus()`);
			await question();
			assert.ok(await browser.evaluate(`!${dialog}&&${input}.value==='?'`));
			await press(browser, "Escape");
			if (await browser.evaluate(`!!${input}`)) await press(browser, "Escape");
			await browser.wait(`!${input}`);
		}
		// A pointer drag owns the map until release; '?' cannot interrupt or commit it.
		await focus("Other");
		await press(browser, "a", 2);
		const point = await browser.evaluate<{ x: number; y: number }>(
			`(()=>{const r=${root("Other")}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
		);
		const pointer = (type: string, dx: number) =>
			browser.call("Input.dispatchMouseEvent", {
				type,
				x: point.x + dx,
				y: point.y + dx,
				button: "left",
				buttons: type === "mouseReleased" ? 0 : 1,
				clickCount: 1,
			});
		await pointer("mousePressed", 0);
		await pointer("mouseMoved", 24);
		await browser.wait(`document.querySelector('[data-moving-group]')`);
		await question();
		assert.ok(await browser.evaluate(`!${dialog} && !!document.querySelector('[data-moving-group]')`));
		await press(browser, "Escape");
		await pointer("mouseReleased", 24);
		await browser.wait(`!document.querySelector('[data-moving-group]')`);

		const beginDismissal = async () => {
			await focus("Other");
			await question();
			await waitOpen();
			await escapeKey(browser, "down");
			await waitClosed();
			await browser.wait(`document.activeElement===${root("Other")}`);
		};
		const planCamera = `${root("Plan")}.closest('[data-mindmap-editor]').querySelector('[data-mindmap-zoom-layer]').getAttribute('transform')`;
		await browser.evaluate(`(()=>{
			const observe = new AbortController(); document.body.dataset.popupEscape = '';
			window.addEventListener('keydown', e => {
				if(e.key==='Escape' && e.isTrusted && e.defaultPrevented) document.body.dataset.popupEscape += e.repeat ? 'R' : 'D';
			}, {signal: observe.signal});
			window.addEventListener('keyup', e => { if(e.key==='Escape') observe.abort(); }, {capture:true, signal:observe.signal});
		})()`);
		await beginDismissal();
		await browser.click(card("Plan"));
		await browser.wait(`document.activeElement===${root("Plan")}`);
		const beforeRepeat = await browser.evaluate(planCamera);
		await escapeKey(browser, "repeat"); // Window-wide ownership must precede B's remapped Zoom in.
		await delay(400);
		assert.equal(await browser.evaluate(planCamera), beforeRepeat);
		await press(browser, "Enter"); // An unrelated fresh key still reaches the focused pane.
		await browser.wait(`document.activeElement?.matches('[data-node-editor]')`);
		const draft = `document.querySelector('[data-node-editor]')`;
		await browser.call("Input.insertText", { text: "Private draft" });
		await browser.evaluate(`${draft}.setSelectionRange(2,7)`);
		await escapeKey(browser, "repeat");
		assert.ok(
			await browser.evaluate(
				`document.activeElement===${draft}&&${draft}.value==='Private draft'&&${draft}.selectionStart===2&&${draft}.selectionEnd===7`,
			),
		);
		await escapeKey(browser, "up");
		assert.equal(
			await browser.evaluate("document.body.dataset.popupEscape"),
			"DRR",
			"Pi receives the prevented dismissal and repeats",
		);
		await press(browser, "Escape");
		await browser.wait(`!${draft} && document.activeElement===${root("Plan")}`);
		await press(browser, "Escape");
		await browser.wait(`${planCamera}!==${JSON.stringify(beforeRepeat)}`);

		await beginDismissal();
		const searchTrigger = `${root("Plan")}.closest('[data-mindmap-editor]').querySelector('[aria-label="Find visible nodes"]')`;
		const search = `document.querySelector('input[type="search"][aria-label="Find visible nodes"]')`;
		await browser.evaluate(`${searchTrigger}.focus();${searchTrigger}.click()`);
		await browser.wait(search);
		await browser.evaluate(`${search}.focus()`);
		await browser.call("Input.insertText", { text: "Alpha" });
		await browser.evaluate(`${search}.setSelectionRange(1,4)`);
		await escapeKey(browser, "repeat");
		assert.ok(
			await browser.evaluate(
				`document.activeElement===${search}&&${search}.value==='Alpha'&&${search}.selectionStart===1&&${search}.selectionEnd===4`,
			),
		);
		await escapeKey(browser, "up");
		await press(browser, "Escape");
		await browser.wait(`${search}?.value===''`);
		await press(browser, "Escape");
		await browser.wait(`!${search}`);

		await browser.size({ width: 390, height: 720, phone: true });
		await browser.colorScheme("light");
		await browser.wait(`document.querySelector('[data-coding-strip-body] [data-mindmap-editor]')`);
		const shownTitle = await browser.evaluate<string>(
			`document.querySelector('[data-coding-strip-body] [role=treeitem][aria-level="1"]').getAttribute('aria-label')`,
		);
		await browser.evaluate(`${trigger(shownTitle)}.focus();${trigger(shownTitle)}.click()`);
		await waitOpen();
		await browser.wait(bounds(shownTitle));
		assert.ok(
			await browser.evaluate(
				`(()=>{const b=${dialog}.getBoundingClientRect();return ${dialog}.contains(document.elementFromPoint(b.left+b.width/2,b.bottom-6))})()`,
			),
		);
		if (process.env.MINDMAP_SHORTCUT_SHOTS)
			await browser.screenshot(join(process.env.MINDMAP_SHORTCUT_SHOTS, "reference-phone-light.png"));
		await browser.click(`${popup} [aria-label="Close keyboard shortcuts"]`);
		await waitClosed();
		await browser.wait(`document.activeElement===${trigger(shownTitle)}`);
		await browser.evaluate(`${trigger(shownTitle)}.click()`);
		await waitOpen();
		await press(browser, "Tab");
		await browser.wait(`document.activeElement?.hasAttribute('data-mindmap-shortcut-settings')`);
		await press(browser, "Enter");
		await waitClosed();
		await browser.wait(
			`new URL(location.href).searchParams.get('modal')==='pi.chrome.me/keys' && !!document.querySelector('[data-keys-editor]')`,
		);

		await personRole("none");
		await second.wait(`document.querySelector('[data-mindmap-readonly-reason="access"]')`);
		await second.evaluate(`${root("Plan")}.focus()`);
		await question(second);
		await waitOpen(second);
		assert.ok(
			await second.evaluate(
				`${dialog}.querySelector('[data-shortcut-row=copy]') && !${dialog}.querySelector('[data-shortcut-row=edit],[data-shortcut-row=link],[data-shortcut-row=tidy]')`,
			),
		);
		await press(second, "Escape");
		await waitClosed(second);
		assert.equal((await read()).revision, saved.revision);
		assert.equal(await readFile(path, "utf8"), starter);
		assert.equal(await readFile(other, "utf8"), otherBytes);
		const after = await stat(path, { bigint: true });
		assert.equal(after.mtimeNs, info.mtimeNs);
		assert.equal(after.ino, info.ino);
	},
);
