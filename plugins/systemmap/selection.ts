import { arr, int, nul, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
export const Revision = int({ min: 1 });
export const Id = str({ min: 1, max: 160 });
export const Focus = union([obj({ node: opt(Id), loop: opt(Id) }), nul()]);
export const Target = union([Id, nul()]);
export const Highlights = arr(Id, { max: 64 });
export const CalloutTone = oneOf("info", "warning", "critical", "positive");
export type CalloutTone = Static<typeof CalloutTone>;
export const Callout = obj({
	node: Id,
	text: str({ min: 1, max: 240 }),
	tone: opt(CalloutTone),
});
export type Callout = Static<typeof Callout>;
export const Callouts = arr(Callout, { max: 16 });
export type Callouts = Static<typeof Callouts>;
