import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
	type Browser,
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
const pageUrl = `https://img.example.org/page?filter=${"abcdef0123456789".repeat(20)}&sort=updated`;
const directUrl = "https://timeline-preview-image-fixture.example.org/direct";
const pageTitle = `A detailed page title about source images and preview thumbnails, ${"with enough text to wrap ".repeat(4)}and a final clause`;
const pageDescription = `${"The full description should be visible even when the preview card uses an ellipsis. ".repeat(9)}This is the end of the description.`;
const details = '[role="tooltip"][data-powertoys-preview-details]';
const openDetails = '[role="tooltip"][data-powertoys-preview-details="open"]';
const select = (css: string) => `document.querySelector(${JSON.stringify(css)})`;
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

async function press(browser: Browser, key: "Tab" | "PageDown" | "PageUp") {
	const fields = { key, code: key, windowsVirtualKeyCode: { Tab: 9, PageDown: 34, PageUp: 33 }[key] };
	await browser.call("Input.dispatchKeyEvent", { ...fields, type: "keyDown" });
	await browser.call("Input.dispatchKeyEvent", { ...fields, type: "keyUp" });
}

async function checkPageDetails(browser: Browser, cover: string, mode: string) {
	await browser.settled(openDetails);
	const view = await browser.evaluate<{
		text: string[];
		lines: number[];
		bounds: Box;
		viewport: number[];
		horizontalOverflow: boolean;
		scrollable: boolean;
		background: string;
		contrast: number;
		describesLink: boolean;
	}>(`(() => {
		const popup = ${select(openDetails)};
		const link = ${cover};
		const items = [...popup.children];
		const canvas = document.createElement('canvas').getContext('2d');
		const luminance = (color) => {
			canvas.clearRect(0, 0, 1, 1);
			canvas.fillStyle = color;
			canvas.fillRect(0, 0, 1, 1);
			const rgb = [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => value / 255);
			return rgb.reduce((sum, p, i) => sum + [0.2126, 0.7152, 0.0722][i] *
				(p <= 0.04045 ? p / 12.92 : ((p + 0.055) / 1.055) ** 2.4), 0);
		};
		const background = getComputedStyle(popup).backgroundColor;
		const bg = luminance(background);
		return {
			text: items.map(item => item.textContent),
			lines: items.map(item => {
				const text = document.createRange();
				text.selectNodeContents(item);
				return text.getClientRects().length;
			}),
			bounds: popup.getBoundingClientRect().toJSON(), viewport: [innerWidth, innerHeight],
			horizontalOverflow: popup.scrollWidth > popup.clientWidth,
			scrollable: popup.scrollHeight > popup.clientHeight,
			background,
			contrast: Math.min(...items.map(item => {
				const fg = luminance(getComputedStyle(item).color);
				return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
			})),
			describesLink: link.getAttribute('aria-describedby') === popup.id,
		};
	})()`);
	assert.deepEqual(view.text, [
		pageTitle,
		pageDescription,
		pageUrl,
		`PNG · 1200 × 630 px · ${Buffer.from(poster, "base64").length} B`,
	]);
	assert.ok(
		view.lines.slice(0, 3).every((lines) => lines > 1),
		`title, description and URL wrap (${mode})`,
	);
	assert.ok(!view.horizontalOverflow, `details wrap within the popup width (${mode})`);
	assert.ok(
		view.bounds.left >= 0 &&
			view.bounds.top >= 0 &&
			view.bounds.right <= view.viewport[0] &&
			view.bounds.bottom <= view.viewport[1],
		`tooltip inside the viewport (${mode})`,
	);
	assert.ok(view.describesLink, `tooltip describes the original link (${mode})`);
	assert.ok(view.contrast >= 4.5, `readable text contrast (${mode}): ${view.contrast}`);
	return view;
}

it(
	"lays out compact previews and reveals original details on hover and keyboard focus in Coding",
	{ skip: BROWSER_SKIP, timeout: 90000 },
	async (test) => {
		const root = await mkdtemp(join(tmpdir(), "timeline-previews-"));
		test.after(() => rm(root, { recursive: true, force: true }));
		const plugin = await stagePowertoys(root);
		const jpeg = await readFile(new URL("./fixtures/oriented-preview.jpg", import.meta.url));
		const originalDetails = `JPEG · 84 × 160 px · ${jpeg.length.toLocaleString("en-US")} B`;
		const html = `<meta property="og:title" content="${pageTitle}"><meta property="og:description" content="${pageDescription}"><meta property="og:image" content="/poster.png">`;
		// Replace only the HTTP transport in the staged copy. No public traffic.
		await writeFile(
			join(plugin, "preview-fetch.ts"),
			`export async function fetchPreviewPayload(url) {
				if (url.href === ${JSON.stringify(pageUrl)}) return {url, mime: 'text/html', bytes: Buffer.from(${JSON.stringify(html)})};
				if (url.pathname === '/text') return {url, mime: 'text/html', bytes: Buffer.from('<title>A text-only page</title>')};
				if (url.href === ${JSON.stringify(directUrl)}) return {url, mime: 'image/jpeg', bytes: Buffer.from('${jpeg.toString("base64")}', 'base64')};
				if (url.pathname === '/poster.png') return {url, mime: 'image/png', bytes: Buffer.from('${poster}', 'base64')};
				if (url.pathname === '/image') return {url, mime: 'image/png', bytes: Buffer.from('${pixel}', 'base64')};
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
			const file = join(folder, "local.jpg");
			await mkdir(folder);
			await writeFile(file, jpeg);
			const provider = await testModelProvider(
				server,
				{ workspace: pi, by: as, script: ["See `local.jpg` and ![remote](https://img.example.org/image)."] },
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
							`${pageUrl} ${directUrl} https://img.example.org/text `,
							{
								kind: "mention",
								type: "pi.files.file" as MentionTypeName,
								subject: { machine, path: file },
								label: "sent.jpg",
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
			const sentThumbnail = `${group} > button:has(img[alt="sent.jpg"])`;
			const sentButton = select(sentThumbnail);
			const coverLink = select(`${group} > a[href="${pageUrl}"]`);
			const directLink = select(`${group} > a[href="${directUrl}"]`);
			const local = `document.querySelectorAll('${group} > button img')`;
			const loaded = `${local}.length===2 && [...${local}].every(img=>img.naturalWidth===84 && img.naturalHeight===160)`;
			const remote = `document.querySelectorAll('${group} > a')`;
			const remoteImages = `document.querySelectorAll('${group} > a img')`;
			const previewsLoaded = `${loaded} && ${remote}.length===4 && ${remoteImages}.length===3 && [...${remoteImages}].every(img=>img.naturalWidth>0)`;
			await browser.wait(loaded);
			assert.equal(await browser.evaluate(`${remote}.length`), 0);
			await toggle(LinkPreviewsPreference, true);
			for (const viewport of [DESKTOP, PHONE]) {
				await browser.size(viewport);
				let lightBackground: string | undefined;
				for (const scheme of ["light", "dark"] as const) {
					await browser.colorScheme(scheme);
					await browser.wait(
						`innerWidth === ${viewport.width} && matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"} && ${previewsLoaded}`,
					);
					const mode = `${viewport.width}px, ${scheme}`;
					if (scheme === "light") {
						await browser.evaluate(`(() => {
							${coverLink}.scrollIntoView({block: 'center'});
							${sentButton}.blur();
							${sentButton}.focus({preventScroll: true});
						})()`);
						await browser.wait(
							`${select(openDetails)}?.textContent.includes(${JSON.stringify(originalDetails)})`,
						);
						assert.deepEqual(
							await browser.evaluate(`Array.from(${select(openDetails)}.children, item => item.textContent)`),
							["local.jpg", originalDetails],
						);
						await press(browser, "Tab");
					}
					assert.ok(
						await browser.evaluate(
							`document.activeElement === ${coverLink} && ${coverLink}.matches(':focus-visible')`,
						),
						`keyboard focus at ${mode}`,
					);
					const view = await checkPageDetails(browser, coverLink, mode);
					if (scheme === "light") lightBackground = view.background;
					else
						assert.notEqual(
							view.background,
							lightBackground,
							`live scheme change updates the open tooltip (${mode})`,
						);
					if (viewport === PHONE) assert.ok(view.scrollable, `long details can scroll on a phone (${mode})`);
					if (view.scrollable) {
						for (let i = 0; i < 3; i++) await press(browser, "PageDown");
						assert.ok(
							await browser.evaluate(`(() => {
							const popup = ${select(openDetails)};
							return popup.scrollTop > 0 && popup.lastElementChild.getBoundingClientRect().bottom <= popup.getBoundingClientRect().bottom &&
								document.activeElement === ${coverLink};
						})()`),
							`all details are reachable without moving keyboard focus (${mode})`,
						);
						for (let i = 0; i < 3; i++) await press(browser, "PageUp");
						assert.equal(await browser.evaluate(`${select(openDetails)}.scrollTop`), 0);
					}
					const { normal, split, coverPixels, directPixels, fit, files, answerDirect, titles, hostClipped } =
						await browser.evaluate<{
							normal: PreviewLayout;
							split: PreviewLayout;
							coverPixels: number[];
							directPixels: number[];
							fit: string;
							files: Box[];
							answerDirect: Box;
							titles: string[];
							hostClipped: boolean;
						}>(`(() => {
 const row = document.querySelector('[data-transcript-user="own"]');
 const wrapper = row.querySelector(':scope > ${group}');
 const file = ${sentButton};
 const cover = ${coverLink};
 const direct = ${directLink};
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
 const pixels = img => [img.naturalWidth, img.naturalHeight];
 return {normal, split, coverPixels: pixels(hero), directPixels: pixels(direct.querySelector('img')),
   fit: getComputedStyle(hero).objectFit, files, answerDirect, titles: [cover, text].map(a => a.querySelector('strong').textContent),
   hostClipped: host.scrollWidth > host.clientWidth};
 })()`);
					assert.deepEqual(titles, [pageTitle, "A text-only page"]);
					assert.deepEqual(coverPixels, [240, 126], `intrinsic Open Graph thumbnail size (${mode})`);
					assert.deepEqual(directPixels, [34, 64], `oriented direct thumbnail size (${mode})`);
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
				await browser.escape();
				await browser.wait(`!${select(details)}`);
				assert.ok(await browser.evaluate(`document.activeElement === ${coverLink}`), "Escape preserves link focus");
				if (viewport === DESKTOP) {
					const point = await browser.evaluate<{ x: number; y: number }>(`(() => {
						${coverLink}.blur();
						const r = ${directLink}.getBoundingClientRect();
						return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
					})()`);
					await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
					await browser.settled(openDetails);
					assert.deepEqual(
						await browser.evaluate(`Array.from(${select(openDetails)}.children, item => item.textContent)`),
						["direct", directUrl, originalDetails],
					);
					assert.ok(
						await browser.evaluate(`document.activeElement !== ${directLink} && ${directLink}.matches(':hover')`),
					);
					await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
					await browser.wait(`!${select(details)}`);
				}
			}
			assert.deepEqual(
				await browser.evaluate(
					`(() => { const link = ${directLink}; return [link.getAttribute('href'), link.target, link.querySelector('img').alt]; })()`,
				),
				[directUrl, "_blank", ""],
			);
			// The sent thumbnail's label differs from the original file name.
			await browser.size(DESKTOP);
			await browser.click(sentThumbnail);
			await browser.click("[data-files-viewer-open]");
			await browser.wait(
				`document.querySelector('[data-files-pane-file]')?.getAttribute('data-files-pane-file') === ${JSON.stringify(file)}`,
			);
			await toggle(LocalImagesPreference, false);
			await browser.wait(`${remote}.length > 0 && ${local}.length === 0`);
			await toggle(LinkPreviewsPreference, false);
			await browser.wait(`!${select(group)}`);
			assert.deepEqual(browser.errors, []);
			assert.deepEqual(server.errors, []);
		} finally {
			await opened.close(ctx);
		}
	},
);
