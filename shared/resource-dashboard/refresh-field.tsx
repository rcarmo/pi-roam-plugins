import { Field } from "@earendil-works/elanor-react";
import { useRef, useState } from "react";
import { MAX_REFRESH_MINUTES, MIN_REFRESH_MINUTES, validRefreshMinutes } from "./refresh.ts";
import styles from "./resource-dashboard.module.css";

/** Elanor Input is text-only; Field.Control supplies native number editing and steppers. */
export function RefreshMinutesField({
	value,
	label,
	description,
	invalidMessage,
	pending,
	disabled,
	save,
}: {
	readonly value: number;
	readonly label: string;
	readonly description: string;
	readonly invalidMessage: string;
	readonly pending: boolean;
	readonly disabled: boolean;
	readonly save: (value: number) => Promise<unknown>;
}) {
	const [draft, setDraft] = useState<string>();
	const [editing, setEditing] = useState(false);
	const saving = useRef(false);
	const valid = draft === undefined || validRefreshMinutes(Number(draft));
	const commit = () => {
		if (draft === undefined || !valid || pending || disabled || saving.current) return;
		const next = Number(draft);
		if (next === value) setDraft(undefined);
		else {
			saving.current = true;
			const finish = () => {
				saving.current = false;
				setDraft(undefined);
			};
			void save(next).then(finish, finish);
		}
	};
	return (
		<Field.Root disabled={disabled} invalid={!valid && !editing} className={styles.refreshField}>
			<Field.Label>{label}</Field.Label>
			<Field.Control
				className={styles.refreshMinutes}
				type="number"
				readOnly={pending}
				min={MIN_REFRESH_MINUTES}
				max={MAX_REFRESH_MINUTES}
				step={1}
				required
				value={draft ?? String(value)}
				onValueChange={setDraft}
				onFocus={() => setEditing(true)}
				onBlur={() => {
					setEditing(false);
					commit();
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter") return;
					event.preventDefault();
					setEditing(false);
					commit();
				}}
			/>
			<Field.Description>{description}</Field.Description>
			{!valid && !editing && !disabled ? <Field.Error match>{invalidMessage}</Field.Error> : null}
		</Field.Root>
	);
}
