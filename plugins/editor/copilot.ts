import {
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { mayShareExcerpt } from "../../shared/markdown-source/share-context.ts";
import { editorPlugin } from "./plugin.ts";

// A private buffer's transient lease. No generic RPC, executable, URI, credential or command crosses it.
export const MAX_SOURCE = 256 * 1024;
export const canSuggest = (path: string, text: string) =>
	text.length <= MAX_SOURCE &&
	!text.includes("\0") &&
	mayShareExcerpt(path, text) &&
	!/(?:^|[/\\])(?:\.(?:ssh|aws|gnupg|kube|git|copilot)|github-copilot|rcarmo-editor[/\\]copilot|\.config[/\\]gh)(?:[/\\]|$)/i.test(
		path,
	);
const Status = obj({
	kind: oneOf(
		"idle",
		"starting",
		"ready",
		"login",
		"device",
		"waiting",
		"error",
		"inactive",
		"signingOut",
		"signOutFailed",
	),
	code: opt(str({ max: 32 })),
});
export type Status = Static<typeof Status>;
const Suggestion = obj({ id: int(), text: str({ max: 16384 }), from: int(), to: int() });
export type Suggestion = Static<typeof Suggestion>;
export const Copilot = editorPlugin.remote("copilot", {
	version: 1,
	params: {
		workspace: WorkspaceId,
		machine: MachineId,
		path: str({ min: 1, max: 4096 }),
		buffer: str({ min: 1, max: 64 }),
	},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: { status: Status, notice: str({ max: 500 }) },
	methods: {
		control: method(obj({ action: oneOf("start", "signIn", "confirm", "signOut", "stop", "dismiss") })),
		suggest: method(
			obj({
				source: str({ max: MAX_SOURCE }),
				cursor: int({ min: 0, max: MAX_SOURCE }),
				tabSize: oneOf(2, 4, 8),
				language: str({ max: 64 }),
			}),
			union([Suggestion, nul()]),
		),
		feedback: method(obj({ id: int(), event: oneOf("shown", "accepted") })),
	},
});
