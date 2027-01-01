import { Button, Stack } from "@earendil-works/elanor-react";
import {
	type AnyKind,
	type Contract,
	type IdOf,
	idOf,
	mayMake,
	type ThingKind,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	useAction,
	useMakeIn,
	useTargetNames,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useMemo, useRef } from "react";
import { TargetPicker } from "../target-picker/target-picker.tsx";
import type { ThingEditorSpot } from "./target.ts";

const MAKES = ["makes"] as const;

export interface ThingPickerLabels {
	readonly pick: string;
	readonly empty: string;
	readonly make: string;
	readonly name: string;
}

/** The caller owns navigation and can refuse it before picking or creating. */
export function ThingEditorPicker<C extends Contract, I, F>({
	kind,
	workspace,
	value,
	labels,
	input,
	onPick,
	canSwitch,
}: {
	readonly kind: ThingKind<C, I, F>;
	readonly workspace: WorkspaceId;
	readonly value?: IdOf<ThingKind<C, I, F>> | undefined;
	readonly labels: ThingPickerLabels;
	readonly input: NoInfer<I>;
	readonly onPick: (spot: ThingEditorSpot<ThingKind<C, I, F>>) => void;
	readonly canSwitch: () => boolean;
}) {
	const local = useThings(workspace, { kind, from: "here" });
	const inherited = useThings(workspace, { kind, from: "above" });
	const makes = useWorkspace(workspace, MAKES);
	const makeIn = useMakeIn();
	const action = useAction();
	const latest = useRef<{ workspace: WorkspaceId; onPick: typeof onPick; canSwitch: typeof canSwitch } | undefined>(
		undefined,
	);
	useLayoutEffect(() => {
		latest.current = { workspace, onPick, canSwitch };
		return () => {
			latest.current = undefined;
		};
	}, [workspace, onPick, canSwitch]);
	const items = useMemo(() => {
		const rows = new Map<string, { readonly value: IdOf<ThingKind<C, I, F>>; readonly label: string }>();
		for (const hold of [inherited, local]) {
			if (hold.kind !== "ready") continue;
			for (const row of hold.rows) {
				const id = idOf(kind, row);
				if (id !== undefined) rows.set(id, { value: id, label: row.name });
			}
		}
		return [...rows.values()].sort((a, b) => a.label.localeCompare(b.label));
	}, [kind, local, inherited]);
	const pick = (thing: IdOf<ThingKind<C, I, F>>) => {
		const current = latest.current;
		if (current?.workspace === workspace && current.canSwitch()) current.onPick({ kind: "thing", thing });
	};
	return (
		<>
			<Stack direction="row" align="center" gap="small" wrap="wrap">
				<TargetPicker
					disabled={action.pending || items.length === 0}
					items={items}
					label={labels.pick}
					value={value !== undefined && items.some((item) => item.value === value) ? value : null}
					placeholder={
						local.kind === "ready" && inherited.kind === "ready" && items.length === 0
							? labels.empty
							: labels.pick
					}
					onChange={pick}
				/>
				{makes.kind === "ready" && mayMake(makes.held.data.makes, kind) && (
					<Button
						density="compact"
						hierarchy="secondary"
						pending={action.pending}
						type="button"
						onClick={async () => {
							if (!canSwitch()) return;
							const made = await action.run((ctx) => makeIn(workspace, kind, { name: labels.name, input }, ctx));
							if (made.kind === "done") pick(made.value.thing as IdOf<ThingKind<C, I, F>>);
						}}
					>
						{labels.make}
					</Button>
				)}
			</Stack>
			<ErrorLine
				text={
					action.error ??
					(local.kind === "failed" ? local.error : inherited.kind === "failed" ? inherited.error : undefined)
				}
			/>
		</>
	);
}

export function ThingEditorTabName({
	workspace,
	spot,
	onName,
	fallback,
}: {
	readonly workspace: WorkspaceId;
	readonly spot: ThingEditorSpot<AnyKind>;
	readonly onName: (name: string | undefined) => void;
	readonly fallback: string;
}) {
	const { things } = useTargetNames({ things: [spot.thing], at: workspace });
	const name = things.get(spot.thing)?.name ?? fallback;
	useLayoutEffect(() => onName(name), [name, onName]);
	return null;
}
