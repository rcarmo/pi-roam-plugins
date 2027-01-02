// catalogue-test: server
// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useHostedRoute } from "@earendil-works/pi-roam/v1/web";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import { webhooksPaneRoute } from "../contract.web.ts";
import { WebhooksSidePane } from "../webhooks-pane.tsx";

it("places New webhook on its own row before the session guidance", async () => {
	const page = await componentPage({ as: "owner" });
	const session = (await page.things.makeWorkspace({
		workspace: page.team,
		kind: SessionWorkspace.name,
		name: "Hook fixture",
		input: {},
		by: { kind: "plugin", plugin: ids.plugin("test.services") },
	})) as SessionId;
	function Pane() {
		const route = useHostedRoute(webhooksPaneRoute, [], () => {});
		return <WebhooksSidePane route={route} session={session} conversation={ROOT_CONVERSATION} />;
	}
	await page.render(<Pane />);
	const action = await page.screen.findByRole("button", { name: "New webhook" });
	const lead = page.screen.getByText(/^Webhooks in this session/);
	const bar = action.closest("header")!;
	assert.ok(!bar.contains(lead));
	assert.ok(bar.compareDocumentPosition(lead) & Node.DOCUMENT_POSITION_FOLLOWING);
	await checkPaneChrome(page, bar, [action]);
	assert.deepEqual(page.errors, []);
});
