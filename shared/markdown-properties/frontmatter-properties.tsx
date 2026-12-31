// Live preview property controls. The viewer owns the pending transaction and document.
import { Button, Checkbox, Dropdown, Field, IconButton, Input } from "@earendil-works/elanor-react";
import { AddIcon, CheckIcon, CloseSmallIcon, ExpandLessIcon, ExpandMoreIcon } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import "./properties.css";
import type { Translator } from "@earendil-works/pi-roam/v1";
import { keepDraft } from "../draft-keys/draft-keys.ts";
import type { FrontmatterFieldKind, ParsedFrontmatter } from "./frontmatter.ts";
import { FrontmatterFieldIcon, FrontmatterProperties, renderFrontmatterEntryValue } from "./frontmatter-dom.tsx";
import {
	type EditableFrontmatterEntry,
	type FrontmatterEdit,
	frontmatterDateInputValue,
	frontmatterDatetimeInputValue,
	mergeFrontmatterDatetimeInput,
	parseEditableFrontmatter,
} from "./frontmatter-edit.ts";
import type { propertyLabels } from "./messages.ts";
import styles from "./properties.module.css";

const KINDS = ["text", "number", "checkbox", "date", "datetime", "tags", "list"] as const;
type AddableKind = (typeof KINDS)[number];
const LABELS = {
	text: "frontmatterTypeText",
	number: "frontmatterTypeNumber",
	checkbox: "frontmatterTypeCheckbox",
	date: "frontmatterTypeDate",
	datetime: "frontmatterTypeDatetime",
	tags: "frontmatterTypeTags",
	list: "frontmatterTypeList",
} as const;

export type PropertyInput =
	| { readonly mode: "item"; readonly key: string; readonly index: number; readonly value: string }
	| { readonly mode: "scalar" | "rename" | "append"; readonly key: string; readonly value: string }
	| {
			readonly mode: "add";
			readonly name: string;
			readonly kind: AddableKind;
			readonly values: Partial<Record<AddableKind, string>>;
	  };

function nativeType(kind: FrontmatterFieldKind) {
	return kind === "datetime" ? "datetime-local" : kind === "date" || kind === "number" ? kind : null;
}

function scalarInput(entry: EditableFrontmatterEntry): string {
	const value = String(entry.value);
	if (entry.kind === "date") return frontmatterDateInputValue(value);
	if (entry.kind === "datetime") return frontmatterDatetimeInputValue(value);
	if (entry.kind === "checkbox") return value.toLowerCase();
	// Adapt numeric spellings the browser won't display. An unchanged projection never rewrites YAML.
	if (entry.kind === "number") return value.replace(/^\+/, "").replace(/\.(?=[eE]|$)/, ".0");
	return value;
}

function itemsFromInput(value: string, tags: boolean): string[] {
	return value
		.split(tags ? /[,\s]+/ : /,/)
		.map((part) => part.trim())
		.filter(Boolean);
}

const FORM_FOCUS =
	"[data-editor-frontmatter-input], [data-editor-frontmatter-native], [data-editor-frontmatter-check], [data-editor-frontmatter-cancel]";

interface PropertyActions {
	readonly t: Translator<string, typeof propertyLabels>;
	readonly pending: PropertyInput | null;
	readonly onBegin: (input: PropertyInput) => void;
	readonly onInput: (input: PropertyInput) => void;
	readonly onCancel: () => void;
	readonly onApply: (edit: FrontmatterEdit | null) => boolean;
	readonly onInvalid: () => void;
	readonly errors: readonly string[];
}

function PendingForm({
	t,
	input,
	entry,
	onInput,
	onCancel,
	onApply,
	onInvalid,
	errors,
}: Omit<PropertyActions, "pending" | "onBegin"> & {
	readonly input: PropertyInput;
	readonly entry?: EditableFrontmatterEntry;
}) {
	const formRef = useRef<HTMLFormElement>(null);
	const controlRef = useRef<HTMLInputElement>(null);
	const [invalidNative, setInvalidNative] = useState(false);
	const typeOpen = useRef(false);
	const typeEscape = useRef<Event | null>(null);
	useLayoutEffect(() => {
		formRef.current?.querySelector<HTMLElement>(FORM_FOCUS)?.focus();
	}, []);

	const isAdd = input.mode === "add";
	const kind = input.mode === "scalar" ? entry!.kind : isAdd ? input.kind : "text";
	const type = nativeType(kind);
	const value = isAdd ? (input.values[input.kind] ?? (kind === "checkbox" ? "false" : "")) : input.value;
	// Never infer removal from an unchanged empty string or a partially typed native control.
	const removing =
		!isAdd &&
		!invalidNative &&
		input.mode !== "append" &&
		value === "" &&
		(input.mode === "item"
			? entry!.value[input.index] !== ""
			: input.mode === "rename" || scalarInput(entry!) !== "");
	const label = isAdd
		? t("frontmatterPropertyValue")
		: input.mode === "rename"
			? t("frontmatterRenameProperty", input.key)
			: input.mode === "append"
				? t("frontmatterAddItem", input.key)
				: input.mode === "item"
					? t("frontmatterEditItem", input.index + 1, input.key)
					: t("frontmatterEditValue", entry!.key);

	const setValue = (next: string) => {
		if (input.mode === "add") onInput({ ...input, values: { ...input.values, [input.kind]: next } });
		else onInput({ ...input, value: next });
	};

	function apply() {
		const native = type ? controlRef.current : null;
		const current = native?.value ?? value;
		// A partially filled native control can report an empty string but is not a deletion.
		if (native && (!native.validity.valid || (!current && !removing))) {
			onInvalid();
			native.focus();
			return;
		}
		let edit: FrontmatterEdit | null;
		if (removing && current === "") {
			edit =
				input.mode === "item" && entry!.value.length > 1
					? { type: "remove-item", key: input.key, index: input.index }
					: { type: "remove", key: input.key };
		} else {
			switch (input.mode) {
				case "add":
					edit = {
						type: "add",
						key: input.name.trim(),
						kind: input.kind,
						value:
							input.kind === "tags" || input.kind === "list"
								? itemsFromInput(current, input.kind === "tags")
								: current,
					};
					break;
				case "item":
					edit = { type: "set-item", key: input.key, index: input.index, value: current };
					break;
				case "rename":
					edit = { type: "rename", key: input.key, newKey: current.trim() };
					break;
				case "append":
					edit = { type: "append-items", key: input.key, items: itemsFromInput(current, entry!.kind === "tags") };
					break;
				case "scalar":
					edit =
						current === scalarInput(entry!)
							? null
							: {
									type: "set",
									key: input.key,
									value:
										kind === "datetime"
											? mergeFrontmatterDatetimeInput(String(entry!.value), current)
											: current,
								};
					break;
			}
		}
		if (!onApply(edit)) (native ?? formRef.current?.querySelector<HTMLElement>(FORM_FOCUS))?.focus();
	}

	const submitLabel = isAdd
		? t("frontmatterConfirmAdd")
		: removing
			? t("frontmatterConfirmRemoveButton")
			: t("frontmatterApply");
	return (
		<form
			data-editor-frontmatter-pending=""
			data-editor-frontmatter-add-form={isAdd ? "" : undefined}
			data-editor-frontmatter-append-form={input.mode === "append" ? "" : undefined}
			data-editor-frontmatter-row={isAdd ? "" : undefined}
			noValidate
			onKeyDown={(event) => {
				if (
					isAdd &&
					event.key === "Enter" &&
					!event.nativeEvent.isComposing &&
					(event.target as HTMLElement).hasAttribute("data-editor-frontmatter-add-name")
				) {
					event.preventDefault();
					formRef.current
						?.querySelector<HTMLElement>(
							"[data-editor-frontmatter-controls] :is([data-editor-frontmatter-input], [data-editor-frontmatter-native], [data-editor-frontmatter-check])",
						)
						?.focus();
					return;
				}
				if (event.key !== "Escape" || event.defaultPrevented || event.isPropagationStopped()) return;
				if (input.mode === "append" && keepDraft(event.nativeEvent)) return;
				// The dropdown owns Escape while open. Its close callback may
				// already have run for this event before it reaches the form.
				if (
					typeOpen.current ||
					typeEscape.current === event.nativeEvent ||
					!event.currentTarget.contains(event.target as Node)
				)
					return;
				event.preventDefault();
				onCancel();
			}}
			onSubmit={(event) => {
				event.preventDefault();
				apply();
			}}
			ref={formRef}
		>
			{isAdd ? (
				<div data-editor-frontmatter-key="">
					<Dropdown.Root<AddableKind>
						items={KINDS.map((value) => ({ value, label: t(LABELS[value]) }))}
						onOpenChange={(open, details) => {
							typeOpen.current = open;
							typeEscape.current = details.reason === "escape-key" ? details.event : null;
						}}
						onValueChange={(next) => next !== null && onInput({ ...input, kind: next })}
						value={input.kind}
					>
						<Dropdown.Trigger aria-label={t("frontmatterPropertyType")} density="compact">
							<FrontmatterFieldIcon kind={input.kind} />
						</Dropdown.Trigger>
						<Dropdown.Portal>
							<Dropdown.Positioner>
								<Dropdown.Popup>
									<Dropdown.List>
										{KINDS.map((option) => (
											<Dropdown.Item key={option} value={option}>
												<FrontmatterFieldIcon kind={option} />
												<Dropdown.ItemText>{t(LABELS[option])}</Dropdown.ItemText>
												<Dropdown.ItemIndicator />
											</Dropdown.Item>
										))}
									</Dropdown.List>
								</Dropdown.Popup>
							</Dropdown.Positioner>
						</Dropdown.Portal>
					</Dropdown.Root>
					<Input
						aria-label={t("frontmatterPropertyName")}
						autoComplete="off"
						className={styles.frontmatterInput}
						data-editor-frontmatter-add-name=""
						data-editor-frontmatter-input=""
						onValueChange={(name) => onInput({ ...input, name })}
						placeholder={t("frontmatterPropertyName")}
						value={input.name}
					/>
				</div>
			) : null}
			<div data-editor-frontmatter-controls="">
				{kind === "checkbox" ? (
					<Checkbox.Root
						aria-label={label}
						checked={value === "true"}
						data-editor-frontmatter-check=""
						onCheckedChange={(checked) => setValue(String(checked))}
					>
						<Checkbox.Indicator />
					</Checkbox.Root>
				) : type ? (
					<Field.Root className={styles.frontmatterField}>
						<Field.Control
							aria-label={label}
							className={styles.frontmatterNative}
							data-editor-frontmatter-native={type}
							defaultValue={value}
							key={type}
							onInput={(event) => {
								setInvalidNative(!event.currentTarget.validity.valid);
								setValue(event.currentTarget.value);
							}}
							ref={controlRef}
							step={type === "number" ? "any" : undefined}
							type={type}
						/>
					</Field.Root>
				) : (
					<Input
						aria-label={label}
						autoComplete="off"
						className={styles.frontmatterInput}
						data-editor-frontmatter-input={input.mode}
						onValueChange={setValue}
						placeholder={
							isAdd
								? t("frontmatterPropertyValue")
								: input.mode === "append"
									? t("frontmatterAddItemPlaceholder")
									: undefined
						}
						type="text"
						value={value}
					/>
				)}
				<IconButton
					aria-label={submitLabel}
					title={submitLabel}
					density="compact"
					hierarchy="tertiary"
					type="submit"
				>
					<CheckIcon />
				</IconButton>
				<IconButton
					data-editor-frontmatter-cancel=""
					aria-label={t("frontmatterCancel")}
					title={t("frontmatterCancel")}
					density="compact"
					hierarchy="tertiary"
					onClick={onCancel}
					type="button"
				>
					<CloseSmallIcon />
				</IconButton>
			</div>
			{errors.map((error) => (
				<p data-editor-frontmatter-error="" key={error} role="alert">
					{error}
				</p>
			))}
		</form>
	);
}

export function EditableFrontmatterProperties({
	markdown,
	parsed,
	writable,
	disabled,
	registryKinds,
	renderActions,
	...actions
}: PropertyActions & {
	readonly markdown: string;
	readonly parsed: ParsedFrontmatter | null;
	readonly writable: boolean;
	readonly disabled?: boolean;
	readonly registryKinds?: Readonly<Record<string, FrontmatterFieldKind>>;
	readonly renderActions?: (entry: EditableFrontmatterEntry) => React.ReactNode;
}) {
	const { t, pending, onBegin } = actions;
	const model = useMemo(() => parseEditableFrontmatter(markdown, registryKinds), [markdown, registryKinds]);
	const rootRef = useRef<HTMLElement>(null);
	const returnTo = useRef<HTMLElement | null>(null);
	const blocked = pending !== null || disabled === true;
	const [collapsed, setCollapsed] = useState(false);

	useLayoutEffect(() => {
		if (blocked || !returnTo.current) return;
		const trigger = returnTo.current;
		returnTo.current = null;
		if (trigger.isConnected) trigger.focus();
		else rootRef.current?.querySelector<HTMLElement>("[data-editor-frontmatter-add]")?.focus();
	}, [blocked]);

	if (!writable && !pending) return parsed ? <FrontmatterProperties frontmatter={parsed} /> : null;
	if (model.complex) {
		return (
			<section aria-label={t("frontmatterLabel")}>
				{parsed ? <FrontmatterProperties frontmatter={parsed} /> : null}
				<p data-editor-frontmatter-notice="" role="note">
					{model.reason === "toml" ? t("frontmatterTomlNotice") : t("frontmatterComplexNotice")}
				</p>
			</section>
		);
	}

	const begin = (trigger: HTMLElement, input: PropertyInput) => {
		returnTo.current = trigger;
		onBegin(input);
	};
	return (
		<section
			aria-label={t("frontmatterLabel")}
			data-editor-frontmatter={model.format}
			data-editor-frontmatter-structured=""
			ref={rootRef}
		>
			<div className={styles.propertyHeader}>
				{model.entries.length === 0 ? (
					<span>{t("frontmatterLabel")}</span>
				) : (
					<Button
						aria-expanded={!collapsed}
						data-editor-property-toggle=""
						density="compact"
						hierarchy="tertiary"
						disabled={blocked}
						onClick={() => setCollapsed((v) => !v)}
					>
						{collapsed ? <ExpandMoreIcon /> : <ExpandLessIcon />}
						{t("frontmatterLabel")}
					</Button>
				)}
				<IconButton
					data-editor-frontmatter-add=""
					aria-label={t("frontmatterAddProperty")}
					title={t("frontmatterAddProperty")}
					density="compact"
					disabled={blocked}
					hierarchy="tertiary"
					onClick={(event) => {
						setCollapsed(false);
						begin(event.currentTarget, { mode: "add", name: "", kind: "text", values: {} });
					}}
					type="button"
				>
					<AddIcon />
				</IconButton>
			</div>
			{(!collapsed || model.entries.length === 0) && (
				<>
					{model.entries.length ? (
						<dl data-editor-frontmatter-fields="">
							{model.entries.map((entry) => {
								const editLabel = Array.isArray(entry.value)
									? t("frontmatterAddItem", entry.key)
									: t("frontmatterEditValue", entry.key);
								const editValue = (trigger: HTMLElement) =>
									begin(
										trigger,
										Array.isArray(entry.value)
											? { mode: "append", key: entry.key, value: "" }
											: { mode: "scalar", key: entry.key, value: scalarInput(entry) },
									);
								const rowPending =
									pending && pending.mode !== "add" && pending.key === entry.key ? pending : null;
								return (
									<div data-editor-frontmatter-row="" key={entry.key}>
										<dt
											data-editor-frontmatter-key=""
											data-editing-key={rowPending?.mode === "rename" ? "" : undefined}
										>
											{entry.valueEditable ? (
												<IconButton
													title={editLabel}
													aria-label={t(
														"frontmatterOpenField",
														entry.key,
														entry.kind === "link" ? t("frontmatterTypeLink") : t(LABELS[entry.kind]),
													)}
													data-editor-frontmatter-icon={entry.key}
													density="compact"
													hierarchy="tertiary"
													disabled={blocked}
													onClick={(event) => editValue(event.currentTarget)}
												>
													<FrontmatterFieldIcon kind={entry.kind} />
												</IconButton>
											) : (
												<span data-editor-frontmatter-icon="">
													<FrontmatterFieldIcon kind={entry.kind} />
												</span>
											)}
											<Button
												title={t("frontmatterRenameProperty", entry.key)}
												aria-label={t("frontmatterRenameProperty", entry.key)}
												className={styles.frontmatterKey}
												data-editor-frontmatter-label=""
												data-editor-frontmatter-rename={entry.key}
												density="compact"
												disabled={blocked}
												hierarchy="tertiary"
												onClick={(event) =>
													begin(event.currentTarget, { mode: "rename", key: entry.key, value: entry.key })
												}
												type="button"
											>
												{entry.key}
											</Button>
											{rowPending?.mode === "rename" && (
												<PendingForm {...actions} entry={entry} input={rowPending} />
											)}
										</dt>
										<dd
											data-editor-frontmatter-value=""
											data-editing-value={rowPending?.mode === "scalar" ? "" : undefined}
										>
											{Array.isArray(entry.value) && entry.valueEditable ? (
												<div data-editor-frontmatter-pills="">
													{entry.value.map((item, index) => {
														const editing = rowPending?.mode === "item" && rowPending.index === index;
														return (
															<div
																key={`${index}-${item}`}
																data-editor-frontmatter-item=""
																data-editing-item={editing ? "" : undefined}
															>
																<Button
																	aria-label={t("frontmatterEditItem", index + 1, entry.key)}
																	data-editor-frontmatter-item-text=""
																	data-editor-frontmatter-item-index={index}
																	className={styles.propertyValue}
																	density="compact"
																	disabled={blocked || /[\r\n]/.test(item)}
																	hierarchy="tertiary"
																	onClick={(event) =>
																		begin(event.currentTarget, {
																			mode: "item",
																			key: entry.key,
																			index,
																			value: item,
																		})
																	}
																	type="button"
																>
																	<span data-editor-frontmatter-pill="">
																		{item || t("frontmatterEmptyItem")}
																	</span>
																</Button>
																{editing && (
																	<PendingForm {...actions} entry={entry} input={rowPending} />
																)}
															</div>
														);
													})}
													<IconButton
														aria-label={editLabel}
														title={editLabel}
														data-editor-frontmatter-edit={entry.key}
														density="compact"
														hierarchy="tertiary"
														disabled={blocked}
														hidden={rowPending?.mode === "append"}
														onClick={(event) => editValue(event.currentTarget)}
													>
														<AddIcon />
													</IconButton>
													{rowPending?.mode === "append" && (
														<PendingForm {...actions} entry={entry} input={rowPending} />
													)}
												</div>
											) : !entry.valueEditable ? (
												<>
													{renderFrontmatterEntryValue(entry)}
													<span data-editor-frontmatter-notice="">{t("frontmatterRawValue")}</span>
												</>
											) : entry.kind === "link" ? (
												<a
													data-editor-frontmatter-edit={entry.key}
													data-editor-frontmatter-link=""
													href={String(entry.value)}
													rel="noopener noreferrer"
													target="_blank"
													title={t("frontmatterLinkHint")}
													aria-disabled={blocked}
													onClick={(event) => {
														if (
															!blocked &&
															(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
														)
															return;
														event.preventDefault();
														if (!blocked) editValue(event.currentTarget);
													}}
												>
													{entry.value}
												</a>
											) : (
												<Button
													aria-label={editLabel}
													title={editLabel}
													className={styles.propertyValue}
													data-editor-frontmatter-edit={entry.key}
													density="compact"
													hierarchy="tertiary"
													disabled={blocked}
													onClick={(event) => editValue(event.currentTarget)}
												>
													{entry.kind === "checkbox"
														? String(entry.value).toLowerCase() === "true"
															? t("frontmatterChecked")
															: t("frontmatterUnchecked")
														: renderFrontmatterEntryValue(entry)}
												</Button>
											)}
											{rowPending?.mode === "scalar" ? (
												<PendingForm {...actions} entry={entry} input={rowPending} />
											) : null}
											{!pending && renderActions?.(entry)}
										</dd>
									</div>
								);
							})}
						</dl>
					) : null}
					{pending?.mode === "add" && <PendingForm {...actions} input={pending} />}
				</>
			)}
		</section>
	);
}
