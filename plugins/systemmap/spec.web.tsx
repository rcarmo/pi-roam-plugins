import { Button, Field, IconButton, TextArea } from "@earendil-works/elanor-react";
import type { InputOf } from "@earendil-works/pi-roam/v1";
import {
	type Access,
	CloseIcon,
	ConfirmSheet,
	ErrorLine,
	type MakeProps,
	PickRow,
	RowList,
	RowNote,
	TitleRow,
	useAction,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useMemo, useState } from "react";
import { PHOTO_MAP_SPEC, SYSTEM_MAP_EXAMPLES } from "../../shared/system-map/examples.ts";
import { parseMap } from "../../shared/system-map/interaction.ts";
import type { SystemMapSpec } from "../../shared/system-map/schema.ts";
import type { MapKind, Snapshot } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./systemmap.module.css";

function format(spec: SystemMapSpec) {
	return JSON.stringify(spec, null, 2);
}

function validate(text: string) {
	try {
		return { spec: parseMap(text) };
	} catch (error) {
		return { error: String(error instanceof Error ? error.message : error).slice(0, 512) };
	}
}

/** The host owns the name, Make button, and missing-input line. */
export function MapMake({ blocked, prefill, onState }: MakeProps<InputOf<typeof MapKind>>) {
	const { t } = useMessages(messages);
	const [choice, setChoice] = useState(prefill?.spec ? "custom" : "0");
	const [source, setSource] = useState(() => format(prefill?.spec ?? PHOTO_MAP_SPEC));
	const [edited, setEdited] = useState(Boolean(prefill?.spec));
	useMakeState(onState, () => {
		const parsed = choice === "custom" ? validate(source) : { spec: SYSTEM_MAP_EXAMPLES[Number(choice)]! };
		if (parsed.error !== undefined) return { kind: "missing", line: t("invalid", parsed.error) };
		return { kind: "ready", name: parsed.spec.title ?? "", input: { spec: parsed.spec } };
	}, [choice, source, t]);
	function pick(next: string) {
		if (next === "custom" && !edited && choice !== "custom") {
			const selected = SYSTEM_MAP_EXAMPLES[Number(choice)];
			if (selected) setSource(format(selected));
		}
		setChoice(next);
	}
	return (
		<div inert={blocked}>
			<RowList>
				<PickRow
					label={t("start")}
					presentation="dropdown"
					options={[
						...SYSTEM_MAP_EXAMPLES.map((spec, i) => ({ value: String(i), label: spec.title ?? t("kindTitle") })),
						{ value: "custom", label: t("custom") },
					]}
					value={choice}
					onPick={pick}
				/>
			</RowList>
			{choice === "custom" ? (
				<Field.Root>
					<Field.Label>{t("json")}</Field.Label>
					<TextArea
						monospace
						rows={10}
						spellCheck={false}
						value={source}
						onValueChange={(value) => {
							setEdited(true);
							setSource(value);
						}}
					/>
				</Field.Root>
			) : (
				<RowNote>{t("sample")}</RowNote>
			)}
		</div>
	);
}

type Draft = { revision: number; text: string };

/** Only Save writes. A draft belongs to its starting revision and survives hiding the panel or a concurrent write. */
export function SpecPanel({
	snapshot,
	edit,
	open,
	onClose,
	onDirtyChange,
}: {
	snapshot: Snapshot;
	edit: Access<typeof MapKind.contract, "edit"> | undefined;
	open: boolean;
	onClose: () => void;
	onDirtyChange: (dirty: boolean) => void;
}) {
	const { t } = useMessages(messages);
	const [draft, setDraft] = useState<Draft>();
	const dirty = draft !== undefined;
	useLayoutEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
	const [confirm, setConfirm] = useState(false);
	const [failure, setFailure] = useState<string>();
	const action = useAction(edit);
	const saved = useMemo(() => format(snapshot.spec), [snapshot.spec]);
	const parsed = useMemo(() => draft && validate(draft.text), [draft]);
	if (!open) return null;
	const conflict = draft !== undefined && draft.revision !== snapshot.revision;
	const problem = conflict
		? t("conflict", snapshot.revision)
		: parsed?.error !== undefined
			? t("invalid", parsed.error)
			: failure;
	function change(text: string) {
		if (!edit || action.pending) return;
		setFailure(undefined);
		setDraft(text === saved ? undefined : { text, revision: draft?.revision ?? snapshot.revision });
	}
	async function save() {
		const spec = parsed?.spec;
		if (!edit || !draft || !spec || conflict || action.pending) return;
		const result = await action.run((ctx) => edit.write({ revision: draft.revision, spec }, ctx));
		if (result.kind === "done") {
			setDraft((current) => (current === draft ? undefined : current));
			setFailure(undefined);
		} else if (result.kind === "failed") setFailure(result.error);
	}
	return (
		<aside className={styles.panel} aria-label={t("spec")}>
			<TitleRow
				level={2}
				name={t("json")}
				actions={
					<IconButton aria-label={t("close")} onClick={onClose}>
						<CloseIcon />
					</IconButton>
				}
			/>
			<TextArea
				autoFocus
				aria-label={t("json")}
				aria-invalid={parsed?.error !== undefined}
				monospace
				spellCheck={false}
				readOnly={!edit || action.pending}
				value={draft?.text ?? saved}
				onValueChange={change}
				onKeyDown={(event) => {
					if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
						event.preventDefault();
						onClose();
					} else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
						event.preventDefault();
						void save();
					}
				}}
			/>
			{problem && (
				<div className={styles.problem}>
					<ErrorLine text={problem} />
				</div>
			)}
			<div className={styles.actions}>
				<span className={styles.summary}>
					{!edit ? t("readOnly") : draft ? t("draft") : t("sentRevision", snapshot.revision)}
				</span>
				{draft && (
					<Button
						density="compact"
						hierarchy="tertiary"
						disabled={action.pending}
						onClick={() => setConfirm(true)}
					>
						{t("reload")}
					</Button>
				)}
				{edit && (
					<Button
						density="compact"
						data-systemmap-save=""
						pending={action.pending}
						disabled={!parsed?.spec || conflict}
						onClick={save}
					>
						{t("save")}
					</Button>
				)}
			</div>
			{confirm && (
				<ConfirmSheet
					title={t("discard")}
					text={t("discardText")}
					act={t("discardAct")}
					onConfirm={async () => {
						setFailure(undefined);
						setDraft(undefined);
					}}
					onClose={() => setConfirm(false)}
				/>
			)}
		</aside>
	);
}
