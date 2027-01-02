import {
	bool,
	editor,
	type IdOf,
	int,
	listOf,
	method,
	nul,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { messages } from "./messages.ts";
import { hydraPlugin } from "./plugin.ts";
export const LinkPath = oneOf("loading", "unavailable", "unpaired", "offline", "connecting", "direct", "relay");
export type LinkPath = Static<typeof LinkPath>;

const PairingOptions = obj({
	mode: str({ max: 12 }),
	rendezvous: bool(),
	relay: str({ max: 267 }),
	executionUser: opt(str({ max: 32 })),
	label: opt(str({ max: 32 })),
});
export type PairingOptions = Static<typeof PairingOptions>;

export const Hydra = hydraPlugin.thing("machine", {
	implements: Machine,
	version: 4,
	make: { atLeast: editor, for: "people" },
	state: {
		paired: bool(),
		setupMode: str(),
		linkPath: LinkPath,
		pairingRevision: int(),
		// Owner-only in the server implementation: the label suggested for
		// this instance's namespace, and the orphaned namespace a revocation
		// left on the machine. Both stay empty for everyone else.
		suggestedLabel: str(),
		orphanedLabel: str(),
		// Owner-only in the server implementation: whether this instance's
		// parent is configured to advertise over Bonjour (mDNS). It is an
		// instance setting shown in machine settings, not a per-machine
		// one, and stays false for everyone else.
		bonjourAdvertise: bool(),
	},
	methods: {
		invite: method(undefined, str()),
		revoke: method(int(), nul()),
		inviteWith: method(PairingOptions, str()),
		inviteRecord: method(PairingOptions, str()),
		setBonjourAdvertise: method(bool(), nul()),
	},
	ticks: {
		pair: {
			label: messages.message("edit"),
			for: "people",
			gives: ["invite", "inviteWith", "inviteRecord", "revoke", "setBonjourAdvertise"],
			atLeast: editor,
		},
	},
});
export type HydraId = IdOf<typeof Hydra>;

export const CatalogRow = obj({
	workspace: WorkspaceId,
	machine: str<HydraId>({ min: 1, max: 128 }),
	name: str({ max: 200 }),
	sortName: str(),
	canPair: bool(),
});
export type CatalogRow = Static<typeof CatalogRow>;

export const HydraDashboardView = hydraPlugin.view("dashboard");

/** A live view of readable Hydra machines in the subtree of this dashboard's home. */
export const HydraDashboard = hydraPlugin.thing("dashboard", {
	version: 1,
	make: { atLeast: editor, for: "people" },
	state: { ready: bool(), machines: listOf(CatalogRow) },
	methods: { moreMachines: method(undefined, nul()) },
	ticks: {
		read: {
			label: messages.message("kindTitle"),
			for: "people",
			gives: ["ready", "machines", "moreMachines"],
			atLeast: viewer,
		},
	},
});
export type HydraDashboardId = IdOf<typeof HydraDashboard>;
