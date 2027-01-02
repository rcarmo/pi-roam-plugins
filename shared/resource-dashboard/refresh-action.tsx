import { RefreshIcon } from "@earendil-works/pi-roam/v1/web";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import type { ComponentProps } from "react";
import { DashboardAction } from "./dashboard-action.tsx";

type RefreshActionProps = Pick<
	ComponentProps<typeof DashboardAction>,
	"label" | "tooltip" | "onClick" | "disabled" | "focusableWhenDisabled" | "data" | "className" | "ref"
> & {
	busy?: boolean;
	showProgress?: boolean;
};

/** Keep one focusable button in place while the read is pending. */
export function RefreshAction({ busy, showProgress, disabled, focusableWhenDisabled, ...props }: RefreshActionProps) {
	return (
		<DashboardAction
			{...props}
			aria-busy={busy ? true : undefined}
			disabled={Boolean(disabled || busy)}
			focusableWhenDisabled={focusableWhenDisabled ?? true}
		>
			{(showProgress ?? busy) ? <WorkingMark working /> : <RefreshIcon />}
		</DashboardAction>
	);
}
