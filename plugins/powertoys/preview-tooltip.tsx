import { Text, Tooltip } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { type KeyboardEvent, type ReactElement, useId, useMemo, useRef, useState } from "react";
import type { PreviewImageMetadata } from "./contract.ts";
import styles from "./link-previews.module.css";
import { messages } from "./messages.ts";

const formats = { "image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WebP" } as const;

export function PreviewTooltip({
	trigger,
	title,
	description,
	url,
	image,
}: {
	trigger: ReactElement;
	title: string;
	description?: string;
	url?: string;
	image?: PreviewImageMetadata | undefined;
}) {
	const { t, locale } = useMessages(messages);
	const id = useId();
	const [open, setOpen] = useState(false);
	const popup = useRef<HTMLDivElement>(null);
	const dimensions = useMemo(() => new Intl.NumberFormat(locale, { useGrouping: false }), [locale]);
	const number = useMemo(() => new Intl.NumberFormat(locale), [locale]);

	// Scroll very long details without moving focus away from the original link or button.
	function scrollDetails(event: KeyboardEvent<HTMLElement>) {
		const panel = popup.current;
		if (!open || !panel || panel.scrollHeight <= panel.clientHeight || event.altKey || event.ctrlKey || event.metaKey)
			return;
		const { key } = event;
		if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "PageDown" && key !== "PageUp") return;
		const distance = key.startsWith("Page") ? panel.clientHeight : 40;
		event.preventDefault();
		panel.scrollTop += key.endsWith("Down") ? distance : -distance;
	}

	return (
		<Tooltip.Root open={open} onOpenChange={setOpen}>
			<Tooltip.Trigger render={trigger} aria-describedby={open ? id : undefined} onKeyDown={scrollDetails} />
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup
						className={styles.previewTooltip}
						data-powertoys-preview-details={open ? "open" : "closed"}
						id={id}
						ref={popup}
						role="tooltip"
					>
						<strong dir="auto">{title}</strong>
						{description ? <Text dir="auto">{description}</Text> : null}
						{url ? (
							<Text className={styles.previewDetail} dir="ltr">
								{url}
							</Text>
						) : null}
						{image ? (
							<Text className={styles.previewDetail}>
								{t(
									"previewImageMetadata",
									formats[image.mime],
									dimensions.format(image.width),
									dimensions.format(image.height),
									number.format(image.bytes),
								)}
							</Text>
						) : null}
					</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
