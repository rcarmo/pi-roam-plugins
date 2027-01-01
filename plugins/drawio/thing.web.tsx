import { forbidden, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	NotAvailable,
	type ThingViewProps,
	useEvents,
	useHeld,
	useMessages,
	useTargetNames,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useMemo, useRef } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { useSessionThingTab } from "../../shared/pane-close/use-session-thing-tab.ts";
import type { SendTarget } from "../../shared/send-to-agent/send-to-agent.tsx";
import { type DrawioDiagramId, DrawioDiagramKind, DrawioTabClose } from "./contract.ts";
import { DrawioEditorSurface, type DrawioSource } from "./drawio-view.tsx";
import { messages } from "./messages.ts";

const READ = ["revision"] as const;
export const DRAWIO_VIEW_READ = [] as const;
export function DrawioThingScreen({
	workspace,
	thing,
}: ThingViewProps<typeof DrawioDiagramKind, typeof DRAWIO_VIEW_READ>) {
	return <DrawioThingSurface key={`${workspace}:${thing}`} workspace={workspace} diagram={thing} />;
}
export function DrawioThingSurface({
	workspace,
	diagram,
	closeKey,
	sendTarget,
	onGuard,
}: {
	readonly workspace: WorkspaceId;
	readonly diagram: DrawioDiagramId;
	readonly closeKey?: string | undefined;
	readonly sendTarget?: SendTarget | undefined;
	readonly onGuard?: ((guard: (() => boolean) | undefined) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const names = useTargetNames({ things: [diagram], at: workspace });
	const hold = useHeld(DrawioDiagramKind.contract, { workspace, thing: diagram }, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const access = held?.can;
	const grants = useRef(access);
	grants.current = access;
	const seen = useRef(false);
	seen.current ||= access?.read !== undefined;
	const tab = useSessionThingTab(workspace, diagram);
	const close = useHeld(DrawioTabClose, !closeKey && tab ? { session: tab.session } : undefined, DRAWIO_VIEW_READ);
	const frameGuard = useRef<(() => boolean) | undefined>(undefined);
	const registerGuard = useCallback(
		(guard: (() => boolean) | undefined) => {
			frameGuard.current = guard;
			onGuard?.(guard);
		},
		[onGuard],
	);
	useEvents(close.kind === "ready" ? close.held.can.read?.requested : undefined, ({ value }) => {
		if (tab && value.thing === diagram && !frameGuard.current?.()) tab.tabs.close([tab.pane]);
	});
	const source = useMemo<DrawioSource>(
		() => ({
			open: (ctx) => {
				if (!grants.current?.read) throw forbidden("Diagram Read is required.");
				return grants.current.read.openDiagram({}, ctx);
			},
			save: (xml, expectedRevision, ctx) => {
				if (!grants.current?.write) throw forbidden("Diagram Write is required.");
				return grants.current.write.saveDiagram({ xml, expectedRevision }, ctx);
			},
		}),
		[],
	);
	if (!seen.current) {
		if (hold.kind === "loading") return <LoadingStatus className="drawio-note" label={t("loading")} />;
		if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
		return <NotAvailable />;
	}
	return (
		<DrawioEditorSurface
			path={names.things.get(diagram)?.name ?? "diagram"}
			source={source}
			closeKey={closeKey}
			sendTarget={sendTarget}
			onGuard={registerGuard}
			watch={{
				readable: access?.read !== undefined,
				revision: held?.data.revision,
				writable: access?.write !== undefined,
			}}
			thingShare={{
				diagram,
				session: tab?.session,
				authorize: async (revision, ctx) => {
					const read = grants.current?.read;
					return !!read && (await read.inspectDiagram({}, ctx)).revision === revision;
				},
			}}
		/>
	);
}
