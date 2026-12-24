import { checkValue, segmentsPath, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { type DiagramTarget, FRAME_ROUTE, MAX_DIAGRAM_BYTES } from "./contract.ts";

/** ViewedFile has no workspace or machine field in Files 1.10/1.11. Its own signed download URL names both. */
export function filesTarget(url: string, origin: string, path: string): DiagramTarget | undefined {
	try {
		const named = new URL(url, origin);
		if (named.origin !== origin || !named.pathname.startsWith("/x/pi.files/download/")) return;
		const [workspace, machine, ...segments] = named.pathname
			.slice("/x/pi.files/download/".length)
			.split("/")
			.map(decodeURIComponent);
		if (
			workspace === undefined ||
			machine === undefined ||
			checkValue(WorkspaceId, workspace) ||
			checkValue(MachineId, machine) ||
			segmentsPath(segments) !== path
		)
			return;
		return { workspace: workspace as WorkspaceId, machine: machine as MachineId, path };
	} catch {
		return;
	}
}

export function frameToken(frame: string): string | undefined {
	const route = `${FRAME_ROUTE}/`;
	if (!frame.startsWith(route)) return;
	return /^([a-f0-9]{48})\/index\.html\?/.exec(frame.slice(route.length))?.[1];
}

export function protocolObject(data: unknown): Record<string, unknown> | undefined {
	if (typeof data !== "string" || data.length > MAX_DIAGRAM_BYTES * 4) return;
	try {
		const parsed: unknown = JSON.parse(data);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
	} catch {
		/* malformed message */
	}
}

export function framePort(event: MessageEvent, expectedSource: Window | null, token: string): MessagePort | undefined {
	if (!expectedSource || event.source !== expectedSource || event.origin !== "null" || event.ports.length !== 1)
		return;
	const msg = protocolObject(event.data);
	return msg?.event === "drawio-connect" && msg.token === token ? event.ports[0] : undefined;
}

export function svgSaveData(event: Record<string, unknown>, id: number): string | undefined {
	if (
		event.event !== "export" ||
		event.format !== "svg" ||
		typeof event.data !== "string" ||
		event.data.length > MAX_DIAGRAM_BYTES
	)
		return;
	const request = event.message;
	if (!request || typeof request !== "object" || !("piSaveId" in request) || request.piSaveId !== id) return;
	return event.data;
}
