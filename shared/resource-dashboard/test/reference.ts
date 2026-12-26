import assert from "node:assert/strict";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { PageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor, within } from "@testing-library/dom";
import { sendStandIn } from "../../send-to-agent/test/stand-in.ts";

/** Confirm a single visible card, never its siblings or the header summary. */
export function resourceSharing(session: SessionId, conversation: ConversationKey) {
	const received: unknown[] = [];
	return {
		worker: sendStandIn(session, (message, recipient) => {
			assert.equal(recipient, conversation);
			assert.equal(message.to, "agent");
			assert.equal(message.parts.length, 1);
			received.push(JSON.parse(String(message.parts[0]).split("\n")[1]));
		}),
		async check(page: PageStandIns, selector: string, source: string, scope: string, item: string, confirm = false) {
			const count = received.length;
			const card = document.querySelector<HTMLElement>(selector);
			assert.ok(card, selector);
			const button = within(card).getByRole("button", { name: `Send to Agent — ${item}` });
			button.focus();
			await page.user.keyboard("{Enter}");
			const dialog = await page.screen.findByRole("dialog", { name: "Send to Agent" });
			const context = `${scope}\n${item}`;
			assert.equal(dialog.querySelector("[data-pane-send-preview]")?.textContent, context);
			assert.equal(received.length, count);
			if (confirm) {
				await page.user.click(within(dialog).getByRole("button", { name: "Send" }));
				await waitFor(() => assert.equal(received.length, count + 1));
				assert.deepEqual(received[count], { source, context });
			} else {
				await page.user.keyboard("{Escape}");
				assert.equal(received.length, count);
			}
			await waitFor(() => assert.ok(document.activeElement === button));
		},
	};
}
