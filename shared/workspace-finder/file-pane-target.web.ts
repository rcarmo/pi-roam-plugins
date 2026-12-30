import { checkValue, segmentsPath, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { FilePane } from "@earendil-works/pi-roam/v1/web/files";
/** SessionArea identifies each view on both phone and desktop. The surrounding
 * layout group may instead identify a sibling, or have no pane marker at all. */
export function filePaneTarget(element: HTMLElement | null, path: string) {
	const id = element?.closest<HTMLElement>("[data-coding-view]")?.dataset.codingView;
	const workspace = element?.closest<HTMLElement>("[data-coding-session]")?.dataset.codingSession as
		| WorkspaceId
		| undefined;
	if (!workspace || !id || !element) return;
	const [part, ...segments] = id.split("/");
	if (part !== `side:${FilePane.part}`) return;
	try {
		const [machine, ...names] = segments.map(decodeURIComponent);
		if (!machine || checkValue(MachineId, machine) !== undefined) return;
		// A symlink's pane names the requested path, its sheet the resolved path.
		const requested = element.closest<HTMLElement>("[data-files-pane-file]")?.dataset.filesPaneFile;
		const resolved = element.closest<HTMLElement>("[data-files-file]")?.dataset.filesFile;
		if (segmentsPath(names) !== (requested ?? path) || (resolved ?? requested ?? path) !== path) return;
		return { workspace, machine: machine as MachineId };
	} catch {
		return;
	}
}
