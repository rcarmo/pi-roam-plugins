import { defineFacet, lastName, Translations } from "@earendil-works/pi-roam/v1";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { fileViewer } from "@earendil-works/pi-roam/v1/web/files";
import { SessionParts, type SidePartProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { DrawioPane, type DrawioSpot, drawioRoute, paneTarget } from "./contract.web.ts";
import { DrawioEditor, DrawioFileViewer } from "./drawio-view.tsx";
import { DrawioIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { drawioPlugin } from "./plugin.ts";

function Pane({ session, route }: SidePartProps<DrawioSpot | undefined>) {
	const { t } = useMessages(messages);
	return route.value ? (
		<DrawioEditor
			key={`${session}:${route.value.machine}:${route.value.path}`}
			target={paneTarget(session, route.value)}
		/>
	) : (
		<p>{t("noFile")}</p>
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
			route: drawioRoute,
			tabs: "each",
			opens: "open",
			tabTitle: (spot) => spot && lastName(spot.path),
		}),
	]);
	self.contribute(Translations, messages.translations);
});
