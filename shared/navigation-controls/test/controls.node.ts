import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import { testBrowser } from "../../test/test-browser.ts";

export { server } from "../../test/test-browser.ts";

export async function changeScheme(scheme: "dark" | "light") {
	caseServer();
	await testBrowser().colorScheme(scheme);
}

export async function overviewMouse(type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) {
	caseServer();
	await testBrowser().call("Input.dispatchMouseEvent", {
		type,
		x,
		y,
		button: "left",
		buttons: type === "mouseReleased" ? 0 : 1,
		clickCount: 1,
	});
}
