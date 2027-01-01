// Route completed evaluations on the server and order prompt effects inside the worker turn queue.
import type { Location, ModelChoice } from "@earendil-works/pi-roam/v1/harness";

type Actions = {
	readonly checkPlace: () => Promise<void>;
	readonly moveLocation?: (location: Location) => Promise<boolean>;
	readonly setModel?: (model: ModelChoice) => Promise<unknown>;
	// `beforeWrite` runs after harness readiness, just before it admits the input.
	readonly submit: (beforeWrite: () => Promise<void>) => Promise<unknown>;
};

export async function admitPrompt(
	{ location, model }: { readonly location: Location | null; readonly model: ModelChoice | null },
	{ checkPlace, moveLocation, setModel, submit }: Actions,
): Promise<null> {
	// Check both before either mutates the conversation; a failed move leaves its model unchanged.
	if (location !== null && moveLocation === undefined)
		throw new Error("The target agent's folder settings are unavailable.");
	if (model !== null && setModel === undefined) throw new Error("The target agent's model settings are unavailable.");
	if (location !== null && moveLocation !== undefined) {
		await checkPlace();
		if (!(await moveLocation(location))) throw new Error("The target agent's working folder could not be set.");
	}
	if (model !== null && setModel !== undefined) {
		await checkPlace();
		await setModel(model);
	}
	await submit(checkPlace);
	return null;
}

type Decision = {
	readonly ok: boolean;
	readonly error: string | null;
	readonly prompt: string | null;
	readonly redirectTo?: string;
};
type DecisionResult =
	| { readonly kind: "redirect"; readonly name: string; readonly url: string; readonly sent: boolean }
	| { readonly kind: "complete"; readonly sent: boolean }
	| { readonly kind: "failed"; readonly sent: boolean; readonly error: unknown };

/** Server-side routing after evaluation. Model, location and conversation work are confined to `submit`. */
export async function executeDecision(
	decision: Decision,
	{
		findDestination,
		checkCurrent,
		submit,
	}: {
		readonly findDestination: (name: string) => string | null;
		readonly checkCurrent: () => Promise<void>;
		readonly submit: (prompt: string) => Promise<void>;
	},
): Promise<DecisionResult> {
	let sent = false;
	try {
		if (!decision.ok) throw new Error(decision.error ?? "The script failed.");
		const name = decision.redirectTo;
		const url = name === undefined ? null : findDestination(name);
		if (name !== undefined && url === null)
			throw new Error("The script or default selected an unconfigured or unsafe redirect destination.");
		if (decision.prompt !== null) {
			await checkCurrent();
			await submit(decision.prompt);
			sent = true;
		}
		if (name !== undefined && url !== null) {
			await checkCurrent();
			return { kind: "redirect", name, url, sent };
		}
		return { kind: "complete", sent };
	} catch (error) {
		return { kind: "failed", sent, error };
	}
}
