import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
			const file = join(folder, "local.png");
			await mkdir(folder);
			await writeFile(file, Buffer.from(pixel, "base64"));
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
								subject: { machine, path: file },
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
					const sizes = await browser.evaluate<{
						cover: number[];
						fit: string;
						direct: number[];
						files: number[][];
						narrow: { card: number; width: number; height: number };
					}>(`(() => {
 const [hero, direct] = [...${remote}].sort((a, b) => b.naturalWidth - a.naturalWidth);
 // offsetWidth and offsetHeight round fractional CSS pixels.
 const size = img => [img.offsetWidth, img.offsetHeight];
 const cover = [hero.naturalWidth, hero.naturalHeight, ...size(hero)];
 const fit = getComputedStyle(hero).objectFit;
 const directSize = size(direct);
 const files = [...${local}].map(size);
 // A narrow split should reduce the card and preserve the artwork's aspect ratio.
 const wrapper = hero.closest('${group}');
 wrapper.style.maxInlineSize = '160px';
 const narrow = {card:hero.closest('a').offsetWidth,width:hero.offsetWidth,height:hero.offsetHeight};
 wrapper.style.removeProperty('max-inline-size');
 return {cover, fit, direct:directSize, files, narrow};
 })()`);
					const mode = `${viewport.width}px, ${scheme}`;
					assert.deepEqual(sizes.cover, [1200, 630, 192, 101], `Open Graph artwork at ${mode}`);
					assert.equal(sizes.fit, "contain", `Open Graph image fit at ${mode}`);
					assert.deepEqual(sizes.direct, [77, 51], `direct remote thumbnail at ${mode}`);
					assert.deepEqual(
						sizes.files,
						[
							[77, 51],
							[77, 51],
						],
						`local thumbnails at ${mode}`,
					);
					const { card, width, height } = sizes.narrow;
					assert.ok(width > 0 && width < card && card <= 160, `narrow card at ${mode}`);
					assert.ok(Math.abs(height - (width * 630) / 1200) <= 1, `narrow artwork ratio at ${mode}`);
				}
			}
			// The sent thumbnail's label differs from the original file name.
			await browser.size(DESKTOP);
			await browser.click(`${group} button:has(img[alt="sent.png"])`);
			await browser.click("[data-files-viewer-open]");
			await browser.wait(
				`document.querySelector('[data-files-pane-file]')?.getAttribute('data-files-pane-file') === ${JSON.stringify(file)}`,
			);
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
