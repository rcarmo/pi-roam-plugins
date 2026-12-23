// Web facet for `rcarmo.powertoys`: mounts the `piclaw`-style compose-box thumb dragger
// and exposes its checkbox in both `Settings -> PowerToys` and `Your preferences -> Appearance`.

import "./powertoys.css";
import { Stack } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CheckRow,
	ErrorLine,
	pageHold,
	RowList,
	RowNote,
	thingPage,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { messages as chromeMessages } from "@earendil-works/pi-roam/v1/web/chrome";
import { type PreferenceControlProps, preferenceView, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useEffect } from "react";
import { ComposerResizePreference, PowertoysSettingsKind } from "./contract.ts";
import { PowertoysIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { mountComposerResizeController } from "./resize.ts";

const CURRENT = ["current"] as const;

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	pageHold(self, ComposerResizeHold);
	thingPage(self, PowertoysSettingsKind, {
		title: messages.message("settingsTitle"),
		icon: PowertoysIcon,
		views: [],
		configuration: true,
		settings: { component: PowertoysSettingsPart },
	});
	preferenceView(self, {
		preference: ComposerResizePreference,
		title: messages.message("composerResizeLabel"),
		description: messages.message("composerResizeDescription"),
		group: chromeMessages.message("appearance"),
		component: ComposerResizeCheckRow,
	});
});

export function ComposerResizeHold() {
	const hold = useHeld(MyPreferences, { key: ComposerResizePreference.name }, CURRENT);
	const enabled =
		hold.kind === "ready"
			? readPreferenceValue(ComposerResizePreference, hold.held.data.current)
			: ComposerResizePreference.default;
	const { t } = useMessages(messages);
	const label = t("handleLabel");
	const hint = t("handleHint");

	useEffect(() => {
		if (!enabled) return;
		return mountComposerResizeController(document.body, { label, hint });
	}, [enabled, label, hint]);

	return null;
}

function PowertoysSettingsPart() {
	const { t } = useMessages(messages);
	const [enabled, setEnabled] = usePreference(ComposerResizePreference);
	const action = useAction();
	return (
		<Stack data-powertoys-settings="" gap="small">
			<RowNote Icon={PowertoysIcon}>{t("settingsLead")}</RowNote>
			<RowList>
				<CheckRow
					checked={enabled}
					data={{ "data-powertoys-composer-resize-checkbox": "" }}
					description={t("composerResizeDescription")}
					disabled={action.pending}
					label={t("composerResizeLabel")}
					onChange={(next) => void action.run((ctx) => setEnabled(next, ctx))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</Stack>
	);
}

function ComposerResizeCheckRow({ label, description }: PreferenceControlProps) {
	const [enabled, setEnabled] = usePreference(ComposerResizePreference);
	const action = useAction();
	return (
		<>
			<CheckRow
				checked={enabled}
				data={{ "data-preference-checkbox": ComposerResizePreference.name }}
				description={description}
				disabled={action.pending}
				label={label}
				onChange={(next) => void action.run((ctx) => setEnabled(next, ctx))}
			/>
			<ErrorLine text={action.error} />
		</>
	);
}
