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
	onPreviewChange,
}: {
	read: MapRead;
	selection: Omit<SendArgs, "requestId" | "note">;
	summary: string;
	onPreviewChange: (open: boolean) => void;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const [note, setNote] = useState("");
	const [preview, setPreview] = useState<{ id: number; selection: typeof selection; summary: string }>();
	const action = useAction(read);
	const opening = useRef(0);
	const request = useRef<{ id: string; note: string }>(undefined);
	useLayoutEffect(() => {
		onPreviewChange(popup.open);
		return () => onPreviewChange(false);
	}, [popup.open, onPreviewChange]);
	function onOpenChange(open: boolean) {
		if (open) {
			setPreview({ id: ++opening.current, selection: structuredClone(selection), summary });
			request.current = undefined;
		}
		popup.onOpenChange(open);
	}
	const stale = preview?.selection.revision !== selection.revision;
	async function send() {
		if (action.pending || !preview || stale) return;
		const text = note.trim();
		if (request.current?.note !== text) request.current = { id: uuidv7(), note: text };
		const requestId = request.current.id;
		const result = await action.run((ctx) =>
			read.send({ ...preview.selection, requestId, ...(text && { note: text }) }, ctx),
		);
		if (result.kind !== "done" || opening.current !== preview.id) return;
		setNote("");
		onOpenChange(false);
	}
	return (
		<Popover.Root popup={{ ...popup, onOpenChange }}>
			<Popover.Trigger render={<Button hierarchy="secondary" density="compact" data-systemmap-send="" />}>
				{t("sendToAgent")}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="end" side="top" sideOffset={4}>
					<Popover.Popup aria-label={t("sendToAgent")} className={styles.send}>
						{preview && (
							<span data-systemmap-send-preview="">
								{preview.summary} · {t("sentRevision", preview.selection.revision)}
							</span>
						)}
						<TextArea
							autoFocus
							aria-label={t("noteLabel")}
							placeholder={t("noteHint")}
							maxLength={NOTE_MAX}
							readOnly={action.pending}
							value={note}
							onValueChange={setNote}
							onKeyDown={(event) => {
								if (
									(event.metaKey || event.ctrlKey) &&
									event.key === "Enter" &&
									!event.nativeEvent.isComposing
								) {
									event.preventDefault();
									void send();
								}
							}}
						/>
						<ErrorLine text={stale ? t("sendStale") : action.error} />
						<Button
							density="compact"
							data-systemmap-send-go=""
							pending={action.pending}
							disabled={stale}
							onClick={send}
						>
							{t("send")}
						</Button>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
