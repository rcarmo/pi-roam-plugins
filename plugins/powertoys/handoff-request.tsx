import { Composer, type ComposerChip, type ComposerValue, IconButton, Tooltip } from "@earendil-works/elanor-react";
import {
	contribute,
	type FacetHost,
	type FacetSelf,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	MoveUpIcon,
	PageConnection,
	pageHold,
	useHeld,
	useMe,
	useMessages,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	type ComposerButtonProps,
	type ComposerPart,
	ComposerParts,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect } from "react";
import { HandoffRequestPreference } from "./contract.ts";
import { messages } from "./messages.ts";
import { powertoysPlugin } from "./plugin.ts";

const CURRENT = ["current"] as const;
const NO_PARTS: readonly ComposerPart[] = [];
const HANDOFF_REQUEST: readonly ComposerPart[] = [
	{ slot: "controls", part: powertoysPlugin.id("handoff-request"), component: HandoffRequest },
];

/** Publish no composer part until this person's preference has been read. */
export function contributeHandoffRequest(host: FacetHost<PiRoamPrincipal>, self: FacetSelf) {
	let setParts: ((value: readonly ComposerPart[]) => void) | undefined;
	contribute(host, powertoysPlugin.id("handoff-request-parts"), (source) => {
		const parts = source.writable(NO_PARTS);
		setParts = (value) => parts.set(value);
		source.contribute(ComposerParts, parts);
	});

	function HoldPreference() {
		const connection = useRegistry(PageConnection);
		const preference = useHeld(MyPreferences, { key: HandoffRequestPreference.name }, CURRENT);
		const enabled =
			(connection === undefined || connection === "connected") &&
			preference.kind === "ready" &&
			readPreferenceValue(HandoffRequestPreference, preference.held.data.current);
		useLayoutEffect(() => {
			if (!enabled) return;
			setParts?.(HANDOFF_REQUEST);
			return () => setParts?.(NO_PARTS);
		}, [enabled]);
		return null;
	}

	pageHold(self, function SignedInHandoffRequest() {
		const me = useMe();
		return me?.kind === "person" ? <HoldPreference key={me.person} /> : null;
	});
}

function HandoffRequest(props: ComposerButtonProps) {
	const side = useSessionSide();
	const shown = usePaneShown();
	const { disabled, readOnly } = Composer.useStatus();
	const { session, conversation, workspace } = props.where;
	// The area establishes placement, not permission. The native composer establishes write access.
	if (
		!side ||
		!shown ||
		disabled ||
		readOnly ||
		session === undefined ||
		workspace !== session ||
		conversation === undefined
	)
		return null;
	return <BoundHandoffRequest key={JSON.stringify([session, conversation])} session={session} {...props} />;
}

function BoundHandoffRequest({ session, where, focus }: ComposerButtonProps & { readonly session: SessionId }) {
	const main = useMainConversation(session);
	const { t } = useMessages(messages);
	const actions = Composer.useActions();
	const request = t("handoffRequestText");
	const containsRequest = (draft: ComposerValue<ComposerChip>) =>
		draft.some((part) => typeof part === "string" && part.includes(request));
	const alreadyDrafted = Composer.useValue(containsRequest);
	if (main.kind !== "ready" || main.main !== where.conversation) return null;
	const label = t("handoffRequestAction");
	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={
					<IconButton
						type="button"
						hierarchy="tertiary"
						density="default"
						aria-label={label}
						disabled={alreadyDrafted}
						onClick={(event) => {
							if (document.hidden || !event.currentTarget.isConnected || containsRequest(actions.getValue()))
								return;
							// Append on its own line so no selected text or chip is replaced.
							if (actions.insert(request, { at: "end", startLine: true })) focus();
						}}
					/>
				}
			>
				<MoveUpIcon />
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner side="top">
					<Tooltip.Popup role="tooltip">{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
