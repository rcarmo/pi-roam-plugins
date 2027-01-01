import {
	checkValue,
	invalid,
	type PiRoamPrincipal,
	type StoreSelf,
	type ThingId,
	type WorkspaceId,
	type Writable,
} from "@earendil-works/pi-roam/v1";
import { type DocumentId, DocumentView } from "@earendil-works/pi-roam/v1/markdown-documents";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import {
	Components,
	componentOf,
	ErrorLine,
	HostedView,
	PageView,
	PickRow,
	useAction,
	useHeld,
	useHostedRoute,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import {
	type ComponentEntry,
	type HostedViewProps,
	InHostedView,
	NamedCommandScope,
	targetKey,
	useViewOrder,
} from "@earendil-works/pi-roam/v1/web/kit";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { TargetCommands } from "@earendil-works/pi-roam/v1/web/things";
import {
	type ComponentProps,
	type ComponentType,
	createContext,
	useCallback,
	useContext,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import styles from "./document.module.css";
import {
	DOCUMENT_PROVIDERS,
	type DocumentProvider,
	type DocumentViewChoice,
	type DocumentViewPreference,
	documentPreferenceKey,
	documentViewPreference,
	latestDocumentPreference,
	resolveDocumentView,
} from "./preference.ts";

type DocumentGuard = (() => boolean) | undefined;
export type DocumentProviderProps = {
	readonly workspace: WorkspaceId;
	readonly thing: DocumentId;
	readonly onGuardChange?: (guard: DocumentGuard) => void;
};
type Descriptor = {
	readonly version: 1;
	readonly id: DocumentProvider;
	readonly render: ComponentType<DocumentProviderProps>;
};
const DESCRIPTOR = "rcarmoDocumentViewProvider";
const CURRENT = ["current"] as const;
const EDITOR_KEY = { key: documentPreferenceKey("editor") };
const FLINT_KEY = { key: documentPreferenceKey("flint") };

/** Each independently bundled web facet puts its descriptor on a native registry component. */
export function documentViewProvider<C extends ComponentType<never>>(
	section: C,
	id: DocumentProvider,
	render: Descriptor["render"],
): C {
	return Object.assign(section, { [DESCRIPTOR]: { version: 1, id, render } });
}

function useProviders(): ReadonlyMap<DocumentProvider, Descriptor> {
	const sections = useRegistry(PreferenceSections);
	const providers = new Map<DocumentProvider, Descriptor>();
	for (const section of sections ?? []) {
		const descriptor = (section.component as { readonly [DESCRIPTOR]?: Descriptor })[DESCRIPTOR];
		if (
			descriptor?.version === 1 &&
			section.name === descriptor.id &&
			DOCUMENT_PROVIDERS.includes(descriptor.id) &&
			typeof descriptor.render === "function"
		) {
			providers.set(descriptor.id, descriptor);
		}
	}
	return providers;
}

function useDocumentPreference() {
	const editor = useHeld(MyPreferences, EDITOR_KEY, CURRENT);
	const flint = useHeld(MyPreferences, FLINT_KEY, CURRENT);
	const value = (hold: typeof editor): DocumentViewPreference => {
		const wire = hold.kind === "ready" ? hold.held.data.current : undefined;
		return wire?.version === 1 && checkValue(documentViewPreference.schema, wire.value) === undefined
			? (wire.value as DocumentViewPreference)
			: documentViewPreference.default;
	};
	return { selected: latestDocumentPreference(value(editor), value(flint)), editor, flint };
}

export function DocumentViewPreferenceRow({
	label,
	auto,
	builtin,
	editor,
	flint,
}: {
	readonly label: string;
	readonly auto: string;
	readonly builtin: string;
	readonly editor: string;
	readonly flint: string;
}) {
	const providers = useProviders();
	const pref = useDocumentPreference();
	const action = useAction();
	const labels = { editor, flint };
	const options: { value: DocumentViewChoice; label: string }[] = [
		{ value: "auto", label: auto },
		{ value: "builtin", label: builtin },
		...DOCUMENT_PROVIDERS.filter((id) => providers.has(id)).map((id) => ({ value: id, label: labels[id] })),
	];
	const holds = [pref.editor, pref.flint];
	return (
		<>
			<PickRow<DocumentViewChoice>
				label={label}
				data={{ "data-document-view-preference": "" }}
				options={options}
				presentation="dropdown"
				value={options.some((option) => option.value === pref.selected.choice) ? pref.selected.choice : "builtin"}
				pending={action.pending || holds.some((hold) => hold.kind === "loading")}
				onPick={(choice) =>
					void action.run(async (ctx) => {
						const generation = pref.selected.generation + 1;
						if (!Number.isSafeInteger(generation))
							throw invalid("args", "Document view preference reached its generation limit.");
						const writes = holds.flatMap((hold) =>
							hold.kind === "ready" && hold.held.data.current.version === 1
								? [hold.held.plain.set({ version: 1, value: { choice, generation } }, ctx)]
								: [],
						);
						if (writes.length === 0) throw invalid("args", "Document view preference is unavailable.");
						await Promise.all(writes);
					})
				}
			/>
			<ErrorLine text={action.error} />
		</>
	);
}

type ViewProps = {
	readonly workspace: WorkspaceId;
	readonly thing: ThingId;
	readonly route: ReturnType<typeof useHostedRoute>;
};
const OriginalDocument = createContext<ComponentType<ViewProps> | undefined>(undefined);

type Provider = Exclude<DocumentViewChoice, "auto">;
type ActiveDocument = { readonly current: Provider; readonly visited: readonly Provider[] };

// The built-in renderer has no guard prop. Its edit, composer and unsent comment surfaces
// are identifiable in its own layer. Do not retain or inspect their contents.
const BUILTIN_BUSY =
	"[data-markdown-documents-editing], [data-markdown-documents-comment-form], [data-markdown-documents-comments]";

function DispatchDocument(props: ViewProps) {
	return <DocumentHost key={JSON.stringify([props.workspace, props.thing])} {...props} />;
}

function DocumentHost(props: ViewProps) {
	const Builtin = useContext(OriginalDocument);
	const providers = useProviders();
	const { selected } = useDocumentPreference();
	const requested = resolveDocumentView(selected.choice, new Set(providers.keys()));
	const [active, setActive] = useState<ActiveDocument>(() => ({ current: requested, visited: [requested] }));
	const host = useRef<HTMLDivElement>(null);
	const guards = useRef(new Map<Provider, DocumentGuard>());
	const selections = useRef(new Map<Provider, Range>());
	const restore = useRef<Provider>(undefined);
	const reevaluate = useRef<() => void>(undefined);
	const register = useMemo(() => {
		const bind = (id: DocumentProvider) => (guard: DocumentGuard) => {
			guards.current.set(id, guard);
			// Effects update the guard only after committing the form/pending state.
			queueMicrotask(() => reevaluate.current?.());
		};
		return { editor: bind("editor"), flint: bind("flint") };
	}, []);
	const layer = useCallback(
		(provider: Provider) => host.current?.querySelector(`[data-document-provider="${provider}"]`),
		[],
	);
	useLayoutEffect(() => {
		if (restore.current !== active.current) return;
		restore.current = undefined;
		const range = selections.current.get(active.current);
		const showing = layer(active.current);
		const selection = showing?.ownerDocument.getSelection();
		if (selection && range && showing?.contains(range.commonAncestorContainer) && selection.isCollapsed) {
			selection.removeAllRanges();
			selection.addRange(range);
		}
	}, [active.current, layer]);
	useLayoutEffect(() => {
		if (active.current === requested) return;
		const current = layer(active.current);
		const apply = () => {
			if (
				guards.current.get(active.current)?.() ||
				(active.current === "builtin" && current?.querySelector(BUILTIN_BUSY))
			)
				return;
			const selection = current?.ownerDocument.getSelection();
			if (
				selection?.rangeCount &&
				!selection.isCollapsed &&
				current?.contains(selection.anchorNode) &&
				current.contains(selection.focusNode)
			) {
				selections.current.set(active.current, selection.getRangeAt(0).cloneRange());
			} else {
				selections.current.delete(active.current);
			}
			restore.current = requested;
			setActive((old) =>
				old.current === requested
					? old
					: {
							current: requested,
							visited: old.visited.includes(requested) ? old.visited : [...old.visited, requested],
						},
			);
		};
		reevaluate.current = apply;
		apply();
		if (!current)
			return () => {
				reevaluate.current = undefined;
			};
		// Watch only the layer being left, only while a provider change is requested.
		const observation = active.current === "builtin" ? new MutationObserver(apply) : undefined;
		observation?.observe(current, { childList: true, subtree: true });
		const onFocusOut = () => queueMicrotask(() => reevaluate.current?.());
		current.addEventListener("focusout", onFocusOut);
		return () => {
			reevaluate.current = undefined;
			observation?.disconnect();
			current.removeEventListener("focusout", onFocusOut);
		};
	}, [active.current, requested, layer]);
	return (
		<div className={styles.providerHost} data-document-provider-requested={requested} ref={host}>
			{active.visited.map((id) => {
				const Render = id === "builtin" ? undefined : providers.get(id)?.render;
				return (
					<div
						key={id}
						className={styles.providerLayer}
						data-document-provider={id}
						hidden={id !== active.current}
						inert={id !== active.current}
					>
						{Render ? (
							<Render
								workspace={props.workspace}
								thing={props.thing as DocumentId}
								onGuardChange={register[id as DocumentProvider]}
							/>
						) : id === "builtin" && Builtin ? (
							<Builtin {...props} />
						) : null}
					</div>
				);
			})}
		</div>
	);
}

function HostedDocument({
	target,
	piece,
	onPiece,
	entry,
}: Pick<HostedViewProps, "piece" | "onPiece"> & {
	readonly target: Extract<HostedViewProps["target"], { readonly kind: "thing" }>;
	readonly entry: Extract<
		Extract<ReturnType<typeof useViewOrder>, { readonly kind: "view" }>["shown"],
		{ readonly kind: "thing" }
	>["entry"];
}) {
	const route = useHostedRoute(entry.route, piece, onPiece);
	return (
		<NamedCommandScope key={targetKey(target)} name={`view ${entry.id}`}>
			<OriginalDocument.Provider value={entry.component}>
				<DispatchDocument workspace={target.workspace} thing={target.thing} route={route} />
			</OriginalDocument.Provider>
			<TargetCommands target={target} />
		</NamedCommandScope>
	);
}

/** One registration per facet load. Mount Election inside the plugin's existing page hold. */
export function registerDocumentViews(provider: DocumentProvider) {
	let cell: Writable<readonly ComponentEntry[]> | undefined;
	let published = false;
	function contribute(self: StoreSelf<PiRoamPrincipal>) {
		cell = self.writable<readonly ComponentEntry[]>([]);
		published = false;
		self.contribute(Components, cell);
	}
	let OriginalHosted: ComponentType<HostedViewProps> | undefined;
	let OriginalPage: ComponentType<ComponentProps<typeof PageView>> | undefined;
	function Hosted(props: HostedViewProps) {
		const { target, view, piece, onPiece } = props;
		const picked = useViewOrder(target, { where: "tab", asked: view });
		if (
			target.kind === "thing" &&
			picked.kind === "view" &&
			picked.shown.kind === "thing" &&
			picked.shown.entry.id === DocumentView &&
			(view === undefined || picked.shown.entry.id === view)
		) {
			return (
				<InHostedView>
					<HostedDocument
						key={targetKey(target)}
						target={target}
						piece={piece}
						onPiece={onPiece}
						entry={picked.shown.entry}
					/>
				</InHostedView>
			);
		}
		return OriginalHosted ? <OriginalHosted {...props} /> : null;
	}
	function Page({ page, current }: ComponentProps<typeof PageView>) {
		if (!OriginalPage) return null;
		if (
			page.kind !== "target" ||
			page.content.kind !== "view" ||
			page.content.shown.kind !== "thing" ||
			page.content.shown.entry.id !== DocumentView
		)
			return <OriginalPage page={page} current={current} />;
		const { content } = page;
		const shown = page.content.shown;
		return (
			<OriginalDocument.Provider value={shown.entry.component}>
				<OriginalPage
					current={current}
					page={{
						...page,
						content: { ...content, shown: { ...shown, entry: { ...shown.entry, component: DispatchDocument } } },
					}}
				/>
			</OriginalDocument.Provider>
		);
	}
	const replacements = [
		componentOf(HostedView, Hosted, { replaces: true }),
		componentOf(PageView, Page, { replaces: true }),
	];
	function withdraw() {
		if (!published) return;
		published = false;
		cell?.set([]);
	}
	function Election() {
		const providers = useProviders();
		const components = useRegistry(Components);
		const owner = providers.has("editor") ? "editor" : providers.has("flint") ? "flint" : undefined;
		const hosted = components?.get(HostedView.name)?.value;
		const page = components?.get(PageView.name)?.value;
		useLayoutEffect(() => {
			if (owner !== provider || !cell) {
				withdraw();
				return;
			}
			if (
				published &&
				hosted?.component === replacements[0]?.component &&
				page?.component === replacements[1]?.component
			)
				return;
			if (!hosted || !page || hosted.replaces || page.replaces) {
				withdraw();
				return;
			}
			// Only capture plain entries. The old owner must have let them show again before handover.
			OriginalHosted = hosted.component as ComponentType<HostedViewProps>;
			OriginalPage = page.component as ComponentType<ComponentProps<typeof PageView>>;
			published = true;
			cell.set(replacements);
		}, [hosted, owner, page, provider]);
		useLayoutEffect(() => withdraw, []);
		return null;
	}
	return { contribute, Election };
}
