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
type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };
type PreviewLayout = {
	row: Box;
	group: Box;
	cards: Box[];
	cover: Box;
	direct: Box;
	overflows: boolean;
};

function near(actual: number, expected: number, label: string) {
	assert.ok(Math.abs(actual - expected) < 0.1, `${label}: expected ${expected}, found ${actual}`);
}

function checkOwnLayout({ row, group, cards, overflows }: PreviewLayout, mode: string) {
	near(group.right, row.right, `group at own message's right edge (${mode})`);
	assert.ok(group.left >= row.left - 0.1 && !overflows, `group fits within the message (${mode})`);
	let lineBottom = group.top;
	for (const [i, card] of cards.entries()) {
		assert.ok(card.left >= group.left - 0.1 && card.right <= group.right + 0.1, `card ${i} fits (${mode})`);
		lineBottom = Math.max(lineBottom, card.bottom);
		const next = cards[i + 1];
		if (next && Math.abs(next.top - card.top) < 0.1) {
			assert.ok(card.right < next.left, `cards ${i} and ${i + 1} sit side by side (${mode})`);
		} else {
			near(card.right, group.right, `last card on each line aligns right (${mode})`);
			if (next) assert.ok(next.top > lineBottom, `card ${i + 1} wraps without overlap (${mode})`);
		}
	}
}

it(
	"lays out compact timeline previews side by side and wraps them in Coding",
	{ skip: BROWSER_SKIP, timeout: 90000 },
	async (test) => {
		const root = await mkdtemp(join(tmpdir(), "timeline-previews-"));
		test.after(() => rm(root, { recursive: true, force: true }));
		const plugin = await stagePowertoys(root);
		// Replace only the HTTP transport in the staged copy. No public traffic.
		await writeFile(
			join(plugin, "preview-fetch.ts"),
			`export async function fetchPreviewPayload(url) {
				if (url.pathname === '/page') return {url, mime: 'text/html', bytes: Buffer.from('<meta property="og:title" content="A page"><meta property="og:image" content="/poster.png">')};
				if (url.pathname === '/text') return {url, mime: 'text/html', bytes: Buffer.from('<title>A text-only page</title>')};
				return {url, mime: 'image/png', bytes: Buffer.from(url.pathname === '/poster.png' ? '${poster}' : '${pixel}', 'base64')};
			}`,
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
							"https://img.example.org/page https://timeline-preview-image-fixture.example.org/direct https://img.example.org/text ",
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
			const sentThumbnail = `${group} button:has(img[alt="sent.png"])`;
			const sentButton = `document.querySelector('${sentThumbnail}')`;
			const local = `document.querySelectorAll('${group} button img')`;
			const loaded = `${local}.length===2 && [...${local}].every(img=>img.naturalWidth===1)`;
			const remote = `document.querySelectorAll('${group} a')`;
			const remoteImages = `document.querySelectorAll('${group} a img')`;
			const previewsLoaded = `${loaded} && ${remote}.length===4 && ${remoteImages}.length===3 && [...${remoteImages}].every(img=>img.naturalWidth>0)`;
			await browser.wait(loaded);
			assert.equal(await browser.evaluate(`${remote}.length`), 0);
			await toggle(LinkPreviewsPreference, true);
			for (const viewport of [DESKTOP, PHONE]) {
				await browser.size(viewport);
				for (const scheme of ["light", "dark"] as const) {
					await browser.colorScheme(scheme);
					await browser.wait(
						`innerWidth === ${viewport.width} && matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"} && ${previewsLoaded}`,
					);
					const mode = `${viewport.width}px, ${scheme}`;
					if (scheme === "light") await browser.evaluate(`${sentButton}.focus({preventScroll: true})`);
					assert.ok(await browser.evaluate(`document.activeElement === ${sentButton}`), `focus at ${mode}`);
					const { normal, split, sourceSize, fit, files, answerDirect, titles, hostClipped } =
						await browser.evaluate<{
							normal: PreviewLayout;
							split: PreviewLayout;
							sourceSize: number[];
							fit: string;
							files: Box[];
							answerDirect: Box;
							titles: string[];
							hostClipped: boolean;
						}>(`(() => {
 const row = document.querySelector('[data-transcript-user="own"]');
 const wrapper = row.querySelector(':scope > ${group}');
 const file = ${sentButton};
 const cover = wrapper.querySelector('a[href$="/page"]');
 const direct = wrapper.querySelector('a[href$="/direct"]');
 const text = wrapper.querySelector('a[href$="/text"]');
 const hero = cover.querySelector('img');
 const host = direct.querySelector('span > span');
 const answer = document.querySelector('[data-transcript-answer] ${group} a img');
 const cards = [file, cover, direct, text];
 const box = el => el.getBoundingClientRect().toJSON();
 const layout = () => ({row: box(row), group: box(wrapper), cards: cards.map(box), cover: box(hero),
   direct: box(direct.querySelector('img')), overflows: wrapper.scrollWidth > wrapper.clientWidth});
 const normal = layout();
 const files = [...${local}].map(box);
 const answerDirect = box(answer);
 // Simulate a preview column too narrow even for the padded cover card.
 row.style.maxInlineSize = '140px';
 const split = layout();
 row.style.removeProperty('max-inline-size');
 return {normal, split, sourceSize: [hero.naturalWidth, hero.naturalHeight], fit: getComputedStyle(hero).objectFit,
   files, answerDirect, titles: [cover, text].map(a => a.querySelector('strong').textContent),
   hostClipped: host.scrollWidth > host.clientWidth};
 })()`);
					assert.deepEqual(titles, ["A page", "A text-only page"]);
					assert.deepEqual(sourceSize, [240, 126], `intrinsic Open Graph size (${mode})`);
					assert.equal(fit, "scale-down", `Open Graph image fit (${mode})`);
					assert.ok(hostClipped, `the long hostname truncates before shrinking the thumbnail (${mode})`);
					near(normal.cover.width, 153.6, `Open Graph width (${mode})`);
					near(normal.cover.height, 80.64, `Open Graph height (${mode})`);
					for (const thumbnail of [normal.direct, split.direct, answerDirect, ...files]) {
						near(thumbnail.width, 61.44, `thumbnail width (${mode})`);
						near(thumbnail.height, 40.96, `thumbnail height (${mode})`);
					}
					checkOwnLayout(normal, mode);
					if (viewport === DESKTOP) {
						for (const card of normal.cards) near(card.top, normal.cards[0].top, `single desktop row (${mode})`);
					} else {
						assert.ok(normal.cards[3].top > normal.cards[0].top, `phone layout wraps (${mode})`);
					}
					checkOwnLayout(split, `140px column, ${mode}`);
					assert.ok(split.group.width <= 140, `narrow group width (${mode})`);
					assert.ok(split.cards[1].top > split.cards[0].bottom, `cover wraps below the local file (${mode})`);
					assert.ok(split.cards[2].top > split.cards[1].bottom, `direct card wraps below the cover (${mode})`);
					assert.ok(split.cover.width > 0 && split.cover.width < normal.cover.width, `cover shrinks (${mode})`);
					near(split.cover.height, (split.cover.width * 630) / 1200, `narrow artwork ratio (${mode})`);
				}
			}
			// The sent thumbnail's label differs from the original file name.
			await browser.size(DESKTOP);
			await browser.click(sentThumbnail);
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
