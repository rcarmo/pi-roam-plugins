// Web facet for `rcarmo.sample`: registers the counter's view and translations.
import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type ThingViewProps,
	thingPage,
	useAction,
	useEvents,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useSessionThingTab } from "../../shared/pane-close/use-session-thing-tab.ts";
import { SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { CounterKind, CounterTabClose, CounterView } from "./contract.ts";
import { SampleIcon } from "./icon.tsx";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, CounterKind, {
		title: messages.message("kindTitle"),
		icon: SampleIcon,
		views: [
			{
				id: CounterView,
				title: messages.message("view"),
				area: "main",
				component: CounterScreen,
				read: ["count"],
				keepMounted: true,
			},
		],
	});
	self.contribute(Translations, messages.translations);
});

const NO_READ = [] as const;

function CounterScreen({ held, workspace, thing }: ThingViewProps<typeof CounterKind, ["count"]>) {
	const { count } = held.data;
	const write = held.can.write;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const tab = useSessionThingTab(workspace, thing);
	const close = useHeld(CounterTabClose, tab && { session: tab.session }, NO_READ);
	useEvents(close.kind === "ready" ? close.held.can.read?.requested : undefined, ({ value }) => {
		if (tab && value.thing === thing) tab.tabs.close([tab.pane]);
	});
	return (
		<Stack gap="small">
			<SampleIcon size={28} />
			<Text data-counter-count={count}>{count}</Text>
			{write !== undefined && (
				<Button
					data-counter-increment
					pending={action.pending}
					onClick={() => action.run((ctx) => write.increment(ctx))}
				>
					{t("increment")}
				</Button>
			)}
			<ErrorLine text={action.error} />
			{tab && <ShareCount key={thing} session={tab.session} name={tab.name} count={count} />}
		</Stack>
	);
}

function ShareCount({ session, name, count }: { session: SessionId; name: string; count: number }) {
	const { t } = useMessages(messages);
	const main = useMainConversation(session);
	return (
		<SendToAgent
			t={t}
			target={main.kind === "ready" ? { session, conversation: main.main } : undefined}
			source={t("kindTitle")}
			context={t("countContext", name, count)}
		/>
	);
}
