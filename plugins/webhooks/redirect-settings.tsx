import { Button, Field, Input } from "@earendil-works/elanor-react";
import { ErrorLine, RowNote, type ThingSettingsProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useRef, useState } from "react";
import {
	REDIRECT_NAME_MAX,
	REDIRECT_NAMED_MAX,
	REDIRECT_URL_MAX,
	type WebhookKind,
	type WebhookRedirects,
} from "./contract.ts";
import { messages } from "./messages.ts";
import type { WEBHOOK_SETTINGS_READ } from "./webhook-view.tsx";
import styles from "./webhooks.module.css";

type Held = ThingSettingsProps<typeof WebhookKind, typeof WEBHOOK_SETTINGS_READ>["held"];

export function RedirectSettings({ held, edit }: { readonly held: Held; readonly edit: Held["can"]["edit"] }) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const saved = held.data.settings.redirects;
	const [draft, setDraft] = useState<{ base: WebhookRedirects; value: WebhookRedirects }>();
	const value = draft?.value ?? saved;
	const removeButtons = useRef<(HTMLButtonElement | null)[]>([]);
	const addButton = useRef<HTMLButtonElement>(null);
	const focusAfterRemove = useRef<number | "add" | null>(null);
	useLayoutEffect(() => {
		const target = focusAfterRemove.current;
		focusAfterRemove.current = null;
		if (target === "add") addButton.current?.focus();
		else if (target !== null) removeButtons.current[target]?.focus();
	});
	const change = (next: WebhookRedirects) => setDraft((current) => ({ base: current?.base ?? saved, value: next }));
	const changeNamed = (index: number, patch: { name?: string; url?: string }) => {
		change({ ...value, named: value.named.map((row, i) => (i === index ? { ...row, ...patch } : row)) });
	};
	const remove = (index: number) => {
		const named = value.named.filter((_, i) => i !== index);
		focusAfterRemove.current = named.length === 0 ? "add" : Math.min(index, named.length - 1);
		change({ ...value, named });
	};
	const save = async () => {
		if (draft === undefined || edit === undefined) return;
		const result = await action.run((ctx) =>
			edit.configure({ redirects: draft.value, expectedRedirects: draft.base }, ctx),
		);
		if (result.kind === "done") setDraft((current) => (current === draft ? undefined : current));
	};
	return (
		<section className={styles.section} aria-labelledby="webhook-redirects" data-webhook-redirects="">
			<h3 className={styles.sectionHeading} id="webhook-redirects">
				{t("redirectHeading")}
			</h3>
			<RowNote>{t("redirectLead")}</RowNote>
			{edit === undefined ? (
				<dl className={styles.outcome}>
					<dt>{t("redirectDefault")}</dt>
					<dd className={styles.endpoint}>{saved.defaultUrl ?? t("redirectNone")}</dd>
					{saved.named.map(({ name, url }) => (
						<div className={styles.redirectDefinition} key={name}>
							<dt>{name}</dt>
							<dd className={styles.endpoint}>{url}</dd>
						</div>
					))}
				</dl>
			) : (
				<>
					<Field.Root>
						<Field.Label>{t("redirectDefault")}</Field.Label>
						<Input
							autoComplete="off"
							inputMode="url"
							maxLength={REDIRECT_URL_MAX}
							placeholder="https://example.org/done"
							disabled={action.pending}
							value={value.defaultUrl ?? ""}
							onValueChange={(url) => change({ ...value, defaultUrl: url || null })}
						/>
					</Field.Root>
					{value.named.map((row, index) => (
						// Positional rows: draft names can be blank, changing or duplicated until Save.
						// biome-ignore lint/suspicious/noArrayIndexKey: row order is the form identity
						<div className={styles.redirectRow} key={index}>
							<Field.Root>
								<Field.Label>{t("redirectName", index + 1)}</Field.Label>
								<Input
									autoComplete="off"
									maxLength={REDIRECT_NAME_MAX}
									placeholder="thanks"
									disabled={action.pending}
									value={row.name}
									onValueChange={(name) => changeNamed(index, { name })}
								/>
							</Field.Root>
							<Field.Root>
								<Field.Label>{t("redirectNamedUrl", index + 1)}</Field.Label>
								<Input
									autoComplete="off"
									inputMode="url"
									maxLength={REDIRECT_URL_MAX}
									placeholder="https://example.org/thanks"
									disabled={action.pending}
									value={row.url}
									onValueChange={(url) => changeNamed(index, { url })}
								/>
							</Field.Root>
							<Button
								density="compact"
								hierarchy="tertiary"
								type="button"
								disabled={action.pending}
								aria-label={t("redirectRemoveLabel", index + 1)}
								ref={(button) => {
									removeButtons.current[index] = button;
								}}
								onClick={() => remove(index)}
							>
								{t("redirectRemove")}
							</Button>
						</div>
					))}
					<div className={styles.editorActions}>
						{draft !== undefined ? <span className={styles.note}>{t("scriptUnsaved")}</span> : null}
						<Button
							density="compact"
							hierarchy="tertiary"
							type="button"
							disabled={action.pending || value.named.length >= REDIRECT_NAMED_MAX}
							ref={addButton}
							onClick={() => change({ ...value, named: [...value.named, { name: "", url: "" }] })}
						>
							{t("redirectAdd")}
						</Button>
						<Button
							density="compact"
							hierarchy="tertiary"
							type="button"
							disabled={draft === undefined || action.pending}
							onClick={() => setDraft(undefined)}
						>
							{t("redirectRevert")}
						</Button>
						<Button
							density="compact"
							type="button"
							disabled={draft === undefined}
							pending={action.pending}
							onClick={() => void save()}
						>
							{t("redirectSave")}
						</Button>
					</div>
					<ErrorLine text={action.error} />
				</>
			)}
		</section>
	);
}
