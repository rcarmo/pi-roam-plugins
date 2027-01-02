import { Button, Field, Input, Stack } from "@earendil-works/elanor-react";
import { defineFacet, lastName, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ErrorLine,
	Recommended,
	thingPage,
	useAction,
	useEvents,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { fileViewer } from "@earendil-works/pi-roam/v1/web/files";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { SessionParts, type SidePartProps, sidePart, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useRef, useState } from "react";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { unprotectedSidePaneIds } from "../../shared/pane-close/protection.ts";
import { ThingEditorPicker, ThingEditorTabName } from "../../shared/thing-editor/picker.web.tsx";
import { isThingSpot } from "../../shared/thing-editor/target.ts";
import {
	useWorkspaceMachinePicker,
	WorkspaceMachinePicker,
} from "../../shared/workspace-finder/machine-picker.web.tsx";
import { workspaceMachinePath } from "../../shared/workspace-finder/machine-target.ts";
import { DrawioDiagramKind, DrawioDiagramView, DrawioPaneClose, DrawioService } from "./contract.ts";
import {
	DrawioPane,
	type DrawioPaneSpot,
	drawioPaneKey,
	drawioRoute,
	matchesDrawioClose,
	paneTarget,
} from "./contract.web.ts";
import { DrawioEditor, DrawioFileViewer } from "./drawio-view.tsx";
import { DrawioIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { drawioPlugin } from "./plugin.ts";
import { DRAWIO_VIEW_READ, DrawioThingScreen, DrawioThingSurface } from "./thing.web.tsx";

// A reporter stays mounted for a background tab. Consume a close event only once per area.
const CLOSE_READ = [] as const;
const handledByArea = new WeakMap<object, { id: number; at: number }>();
function PaneCloseWatcher({
	session,
	value: spot,
	onName,
}: {
	readonly session: SessionId;
	readonly value?: DrawioPaneSpot;
	readonly onName: (name: string | undefined) => void;
}) {
	const tabs = useSessionTabs();
	const hold = useHeld(DrawioPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, ({ value, at }) => {
		if (!tabs) return;
		const handled = handledByArea.get(tabs.area);
		if (handled?.id === value.id && handled.at === at) return;
		handledByArea.set(tabs.area, { id: value.id, at });
		const targeted = value.target !== undefined || value.machine !== undefined || value.diagram !== undefined;
		const ids = closableSidePaneIds(
			tabs.views,
			DrawioPane.part,
			targeted ? (piece) => matchesDrawioClose(piece, value) : undefined,
		);
		const clean = unprotectedSidePaneIds(tabs.area, ids, DrawioPane.part, (piece) => {
			const parsed = drawioRoute.parse(piece);
			return parsed && drawioPaneKey(parsed.value);
		});
		if (clean.length > 0) tabs.close(clean);
	});
	return isThingSpot(spot) ? (
		<ThingEditorTabName fallback="Draw.io" workspace={session} spot={spot} onName={onName} />
	) : null;
}

export function DrawioSidePane({ session, conversation, route }: SidePartProps<DrawioPaneSpot | undefined>) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const shown = usePaneShown();
	const loc = useConversationLocation(session, conversation);
	const from = loc.kind === "ready" ? (loc.chosen ?? undefined) : undefined;
	const spot = route.value;
	const thing = isThingSpot<typeof DrawioDiagramKind>(spot) ? spot : undefined;
	const file = !thing && spot && "machine" in spot ? spot : undefined;
	const key = drawioPaneKey(spot);
	const picker = useWorkspaceMachinePicker(session, file?.machine ?? from?.machine);
	const h = useHeld(DrawioService, {}, CLOSE_READ);
	const service = h.kind === "ready" ? h.held.plain : undefined;
	const action = useAction(service);
	const [input, setInput] = useState<{ key: string; path: string }>();
	const path = input?.key === key ? input.path : (file?.path ?? "");
	const latest = useRef({ key, path, machine: picker.machine, from });
	latest.current = { key, path, machine: picker.machine, from };
	const guard = useRef<(() => boolean) | undefined>(undefined);
	const setGuard = useCallback((next: (() => boolean) | undefined) => {
		guard.current = next;
	}, []);
	const switchTarget = (next: DrawioPaneSpot) => {
		if (side) side.open(DrawioPane, next);
		else if (!guard.current?.()) route.go(next);
	};
	return (
		<section className="drawio-surface" data-drawio-shown={shown ? "" : undefined} aria-label={t("drawio")}>
			<div className="drawio-toolbar drawio-pickers">
				<ThingEditorPicker
					kind={DrawioDiagramKind}
					workspace={session}
					value={thing?.thing}
					input={{}}
					labels={{
						pick: t("pickDiagram"),
						empty: t("noDiagrams"),
						make: t("makeDiagram"),
						name: t("diagramKind"),
					}}
					canSwitch={() => !!side || !guard.current?.()}
					onPick={switchTarget}
				/>
				{!thing && (
					<form
						onSubmit={async (event) => {
							event.preventDefault();
							const captured = latest.current;
							const { machine } = captured;
							if (!machine || !service || (!side && guard.current?.())) return;
							const result = await action.run((ctx) =>
								service.resolve(
									{
										workspace: session,
										machine,
										path: workspaceMachinePath(captured.path.trim(), machine, captured.from),
									},
									ctx,
								),
							);
							if (
								result.kind === "done" &&
								latest.current.key === captured.key &&
								latest.current.machine === machine &&
								latest.current.path === captured.path
							)
								switchTarget({ machine, path: result.value.path });
						}}
					>
						<Stack direction="row" align="end" gap="small" wrap="wrap">
							<WorkspaceMachinePicker
								picker={picker}
								sessionMachine={from?.machine}
								label={t("pickMachine")}
								onChange={() => {}}
							/>
							<Field.Root>
								<Field.Label>{t("filePath")}</Field.Label>
								<Input
									data-drawio-file-path=""
									value={path}
									onValueChange={(next) => setInput({ key, path: next })}
								/>
							</Field.Root>
							<Button
								data-drawio-open-file=""
								type="submit"
								density="compact"
								hierarchy="secondary"
								pending={action.pending}
								disabled={!service || !picker.machine || !path.trim()}
							>
								{t("openFile")}
							</Button>
						</Stack>
					</form>
				)}
			</div>
			<ErrorLine text={action.error} />
			{thing ? (
				<DrawioThingSurface
					key={key}
					workspace={session}
					diagram={thing.thing}
					sendTarget={{ session, conversation }}
					closeKey={key}
					onGuard={setGuard}
				/>
			) : file ? (
				<DrawioEditor
					key={`${session}:${key}`}
					target={paneTarget(session, file)}
					sendTarget={{ session, conversation }}
					closeKey={key}
					onGuard={setGuard}
				/>
			) : (
				<p className="drawio-note">{t(picker.machine ? "noFile" : "selectMachine")}</p>
			)}
		</section>
	);
}

export default defineFacet((_host, self) => {
	thingPage(self, DrawioDiagramKind, {
		title: messages.message("diagramKind"),
		icon: DrawioIcon,
		views: [
			{
				id: DrawioDiagramView,
				title: messages.message("diagramKind"),
				area: "main",
				component: DrawioThingScreen,
				read: DRAWIO_VIEW_READ,
				keepMounted: true,
			},
		],
	});
	thingMention(self, DrawioDiagramKind, { title: messages.message("diagramKind"), icon: DrawioIcon });
	self.contribute(Recommended, [
		{ place: SessionWorkspace, kinds: [DrawioDiagramKind] },
		{ place: Project, kinds: [DrawioDiagramKind] },
	]);
	fileViewer(self, {
		viewer: drawioPlugin.id("diagram"),
		title: messages.message("drawio"),
		extensions: ["drawio", "dio"],
		holds: "text",
		component: DrawioFileViewer,
	});
	// Files 1.10 and 1.11 match only the final suffix. Keep Source, and show plain SVGs as inert images.
	fileViewer(self, {
		viewer: drawioPlugin.id("svg"),
		title: messages.message("svg"),
		extensions: ["svg"],
		holds: "text",
		component: DrawioFileViewer,
	});
	self.contribute(SessionParts, [
		sidePart({
			token: DrawioPane,
			title: messages.message("drawio"),
			icon: DrawioIcon,
			component: DrawioSidePane,
			tabName: PaneCloseWatcher,
			route: drawioRoute,
			tabs: "each",
			keepMounted: true,
			opens: "menu",
			tabTitle: (spot) => (spot && !isThingSpot(spot) ? lastName(spot.path) : undefined),
		}),
	]);
	self.contribute(Translations, messages.translations);
});
