import { arr, bool, int, obj, oneOf, opt, type Static, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";

export const FindFilesInputSchema = obj({
	workspace: WorkspaceId,
	machine: opt(MachineId),
	folder: opt(str({ max: 4096 })),
	query: str({ max: 512 }),
	limit: opt(int({ min: 1, max: 50 })),
});
export type FindFilesInput = Static<typeof FindFilesInputSchema>;

export const TypeaheadItemSchema = obj({
	path: str({ min: 1 }),
	displayPath: str({ min: 1 }),
	kind: oneOf("file", "directory"),
	marks: opt(arr(int({ min: 0 }))),
});
export type TypeaheadItem = Static<typeof TypeaheadItemSchema>;

export const FindFilesResultSchema = obj({
	machine: MachineId,
	rootFolder: str(),
	items: arr(TypeaheadItemSchema),
	truncated: bool(),
});
export type FindFilesResult = Static<typeof FindFilesResultSchema>;
