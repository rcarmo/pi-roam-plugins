import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testBrowser } from "../../../shared/test/test-browser.ts";

// Opt in with TRACKER_PARITY=<directory>. Without it the parity test still asserts and writes nothing.
const dir = () => process.env.TRACKER_PARITY;

export async function saveParityShot(name: string) {
	const out = dir();
	if (out) await testBrowser().screenshot(join(out, `${name}.png`));
}

export async function saveParityReport(name: string, report: string) {
	const out = dir();
	if (out) await writeFile(join(out, `${name}.json`), report);
}
