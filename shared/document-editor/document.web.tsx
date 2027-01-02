import type { EditorView } from "@codemirror/view";
import { Button, Field, Input, SegmentedControl, Stack, TextArea } from "@earendil-works/elanor-react";
import { type TextAnchor, ThingPlace, type Translator, uuidv7, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	COMMENT_MAX,
	COMMENTS_MAX,
	type DocumentId,
	DocumentKind,
	DocumentText,
} from "@earendil-works/pi-roam/v1/markdown-documents";
import {
	type Access,
	ErrorLine,
	NotAvailable,
	RowNote,
	useAction,
	useCollabText,
	useErrorText,
	useHeld,
	useTargetNames,
	useThing,
} from "@earendil-works/pi-roam/v1/web";
import {
	type CSSProperties,
	type ReactNode,
	useCallback,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { keepDraft } from "../draft-keys/draft-keys.ts";
import { LoadingStatus } from "../loading-status/loading-status.tsx";
import { parseMarkdownFrontmatter } from "../markdown-properties/frontmatter.ts";
import { EditableFrontmatterProperties, type PropertyInput } from "../markdown-properties/frontmatter-properties.tsx";
import type { propertyLabels } from "../markdown-properties/messages.ts";
import { mayShareExcerpt, selectedExcerpt } from "../markdown-source/share-context.ts";
import { usePaneCloseProtection } from "../pane-close/protection.ts";
import type { sendLabels } from "../send-to-agent/messages.ts";
import { type SendTarget, SendToAgent } from "../send-to-agent/send-to-agent.tsx";
import type { CollabBinding, TextSession } from "./collab.web.ts";
import styles from "./document.module.css";
import type { documentLabels } from "./messages.ts";
import { documentPropertyChange, documentPropertyIssue, propertyPrefixOf } from "./property-change.ts";

export type DocumentMode = "source" | "live" | "reading";
export interface DocumentSurfaceProps {
	readonly binding: CollabBinding;
	readonly initialValue: string;
	readonly markdown: string;
	readonly label: string;
	readonly writable: boolean;
	readonly live: boolean;
	readonly propertyLines: number;
	readonly flush: () => void;
}

type Labels = Translator<string, typeof propertyLabels> &
	((key: keyof typeof documentLabels | keyof typeof sendLabels) => string);
type Reader = Access<typeof DocumentKind.contract, "read">;
const EMPTY_READ = [] as const;
const HOME = ["workspace"] as const;

export interface DocumentPaneBinding {
	readonly part: string;
	readonly key: string;
	readonly sendTarget: SendTarget;
	readonly onGuardChange: (guard: (() => boolean) | undefined) => void;
}

interface Props {
	readonly workspace: WorkspaceId;
	readonly thing: DocumentId;
	readonly t: Labels;
	readonly defaultMode: DocumentMode;
	readonly fontSize: number;
	readonly renderSurface: (props: DocumentSurfaceProps) => ReactNode;
	readonly renderReading?: ((markdown: string) => ReactNode) | undefined;
	readonly pane?: DocumentPaneBinding | undefined;
	readonly onGuardChange?: (guard: (() => boolean) | undefined) => void;
}

export function DocumentThingEditor(props: Props) {
	const { workspace, thing, t } = props;
	const hold = useThing(DocumentKind, workspace, thing, EMPTY_READ);
	const { things } = useTargetNames({ things: [thing], at: workspace });
	const held = hold.kind === "ready" ? hold.held : undefined;
	const read = held?.can.read;
	const collab = useCollabText(DocumentText, read, held?.can.write);
	// Native sends are admitted only through the document’s home. A document from above
	// can be readable in this pane even when its home does not admit the person.
	const homeHold = useHeld(ThingPlace, read ? { thing } : undefined, HOME);
	const place = homeHold.kind === "ready" ? homeHold.held.data.workspace : undefined;
	const elsewhere = place && place !== workspace ? place : undefined;
	const homeDocument = useThing(DocumentKind, elsewhere || workspace, elsewhere ? thing : undefined, EMPTY_READ);
	const commentRead = elsewhere
		? homeDocument.kind === "ready"
			? homeDocument.held.can.read
			: undefined
		: place === workspace
			? read
			: undefined;
	const errorText = useErrorText();
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "loading" || collab.kind === "loading") return <LoadingStatus label={t("documentLoading")} />;
	if (collab.kind === "failed") return <ErrorLine text={errorText(collab.error)} />;
	if (collab.kind !== "open" || !read) return <NotAvailable />;
	return (
		<OpenDocument
			key={thing}
			{...props}
			name={things.get(thing)?.name ?? t("documentName")}
			read={read}
			commentRead={commentRead}
			session={collab.session}
			writable={collab.writable}
		/>
	);
}

function OpenDocument({
	t,
	thing,
	name,
	read,
	commentRead,
	session,
	writable,
	defaultMode,
	fontSize,
	renderSurface,
	renderReading,
	pane,
	onGuardChange: onProviderGuardChange,
}: Props & {
	readonly name: string;
	readonly read: Reader;
	readonly commentRead: Reader | undefined;
	readonly session: TextSession;
	readonly writable: boolean;
}) {
	const [chosenMode, setMode] = useState<DocumentMode>();
	const mode = chosenMode ?? defaultMode;
	const [refusal, setRefusal] = useState<{ error: unknown }>();
	const [hasSelection, setSelection] = useState(false);
	const [property, setProperty] = useState<{ input: PropertyInput; prefix: string }>();
	const [propertyError, setPropertyError] = useState<string>();
	const [comment, setComment] = useState<{ anchor: TextAnchor; quote: string; text: string; requestId: string }>();
	const [commentSent, setCommentSent] = useState(false);
	const [previewOpen, setPreviewOpen] = useState(false);
	const inputRef = useRef<HTMLTextAreaElement>(null);

	const view = useRef<EditorView | undefined>(undefined);
	const [seed, setSeed] = useState(() => ({ session, markdown: session.text.toString() }));
	if (seed.session !== session) setSeed({ session, markdown: session.text.toString() });
	const subscribe = useCallback((changed: () => void) => session.follow(changed), [session]);
	const text = useCallback(() => session.text.toString(), [session]);
	const pendingEdit = useCallback(() => session.pending, [session]);
	const documentText = useCallback(() => session.text, [session]);
	const doc = useSyncExternalStore(subscribe, documentText);
	const markdown = useMemo(() => doc.toString(), [doc]);
	const pending = useSyncExternalStore(subscribe, pendingEdit);
	const parsed = useMemo(() => parseMarkdownFrontmatter(markdown), [markdown]);
	const sendAction = useAction();
	const errorText = useErrorText();
	const propertyOpen = property !== undefined;
	const propertyIssue = property && documentPropertyIssue(markdown, property.prefix, writable);
	const blocked = pending || propertyOpen || comment !== undefined || previewOpen || sendAction.pending;
	const cancelProperty = () => {
		setProperty(undefined);
		setPropertyError(undefined);
	};
	const blockClose = useCallback(
		() => Boolean(blocked || session.pending || view.current?.root.activeElement?.closest("[data-table-editor]")),
		[blocked, session],
	);
	usePaneCloseProtection(pane?.part ?? "", pane?.key, blockClose);
	const onGuardChange = pane?.onGuardChange;
	useLayoutEffect(() => {
		onGuardChange?.(blockClose);
		onProviderGuardChange?.(blockClose);
		return () => {
			onGuardChange?.(undefined);
			onProviderGuardChange?.(undefined);
		};
	}, [blockClose, onGuardChange, onProviderGuardChange]);
	const currentRead = useRef<Reader | undefined>(undefined);
	const currentCommentRead = useRef<Reader | undefined>(undefined);
	useLayoutEffect(() => {
		currentRead.current = read;
		currentCommentRead.current = commentRead;
		return () => {
			currentRead.current = undefined;
			currentCommentRead.current = undefined;
		};
	}, [commentRead, read]);
	const onView = useCallback((next: EditorView | undefined) => {
		view.current = next;
	}, []);
	const onRefused = useCallback((error?: unknown) => setRefusal(error === undefined ? undefined : { error }), []);
	const binding = useMemo<CollabBinding>(
		() => ({ session, agentLabel: t("documentAgent"), onView, onRefused, onSelection: setSelection }),
		[session, onRefused, onView, t],
	);
	const flush = () => {
		void session.flush().catch(onRefused);
	};
	const modes: readonly DocumentMode[] = renderReading ? ["live", "source", "reading"] : ["live", "source"];
	const labels = { live: t("documentLive"), source: t("documentSource"), reading: t("documentReading") };
	const commentOpen = comment !== undefined;
	useLayoutEffect(() => {
		if (commentOpen) inputRef.current?.focus();
	}, [commentOpen]);
	const closeComment = () => {
		if (sendAction.pending) return;
		setComment(undefined);
		view.current?.focus();
	};
	const selection = () => view.current?.state.selection.main;

	return (
		<section
			className={styles.document}
			aria-label={name}
			data-collab-document={thing}
			style={{ "--editor-font-size": `${fontSize}px` } as CSSProperties}
		>
			<Stack
				className={styles.tools}
				direction="row"
				align="center"
				wrap="wrap"
				gap="small"
				data-document-toolbar=""
			>
				<SegmentedControl.Root<DocumentMode>
					aria-label={t("documentMode")}
					density="compact"
					value={[mode]}
					onValueChange={([next]) => {
						if (next && !propertyOpen && !commentOpen) setMode(next);
					}}
				>
					{modes.map((item) => (
						<SegmentedControl.Item
							key={item}
							value={item}
							data-document-mode={item}
							disabled={propertyOpen || commentOpen}
						>
							{labels[item]}
						</SegmentedControl.Item>
					))}
				</SegmentedControl.Root>
				{!writable && <RowNote>{t("documentReadOnly")}</RowNote>}
				<Stack className={styles.actions} direction="row" wrap="wrap" align="center" gap="xSmall">
					<Button
						type="button"
						density="compact"
						hierarchy="tertiary"
						disabled={!commentRead || mode === "reading" || !hasSelection || commentOpen}
						onClick={() => {
							const range = selection();
							if (!range || range.empty || range.to > session.text.length || COMMENTS_MAX < 1) return;
							setCommentSent(false);
							setComment({
								anchor: session.anchor(range.from, range.to),
								quote: session.text
									.sliceString(range.from, Math.min(range.to, range.from + 2000))
									.toWellFormed(),
								text: "",
								requestId: uuidv7(),
							});
						}}
					>
						{t("documentComment")}
					</Button>
					{pane && (
						<SendToAgent
							compact
							target={pane.sendTarget}
							t={t}
							source={`${t("documentName")}: ${name} (${thing})`}
							onPreviewChange={setPreviewOpen}
							context={() => {
								const state = view.current?.state;
								if (mode === "reading" || !state) return "";
								const { from, to } = state.selection.main;
								const excerpt = selectedExcerpt(state.doc, from, to);
								return excerpt && mayShareExcerpt(name, excerpt.text) ? excerpt.text : "";
							}}
							guard={{ authorize: () => currentRead.current !== undefined, denied: t("documentAccessChanged") }}
						/>
					)}
				</Stack>
			</Stack>
			{commentSent && (
				<output className={styles.tools}>
					<RowNote>{t("documentCommentSent")}</RowNote>
				</output>
			)}
			{comment && (
				<form
					className={styles.tools}
					onSubmit={(event) => {
						event.preventDefault();
						const value = comment.text.trim();
						if (sendAction.pending || !value || [...value].length > COMMENT_MAX) return;
						void sendAction
							.run(async (ctx) => {
								await session.flush();
								const committed = session.committedRangeOf(comment.anchor);
								if (committed.kind !== "range") throw new Error(t("documentCommentMoved"));
								const sender = currentCommentRead.current;
								if (!sender) throw new Error(t("documentAccessChanged"));
								if (ctx.abortSignal?.aborted) return false;
								await sender.send(
									{ comments: [{ anchor: committed.anchor, text: value }], requestId: comment.requestId },
									ctx,
								);
								return true;
							})
							.then((result) => {
								if (result.kind !== "done" || !result.value) return;
								setComment(undefined);
								setCommentSent(true);
								view.current?.focus();
							});
					}}
				>
					<Stack gap="small">
						<blockquote className={styles.quote}>{comment.quote}</blockquote>
						<TextArea
							aria-label={t("documentCommentLabel")}
							ref={inputRef}
							value={comment.text}
							maxLength={COMMENT_MAX * 2}
							onChange={(event) => setComment({ ...comment, text: event.currentTarget.value })}
						/>
						<Stack direction="row" gap="small" wrap="wrap">
							<Button
								type="submit"
								density="compact"
								pending={sendAction.pending}
								disabled={!comment.text.trim() || [...comment.text.trim()].length > COMMENT_MAX}
							>
								{t("documentCommentSend")}
							</Button>
							<Button
								type="button"
								density="compact"
								hierarchy="tertiary"
								disabled={sendAction.pending}
								onClick={closeComment}
							>
								{t("documentCommentCancel")}
							</Button>
						</Stack>
						<ErrorLine text={sendAction.error} />
					</Stack>
				</form>
			)}
			{property && propertyIssue && (
				<PropertyRecovery
					input={property.input}
					message={t(propertyIssue === "stale" ? "documentPropertyMoved" : "documentPropertyReadOnly")}
					onCancel={() => {
						cancelProperty();
						if (mode !== "reading") view.current?.focus();
					}}
					t={t}
				/>
			)}
			{mode !== "source" && (
				<EditableFrontmatterProperties
					t={t}
					markdown={parsed?.rawBlock ?? (/^(---|\+\+\+)/.test(markdown) ? markdown : "")}
					parsed={parsed}
					writable={writable}
					pending={property && !propertyIssue ? property.input : null}
					disabled={propertyIssue !== undefined}
					errors={propertyError ? [propertyError] : []}
					onBegin={(input) => {
						setPropertyError(undefined);
						setProperty({ input, prefix: propertyPrefixOf(text()) });
					}}
					onInput={(input) => {
						setPropertyError(undefined);
						setProperty((before) => (before ? { ...before, input } : before));
					}}
					onCancel={cancelProperty}
					onInvalid={() => setPropertyError(t("frontmatterInvalidNative"))}
					onApply={(edit) => {
						const editor = view.current;
						const source = text();
						if (
							!editor ||
							editor.state.readOnly ||
							!property ||
							documentPropertyIssue(source, property.prefix, writable)
						)
							return false;
						if (edit) {
							const result = documentPropertyChange(source, property.prefix, edit);
							if (result.kind === "stale" || result.kind === "invalid") {
								setPropertyError(t("frontmatterInvalidNative"));
								return false;
							}
							if (result.kind === "change")
								editor.dispatch({ changes: result.changes, filter: false, userEvent: "input" });
						}
						cancelProperty();
						return true;
					}}
				/>
			)}
			<div className={styles.surface} hidden={mode === "reading"}>
				{renderSurface({
					binding,
					initialValue: seed.session === session ? seed.markdown : markdown,
					markdown,
					label: name,
					writable,
					live: mode === "live",
					propertyLines: mode === "live" ? (parsed?.endLine ?? 0) : 0,
					flush,
				})}
			</div>
			{mode === "reading" && renderReading && (
				<div className={styles.reading}>{renderReading(parsed?.body ?? markdown)}</div>
			)}
			{refusal !== undefined && <ErrorLine text={errorText(refusal.error)} />}
		</section>
	);
}

/** Outside the saved property list: the row it was editing may no longer exist. */
function PropertyRecovery({
	input,
	message,
	onCancel,
	t,
}: {
	readonly input: PropertyInput;
	readonly message: string;
	readonly onCancel: () => void;
	readonly t: Labels;
}) {
	const draft = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		const field = draft.current;
		// Recover focus if removing the inline form left it on the page body. Do not steal focus from settings.
		if (field && field.ownerDocument.activeElement === field.ownerDocument.body) field.focus();
	}, []);
	const key = input.mode === "add" ? input.name : input.key;
	const value =
		input.mode === "add" ? (input.values[input.kind] ?? (input.kind === "checkbox" ? "false" : "")) : input.value;
	return (
		<form
			aria-label={t("documentPropertyDraft")}
			className={styles.tools}
			data-document-property-recovery=""
			onSubmit={(event) => event.preventDefault()}
			onKeyDown={(event) => {
				if (event.key !== "Escape" || event.defaultPrevented || keepDraft(event.nativeEvent)) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<Stack gap="small">
				<ErrorLine text={message} />
				<Field.Root>
					<Field.Label>{t("frontmatterPropertyName")}</Field.Label>
					<Input readOnly value={key} />
				</Field.Root>
				<Field.Root>
					<Field.Label>
						{input.mode === "rename" ? t("documentPropertyDraftNewName") : t("frontmatterPropertyValue")}
					</Field.Label>
					<Input readOnly ref={draft} value={value} />
				</Field.Root>
				<Stack direction="row" gap="small" wrap="wrap">
					<Button density="compact" type="button" disabled>
						{t("frontmatterApply")}
					</Button>
					<Button density="compact" type="button" hierarchy="tertiary" onClick={onCancel}>
						{t("frontmatterCancel")}
					</Button>
				</Stack>
			</Stack>
		</form>
	);
}
