import {
	appendedPath,
	BACKGROUND_CONTEXT,
	type Context,
	invalid,
	parentPath,
	reportError,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";

type LandingEnv = Pick<ExecutionEnv, "writeFile" | "flushFile" | "renameFile" | "remove" | "flushDir">;

/** A successful rename replaces the target in one step, not a portable conditional rename. */
export async function landFile(
	env: LandingEnv,
	path: string,
	bytes: Uint8Array,
	check: () => Promise<boolean>,
	ctx: Context,
): Promise<boolean> {
	const folder = parentPath(path);
	const temp = folder && appendedPath(folder, `.pi-roam-puck-${uuidv7()}`);
	if (!folder || !temp) throw invalid("args", "Choose an existing parent folder.");
	ctx.abortSignal?.throwIfAborted();
	let landed = false;
	const reportProblem = (error: unknown) =>
		reportError(
			landed ? "Puck could not flush the design folder." : "Puck could not remove a staged file.",
			error,
			BACKGROUND_CONTEXT,
		);
	try {
		const written = await env.writeFile(temp, bytes, ctx);
		if (!written.ok) throw invalid("args", written.error.message);
		const flushed = await env.flushFile(temp, ctx);
		if (!flushed.ok) throw invalid("args", flushed.error.message);
		if (!(await check())) return false;
		ctx.abortSignal?.throwIfAborted();
		const renamed = await env.renameFile(temp, path, ctx);
		if (!renamed.ok) throw invalid("args", renamed.error.message);
		landed = true;
	} finally {
		try {
			// These must finish even if the request was cancelled or the final check refused it.
			const result = landed
				? await env.flushDir(folder, BACKGROUND_CONTEXT)
				: await env.remove(temp, { force: true }, BACKGROUND_CONTEXT);
			if (!result.ok) reportProblem(result.error);
		} catch (error) {
			reportProblem(error);
		}
	}
	return true;
}
