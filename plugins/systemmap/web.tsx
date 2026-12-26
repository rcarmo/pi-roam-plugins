import { Button, IconButton } from "@earendil-works/elanor-react";
import { callerKeyOf, defineFacet, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CodeIcon,
	DownloadIcon,
	MonitoringIcon,
	Recommended,
	type ThingViewProps,
	TitleRow,
	thingPage,
	useMe,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cursorColor } from "../../shared/presence-cursor/presence-cursor.tsx";
import { cards } from "../../shared/system-map/interaction.ts";
import type { SystemMapFocus, SystemMapSpec } from "../../shared/system-map/schema.ts";
import { renderSystemMapSvg } from "../../shared/system-map/svg.ts";
import { type MapCursor, SystemMap } from "../../shared/system-map/system-map.tsx";
import { MapKind, MapView, type Point, type Viewport } from "./contract.ts";
import { FeedPanel } from "./feed.web.tsx";
import { SystemMapIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { Presence, useLiveCursors } from "./presence.web.tsx";
import { MapSend } from "./send.contract.ts";
import { MapSendBody } from "./send.web.tsx";
import { MapSessionActions } from "./session-actions.web.tsx";
import { MapMake, SpecPanel } from "./spec.web.tsx";
import styles from "./systemmap.module.css";

const READ = ["snapshot", "here"] as const;
const INFO = ["info"] as const;

export default defineFacet((_host, self) => {
	thingPage(self, MapKind, {
		title: messages.message("kindTitle"),
		icon: SystemMapIcon,
		make: { component: MapMake },
		views: [
			{
				id: MapView,
				title: messages.message("kindTitle"),
				area: "main",
				component: MapScreen,
				read: READ,
				keepMounted: true,
			},
		],
	});
	thingMention(self, MapKind, { title: messages.message("kindTitle"), icon: SystemMapIcon });
	entryRenderer(self, MapSend, MapSendBody);
	self.contribute(Recommended, [{ place: SessionWorkspace, kinds: [MapKind] }]);
	self.contribute(Translations, messages.translations);
});

function download(spec: SystemMapSpec, focus: SystemMapFocus | null) {
	const svg = renderSystemMapSvg(spec, { focus, theme: "auto", includeChrome: true });
	const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = "system-map.svg";
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Props = ThingViewProps<typeof MapKind, typeof READ>;

function MapScreen({ workspace, thing, held }: Props) {
	const place = useWorkspace(workspace, INFO);
	const session = place.kind === "ready" && place.held.data.info.kind === SessionWorkspace.name;
	return <MapPane key={`${workspace}:${thing}`} held={held} session={session} workspace={workspace} thing={thing} />;
}

function MapPane({
	held,
	session,
	thing,
	workspace,
}: Pick<Props, "held" | "thing" | "workspace"> & { session: boolean }) {
	const { t } = useMessages(messages);
	const { read, edit } = held.can;
	const { snapshot, here } = held.data;
	const { spec, revision } = snapshot;
	const [tab] = useState(() => uuidv7());
	const viewer = useMe();
	const [scripts, setScripts] = useState(false);
	const feedOpener = useRef<HTMLButtonElement>(null);
	const canManage = session && viewer?.kind === "person" && viewer.owner && edit;
	const [open, setOpen] = useState(false);
	const [dirty, setDirty] = useState(false);
	const opener = useRef<HTMLButtonElement>(null);
	const [chosen, setChosen] = useState<{ revision: number; focus: SystemMapFocus | null }>();
	const [following, setFollowing] = useState<string>();
	const [dismissed, setDismissed] = useState<string>();
	const cursor = useRef<Point | null>(null);
	const viewport = useRef<Viewport | null>(null);
	const stopFollowing = useCallback(() => setFollowing(undefined), []);
	const onViewportChange = useCallback((next: Viewport | null) => {
		viewport.current = next && {
			x: Math.round(next.x * 10) / 10,
			y: Math.round(next.y * 10) / 10,
			w: Math.max(0.01, Math.round(next.w * 10) / 10),
			h: Math.max(0.01, Math.round(next.h * 10) / 10),
		};
	}, []);
	const paths = t("paths");
	const me = here.find((v) => v.tab === tab);
	const myIdentity = me ? callerKeyOf(me.by) : undefined;
	const { heard, staged, pointAt: sendCursor } = useLiveCursors(read, myIdentity);
	const liveSpec = staged && staged.revision === revision ? staged.spec : spec;
	const nodes = useMemo(() => cards(liveSpec), [liveSpec]);
	const display = useMemo(
		() => (liveSpec.loopPrompt ? liveSpec : { ...liveSpec, loopPrompt: paths }),
		[liveSpec, paths],
	);
	const peers = here
		.filter((v) => (v.tab !== "guide" || v.revision === revision) && v.tab !== tab)
		.map((v) => {
			const identity = callerKeyOf(v.by);
			return {
				...v,
				focus: v.revision === revision ? v.focus : null,
				identity,
				key: `${identity}/${v.tab}`,
				name: v.by.kind === "agent" ? t("agent") : v.name || t("agent"),
			};
		});
	// Exclude our own other tabs and keep one active view per remote participant, matching Canvas.
	const viewersByIdentity = new Map<string, (typeof peers)[number]>();
	for (const peer of peers) {
		if (peer.tab === "guide" || (myIdentity !== undefined && peer.identity === myIdentity)) continue;
		const existing = viewersByIdentity.get(peer.identity);
		if (!existing || peer.cursor || (!existing.cursor && peer.viewport)) {
			viewersByIdentity.set(peer.identity, peer);
		}
	}
	const viewers = [...viewersByIdentity.values()];
	const remoteCursors: MapCursor[] = [];
	const cursorIdentities = new Set<string>();
	for (const v of viewers) {
		const live = heard.get(v.identity);
		const pos = live !== undefined ? live.cursor : v.cursor;
		if (pos) {
			cursorIdentities.add(v.identity);
			remoteCursors.push({
				key: v.identity,
				identity: v.identity,
				name: v.name,
				shape: v.by.kind === "agent" ? "arrow" : "dot",
				...pos,
			});
		}
	}
	// Render live streamed agent cursors on the first frame even before the 80ms `here` look flush arrives.
	let streamedAgentIdentity: string | undefined;
	for (const [identity, live] of heard) {
		if (live.who.kind === "agent" && identity !== myIdentity) {
			streamedAgentIdentity ??= identity;
			if (!cursorIdentities.has(identity) && live.cursor) {
				cursorIdentities.add(identity);
				remoteCursors.push({ key: identity, identity, name: t("agent"), shape: "arrow", ...live.cursor });
			}
		}
	}
	const followed = viewers.find((v) => v.identity === following);
	const gone = followed === undefined;
	const guidance = peers.findLast((v) => v.tab === "guide");
	const guideKey = guidance && JSON.stringify(guidance);
	const guide = dismissed === guideKey ? undefined : guidance;
	useEffect(() => {
		if (gone) stopFollowing();
	}, [gone, stopFollowing]);
	useEffect(() => {
		if (dismissed !== guideKey) setDismissed(undefined);
	}, [dismissed, guideKey]);
	const local = chosen?.revision === revision ? chosen.focus : (liveSpec.defaultFocus ?? null);
	// Cursor updates can replace every viewer object. Do not reroute the map for the same selection.
	const { node, loop: path } = (followed ? followed.focus : (guide?.focus ?? local)) ?? {};
	const focus = useMemo(() => (node ? { node } : path ? { loop: path } : null), [node, path]);
	const point = guide?.point ?? null;
	const highlights = guide?.highlights ?? [];
	const callouts = guide?.callouts ?? [];
	const selection = { revision, focus, point, highlights };
	function choose(next: SystemMapFocus | null) {
		stopFollowing();
		setDismissed(guideKey);
		setChosen({ revision, focus: next });
	}
	const card = (id: string) => nodes.find((n) => n.id === id)?.title ?? id;
	const loop = liveSpec.loops?.find((l) => l.id === focus?.loop);
	const summary =
		[
			focus?.node ? card(focus.node) : loop?.label,
			loop?.summary,
			guide && point && t("pointing", guide.name, card(point)),
			guide && highlights.length > 0 && t("marked", guide.name, highlights.map(card).join(", ")),
			guide && callouts.length > 0 && t("annotated", guide.name, callouts.length),
		]
			.filter(Boolean)
			.join(" · ") || t("summary", nodes.length, liveSpec.edges.length);
	const resolvedAgentIdentity =
		guide?.identity ?? streamedAgentIdentity ?? viewers.find((v) => v.by.kind === "agent")?.identity ?? "agent";
	return (
		<div className={styles.pane} data-systemmap="">
			{read && (
				<Presence
					read={read}
					tab={tab}
					current={() => {
						const visible = followed?.viewport ?? viewport.current;
						return {
							revision,
							focus,
							cursor: visible ? cursor.current : null,
							// Forward the original bounds, not a series of fits between differently shaped panes.
							viewport: visible,
							point: null,
							highlights: [],
						};
					}}
				/>
			)}
			<div className={styles.body}>
				<SystemMap
					spec={display}
					focus={focus}
					onFocusChange={choose}
					follow={followed?.viewport ?? null}
					onNavigate={stopFollowing}
					onViewportChange={onViewportChange}
					onPointer={(p) => {
						const next = p && { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 };
						cursor.current = next;
						sendCursor(next);
					}}
					cursors={remoteCursors}
					agentIdentity={resolvedAgentIdentity}
					pointAt={point}
					highlights={highlights}
					callouts={callouts}
					labels={{
						fit: t("fit"),
						all: t("all"),
						zoom: t("zoom"),
						zoomIn: t("zoomIn"),
						zoomOut: t("zoomOut"),
						agent: guide?.name ?? t("agent"),
						map: t("kindTitle"),
					}}
					heading={<TitleRow level={2} name={liveSpec.headline || liveSpec.title || t("kindTitle")} />}
					actions={
						<div className={styles.actions}>
							{viewers.length > 0 && (
								<fieldset aria-label={t("here")} className={styles.peers}>
									{viewers.map((v) => {
										const active = v.identity === following;
										const label = active ? t("stopFollowing", v.name) : t("follow", v.name);
										return (
											<Button
												key={v.identity}
												data-systemmap-present={v.identity}
												aria-label={label}
												title={label}
												aria-pressed={active}
												density="compact"
												hierarchy={active ? "secondary" : "tertiary"}
												style={{ color: cursorColor(v.identity) }}
												onClick={() => setFollowing(active ? undefined : v.identity)}
											>
												{active ? t("following", v.name) : v.name}
											</Button>
										);
									})}
								</fieldset>
							)}
							{canManage && (
								<IconButton
									ref={feedOpener}
									aria-label={t("scripts")}
									title={t("scripts")}
									aria-expanded={scripts}
									hierarchy={scripts ? "secondary" : "tertiary"}
									onClick={() => {
										setOpen(false);
										setScripts(true);
									}}
								>
									<MonitoringIcon />
								</IconButton>
							)}
							<IconButton
								disabled={scripts}
								ref={opener}
								aria-label={t("spec")}
								title={t("spec")}
								aria-expanded={open}
								hierarchy={open ? "secondary" : "tertiary"}
								onClick={() => setOpen(!open)}
							>
								<CodeIcon />
							</IconButton>
							<IconButton aria-label={t("export")} title={t("export")} onClick={() => download(spec, focus)}>
								<DownloadIcon />
							</IconButton>
						</div>
					}
				/>
				{scripts && canManage && (
					<FeedPanel
						edit={canManage}
						onClose={() => {
							setScripts(false);
							feedOpener.current?.focus();
						}}
					/>
				)}
				<SpecPanel
					snapshot={snapshot}
					edit={edit}
					onDirtyChange={setDirty}
					open={open}
					onClose={() => {
						setOpen(false);
						opener.current?.focus();
					}}
				/>
			</div>
			<footer className={styles.footer}>
				<output className={styles.summary} data-selectable="" title={summary}>
					{summary}
				</output>
				{(guide || focus) && (
					<Button density="compact" hierarchy="tertiary" onClick={() => choose(null)}>
						{t("clear")}
					</Button>
				)}
				<MapSessionActions
					workspace={workspace}
					thing={thing}
					read={read}
					selection={selection}
					summary={summary}
					editing={open || dirty || scripts}
				/>
			</footer>
		</div>
	);
}
