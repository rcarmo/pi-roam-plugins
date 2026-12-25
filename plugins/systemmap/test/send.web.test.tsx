import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { EntryRenderers } from "@earendil-works/pi-roam/v1/web/transcript";
import { MapKind } from "../contract.ts";
import { MapSend, type MapSendData } from "../send.contract.ts";
import web from "../web.tsx";

it("renders queued selections from transcript data, even when the map cannot be opened", async (test) => {
	const page = await pageStandIns(
		{
			builtIns: ["things", "chrome", "commands", "preferences", "sessions", "transcript", "mentions", "layout"],
			facets: [{ name: "rcarmo.systemmap", facet: web }],
			viewport: PHONE,
			colorScheme: "dark",
		},
		ctx,
	);
	test.after(() => page.close(ctx));
	const renderers = (await page.host.registry(EntryRenderers, ctx)).value;
	const Body = renderers.get(MapSend.kind)?.value.component;
	assert.ok(Body);
	const data: MapSendData = {
		map: ids.thing("uploads", MapKind),
		name: "Uploads",
		revision: 7,
		focus: { loop: "resize" },
		point: "worker",
		highlights: ["api", "db"],
		note: "Check <b>latency</b> & retries.",
	};
	const props = { session: ids.session("maps"), conversation: ROOT_CONVERSATION, committed: undefined };
	page.render(
		<>
			<Body {...props} entry={{ kind: MapSend.kind, data }} />
			<Body
				{...props}
				entry={{
					kind: MapSend.kind,
					data: { ...data, revision: 8, focus: null, point: null, highlights: [], note: null },
				}}
			/>
		</>,
	);
	// MessageMention falls back to the stored name outside a transcript.
	assert.equal((await page.screen.findAllByText("@Uploads")).length, 2);
	assert.ok(page.screen.getByText("Revision 7 · Loop: resize · Pointer: worker · Highlights: api, db"));
	assert.ok(page.screen.getByText("Revision 8"));
	assert.ok(page.screen.getByText(data.note!));
});
