import { forbidden, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	NotAvailable,
	type ThingViewProps,
	useEvents,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { useSessionThingTab } from "../../shared/pane-close/use-session-thing-tab.ts";
import type { SendTarget } from "../../shared/send-to-agent/send-to-agent.tsx";
import { type MindmapId, MindmapKind, MindmapTabClose, messages } from "./contract.ts";
import { MindmapPane } from "./contract.web.ts";
import styles from "./mindmap.module.css";
import { MindmapEditorHost, type MindmapEditorIO } from "./mindmap-view.tsx";

export const MINDMAP_THING_READ = [] as const;
export function MindmapThingScreen({
	workspace,
	thing,
}: ThingViewProps<typeof MindmapKind, typeof MINDMAP_THING_READ>) {
	return <MindmapThingSurface key={`${workspace}:${thing}`} workspace={workspace} map={thing} />;
}
export function MindmapThingSurface({
	workspace,
	map,
	closeKey,
	sendTarget,
}: {
	workspace: WorkspaceId;
	map: MindmapId;
	closeKey?: string;
	sendTarget?: SendTarget;
}) {
	const { t } = useMessages(messages);
	const pane = useRef<HTMLElement>(null);
	const hold = useHeld(MindmapKind.contract, { workspace, thing: map }, MINDMAP_THING_READ);
	const access = hold.kind === "ready" ? hold.held.can : undefined;
	const grants = useRef(access);
	grants.current = access;
	const seen = useRef(false);
	seen.current ||= access?.read !== undefined;
	const tab = useSessionThingTab(workspace, map);
	const close = useHeld(MindmapTabClose, !closeKey && tab ? { session: tab.session } : undefined, MINDMAP_THING_READ);
	const guard = useRef<(() => boolean) | undefined>(undefined);
	const unsaved = useRef<boolean>(false);
	const [preview, setPreview] = useState(false);
	usePaneCloseProtection(MindmapPane.part, closeKey, preview);
	useEvents(close.kind === "ready" ? close.held.can.read?.requested : undefined, ({ value }) => {
		if (tab && value.thing === map && !preview && !unsaved.current && !guard.current?.()) tab.tabs.close([tab.pane]);
	});
	const io = useMemo<MindmapEditorIO>(
		() => ({
			key: JSON.stringify(["thing", workspace, map]),
			label: "mind-map",
			workspace,
			thing: map,
			read: async (ctx) => {
				const held = grants.current;
				if (!held?.read) throw forbidden("Mind map Read is required.");
				const state = await held.read.readMap({}, ctx);
				return {
					...state,
					valid: true,
					diagnostics: [],
					size: new TextEncoder().encode(state.content).byteLength,
					writable: !!grants.current?.write,
				};
			},
			save: async (content, expectedRevision, ctx) => {
				if (!grants.current?.write) throw forbidden("Mind map Write is required.");
				const state = await grants.current.write.saveMap({ content, expectedRevision }, ctx);
				return state.ok
					? state
					: {
							ok: false,
							conflict: true,
							reason: "stale",
							error: "The map changed.",
							remoteContent: state.remote.content,
							remoteRevision: state.remote.revision,
							remoteMtimeMs: state.remote.mtimeMs,
							remoteValid: true,
						};
			},
		}),
		[workspace, map],
	);
	if (!seen.current) {
		if (hold.kind === "loading") return <LoadingStatus label={t("loading")} />;
		if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
		return <NotAvailable />;
	}
	return (
		<section className={styles.pane} data-mindmap-native="" ref={pane}>
			<MindmapEditorHost
				paneRef={pane}
				access={{ readable: access?.read !== undefined, writable: access?.write !== undefined }}
				io={io}
				closeKey={closeKey}
				session={tab?.session}
				sendTarget={sendTarget}
				onPreviewChange={setPreview}
				onUnsavedChange={(value) => {
					unsaved.current = value;
				}}
				onCloseGuard={(next) => {
					guard.current = next;
				}}
			/>
		</section>
	);
}
