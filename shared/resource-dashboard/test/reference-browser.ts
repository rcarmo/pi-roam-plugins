import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as ctx, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	ids,
	type OpenedPage,
	PHONE,
	targetPath,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";

/** Exercise a real inherited inventory in a Coding session. Dismiss without submitting. */
export async function checkCardPreview(page: OpenedPage, pi: WorkspaceId, part: string, card: string, item: string) {
	const { server, browser, as } = page;
	const provider = await testModelProvider(server, { workspace: pi, by: as }, ctx);
	const { workspace } = await server.host.root(
		async (call) =>
			makeWorkspace(
				await call.get(Things, {}),
				SessionWorkspace,
				{
					workspace: pi,
					name: "Operations",
					by: { kind: "person", person: as.person },
					input: {
						shared: true,
						location: null,
						model: { provider, model: ids.model("faux-1"), thinking: "off" },
					},
				},
				call,
			),
		ctx,
	);
	const address = targetPath([pi, workspace], { kind: "workspace", workspace }, { kind: "app", app: CodingApp }, [
		"~side",
		part,
	]);
	const trigger = `document.querySelector('${card} button[aria-label^="Send to Agent —"]')`;
	const preview = `document.querySelector('[data-pane-send-preview]')`;
	const note = `document.querySelector('textarea[aria-label="Optional note"]')`;
	assert.equal(await browser.evaluate(`!!${trigger}`), false, "no send on a detached dashboard");
	for (const viewport of [DESKTOP, PHONE]) {
		await browser.size(viewport);
		await browser.colorScheme("light");
		await page.open(address);
		await browser.wait(`${trigger}?.disabled === false`);
		await browser.evaluate(`${trigger}.scrollIntoView({block:'center'}); ${trigger}.focus()`);
		await browser.enter();
		await browser.wait(
			`${preview}?.textContent.includes(${JSON.stringify(item)}) && document.activeElement === ${note}`,
		);
		await browser.call("Input.insertText", { text: "Inspect this resource" });
		for (const mode of ["light", "dark"] as const) {
			await browser.colorScheme(mode);
			await browser.wait(`matchMedia('(prefers-color-scheme: ${mode})').matches`);
			await browser.wait(`(() => {
			 const dialog = ${preview}.closest('[role="dialog"]'), card = ${trigger}.closest('li');
			 const box = dialog.getBoundingClientRect();
			 return card.scrollWidth <= card.clientWidth + 1 && dialog.scrollWidth <= dialog.clientWidth + 1 &&
			 box.left >= 0 && box.right <= innerWidth+1 && box.width > 0 && box.bottom <= innerHeight+1 &&
			 document.activeElement === ${note} && ${note}.value === 'Inspect this resource';
			})()`);
		}
		await browser.escape();
		await browser.wait(`!${preview} && document.activeElement === ${trigger}`);
	}
}
