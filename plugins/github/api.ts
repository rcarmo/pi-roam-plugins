import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
export type Cli = (args: string[], signal?: AbortSignal) => Promise<string>;
const gh: Cli = async (args, signal) => {
	const { stdout } = await run("gh", ["api", "--hostname", "github.com", ...args], {
		signal,
		timeout: 30_000,
		maxBuffer: 4 * 1024 * 1024,
		env: { ...process.env, GH_PROMPT_DISABLED: "1" },
	});
	return stdout;
};

function hasGraphqlErrors(body: string): boolean {
	try {
		const errors = (JSON.parse(body) as { errors?: unknown } | null)?.errors;
		return Array.isArray(errors) && errors.length > 0;
	} catch {
		return false;
	}
}

// gh exits non-zero even when only one GraphQL alias failed. Keep scoped
// errors for the collector, but never pass process output to the browser.
export function api(cli = gh): Cli {
	// Primary quotas are separate. A secondary limit can affect both APIs.
	const retryAt = { graphql: 0, rest: 0, shared: 0 };
	return async (args, signal) => {
		signal?.throwIfAborted();
		const bucket = args[0] === "graphql" ? "graphql" : "rest";
		if (Date.now() < Math.max(retryAt[bucket], retryAt.shared)) throw new Error("GitHub rate limit");
		let output: string;
		let failed = false;
		let failure: { stdout?: string; stderr?: string; code?: number } | undefined;
		try {
			output = await cli([...args, "--include"], signal);
		} catch (error) {
			signal?.throwIfAborted();
			failed = true;
			failure = error as typeof failure;
			output = failure?.stdout ?? "";
		}
		signal?.throwIfAborted();
		const graphql = bucket === "graphql";
		// --paginate emits one header block per page. The repository picker
		// filters the remaining lines against the owner/name format.
		const body = output.replace(/^HTTP\/\S+ \d+[^\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n/gm, "");
		const depleted = /^x-ratelimit-remaining:\s*0\s*$/im.test(output);
		const retry = Number(/^retry-after:\s*(\d+)/im.exec(output)?.[1] ?? 0);
		const reset = depleted ? Number(/^x-ratelimit-reset:\s*(\d+)/im.exec(output)?.[1] ?? 0) * 1000 : 0;
		const limited =
			retry > 0 ||
			/^HTTP\/\S+ 429/m.test(output) ||
			/rate limit|HTTP 429/i.test(failure?.stderr ?? "") ||
			(graphql && /"type"\s*:\s*"RATE_LIMITED"/.test(body));
		const now = Date.now();
		if (depleted) retryAt[bucket] = reset > now ? reset : now + 60_000;
		if (retry || (limited && !depleted)) retryAt.shared = Math.max(retryAt.shared, now + (retry || 60) * 1000);
		if (
			limited ||
			/^HTTP\/\S+ [45]\d\d/m.test(output) ||
			(failed && (!graphql || failure?.code !== 1 || !hasGraphqlErrors(body)))
		)
			throw new Error("GitHub request failed");
		return body;
	};
}
