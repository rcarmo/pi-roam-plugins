import { arr, int, nul, obj, opt, str, union } from "@earendil-works/pi-roam/v1";
export const Revision = int({ min: 1 });
export const Id = str({ min: 1, max: 160 });
export const Focus = union([obj({ node: opt(Id), loop: opt(Id) }), nul()]);
export const Target = union([Id, nul()]);
export const Highlights = arr(Id, { max: 64 });
