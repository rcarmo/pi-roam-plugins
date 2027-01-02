import { Button, Stack, TextArea } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ErrorLine, NotAvailable, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import {
	type ClipboardEvent,
	type KeyboardEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { NavigationHint } from "../../shared/navigation-controls/zoom-strip.tsx";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { DesignCanvas } from "./canvas.web.tsx";
import { PUCK_PANE, type Saved, type Snapshot } from "./contract.ts";
import { renderHtml } from "./export.ts";
import { messages } from "./messages.ts";
import {
	apply,
	type Block,
	type Design,
	decode,
	encode,
	isContainer,
	lookup,
	type Operation,
	type Pick,
} from "./model.ts";
import { freshId, Inspector, InspectorDrafts, LayerTree, Palette } from "./panels.web.tsx";
import styles from "./puck.module.css";
import { identity, type Spot } from "./spot.ts";
import { MAX_SVG, safeSvg } from "./svg.ts";

export type DesignIO = {
	read: (ctx: Context) => Promise<{ snapshot: Snapshot; writable: boolean }>;
	save: (content: string, revision: string, ctx: Context) => Promise<Saved>;
};
export type CopySource = { read: DesignIO["read"]; content: string; savedRevision: string };
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const HISTORY_FRAMES = 32;
type Timeline = { all: Design[]; at: number };

const HandMark = () => (
	<svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
		<path
			d="M6 11V5a1 1 0 0 1 2 0v4-6a1 1 0 0 1 2 0v6-5a1 1 0 0 1 2 0v5-3a1 1 0 0 1 2 0v4-2a1 1 0 0 1 2 0v5a4 4 0 0 1-4 4H9l-5-5a1 1 0 0 1 1.4-1.4L6 11Z"
			stroke="currentColor"
			strokeLinejoin="round"
			strokeLinecap="round"
		/>
	</svg>
);

function download(content: string, name: string, type: string) {
	const url = URL.createObjectURL(new Blob([content], { type }));
	const a = document.createElement("a");
	a.href = url;
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const protectedElement = (target: EventTarget | null) =>
	target instanceof HTMLElement &&
	(target.isContentEditable || target.closest("input,textarea,select,[role=combobox],[role=menuitem]"));

export function DesignEditor({
	spot,
	io,
	sendTarget,
	closeKey,
	header,
	mainGuard,
	live,
	connected = true,
	unavailable,
}: {
	spot: Spot;
	io: DesignIO;
	sendTarget?: SendTarget;
	closeKey?: string;
	header?: (copy?: CopySource) => ReactNode;
	mainGuard?: (guard: () => boolean) => void;
	live?: Snapshot;
	connected?: boolean;
	unavailable?: boolean;
}) {
	const { t } = useMessages(messages);
	const shown = usePaneShown();
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const [encodedBase, setEncodedBase] = useState("");
	const [history, setHistory] = useState<Timeline>();
	const [readable, setReadable] = useState(false);
	const [writable, setWritable] = useState(false);
	const [failed, setFailed] = useState<string>();
	const [error, setError] = useState<string>();
	const [changed, setChanged] = useState(false);
	const [saving, setSaving] = useState(false);
	const [review, setReview] = useState(false);
	const [reload, askReload] = useState(false);
	const [pulling, setPulling] = useState(false);
	const pull = useRef<symbol | undefined>(undefined);
	const generation = useRef(0);
	const fields = useRef(new Map<string, string>());
	const dragging = useRef(false);
	const hasPending = useCallback(() => dragging.current || fields.current.size > 0, []);
	const [pendingFields, setPendingFields] = useState(false);
	const [pendingDrag, setPendingDrag] = useState(false);
	const [fieldEpoch, resetFields] = useState(0);
	const inspectorDrafts = useMemo(
		() => ({
			get: (key: string) => fields.current.get(key),
			set: (key: string, value: string | undefined) => {
				if (fields.current.get(key) === value) return;
				if (value === undefined) fields.current.delete(key);
				else fields.current.set(key, value);
				generation.current += 1;
				setPendingFields(fields.current.size > 0);
			},
		}),
		[],
	);
	const markDrag = useCallback((active: boolean) => {
		if (active) generation.current += 1;
		dragging.current = active;
		setPendingDrag(active);
	}, []);
	const pending = pendingFields || pendingDrag;
	function discardFields() {
		fields.current.clear();
		generation.current += 1;
		setPendingFields(false);
		resetFields((epoch) => epoch + 1);
	}
	const [mode, setMode] = useState<"select" | "pan" | "preview">("select");
	const [drawer, setDrawer] = useState<"layers" | "inspector">();
	const [showPalette, setPalette] = useState(false);
	const [paste, setPaste] = useState<string>();
	const [pick, choose] = useState<Pick | undefined>(
		spot.board ? { board: spot.board, ...(spot.node ? { node: spot.node } : {}) } : undefined,
	);
	const file = useRef<HTMLInputElement>(null);
	const viewport = useRef<HTMLDivElement>(null);
	const drawerButtons = useRef<{ layers?: HTMLButtonElement; inspector?: HTMLButtonElement }>({});
	const action = useAction();
	const design = history?.all[history.at];
	const selected = useMemo(() => {
		const board = design?.artboards.find((b) => b.id === pick?.board) ?? design?.artboards[0];
		if (!board) return undefined;
		const node = pick?.node && lookup(board.data.content, pick.node)?.node;
		return { board: board.id, ...(node ? { node: node.props.id } : {}) };
	}, [design, pick]);
	const serialized = useMemo(() => (design ? encode(design) : ""), [design]);
	const dirty = Boolean(design && serialized !== encodedBase);
	const guarded = useRef(false);
	guarded.current = dirty || saving || changed || review || reload || paste !== undefined;
	const checkGuard = useMemo(() => () => guarded.current || hasPending(), [hasPending]);
	usePaneCloseProtection(PUCK_PANE, closeKey, checkGuard);
	useEffect(() => {
		mainGuard?.(checkGuard);
		return () => mainGuard?.(() => false);
	}, [mainGuard, checkGuard]);
	const authorized = connected && readable;
	const latest = useRef({ io, snapshot, dirty, saving, changed, writable: authorized && writable, design });
	latest.current = { io, snapshot, dirty, saving, changed, writable: authorized && writable, design };
	useLayoutEffect(() => {
		if (connected) return;
		generation.current += 1;
		setReadable(false);
		setWritable(false);
	}, [connected]);
	const intake = useCallback((incoming: Snapshot) => {
		const parsed = decode(incoming.content);
		setSnapshot(incoming);
		setEncodedBase(encode(parsed));
		setHistory({ all: [parsed], at: 0 });
		setChanged(false);
	}, []);
	const liveRevision = live?.revision;
	useEffect(() => {
		if (!shown || !connected) return;
		const controller = new AbortController();
		const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
		let active = false;
		async function refresh() {
			if (controller.signal.aborted || active || latest.current.saving) return;
			active = true;
			const prior = latest.current.snapshot?.revision;
			try {
				const read = await latest.current.io.read(ctx);
				if (controller.signal.aborted || latest.current.saving || prior !== latest.current.snapshot?.revision)
					return;
				const previous = latest.current.snapshot;
				if (!previous) intake(read.snapshot);
				else if (read.snapshot.revision !== previous.revision) {
					if (latest.current.dirty || latest.current.changed || hasPending()) setChanged(true);
					else intake(read.snapshot);
				}
				setReadable(true);
				setWritable(read.writable);
				setFailed(undefined);
			} catch (error) {
				if (controller.signal.aborted) return;
				setReadable(false);
				setWritable(false);
				setFailed(message(error));
			} finally {
				active = false;
			}
		}
		void refresh();
		const timer = setInterval(
			() => {
				void refresh();
			},
			liveRevision ? 2500 : 3500,
		);
		return () => {
			controller.abort();
			clearInterval(timer);
		};
	}, [shown, liveRevision, intake, connected, hasPending]);
	useEffect(() => {
		const el = viewport.current;
		if (!el || !readable) return;
		const resize = new ResizeObserver((entries) => {
			const focused = document.activeElement?.closest<HTMLElement>("[data-puck-panel]");
			if (focused && el.contains(focused) && (entries[0]?.contentRect.width ?? 0) <= 832) {
				const panel = focused.dataset.puckPanel;
				if (panel === "layers" || panel === "inspector") setDrawer(panel);
			}
		});
		resize.observe(el);
		return () => resize.disconnect();
	}, [readable]);
	function edit(op: Operation) {
		const current = latest.current;
		if (!current.writable || current.saving || !current.design) return false;
		try {
			const next = apply(current.design, [op]);
			const nextContent = encode(next);
			if (nextContent === encode(current.design)) return true;
			generation.current += 1;
			setHistory((previous) => {
				if (!previous) return { all: [next], at: 0 };
				const all = [...previous.all.slice(0, previous.at + 1), next].slice(-HISTORY_FRAMES);
				return { all, at: all.length - 1 };
			});
			latest.current.design = next;
			latest.current.dirty = nextContent !== encodedBase;
			guarded.current = true;
			setError(undefined);
			return true;
		} catch (error) {
			setError(message(error));
			return false;
		}
	}
	function undo(delta: number) {
		if (!latest.current.writable || latest.current.saving || hasPending()) return;
		generation.current += 1;
		setHistory((previous) =>
			previous ? { ...previous, at: Math.max(0, Math.min(previous.all.length - 1, previous.at + delta)) } : previous,
		);
	}
	async function save() {
		const current = latest.current;
		if (
			!current.snapshot ||
			!current.design ||
			!current.writable ||
			current.changed ||
			current.saving ||
			hasPending()
		)
			return;
		const content = encode(current.design);
		if (content === encodedBase) return;
		current.saving = true;
		guarded.current = true;
		setSaving(true);
		try {
			const saved = await action.run((ctx) => current.io.save(content, current.snapshot!.revision, ctx));
			if (saved.kind !== "done") return;
			if (saved.value.ok) {
				setSnapshot(saved.value.snapshot);
				setEncodedBase(content);
				setChanged(false);
			} else if (saved.value.reason === "stale" || saved.value.reason === "missing") setChanged(true);
			else setError("A save is already in progress. Try again after it completes.");
		} finally {
			setSaving(false);
		}
	}
	async function reloadDesign() {
		if (pull.current || hasPending()) return;
		const start = generation.current;
		const signal = Symbol("reload");
		pull.current = signal;
		setPulling(true);
		try {
			const pulled = await action.run((ctx) => latest.current.io.read(ctx));
			if (pull.current !== signal || pulled.kind !== "done") return;
			if (generation.current !== start || hasPending() || latest.current.saving) {
				setError(t("reloadInterrupted"));
				return;
			}
			intake(pulled.value.snapshot);
			setWritable(pulled.value.writable);
			setReadable(true);
			setError(undefined);
			askReload(false);
		} finally {
			if (pull.current === signal) {
				pull.current = undefined;
				setPulling(false);
			}
		}
	}
	function cancelReload() {
		pull.current = undefined;
		setPulling(false);
		askReload(false);
	}
	const selectedBoard = design?.artboards.find((item) => item.id === selected?.board);
	const selectedLayer =
		selected?.node && selectedBoard ? lookup(selectedBoard.data.content, selected.node) : undefined;
	function insert(block: Block, svg?: string) {
		if (!selectedBoard) return;
		const id = freshId("layer");
		const parent =
			selectedLayer && isContainer(selectedLayer.node.type) && !selectedLayer.node.props.locked
				? selectedLayer.node.props.id
				: selectedLayer?.parent?.props.id;
		const patch = svg !== undefined ? { svg, name: "SVG artwork" } : undefined;
		edit({
			op: "add",
			board: selectedBoard.id,
			...(parent ? { parent } : {}),
			id,
			block,
			...(patch ? { patch } : {}),
		});
		choose({ board: selectedBoard.id, node: id });
	}
	function svgPaste(text: string) {
		try {
			insert("Svg", safeSvg(text));
			setPaste(undefined);
		} catch (error) {
			setError(message(error));
		}
	}
	function handlePaste(event: ClipboardEvent<HTMLElement>) {
		if (!writable || mode === "preview" || protectedElement(event.target)) return;
		const text = event.clipboardData.getData("image/svg+xml") || event.clipboardData.getData("text/plain");
		if (!/^\s*(?:<\?xml[^?]*\?>\s*)?<svg[\s>]/i.test(text)) return;
		event.preventDefault();
		svgPaste(text);
	}
	function keyboard(event: KeyboardEvent<HTMLElement>) {
		if (
			!shown ||
			event.defaultPrevented ||
			event.nativeEvent.isComposing ||
			event.altKey ||
			protectedElement(event.target)
		)
			return;
		const key = event.key.toLowerCase(),
			mod = event.ctrlKey || event.metaKey;
		if (mod && key === "s" && writable) void save();
		else if (mod && key === "z" && writable && mode !== "preview") undo(event.shiftKey ? 1 : -1);
		else if (mod && key === "y" && writable && mode !== "preview") undo(1);
		else if (!mod && key === "escape" && drawer) {
			const button = drawerButtons.current[drawer];
			setDrawer(undefined);
			button?.focus();
		} else if (
			!mod &&
			mode !== "preview" &&
			event.target instanceof Element &&
			event.target.closest("[data-puck-stage]")
		) {
			if (key === "v") setMode("select");
			else if (key === "h") setMode("pan");
			else if (writable && selected && selectedBoard) {
				if ((key === "delete" || key === "backspace") && selected.node)
					edit({ op: "remove", board: selected.board, node: selected.node });
				else if (/^arrow(up|down|left|right)$/.test(key)) {
					const before = selectedLayer?.node.props ?? selectedBoard;
					const parent = selectedLayer?.parent?.props;
					if (parent?.layout && parent.layout !== "free") return;
					const unit = event.shiftKey ? 10 : 1;
					const patch = {
						x: before.x + (key === "arrowleft" ? -unit : key === "arrowright" ? unit : 0),
						y: before.y + (key === "arrowup" ? -unit : key === "arrowdown" ? unit : 0),
					};
					edit(
						selected.node
							? { op: "set", board: selected.board, node: selected.node, patch }
							: { op: "set_board", board: selected.board, patch },
					);
				} else return;
			} else return;
		} else return;
		event.preventDefault();
		event.stopPropagation();
	}
	async function exportDesign(format: "json" | "html") {
		if (!design || !snapshot || !readable) return;
		await action.run(async (ctx) => {
			await latest.current.io.read(ctx);
			const name = (design.name || "design").replace(/[^\p{L}\p{N}_. -]/gu, "_").slice(0, 100);
			if (format === "json")
				download(dirty ? serialized : snapshot.content, `${name}.puck.json`, "application/json");
			else download(renderHtml(design), `${name}.html`, "text/html");
		});
	}
	const copy =
		snapshot && authorized && design
			? { read: io.read, content: dirty ? serialized : snapshot.content, savedRevision: snapshot.revision }
			: undefined;
	const reference = spot.kind === "file" ? t("shareFile", spot.machine, spot.path) : t("shareCanvas", spot.thing);
	const share =
		!dirty && !pending && !changed && !saving && snapshot && selected
			? [
					reference,
					t("shareRevision", snapshot.revision),
					t("shareBoard", selected.board),
					...(selected.node ? [t("shareNode", selected.node)] : []),
				].join("\n")
			: null;
	const editEnabled = authorized && writable && !saving && mode !== "preview";
	const properties = design ? { design, selected, edit, writable: editEnabled, onSelect: choose } : undefined;
	const command = (
		label: string,
		inside: ReactNode,
		run: () => void,
		pressed?: boolean,
		disabled?: boolean,
		keys?: string,
	) => (
		<NavigationHint label={label} keys={keys}>
			<Button
				aria-label={label}
				aria-pressed={pressed}
				hierarchy={pressed ? "primary" : "tertiary"}
				density="compact"
				disabled={disabled}
				onClick={run}
			>
				{inside}
			</Button>
		</NavigationHint>
	);
	return (
		<section
			aria-label={t("canvas")}
			className={styles.surface}
			data-puck-editor=""
			data-puck-target={spot.kind}
			onKeyDown={keyboard}
			onPaste={handlePaste}
		>
			{header?.(copy)}
			{failed && <ErrorLine text={failed} />}
			{(!connected || !readable) && !failed && !unavailable && <LoadingStatus label={t("loading")} />}
			{((!readable && failed) || unavailable) && <NotAvailable />}
			{authorized && design && properties && (
				<>
					<div
						className={styles.statusBar}
						data-puck-status={changed ? "conflict" : dirty || pending ? "dirty" : "saved"}
					>
						<output>
							{changed ? t("conflict") : !writable ? t("readOnly") : dirty || pending ? t("draft") : t("saved")}
						</output>
						<Stack direction="row" gap="xxSmall" align="center" wrap="wrap">
							{command(
								t("undo"),
								"↶",
								() => undo(-1),
								undefined,
								!writable || !(history && history.at > 0),
								"Mod+Z",
							)}
							{command(
								t("redo"),
								"↷",
								() => undo(1),
								undefined,
								!writable || !(history && history.at < history.all.length - 1),
								"Mod+Shift+Z",
							)}
							<Button
								hierarchy="tertiary"
								density="compact"
								onClick={() => setMode(mode === "preview" ? "select" : "preview")}
							>
								{mode === "preview" ? t("edit") : t("preview")}
							</Button>
							{sendTarget && (
								<SendToAgent
									key={`${identity(spot)}:${snapshot?.revision}:${selected?.board}:${selected?.node}`}
									target={sendTarget}
									compact
									t={t}
									source={t("canvas")}
									context={() => share}
									disabled={!share}
									captureOnPointerDown={false}
									onPreviewChange={setReview}
									guard={{
										denied: t("shareDenied"),
										authorize: async (ctx) => {
											if (
												!share ||
												!snapshot ||
												latest.current.dirty ||
												latest.current.saving ||
												hasPending()
											)
												return false;
											const version = generation.current;
											const saved = await latest.current.io.read(ctx);
											return (
												generation.current === version &&
												!latest.current.saving &&
												saved.snapshot.revision === snapshot.revision
											);
										},
									}}
								/>
							)}
							<Button
								hierarchy="secondary"
								density="compact"
								pending={saving}
								disabled={(!dirty && !pending) || !writable || changed}
								onClick={() => void save()}
							>
								{t("save")}
							</Button>
						</Stack>
					</div>
					{pendingFields && (
						<div className={styles.controls}>
							<span>{t("unfinishedFields")}</span>
							<Button
								hierarchy="tertiary"
								onMouseDown={(event) => event.preventDefault()}
								onClick={discardFields}
							>
								{t("discardFields")}
							</Button>
						</div>
					)}
					{changed && (
						<div className={styles.controls}>
							{reload ? (
								<>
									<span>{t("confirmReload")}</span>
									<Button
										semantic="negative"
										hierarchy="secondary"
										pending={pulling}
										onClick={() => void reloadDesign()}
									>
										{t("reload")}
									</Button>
									<Button hierarchy="tertiary" onClick={cancelReload}>
										{t("cancel")}
									</Button>
								</>
							) : (
								<Button hierarchy="tertiary" onClick={() => askReload(true)}>
									{t("reload")}
								</Button>
							)}
						</div>
					)}
					<ErrorLine text={error ?? action.error} />
					{paste !== undefined && (
						<div className={styles.pastePanel}>
							<TextArea
								aria-label={t("pasteSvg")}
								value={paste}
								rows={3}
								maxLength={MAX_SVG}
								onChange={(event) => setPaste(event.target.value)}
							/>
							<Button
								hierarchy="secondary"
								disabled={!paste.trim() || !editEnabled}
								onClick={() => svgPaste(paste)}
							>
								{t("pasteAction")}
							</Button>
							<Button hierarchy="tertiary" onClick={() => setPaste(undefined)}>
								{t("cancel")}
							</Button>
						</div>
					)}
					<div ref={viewport} className={styles.frame} data-drawer={drawer} data-preview={mode === "preview"}>
						<aside className={styles.left} data-puck-panel="layers" aria-label={t("layers")}>
							<LayerTree {...properties} />
							<h3>{t("components")}</h3>
							<Palette add={insert} disabled={!editEnabled} />
						</aside>
						<DesignCanvas
							design={design}
							selected={selected}
							onSelect={choose}
							edit={edit}
							onDragDraft={markDrag}
							writable={writable && !saving}
							shown={shown}
							mode={mode}
							controls={
								<>
									{mode !== "preview" && (
										<>
											{command(t("select"), "↖", () => setMode("select"), mode === "select", false, "V")}
											{command(t("hand"), <HandMark />, () => setMode("pan"), mode === "pan", false, "H")}
											{command(
												t("addArtboard"),
												"▦",
												() => {
													const id = freshId("board");
													edit({ op: "new_board", id });
													choose({ board: id });
												},
												undefined,
												!editEnabled,
											)}
											{command(t("pasteSvg"), "◇", () => setPaste(""), undefined, !editEnabled)}
											{command(t("importSvg"), "↥", () => file.current?.click(), undefined, !editEnabled)}
											<Button
												hierarchy="tertiary"
												density="compact"
												aria-expanded={showPalette}
												disabled={!editEnabled}
												onClick={() => setPalette((v) => !v)}
											>
												{t("insert")}
											</Button>
										</>
									)}
									<details className={styles.export}>
										<summary>{t("export")}</summary>
										<div>
											<Button
												hierarchy="tertiary"
												density="compact"
												onClick={() => void exportDesign("json")}
											>
												{t("exportJson")}
											</Button>
											<Button
												hierarchy="tertiary"
												density="compact"
												onClick={() => void exportDesign("html")}
											>
												{t("exportHtml")}
											</Button>
										</div>
									</details>
									{showPalette && mode !== "preview" && (
										<div className={styles.floatPalette}>
											<Palette
												add={(block) => {
													insert(block);
													setPalette(false);
												}}
												disabled={!editEnabled}
											/>
										</div>
									)}
								</>
							}
						/>
						<aside className={styles.right} data-puck-panel="inspector" aria-label={t("inspector")}>
							<InspectorDrafts.Provider value={inspectorDrafts}>
								<Inspector key={fieldEpoch} {...properties} />
							</InspectorDrafts.Provider>
						</aside>
					</div>
					<div className={styles.drawerControls}>
						{(["layers", "inspector"] as const).map((key) => (
							<Button
								key={key}
								density="compact"
								hierarchy="secondary"
								aria-expanded={drawer === key}
								ref={(el) => {
									if (el) drawerButtons.current[key] = el;
								}}
								onClick={() => {
									if (drawer === key) {
										setDrawer(undefined);
										drawerButtons.current[key]?.focus();
									} else {
										setDrawer(key);
										requestAnimationFrame(() =>
											viewport.current
												?.querySelector<HTMLElement>(
													`[data-puck-panel="${key}"] input:not(:disabled),[data-puck-panel="${key}"] button[tabindex="0"]`,
												)
												?.focus(),
										);
									}
								}}
							>
								{t(key)}
							</Button>
						))}
					</div>
					<input
						ref={file}
						hidden
						type="file"
						accept=".svg,image/svg+xml"
						onChange={(event) => {
							const chosen = event.currentTarget.files?.[0];
							event.currentTarget.value = "";
							if (!chosen) return;
							if (chosen.size > MAX_SVG) {
								setError("SVG exceeds 48 KiB.");
								return;
							}
							void chosen.text().then(
								(text) => {
									if (latest.current.writable) svgPaste(text);
								},
								(error) => setError(message(error)),
							);
						}}
					/>
				</>
			)}
		</section>
	);
}
