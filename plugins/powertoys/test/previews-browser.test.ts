import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	sessionOf,
	ThingsList,
	type ViewId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import type { MentionTypeName } from "@earendil-works/pi-roam/v1/mentions";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	targetPath,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { LinkPreviewsPreference, LocalImagesPreference } from "../contract.ts";
import { stagePowertoys } from "./stage.ts";

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
// A standard 1200 × 630 Open Graph image with a visible border on all sides.
const poster =
	"iVBORw0KGgoAAAANSUhEUgAABLAAAAJ2AQAAAABnO0bxAAABkElEQVR42u3OMQ0AAAgDsPk3DQr4F9IqaKZStLS0tO5WCmlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWn9aVXS0tLSOi1CVx6nxAGCTwAAAABJRU5ErkJggg==";
it(
	"keeps uncropped Open Graph artwork and file thumbnails compact in Coding",
	{ skip: BROWSER_SKIP, timeout: 90000 },
	async (test) => {
		const root = await mkdtemp(join(tmpdir(), "timeline-previews-"));
		test.after(() => rm(root, { recursive: true, force: true }));
		const plugin = await stagePowertoys(root);
		// Replace only the HTTP transport in the staged copy. No public traffic.
		await writeFile(
			join(plugin, "preview-fetch.ts"),
			`export async function fetchPreviewPayload(url){if(url.pathname==='/page')return {url,mime:'text/html',bytes:Buffer.from('<meta property="og:title" content="A page"><meta property="og:image" content="/poster.png">')};return {url,mime:'image/png',bytes:Buffer.from(url.pathname==='/poster.png'?'${poster}':'${pixel}','base64')}}`,
		);
		await rename(join(plugin, "node_modules"), join(root, "node_modules"));
		const opened = await openPage(
			{ plugins: [root, TEST_MODEL_PROVIDER, TEST_PLACES], as: owner, viewport: DESKTOP },
			ctx,
		);
		try {
			const { server, browser, as } = opened;
			const admin = await server.client(as, ctx);
			const pi = await server.host.root(async (call) => (await call.get(Things, {})).pi({}, call), ctx);
			const machine = await admin.root(async (call) => {
				const ref = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
				const list = await ref.list.watch(call);
				try {
					const id = list.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
					assert.ok(id);
					return id;
				} finally {
					await list.stop();
				}
			}, ctx);
			const folder = join(server.home, "drawing");
			await mkdir(folder);
			await writeFile(join(folder, "local.png"), Buffer.from(pixel, "base64"));
			const provider = await testModelProvider(
				server,
				{ workspace: pi, by: as, script: ["See `local.png` and ![remote](https://img.example.org/image)."] },
				ctx,
			);
			const { workspace } = await server.host.root(
				async (c) =>
					makeWorkspace(
						await c.get(Things, {}),
						SessionWorkspace,
						{
							workspace: pi,
							name: "Preview",
							by: { kind: "person", person: as.person },
							input: {
								shared: true,
								location: { kind: "folder", location: { machine, folder: folder as FolderPath } },
								model: { provider, model: ids.model("faux-1"), thinking: "off" },
							},
						},
						c,
					),
				ctx,
			);
			const session = sessionOf(workspace);
			await admin.root(async (c) => {
				const feed = await c.get(AgentConversation, { session, conversation: ROOT_CONVERSATION });
				assert.ok(feed.submit);
				await feed.submit(
					{
						parts: [
							"https://img.example.org/page ",
							{
								kind: "mention",
								type: "pi.files.file" as MentionTypeName,
								subject: { machine, path: join(folder, "local.png") },
								label: "sent.png",
							},
						],
						whenBusy: "followUp",
						requestId: "preview",
					},
					c,
				);
			}, ctx);
			const toggle = (preference: typeof LinkPreviewsPreference, value: boolean) =>
				admin.root(async (call) => {
					const pref = await call.get(MyPreferences, { key: preference.name });
					await pref.set({ version: 1, value }, call);
				}, ctx);
			await toggle(LocalImagesPreference, true);
			await opened.open(
				targetPath(
					[pi, workspace],
					{ kind: "workspace", workspace: workspace },
					{ kind: "app", app: "pi.coding.app" as ViewId },
					[],
				),
			);
			const group = "[data-powertoys-previews]";
			const local = `document.querySelectorAll('${group} button img')`;
			const loaded = `${local}.length===2 && [...${local}].every(img=>img.naturalWidth===1)`;
			const remote = `document.querySelectorAll('${group} a img')`;
			await browser.wait(`${loaded}`);
			assert.equal(await browser.evaluate(`${remote}.length`), 0);
			await toggle(LinkPreviewsPreference, true);
			await browser.wait(`${remote}.length===2 && [...${remote}].every(img=>img.naturalWidth>0)`);
			assert.equal(await browser.evaluate(`document.querySelector('${group} a strong')?.textContent`), "A page");
			for (const viewport of [DESKTOP, PHONE]) {
				await browser.size(viewport);
				for (const scheme of ["light", "dark"] as const) {
					await browser.colorScheme(scheme);
					await browser.wait(`${loaded} && ${remote}.length===2`);
					const sizes = await browser.evaluate<{ cover: number[]; fit: string; compact: number[][] }>(`(() => {
 const images = [...document.querySelectorAll('${group} img')];
 const hero = images.find(img => img.naturalWidth === 240);
 const others = images.filter(img => img !== hero);
 return {cover:[hero.naturalWidth, hero.naturalHeight, hero.offsetWidth, hero.offsetHeight], fit:getComputedStyle(hero).objectFit, compact:others.map(img=>[img.offsetWidth,img.offsetHeight])};
 })()`);
					const [naturalWidth, naturalHeight, width, height] = sizes.cover;
					assert.deepEqual([naturalWidth, naturalHeight, sizes.fit], [240, 126, "scale-down"]);
					assert.deepEqual([width, height], [240, 126], `cover size at viewport ${viewport.width}`);
					assert.deepEqual(sizes.compact, [
						[96, 64],
						[96, 64],
						[96, 64],
					]);
				}
			}
			// Check that a narrow split can reduce the card rather than overflowing or clipping it.
			const narrow = await browser.evaluate<{ width: number; height: number; fit: string }>(`(() => {
 const img = [...${remote}].find(img => img.naturalWidth === 240);
 const wrapper = img.closest('${group}');
 wrapper.style.maxInlineSize = '160px';
 const size = {width:img.offsetWidth,height:img.offsetHeight,fit:getComputedStyle(img).objectFit};
 wrapper.style.removeProperty('max-inline-size');
 return size;
 })()`);
			assert.ok(narrow.width > 0 && narrow.width <= 160);
			assert.ok(Math.abs(narrow.height - (narrow.width * 630) / 1200) <= 1);
			assert.equal(narrow.fit, "scale-down");
			await toggle(LinkPreviewsPreference, false);
			await browser.wait(`${remote}.length===0 && ${loaded}`);
			await toggle(LocalImagesPreference, false);
			await browser.wait(`!document.querySelector('${group}')`);
			assert.deepEqual(browser.errors, []);
			assert.deepEqual(server.errors, []);
		} finally {
			await opened.close(ctx);
		}
	},
);
