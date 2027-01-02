import { Button, Collapsible, Field, Input, TextArea } from "@earendil-works/elanor-react";
import { ConfirmPopover, ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import styles from "./gallery.module.css";
import { messages } from "./messages.ts";
import {
	type ImportRefusal,
	importTheme,
	MAX_THEME_IMPORT_CHARS,
	MAX_THEME_NAME_CHARS,
	type ThemeThingState,
} from "./theme-state.ts";

type Candidate = Extract<ReturnType<typeof importTheme>, { readonly ok: true }>;

type ImportProps = {
	readonly disabled: boolean;
	readonly pending?: boolean;
	readonly scope: string;
} & (
	| { readonly mode: "folder"; readonly onApply: (candidate: Candidate, name: string) => void }
	| {
			readonly mode: "editor";
			readonly dirty: boolean;
			readonly draft: ThemeThingState;
			readonly onApply: (candidate: Candidate) => void;
	  }
);

const REFUSALS = {
	size: "importPasteTooLarge",
	json: "importBadJson",
	external: "importExternal",
	"vscode-colours": "importNeedsColours",
	"native-format": "importNativeFormat",
	"native-state": "importNativeState",
} as const satisfies Record<ImportRefusal, string>;

export function ThemeSwatches({ state }: { readonly state: ThemeThingState }) {
	const palette = state.mode === "light" ? state.light : state.dark;
	if (!palette) return null;
	return (
		<span aria-hidden="true" className={styles.swatches}>
			{(["bgPrimary", "bgSecondary", "accent", "success", "danger"] as const).map((key) => (
				<span className={styles.swatch} key={key} style={{ backgroundColor: palette[key] }} />
			))}
		</span>
	);
}

/** Parses a local candidate only. Its callers choose whether to make an inactive Thing or update a draft. */
export function ThemeImportForm(props: ImportProps) {
	const { t } = useMessages(messages);
	const { disabled, scope } = props;
	const [open, setOpen] = useState(false);
	const [text, setText] = useState("");
	const [customName, setCustomName] = useState<{ source: string; name: string }>();
	const [fileError, setFileError] = useState<string>();
	const [reading, setReading] = useState(false);
	const [confirmChanged, setConfirmChanged] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);
	const ticket = useRef(0);
	const confirmation = useRef<{ scope: string; draft: ThemeThingState; candidate: Candidate }>(undefined);
	// biome-ignore lint/correctness/useExhaustiveDependencies: invalidate work on a new scope, access change, or disclosure close.
	useLayoutEffect(() => {
		setReading(false);
		return () => {
			ticket.current += 1;
			confirmation.current = undefined;
		};
	}, [scope, disabled, open]);

	const parsed = useMemo(() => {
		if (text.length > MAX_THEME_IMPORT_CHARS || text.trim() === "") return undefined;
		try {
			return importTheme(text);
		} catch {
			return { ok: false as const, reason: "json" as const };
		}
	}, [text]);
	const candidate = parsed?.ok ? parsed : undefined;
	const suggestedName = candidate?.name.trim() || t("importDefaultName");
	const name = customName?.source === text ? customName.name : suggestedName;
	const validName = name.trim().length > 0 && name.trim().length <= MAX_THEME_NAME_CHARS;
	const error =
		fileError ??
		(text.length > MAX_THEME_IMPORT_CHARS
			? t("importPasteTooLarge")
			: parsed?.ok === false
				? t(REFUSALS[parsed.reason])
				: undefined);
	const canApply =
		open && !disabled && !reading && !error && candidate !== undefined && (props.mode === "editor" || validName);

	const read = async (file: File) => {
		const token = ++ticket.current;
		setConfirmChanged(false);
		if (file.size > MAX_THEME_IMPORT_CHARS) {
			setReading(false);
			setFileError(t("fileTooLarge"));
			return;
		}
		setFileError(undefined);
		setReading(true);
		try {
			const raw = await file.text();
			if (token === ticket.current) {
				setText(raw);
				setCustomName(undefined);
			}
		} catch {
			if (token === ticket.current) setFileError(t("importReadFailed"));
		} finally {
			if (token === ticket.current) setReading(false);
		}
	};

	return (
		<Collapsible.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) {
					ticket.current += 1;
					setReading(false);
				}
				setOpen(next);
			}}
		>
			<Collapsible.Trigger data-theme-import-open="" render={<Button density="compact" hierarchy="secondary" />}>
				{t("importHeading")}
			</Collapsible.Trigger>
			<Collapsible.Panel className={styles.importPanel}>
				<p className={styles.lead}>{t("importHelp")}</p>
				<div>
					<Button
						disabled={disabled}
						density="compact"
						hierarchy="secondary"
						onClick={() => fileInput.current?.click()}
					>
						{t("importFile")}
					</Button>
					<input
						accept="application/json,.json,.jsonc"
						aria-label={t("importFile")}
						hidden
						ref={fileInput}
						type="file"
						onChange={({ currentTarget }) => {
							const file = currentTarget.files?.[0];
							currentTarget.value = "";
							if (file && !disabled && open) void read(file);
						}}
					/>
				</div>
				<Field.Root>
					<Field.Label>{t("importLabel")}</Field.Label>
					<TextArea
						data-theme-import=""
						disabled={disabled}
						monospace
						rows={5}
						value={text}
						onValueChange={(next) => {
							ticket.current += 1;
							setReading(false);
							setFileError(undefined);
							setConfirmChanged(false);
							setText(next);
						}}
					/>
				</Field.Root>
				{reading ? <LoadingStatus label={t("importReading")} /> : null}
				<ErrorLine text={error ?? (confirmChanged ? t("importChanged") : undefined)} />
				{candidate && !error && !reading ? (
					<div className={styles.importPreview} data-theme-import-preview="">
						<div className={styles.folderRow}>
							<strong>{suggestedName}</strong>
							<span className={styles.badge}>
								{t(
									candidate.state.mode === "auto"
										? "modeAuto"
										: candidate.state.mode === "light"
											? "modeLight"
											: "modeDark",
								)}
							</span>
							<ThemeSwatches state={candidate.state} />
						</div>
						{candidate.state.light === null || candidate.state.dark === null ? (
							<p className={styles.lead}>{t("importOneVariant")}</p>
						) : null}
						{candidate.dropped.length > 0 ? (
							<details>
								<summary>{t("importOmitted", candidate.dropped.length)}</summary>
								<ul>
									{candidate.dropped.map((field, index) => (
										<li key={`${index}:${field}`}>{field}</li>
									))}
								</ul>
							</details>
						) : null}
						{props.mode === "folder" ? (
							<Field.Root invalid={!validName}>
								<Field.Label>{t("importName")}</Field.Label>
								<Input
									disabled={disabled}
									onValueChange={(next) => setCustomName({ source: text, name: next })}
									value={name}
								/>
								<Field.Error>{t("importNameInvalid")}</Field.Error>
							</Field.Root>
						) : null}
					</div>
				) : null}
				<div>
					{props.mode === "folder" ? (
						<Button
							data-theme-import-create=""
							disabled={!canApply}
							pending={props.pending}
							density="compact"
							hierarchy="primary"
							onClick={() => {
								if (canApply) props.onApply(candidate, name.trim());
							}}
						>
							{t("importCreate")}
						</Button>
					) : (
						<ConfirmPopover
							act={t("importReplace")}
							text={t("importReplaceText")}
							title={t("importReplaceTitle")}
							onConfirm={async () => {
								const asked = confirmation.current;
								if (
									!canApply ||
									asked?.scope !== scope ||
									asked.draft !== props.draft ||
									asked.candidate !== candidate
								) {
									setConfirmChanged(true);
									return;
								}
								props.onApply(candidate);
							}}
							trigger={
								<Button
									data-theme-import-apply=""
									disabled={!canApply}
									focusableWhenDisabled
									density="compact"
									hierarchy="primary"
									onClick={(event) => {
										if (!canApply) {
											event.preventBaseUIHandler();
											return;
										}
										if (props.dirty) confirmation.current = { scope, draft: props.draft, candidate };
										else {
											event.preventBaseUIHandler();
											props.onApply(candidate);
										}
									}}
								>
									{t("importApply")}
								</Button>
							}
						/>
					)}
				</div>
			</Collapsible.Panel>
		</Collapsible.Root>
	);
}
