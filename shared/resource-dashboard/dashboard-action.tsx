import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import type { ComponentProps } from "react";

export type DashboardActionData = { readonly [name: `data-${string}`]: string | number | boolean | undefined };

/** Default the visual hint to the accessible name. */
export function DashboardAction({
	label,
	tooltip = label,
	data,
	children,
	...props
}: Pick<
	ComponentProps<typeof IconButton>,
	| "children"
	| "className"
	| "onClick"
	| "disabled"
	| "focusableWhenDisabled"
	| "aria-busy"
	| "aria-expanded"
	| "aria-controls"
	| "ref"
> & {
	label: string;
	tooltip?: string;
	data?: DashboardActionData;
}) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={<IconButton {...data} {...props} aria-label={label} density="compact" hierarchy="tertiary" />}
			>
				{children}
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup role="tooltip">{tooltip}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
