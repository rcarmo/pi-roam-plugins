// Web route shape and side-pane token for `rcarmo.webterm`.

import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import { encodeShowTerminalId } from "./contract.ts";

export { encodeShowTerminalId };

const webtermWeb = plugin("rcarmo.webterm");

export const webtermRoute: RouteShape<string | undefined> = {
	parse: (segments) => {
		const id = segments[0]?.trim();
		return { value: id ? id : undefined, inner: [] };
	},
	format: (terminalId) => (terminalId?.trim() ? [terminalId.trim()] : []),
};

export const WebtermPane = webtermWeb.sidePart<string | undefined>("pane");
