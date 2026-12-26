import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx, sessionOf, until, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	openPage,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	targetPath,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { EDGE_BILLING_PIPELINE_SPEC, PHOTO_MAP_SPEC } from "../../../shared/system-map/examples.ts";
import { planEditTargets, walkMapEdit, walkMapGuide } from "../agent-cursor.ts";
import { MapKind } from "../contract.ts";
import { sampleCharts } from "../sample.ts";

it(
	"renders a shared map, follows a remote view, handles agent guidance and protects a concurrent draft",
	{ skip: BROWSER_SKIP, timeout: 105_000 },
	async (t) => {
		const root = await mkdtemp(join(tmpdir(), "systemmap-page-"));
		t.after(() => rm(root, { recursive: true, force: true }));
		await stagePlugin(root, "systemmap");
		const page = await openPage(
			{ plugins: [root, TEST_MODEL_PROVIDER], as: owner, viewport: { ...DESKTOP, width: 1660, height: 845 } },
			ctx,
		);
		const { server, browser, as } = page;
		try {
			const pi = await server.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
			const provider = await testModelProvider(server, { workspace: pi, by: as }, ctx);
			const { workspace, photo, billing } = await server.host.root(async (c) => {
				const things = await c.get(Things, {});
				const by = { kind: "person" as const, person: as.person };
				const { workspace } = await makeWorkspace(
					things,
					SessionWorkspace,
					{
						workspace: pi,
						name: "Operations",
						by,
						input: {
							shared: true,
							location: null,
							model: { provider, model: ids.model("faux-1"), thinking: "off" },
						},
					},
					c,
				);
				const photo = await makeThing(
					things,
					MapKind,
					{ workspace, name: "Photo service", by, input: { spec: PHOTO_MAP_SPEC } },
					c,
				);
				const billing = await makeThing(
					things,
					MapKind,
					{ workspace, name: "Billing", by, input: { spec: EDGE_BILLING_PIPELINE_SPEC } },
					c,
				);
				return { workspace, photo: photo.thing, billing: billing.thing };
			}, ctx);
			const show = async (thing: typeof billing) => {
				await page.open(targetPath([pi, workspace], { kind: "thing", workspace, thing }));
				await browser.wait(`document.querySelector('[data-systemmap] [data-node-id]')`);
				await browser.evaluate("document.fonts.ready.then(()=>true)");
			};
			const shots = process.env.PI_ROAM_SHOTS;
			// Verify full-pane filling and automatic resize inside a real Pi Roam session split pane.
			await page.open(targetPath([pi, workspace], { kind: "workspace", workspace }));
			await browser.wait(`document.querySelector('[data-pane-group-end] button')`);
			await browser.click(`[data-pane-group-end] button`);
			await browser.wait(`document.body.innerText.includes('Photo service')`);
			await browser.evaluate(
				`Array.from(document.querySelectorAll('[role="menuitem"], button')).find(e => e.textContent?.includes('Photo service'))?.click()`,
			);
			await browser.wait(`document.querySelector('[data-systemmap] [data-node-id="worker"]')`);
			await browser.evaluate("document.fonts.ready.then(()=>true)");
			await browser.wait(
				`(() => { const pane = document.querySelector('[data-systemmap]'); const body = pane?.closest('[data-pane-body]'); const svg = pane?.querySelector('svg[aria-label]'); return Boolean(body && svg && pane.getBoundingClientRect().height >= body.getBoundingClientRect().height - 20 && svg.getBoundingClientRect().height > 400); })()`,
			);
			const initialScale = await browser.evaluate<number>(
				`Number(/scale\\(([^)]+)\\)/.exec(document.querySelector('[data-systemmap] svg[aria-label] g[transform]').getAttribute('transform'))[1])`,
			);
			await browser.size({ width: 1000, height: 680, phone: false });
			await browser.wait(
				`(() => { const s = Number(/scale\\(([^)]+)\\)/.exec(document.querySelector('[data-systemmap] svg[aria-label] g[transform]').getAttribute('transform'))[1]); return Math.abs(s - ${initialScale}) > 0.05; })()`,
			);
			await browser.size({ width: 1660, height: 845, phone: false });

			await show(billing);
			await browser.wait(`document.querySelector('[data-node-id="workers.webhooks"]')`);
			await browser.wait(
				`document.body.innerText.includes('Operations') && document.querySelector('[data-systemmap-send]')`,
			);
			assert.equal(await browser.evaluate(`document.querySelector('[data-systemmap-present]') === null`), true);
			if (shots) await browser.screenshot(join(shots, "systemmap-billing.png"));
			// The agent can set a URL, but no request is made merely by opening or reviewing the proposal.
			await server.host.root(
				async (c) => {
					const editor = withTicks(await c.get(MapKind.contract, { workspace, thing: billing }), "edit")!;
					await editor.propose(
						{
							revision: 1,
							script: {
								name: "delivery",
								code: 'return [{node:"workers.webhooks",append:[api.count]}]',
								url: "https://metrics.example.test/v1",
								seconds: 60,
							},
						},
						c,
					);
				},
				ctx,
				{ principal: { kind: "worker", session: sessionOf(workspace) } },
			);
			await browser.click('button[aria-label="Chart scripts"]');
			await browser.wait(
				`document.querySelector('[data-feed-test]')&&document.querySelector('input[type="url"]')?.value==='https://metrics.example.test/v1'`,
			);
			await browser.click("[data-feed-test]");
			await browser.wait(
				`document.body.innerText.includes('Read the proposed sources?')&&document.body.innerText.includes('GET: https://metrics.example.test/v1')`,
			);
			await browser.call("Input.dispatchKeyEvent", {
				type: "keyDown",
				key: "Escape",
				code: "Escape",
				windowsVirtualKeyCode: 27,
			});
			await browser.call("Input.dispatchKeyEvent", {
				type: "keyUp",
				key: "Escape",
				code: "Escape",
				windowsVirtualKeyCode: 27,
			});
			await browser.wait(`!document.body.innerText.includes('Read the proposed sources?')`);
			await browser.colorScheme("dark");
			await browser.size({ width: 750, height: 950, phone: false });
			await show(photo);
			await browser.call("Browser.setDownloadBehavior", {
				behavior: "allow",
				browserContextId: browser.context,
				downloadPath: server.home,
			});
			await browser.click('[aria-label="Export SVG"]');
			const file = join(server.home, "system-map.svg");
			for (let attempt = 0; attempt < 80; attempt++) {
				try {
					const svg = await readFile(file, "utf8");
					assert.match(svg, /^<svg\b/);
					assert.match(svg, /Resize worker/);
					break;
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT" || attempt === 79) throw error;
					await sleep(100);
				}
			}
			await browser.click('button[aria-label="Chart scripts"]');
			await browser.wait(`document.querySelector('[data-feed-name]')`);
			await browser.type("[data-feed-name]", "queue");
			await browser.type(
				"[data-feed-code]",
				'return [{node:"worker",append:[3],subtitle:"3 previews waiting",status:"active"}]',
			);
			await browser.wait(`document.querySelector('[data-feed-save]:enabled')`);
			await browser.click("[data-feed-save]");
			await browser.wait(`document.querySelector('[data-feed-test]')`);
			await browser.click("[data-feed-test]");
			await browser.wait(
				`(() => {const e=document.querySelector('[data-feed-preview]');if(!e)return false;const [update]=JSON.parse(e.textContent);return update.subtitle==='3 previews waiting'&&update.status==='active'})()`,
			);
			if (shots) await browser.screenshot(join(shots, "systemmap-feed.png"));
			for (const [width, height] of [
				[390, 775],
				[1440, 900],
			] as const) {
				await browser.colorScheme(width === 390 ? "dark" : "light");
				await browser.size({ width, height, phone: width === 390 });
				await browser.wait(
					`(()=>{const e=document.querySelector('[data-feed-preview]');const p=e?.closest('aside');return p&&p.scrollWidth<=p.clientWidth+1&&e.getBoundingClientRect().bottom<=innerHeight})()`,
				);
				if (shots) await browser.screenshot(join(shots, `feed-${width}.png`));
			}
			await browser.colorScheme("dark");
			await browser.size({ width: 750, height: 950, phone: false });
			await browser.click('[aria-label="Close panel"]');
			await browser.wait(`document.activeElement?.getAttribute('aria-label')==='Chart scripts'`);
			await browser.click('[data-node-id="api"]');
			await browser.wait(`document.querySelector('[data-node-id="api"][aria-pressed="true"]')`);
			const reviewer = await person(server, { name: "Reviewer", in: [workspace], role: "viewer" }, ctx);
			const peer = await server.client(reviewer, ctx);
			await peer.root(async (c) => {
				const map = withTicks(await c.get(MapKind.contract, { workspace, thing: photo }), "read")!;
				await until(map.here, (rows) => rows.some((row) => row.focus?.node === "api" && row.viewport), c);
				await map.look(
					{
						tab: "remote",
						revision: 1,
						focus: { node: "cache" },
						point: null,
						highlights: [],
						cursor: { x: 130, y: 125 },
						viewport: { x: 0, y: 0, w: 500, h: 550 },
					},
					c,
				);
				await browser.click("[data-systemmap-present]");
				await browser.wait(`document.querySelector('[data-node-id="cache"][aria-pressed="true"]')`);
				// Verify high-frequency live cursor updates via `point` move the remote cursor in real time.
				await browser.wait(`document.querySelector('[data-presence-cursor]')`);
				const beforeTransform = await browser.evaluate<string>(
					`document.querySelector('[data-presence-cursor]').style.transform`,
				);
				await map.point({ x: 310, y: 260 }, c);
				await browser.wait(
					`document.querySelector('[data-presence-cursor][data-shape="dot"]') && document.querySelector('[data-presence-cursor]').style.transform !== ${JSON.stringify(beforeTransform)}`,
				);
				await browser.click("[data-systemmap-present]");
				await map.leave({ tab: "remote" }, c);
			}, ctx);
			await server.host.root(
				async (c) => {
					const map = withTicks(await c.get(MapKind.contract, { workspace, thing: photo }), "edit")!;
					await map.guide(
						{
							revision: 1,
							point: "worker",
							highlights: ["api", "store"],
							callouts: [{ node: "worker", text: "12 previews queued", tone: "warning" }],
							focus: { loop: "generate" },
						},
						c,
					);
					await browser.wait(
						`document.querySelector('[data-presence-cursor]') && document.querySelector('[data-callout="worker"]')?.textContent?.includes('12 previews queued') && document.querySelectorAll('[data-highlight]').length===3 && !document.querySelector('[data-systemmap-present]')`,
					);
					await browser.wait(
						`document.querySelector('[data-presence-cursor][data-shape="arrow"] svg path') && document.querySelector('[data-leader="worker"] circle')`,
					);
					await sleep(450);
					// Check both ends in actual CSS pixels, not just the presence of a leader element.
					assert.ok(
						await browser.evaluate(`(() => {
						const line = document.querySelector('[data-leader="worker"] path:last-of-type');
						const card = document.querySelector('[data-node-id="worker"]').getBoundingClientRect();
						const note = document.querySelector('[data-callout="worker"]').getBoundingClientRect();
						const nearEdge = (pt,r) => pt.x >= r.left-2 && pt.x <= r.right+2 && pt.y >= r.top-2 && pt.y <= r.bottom+2 &&
							Math.min(Math.abs(pt.y-r.top),Math.abs(pt.y-r.bottom),Math.abs(pt.x-r.left),Math.abs(pt.x-r.right)) < 2;
						const screen = d => line.getPointAtLength(d).matrixTransform(line.getScreenCTM());
						return line.getTotalLength() >= 24 && nearEdge(screen(0),card) && nearEdge(screen(line.getTotalLength()),note);
					})()`),
					);
					if (shots) await browser.screenshot(join(shots, "systemmap-photos.png"));
					await browser.call("Emulation.setEmulatedMedia", {
						features: [{ name: "prefers-reduced-motion", value: "reduce" }],
					});
					await browser.wait(
						`getComputedStyle(document.querySelector('[data-presence-cursor]')).transitionDuration === '0s' && getComputedStyle(document.querySelector('[data-callout]')).animationName === 'none'`,
					);
					await browser.call("Emulation.setEmulatedMedia", { features: [] });
					await browser.click("[data-systemmap-send]");
					await browser.wait(`document.querySelector('[aria-label="Note for the agent"]')`);
					const preview = await browser.evaluate(
						`document.querySelector('[data-systemmap-send-preview]').textContent`,
					);
					assert.match(String(preview), /Revision 1/);
					await map.guide({ revision: 1, focus: { loop: "upload" } }, c);
					await browser.wait(
						`document.querySelector('[data-systemmap] footer output').textContent !== ${JSON.stringify(String(preview).replace(/ · Revision 1$/, ""))}`,
					);
					assert.equal(
						await browser.evaluate(`document.querySelector('[data-systemmap-send-preview]').textContent`),
						preview,
					);
					await browser.type('[aria-label="Note for the agent"]', "Trace this path");
					await browser.click("[data-systemmap-send-go]");
					await browser.wait(`!document.querySelector('[data-systemmap-send-go]')`);
					await browser.click('[aria-label="Map spec"]');
					const editor = 'textarea[aria-label="Map JSON"]';
					await browser.wait(`document.querySelector('${editor}')`);
					async function replace(text: string) {
						await browser.evaluate(`(()=>{const e=document.querySelector('${editor}');e.focus();e.select();})()`);
						await browser.call("Input.insertText", { text });
					}
					await replace("{");
					await browser.wait(`document.querySelector('${editor}').getAttribute('aria-invalid')==='true'`);
					await replace(JSON.stringify({ ...PHOTO_MAP_SPEC, headline: "Saved edit" }));
					await browser.click("[data-systemmap-save]:enabled");
					await browser.wait(`document.querySelector('[data-systemmap]').innerText.includes('Saved edit')`);
					await replace(JSON.stringify({ ...PHOTO_MAP_SPEC, title: "My draft" }));
					await browser.wait(`document.querySelector('[data-systemmap-save]:enabled')`);
					await map.write({ revision: 2, spec: { ...PHOTO_MAP_SPEC, title: "Changed" } }, c);
					await browser.wait(`document.querySelector('[data-systemmap-save]:disabled')`);
					assert.ok(
						await browser.evaluate(
							`document.querySelector('textarea[aria-label="Map JSON"]').value.includes('My draft')`,
						),
					);
					await browser.click('[aria-label="Close panel"]');
					// Verify live animated agent edits: "Agent" cursor glides across targets while cards/edges animate in.
					const step1 = structuredClone(PHOTO_MAP_SPEC);
					step1.title = "Changed";
					step1.zones[1]!.nodes![0]!.status = "warning";
					const step2 = structuredClone(step1);
					step2.zones[2]!.nodes!.push({
						id: "dlq",
						title: "Retry queue",
						subtitle: "Backoff",
						status: "warning",
					});
					step2.edges.push({ id: "worker-dlq", from: "worker", to: "dlq", kind: "job" });
					const targets = planEditTargets({ ...PHOTO_MAP_SPEC, title: "Changed" }, [
						{ targetNodeId: "api", spec: step1 },
						{ targetNodeId: "dlq", spec: step2 },
					]);
					const begin = Date.now();
					const editRun = walkMapEdit(photo, map, 3, targets, () => map.write({ revision: 3, spec: step2 }, c), c);
					await browser.wait(
						`document.querySelector('[data-presence-cursor][data-shape="arrow"]')?.textContent?.trim() === 'Agent'`,
					);
					// Track actual frames, including the hand-off from a temporary edit tab to guidance.
					await browser.evaluate(`(() => {
						const selector = '[data-presence-cursor][data-shape="arrow"]';
						const first = document.querySelector(selector);
						const stats = window.cursorAudit = {frames:0, gaps:0, duplicates:0, replaced:0};
						function inspect() {
							const cursors = document.querySelectorAll(selector);
							stats.frames++;
							if (!cursors.length || !first.getClientRects().length) stats.gaps++;
							if (cursors.length > 1) stats.duplicates++;
							if (first !== cursors[0]) stats.replaced++;
							if (window.cursorAudit) requestAnimationFrame(inspect);
						}
						inspect();
					})()`);
					const firstAgentPos = await browser.evaluate<string>(
						`(() => { const el = document.querySelector('[data-presence-cursor]'); return el ? el.style.transform : ''; })()`,
					);
					await browser.wait(
						`(() => { const el = document.querySelector('[data-presence-cursor]'); return Boolean(el && (el.style.transform) !== ${JSON.stringify(firstAgentPos)}); })()`,
					);
					await browser.wait(`document.querySelector('[data-node-id="dlq"][data-change="added"]') !== null`);
					assert.equal(await editRun, 4);
					assert.ok(Date.now() - begin >= 1800);
					await browser.wait(`!document.querySelector('[data-change]')`);
					await browser.wait(
						`document.querySelector('[data-node-id="dlq"]') !== null && document.querySelector('[data-systemmap-present]') === null`,
					);
					await sleep(1500);
					const snapshot = await map.readMap({}, c);
					await walkMapGuide(photo, map, snapshot, { revision: 4, point: "worker" }, c);
					await browser.wait(`document.querySelector('[data-highlight="worker"]')`);
					await browser.wait(`document.querySelector('[data-presence-cursor][data-glide="true"]')`);
					const stats = await browser.evaluate<{
						frames: number;
						gaps: number;
						duplicates: number;
						replaced: number;
					}>(`(() => {const stats=window.cursorAudit;delete window.cursorAudit;return stats})()`);
					assert.ok(
						stats.frames > 5 && !stats.gaps && !stats.duplicates && !stats.replaced,
						JSON.stringify(stats),
					);
					await walkMapGuide(photo, map, snapshot, { revision: 4, clear: true }, c);
					await browser.wait(`!document.querySelector('[data-presence-cursor]')`);
					const single = sampleCharts(snapshot.spec, [{ node: "worker", values: [2] }]);
					await map.write({ revision: 4, spec: single }, c);
					await browser.wait(`document.querySelector('[data-node-id="worker"] [data-sample]')`);
					await map.write({ revision: 5, spec: sampleCharts(single, [{ node: "worker", append: [6, 0] }]) }, c);
					await browser.wait(`document.querySelector('[data-node-id="worker"] polyline')?.points.length === 3`);
					assert.equal(await browser.evaluate(`document.querySelectorAll('[data-presence-cursor]').length`), 0);
				},
				ctx,
				{ principal: { kind: "worker", session: sessionOf(workspace) } },
			);
			assert.deepEqual(browser.errors, []);
		} finally {
			await page.close(ctx);
		}
	},
);
