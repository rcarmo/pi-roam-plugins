import { forbidden, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	NotAvailable,
	type ThingViewProps,
	useEvents,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useMemo, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { useSessionThingTab } from "../../shared/pane-close/use-session-thing-tab.ts";
import type { SendTarget } from "../../shared/send-to-agent/send-to-agent.tsx";
import { type KanbanBoardId, KanbanBoardKind, KanbanTabClose, messages } from "./contract.ts";
import { KanbanPane } from "./contract.web.ts";
import styles from "./kanban.module.css";
import { type BoardEditorIO, KanbanEditorSurface } from "./kanban-view.tsx";

export const KANBAN_THING_READ = [] as const;
export function KanbanThingScreen({
	workspace,
	thing,
}: ThingViewProps<typeof KanbanBoardKind, typeof KANBAN_THING_READ>) {
	const paneRef = useRef<HTMLElement>(null);
	return (
		<section className={styles.pane} data-kanban-native="" ref={paneRef}>
			<KanbanThingSurface key={`${workspace}:${thing}`} paneRef={paneRef} workspace={workspace} board={thing} />
		</section>
	);
}
export function KanbanThingSurface({
	workspace,
	board,
	paneRef,
	closeKey,
	sendTarget,
}: {
	workspace: WorkspaceId;
	board: KanbanBoardId;
	paneRef?: RefObject<HTMLElement | null>;
	closeKey?: string;
	sendTarget?: SendTarget;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(KanbanBoardKind.contract, { workspace, thing: board }, KANBAN_THING_READ);
	const access = hold.kind === "ready" ? hold.held.can : undefined;
	const grants = useRef(access);
	grants.current = access;
	const seen = useRef(false);
	seen.current ||= access?.read !== undefined;
	const tab = useSessionThingTab(workspace, board);
	const close = useHeld(KanbanTabClose, !closeKey && tab ? { session: tab.session } : undefined, KANBAN_THING_READ);
	const guard = useRef<(() => boolean) | undefined>(undefined);
	const [preview, setPreview] = useState(false);
	usePaneCloseProtection(KanbanPane.part, closeKey, preview);
	useEvents(close.kind === "ready" ? close.held.can.read?.requested : undefined, ({ value }) => {
		if (tab && value.thing === board && !preview && !guard.current?.()) tab.tabs.close([tab.pane]);
	});
	const io = useMemo<BoardEditorIO>(
		() => ({
			key: JSON.stringify(["thing", workspace, board]),
			label: board,
			thing: board,
			read: async (ctx) => {
				const held = grants.current;
				if (!held?.read) throw forbidden("Board Read is required.");
				const { markdown, ...state } = await held.read.readContent({}, ctx);
				return {
					...state,
					content: markdown,
					size: new TextEncoder().encode(markdown).byteLength,
					writable: !!grants.current?.write,
				};
			},
			save: async (markdown, expectedRevision, ctx) => {
				if (!grants.current?.write) throw forbidden("Board Write is required.");
				const state = await grants.current.write.saveBoard({ markdown, expectedRevision }, ctx);
				return state.ok
					? { ...state, path: board }
					: {
							ok: false,
							reason: "conflict",
							error: "The board changed.",
							remoteRevision: state.remote.revision,
							remoteMtimeMs: state.remote.mtimeMs,
							remoteContent: state.remote.markdown,
						};
			},
			presence: {
				sync: (look, ctx) => {
					if (!grants.current?.read) return Promise.reject(forbidden("Board Read is required."));
					return grants.current.read.sync(look, ctx);
				},
				leave: async (input, ctx) => grants.current?.read?.leave(input, ctx),
			},
		}),
		[workspace, board],
	);
	if (!seen.current) {
		if (hold.kind === "loading") return <LoadingStatus label={t("loading")} />;
		if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
		return <NotAvailable />;
	}
	return (
		<KanbanEditorSurface
			io={io}
			paneRef={paneRef}
			access={{ readable: access?.read !== undefined, writable: access?.write !== undefined }}
			workspace={workspace}
			closeKey={closeKey}
			session={tab?.session}
			sendTarget={sendTarget}
			onPreviewChange={setPreview}
			onGuardChange={(next) => {
				guard.current = next;
			}}
		/>
	);
}
