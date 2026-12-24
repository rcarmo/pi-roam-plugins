import { allow, constant, deny } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { type ProviderRows, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import type { StandIn } from "@earendil-works/pi-roam/v1/testing/page";
import { PowertoysModelCatalog, PowertoysTerminalUpload } from "../contract.ts";

/** The fixture catalog is the only source with models. Other page holds resolve without background retries. */
export function allowlistPageServices(rows: ProviderRows[]): StandIn {
	return {
		serve: (host) => {
			host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
				admit: (_params, principal) =>
					constant(principal?.kind === "person" ? allow({ person: principal.person }) : deny("Signed out")),
			});
			host.serve(
				PowertoysTerminalUpload,
				() => ({
					uploadFiles: async () => {
						throw new Error("Unexpected upload");
					},
				}),
				{
					admit: () => constant(allow({})),
				},
			);
			host.serve(PowertoysModelCatalog, () => ({ list: async () => ({ rows }) }), {
				admit: () => constant(allow({})),
			});
			host.serve(
				SessionModels,
				() => ({
					complete: constant(true),
					providers: constant([]),
					listed: constant({ rows: [], moreAfter: false }),
					definition: async () => {
						throw new Error("Unexpected model definition");
					},
					list: async () => [],
					typed: async () => [],
				}),
				{ admit: () => constant(allow({})) },
			);
		},
	};
}
