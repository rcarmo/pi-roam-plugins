import { int, obj, oneOf, type Static } from "@earendil-works/pi-roam/v1";

export const documentViewPreference = {
	version: 1,
	schema: obj({
		choice: oneOf("auto", "builtin", "editor", "flint"),
		generation: int({ min: 0, max: Number.MAX_SAFE_INTEGER }),
	}),
	default: { choice: "auto", generation: 0 },
} as const;

export type DocumentViewPreference = Static<typeof documentViewPreference.schema>;
export type DocumentViewChoice = DocumentViewPreference["choice"];
export type DocumentProvider = "editor" | "flint";
export const DOCUMENT_PROVIDERS = ["editor", "flint"] as const;
export const documentPreferenceKey = (provider: DocumentProvider) => `rcarmo.${provider}.document-view`;

export function latestDocumentPreference(
	editor: DocumentViewPreference,
	flint: DocumentViewPreference,
): DocumentViewPreference {
	// The same tie rule applies in both bundles and regardless of contribution order.
	return editor.generation >= flint.generation ? editor : flint;
}

export function resolveDocumentView(
	choice: DocumentViewChoice,
	active: ReadonlySet<DocumentProvider>,
): Exclude<DocumentViewChoice, "auto"> {
	if (choice === "auto") return active.has("editor") ? "editor" : "builtin";
	return choice !== "builtin" && !active.has(choice) ? "builtin" : choice;
}
