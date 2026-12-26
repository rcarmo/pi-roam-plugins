import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import type { ComponentProps } from "react";

/** Keep the hint and accessible name in sync, including when a section toggles. */
export function DashboardAction({
	label,
	children,
	...props
}: Pick<ComponentProps<typeof IconButton>, "children" | "onClick" | "disabled" | "aria-expanded" | "aria-controls"> & {
	label: string;
}) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger render={<IconButton {...props} aria-label={label} density="compact" hierarchy="tertiary" />}>
				{children}
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup role="tooltip">{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
