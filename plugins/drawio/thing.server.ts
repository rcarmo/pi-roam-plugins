import { callerKeyOf, type FacetHost, forbidden, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { Gives, thingServer } from "@earendil-works/pi-roam/v1/server";
import { checkThingText, thingRevision } from "../../shared/thing-editor/revision.server.ts";
import {
	type DiagramInspection,
	DiagramThingValue,
	DrawioDiagramKind,
	MAX_DIAGRAM_BYTES,
	type SaveResult,
} from "./contract.ts";
import { parseForPath, reason } from "./file-ops.ts";
import type { makeFrames } from "./frame.ts";
import { drawioPlugin } from "./plugin.ts";

const blank = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const Content = drawioPlugin.thingValue(DrawioDiagramKind, "content", {
	version: 1,
	schema: DiagramThingValue,
	empty: { xml: blank, revision: "0".repeat(64) },
});
function validate(xml: string) {
	checkThingText(xml, MAX_DIAGRAM_BYTES);
	return parseForPath("diagram.drawio", xml);
}
function summarize(inspection: DiagramInspection) {
	return {
		pages: inspection.pages.length,
		nodes: inspection.pages.reduce((count, page) => count + page.nodeCount, 0),
		edges: inspection.pages.reduce((count, page) => count + page.edgeCount, 0),
	};
}

export function serveDiagramThings(
	host: FacetHost<PiRoamPrincipal>,
	frames: Pick<ReturnType<typeof makeFrames>, "issue">,
) {
	thingServer(host, DrawioDiagramKind, {
		values: [Content],
		making: async ({ input, thing }, ctx) => {
			const { xml } = validate(input.xml ?? blank);
			await Content.start(thing, { xml, revision: thingRevision(xml) }, ctx);
		},
		implement: ({ caller, self, thing, workspace }) => {
			const stored = Content.at(self, thing);
			const grants = self.get(Gives, { workspace, callerKey: callerKeyOf(caller) }).answers;
			const allowed = (tick: "read" | "write") => grants.value[thing]?.ticks.includes(tick) === true;
			function requireTick(tick: "read" | "write") {
				if (!allowed(tick)) throw forbidden(`Diagram ${tick} access changed.`);
			}
			return {
				revision: () => self.derive([stored.value], ([saved]) => saved.revision),
				inspectDiagram: async () => {
					requireTick("read");
					const { xml, revision } = stored.value.value;
					return { ...validate(xml).inspection, revision };
				},
				openDiagram: async (_args, ctx) => {
					requireTick("read");
					if (ctx.principal?.kind !== "person")
						throw forbidden("Opening the Draw.io frame requires a signed-in person.");
					const snapshot = stored.value.value;
					let writable = allowed("write");
					const summary = summarize(validate(snapshot.xml).inspection);
					let frame: string | undefined;
					let setupError: string | undefined;
					try {
						frame = await frames.issue(writable);
					} catch (error) {
						setupError = reason(error);
					}
					requireTick("read");
					if (writable && !allowed("write")) {
						writable = false;
						if (frame) frame = await frames.issue(false);
					}
					requireTick("read");
					return {
						...snapshot,
						summary,
						writable: writable && allowed("write"),
						...(frame ? { frame } : {}),
						...(setupError ? { setupError } : {}),
					};
				},
				saveDiagram: async ({ xml, expectedRevision }, ctx) => {
					requireTick("write");
					let result: SaveResult = { ok: false, conflict: true };
					await stored.update((current) => {
						ctx.abortSignal?.throwIfAborted();
						requireTick("write");
						if (current.revision !== expectedRevision) return current;
						const checked = validate(xml);
						const normalized = checked.xml;
						const revision = normalized === current.xml ? current.revision : thingRevision(normalized);
						result = { ok: true, revision, summary: summarize(checked.inspection) };
						return normalized === current.xml ? current : { xml: normalized, revision };
					}, ctx);
					return result;
				},
			};
		},
	});
}
