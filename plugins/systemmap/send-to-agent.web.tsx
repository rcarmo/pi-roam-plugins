import { Button, TextArea } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { ErrorLine, Popover, useAction, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useRef, useState } from "react";
import { messages } from "./messages.ts";
import type { MapRead } from "./presence.web.tsx";
import { NOTE_MAX, type SendArgs } from "./send.contract.ts";
import styles from "./systemmap.module.css";

/** Only the visible, saved selection and an explicit note go to the session. */
export function SendToAgent({
	read,
	selection,
	summary,
}: {
	read: MapRead;
	selection: Omit<SendArgs, "requestId" | "note">;
	summary: string;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const [note, setNote] = useState("");
	const action = useAction(read);
	const opening = useRef(0);
	useLayoutEffect(() => {
		if (popup.open) opening.current++;
	}, [popup.open]);
	async function send() {
		const text = note.trim();
		const id = opening.current;
		const result = await action.run((ctx) =>
			read.send({ ...selection, requestId: uuidv7(), ...(text && { note: text }) }, ctx),
		);
		if (result.kind !== "done") return;
		setNote((now) => (now === note ? "" : now));
		if (opening.current === id) popup.onOpenChange(false);
	}
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger render={<Button hierarchy="secondary" density="compact" data-systemmap-send="" />}>
				{t("sendToAgent")}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="end" side="top" sideOffset={4}>
					<Popover.Popup aria-label={t("sendToAgent")} className={styles.send}>
						<span>{summary}</span>
						<TextArea
							autoFocus
							aria-label={t("noteLabel")}
							placeholder={t("noteHint")}
							maxLength={NOTE_MAX}
							readOnly={action.pending}
							value={note}
							onValueChange={setNote}
							onKeyDown={(event) => {
								if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !action.pending) {
									event.preventDefault();
									void send();
								}
							}}
						/>
						<ErrorLine text={action.error} />
						<Button density="compact" data-systemmap-send-go="" pending={action.pending} onClick={send}>
							{t("send")}
						</Button>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
