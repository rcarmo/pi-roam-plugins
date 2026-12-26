import { defineFacet, lastName, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { useEvents, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { fileViewer } from "@earendil-works/pi-roam/v1/web/files";
import { SessionParts, type SidePartProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { unprotectedSidePaneIds } from "../../shared/pane-close/protection.ts";
import { DrawioPaneClose } from "./contract.ts";
import { DrawioPane, type DrawioSpot, drawioPaneKey, drawioRoute, paneTarget } from "./contract.web.ts";
import { DrawioEditor, DrawioFileViewer } from "./drawio-view.tsx";
import { DrawioIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { drawioPlugin } from "./plugin.ts";

// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;
const handledByArea = new WeakMap<object, { id: number; at: number }>();

function matchesCloseTarget(piece: readonly string[], target: string): boolean {
	return drawioRoute.parse(piece)?.value?.path === target;
}

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(DrawioPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, ({ value, at }) => {
		if (!tabs) return;
		// Several tabs can subscribe to the same event; move the area just once.
		const handled = handledByArea.get(tabs.area);
		if (handled?.id === value.id && handled.at === at) return;
		handledByArea.set(tabs.area, { id: value.id, at });
		const { target } = value;
		const ids = closableSidePaneIds(
			tabs.views,
			DrawioPane.part,
			target === undefined ? undefined : (piece) => matchesCloseTarget(piece, target),
		);
		const clean = unprotectedSidePaneIds(tabs.area, ids, DrawioPane.part, (piece) => {
			const parsed = drawioRoute.parse(piece);
			return parsed && drawioPaneKey(parsed.value);
		});
		if (clean.length > 0) tabs.close(clean);
	});
	return null;
}

export function DrawioSidePane({ session, conversation, route }: SidePartProps<DrawioSpot | undefined>) {
	const { t } = useMessages(messages);
	return (
		<>
			{route.value ? (
				<DrawioEditor
					key={`${session}:${route.value.machine}:${route.value.path}`}
					target={paneTarget(session, route.value)}
					sendTarget={{ session, conversation }}
					closeKey={drawioPaneKey(route.value)}
				/>
			) : (
				<p>{t("noFile")}</p>
			)}
		</>
	);
}

export default defineFacet((_host, self) => {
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

			opens: "open",
			tabTitle: (spot) => spot && lastName(spot.path),
		}),
	]);
	self.contribute(Translations, messages.translations);
});
