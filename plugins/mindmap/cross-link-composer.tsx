import { Button, Field, Input, Stack } from "@earendil-works/elanor-react";
import { ErrorLine, Popover, type Popup, RowNote, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useId, useRef } from "react";
import { messages } from "./messages.ts";
import styles from "./mindmap.module.css";

export function CrossLinkComposer({
	popup,
	viewport,
	anchor,
	source,
	targets,
	target,
	label,
	error,
	disabled,
	pending,
	onTarget,
	onLabel,
	onAdd,
	onCancel,
	returnFocus,
}: {
	readonly popup: Popup;
	readonly viewport: RefObject<HTMLDivElement | null>;
	readonly anchor: HTMLElement | undefined;
	readonly source: string;
	readonly targets: readonly { readonly id: string; readonly name: string }[];
	readonly target: string;
	readonly label: string;
	readonly error: string | undefined;
	readonly disabled: boolean;
	readonly pending: boolean;
	readonly onTarget: (target: string) => void;
	readonly onLabel: (label: string) => void;
	readonly onAdd: () => void;
	readonly onCancel: () => void;
	readonly returnFocus: () => false;
}) {
	const { t } = useMessages(messages);
	const picker = useRef<HTMLSelectElement>(null);
	const pickerId = useId();
	const close = useRef<HTMLButtonElement>(null);
	const canAdd = !disabled && !pending && targets.some((option) => option.id === target);
	return (
		<Popover.Root modal="trap-focus" popup={popup}>
			<Popover.Portal>
				<Popover.Positioner
					anchor={anchor ?? viewport}
					collisionBoundary={viewport.current ?? undefined}
					collisionPadding={8}
					sideOffset={4}
				>
					<Popover.Popup
						className={`${styles.popoverBody} ${styles.linkComposer}`}
						data-mindmap-link-composer=""
						finalFocus={returnFocus}
						initialFocus={() => picker.current ?? close.current}
					>
						<Popover.Title className={styles.popoverHeading}>{t("linkFromNode", source)}</Popover.Title>
						<form
							className={styles.linkComposerForm}
							onSubmit={(event) => {
								event.preventDefault();
								if (canAdd) onAdd();
							}}
						>
							{targets.length > 0 ? (
								<>
									<Field.Root>
										<Field.Label htmlFor={pickerId}>{t("crossLinkTarget")}</Field.Label>
										<select
											className={styles.nativeSelect}
											id={pickerId}
											onChange={(event) => onTarget(event.currentTarget.value)}
											ref={picker}
											required
											value={target}
										>
											<option value="">{t("linkChooseTarget")}</option>
											{targets.map((option) => (
												<option key={option.id} value={option.id}>
													{option.name}
												</option>
											))}
										</select>
									</Field.Root>
									<Field.Root>
										<Field.Label>{t("crossLinkLabel")}</Field.Label>
										<Input onValueChange={onLabel} value={label} />
									</Field.Root>
								</>
							) : (
								<RowNote>{t("linkTargetUnavailable")}</RowNote>
							)}
							<ErrorLine text={error} />
							<Stack align="center" direction="row" gap="xSmall" wrap="wrap">
								<Button density="compact" hierarchy="secondary" onClick={onCancel} ref={close} type="button">
									{t("cancelEdit")}
								</Button>
								<Button density="compact" disabled={!canAdd} pending={pending} type="submit">
									{t("addCrossLink")}
								</Button>
							</Stack>
						</form>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
