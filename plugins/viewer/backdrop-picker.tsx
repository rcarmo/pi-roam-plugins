import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import type { ViewerBackdrop } from "./contract.ts";
import { messages } from "./messages.ts";

export function useBackdropOptions() {
	const { t } = useMessages(messages);
	return useMemo(
		() =>
			[
				{ value: "theme", label: t("backdropTheme") },
				{ value: "light", label: t("backdropLight") },
				{ value: "dark", label: t("backdropDark") },
				{ value: "grid", label: t("backdropGrid") },
			] as const,
		[t],
	);
}

export function BackdropPicker({
	onChange,
	value,
}: {
	readonly onChange: (value: ViewerBackdrop) => void;
	readonly value: ViewerBackdrop;
}) {
	const { t } = useMessages(messages);
	const options = useBackdropOptions();
	return <TargetPicker items={options} label={t("backdropLabel")} onChange={onChange} value={value} />;
}
