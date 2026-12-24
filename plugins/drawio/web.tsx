import { defineFacet, lastName, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { useEvents, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { fileViewer } from "@earendil-works/pi-roam/v1/web/files";
import { SessionParts, type SidePartProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { DrawioPaneClose } from "./contract.ts";
import { DrawioPane, type DrawioSpot, drawioRoute, paneTarget } from "./contract.web.ts";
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
		const prefix = `side:${DrawioPane.part}`;
		// Several tabs can subscribe to the same event; move the area just once.
		const handled = handledByArea.get(tabs.area);
		if (handled?.id === value.id && handled.at === at) return;
		handledByArea.set(tabs.area, { id: value.id, at });
		const ids = tabs.views
			.filter(({ pane, closable }) => {
				if (!closable || (pane !== prefix && !pane.startsWith(`${prefix}/`))) return false;
				if (value.target === undefined) return true;
				if (pane === prefix) return false;
				try {
					return matchesCloseTarget(
						pane
							.slice(prefix.length + 1)
							.split("/")
							.map(decodeURIComponent),
						value.target,
					);
				} catch {
					return false;
				}
			})
			.map((view) => view.pane);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

function Pane({ session, route }: SidePartProps<DrawioSpot | undefined>) {
	const { t } = useMessages(messages);
	return (
		<>
			{route.value ? (
				<DrawioEditor
					key={`${session}:${route.value.machine}:${route.value.path}`}
					target={paneTarget(session, route.value)}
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
			component: Pane,
			tabName: PaneCloseWatcher,
			route: drawioRoute,
			tabs: "each",

			opens: "open",
			tabTitle: (spot) => spot && lastName(spot.path),
		}),
	]);
	self.contribute(Translations, messages.translations);
});
