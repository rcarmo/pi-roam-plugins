import { admin, arr, bool, method, obj, oneOf, opt, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { HydraId } from "./contract.ts";
import { hydraPlugin } from "./plugin.ts";

export const reviewMs = 5 * 60_000;
const ExecutionUser = opt(str({ max: 32 }));
const NamespaceLabel = opt(str({ max: 32 }));
const HandoffId = str({ min: 1, max: 48, pattern: "^[a-z][a-z0-9-]*$" });
const Delivery = oneOf("private-stdin", "retained-payload");
export const Handoffs = obj({ handoffs: arr(obj({ id: HandoffId, label: str(), delivery: Delivery }), { max: 32 }) });
export const Proposal = obj({
	machine: str<HydraId>({ min: 1, max: 200 }),
	transport: opt(MachineId),
	handoff: opt(HandoffId),
	execution_user: ExecutionUser,
	namespace_label: NamespaceLabel,
});
export const ProvisionReceipt = obj({ operation: str({ min: 36, max: 36 }) });
export const ProvisionStatus = oneOf("awaiting approval", "installing", "paired", "refused", "failed", "unknown");
export type ProvisionStatus = Static<typeof ProvisionStatus>;

// The SDK validates the migrated input and answer against the current schemas.
function unchangedReview<T>(value: unknown): T {
	return value as T;
}

// Existing Pis retain the earlier form fingerprint after their first review.
export const ProvisionReview = hydraPlugin.request("provision-review", {
	version: 3,
	migrate: { input: unchangedReview, answer: unchangedReview },
	input: obj({
		machine: str(),
		transport: opt(MachineId),
		handoff: opt(HandoffId),
		destination: opt(str()),
		delivery: opt(Delivery),
		machineName: str(),
		transportName: str(),
		transportKind: str(),
		execution_user: ExecutionUser,
		namespace_label: NamespaceLabel,
	}),
	answer: obj({ allow: bool() }),
	// The native request is addressed only to the Pi owner. The server checks
	// the answering person's owner flag again before starting the install.
	answeredBy: { atLeast: admin },
	raisedBy: "agents",
	title: "Install Hydra on a machine",
	lasts: reviewMs,
	describe: ({
		machineName,
		machine,
		transportName,
		transportKind,
		transport,
		handoff,
		destination,
		delivery,
		execution_user,
		namespace_label,
	}) => {
		const account = execution_user
			? `Run Hydra work as the existing Linux account ${execution_user}.`
			: "Run Hydra work as the managed or retained Linux account.";
		const namespace = namespace_label
			? ` Pair into the machine namespace “${namespace_label}”; any other masters keep working and share the same home.`
			: "";
		const target = handoff
			? `${transportName} (${handoff}) → ${destination}`
			: `${transportName} (${transportKind}, ${transport})`;
		const retention =
			delivery === "retained-payload"
				? " This channel may retain the setup block, including its single-use invitation."
				: "";
		return `Pair ${machineName} (${machine}) by installing Hydra as root on ${target}. ${account}${namespace} Rendezvous lookup stays off.${retention}`;
	},
});

// Worker-only. A caller never supplies its session or a person's approval.
export const Provision = hydraPlugin.remote("provision", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		handoffs: method(undefined, Handoffs),
		propose: method(Proposal, ProvisionReceipt),
		status: method(ProvisionReceipt, obj({ status: ProvisionStatus })),
	},
});
