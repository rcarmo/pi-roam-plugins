import assert from "node:assert/strict";
import { it } from "node:test";
import type { ThingId } from "@earendil-works/pi-roam/v1";
import type { SessionTab } from "@earendil-works/pi-roam/v1/web/coding";
import type { PaneId } from "@earendil-works/pi-roam/v1/web/layout";
import { closableThingPaneId } from "../pane-close.ts";

it("selects an exact closable Thing tab, including background tabs", () => {
	const id = "sample" as ThingId;
	const tab = (pane: string, kind: SessionTab["kind"], closable = true) => ({ pane: pane as PaneId, kind, closable });
	const unrelated = [
		tab("thing:sample", "part"),
		tab("thing:sample", "thing", false),
		tab("thing:sample-other", "thing"),
		tab("thing:sample/route", "thing"),
		tab("transcript", "transcript", false),
	];
	assert.equal(closableThingPaneId(unrelated, id), undefined);
	assert.equal(closableThingPaneId([...unrelated, tab("thing:sample", "thing")], id), "thing:sample");
});
