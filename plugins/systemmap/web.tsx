import { Button, IconButton } from "@earendil-works/elanor-react";
import { callerKeyOf, defineFacet, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CodeIcon,
	DownloadIcon,
	Recommended,
	type ThingViewProps,
	TitleRow,
	thingPage,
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
import { SystemMap } from "../../shared/system-map/system-map.tsx";
import { MapKind, MapView, type Point, type Viewport } from "./contract.ts";
import { SystemMapIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { Presence } from "./presence.web.tsx";
import { MapSend } from "./send.contract.ts";
import { MapSendBody } from "./send.web.tsx";
import { SendToAgent } from "./send-to-agent.web.tsx";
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
	return <MapPane key={`${workspace}:${thing}`} held={held} session={session} />;
}

function MapPane({ held, session }: Pick<Props, "held"> & { session: boolean }) {
	const { t } = useMessages(messages);
	const { read, edit } = held.can;
	const { snapshot, here } = held.data;
	const { spec, revision } = snapshot;
	const [tab] = useState(() => uuidv7());
	const [open, setOpen] = useState(false);
	const opener = useRef<HTMLButtonElement>(null);
	const [chosen, setChosen] = useState<{ revision: number; focus: SystemMapFocus | null }>();
	const [following, setFollowing] = useState<string>();
	const [dismissed, setDismissed] = useState<string>();
	const cursor = useRef<Point | null>(null);
	const viewport = useRef<Viewport | null>(null);
	const stopFollowing = useCallback(() => setFollowing(undefined), []);
	const onViewportChange = useCallback((next: Viewport | null) => {
		viewport.current = next;
	}, []);
	const nodes = useMemo(() => cards(spec), [spec]);
	const paths = t("paths");
	const display = useMemo(() => (spec.loopPrompt ? spec : { ...spec, loopPrompt: paths }), [spec, paths]);
	const peers = here
		.filter((v) => v.revision === revision && v.tab !== tab)
		.map((v) => {
			const identity = callerKeyOf(v.by);
			return { ...v, identity, key: `${identity}/${v.tab}`, name: v.name || t("agent") };
		});
	const viewers = peers.filter((v) => v.tab !== "guide");
	const followed = viewers.find((v) => v.key === following);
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
	const local = chosen?.revision === revision ? chosen.focus : (spec.defaultFocus ?? null);
	// Cursor updates can replace every viewer object. Do not reroute the map for the same selection.
	const { node, loop: path } = (followed ? followed.focus : (guide?.focus ?? local)) ?? {};
	const focus = useMemo(() => (node ? { node } : path ? { loop: path } : null), [node, path]);
	const point = guide?.point ?? null;
	const highlights = guide?.highlights ?? [];
	const selection = { revision, focus, point, highlights };
	function choose(next: SystemMapFocus | null) {
		stopFollowing();
		setDismissed(guideKey);
		setChosen({ revision, focus: next });
	}
	const card = (id: string) => nodes.find((n) => n.id === id)?.title ?? id;
	const loop = spec.loops?.find((l) => l.id === focus?.loop);
	const summary =
		[
			focus?.node ? card(focus.node) : loop?.label,
			loop?.summary,
			guide && point && t("pointing", guide.name, card(point)),
			guide && highlights.length > 0 && t("marked", guide.name, highlights.map(card).join(", ")),
		]
			.filter(Boolean)
			.join(" · ") || t("summary", nodes.length, spec.edges.length);
	return (
		<div className={styles.pane} data-systemmap="">
			{read && (
				<Presence
					read={read}
					tab={tab}
					current={() => ({
						revision,
						focus,
						cursor: cursor.current,
						// Forward the original bounds, not a series of fits between differently shaped panes.
						viewport: followed?.viewport ?? viewport.current,
						point: null,
						highlights: [],
					})}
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
						cursor.current = p && { x: p.x, y: p.y };
					}}
					cursors={viewers.flatMap((v) =>
						v.cursor ? [{ key: v.key, identity: v.identity, name: v.name, ...v.cursor }] : [],
					)}
					agentIdentity={guide?.identity ?? "agent"}
					pointAt={point}
					highlights={highlights}
					labels={{
						fit: t("fit"),
						all: t("all"),
						zoom: t("zoom"),
						zoomIn: t("zoomIn"),
						zoomOut: t("zoomOut"),
						agent: guide?.name ?? t("agent"),
						map: t("kindTitle"),
					}}
					heading={<TitleRow level={2} name={spec.headline || spec.title || t("kindTitle")} />}
					actions={
						<div className={styles.actions}>
							{viewers.length > 0 && (
								<fieldset aria-label={t("here")} className={styles.peers}>
									{viewers.map((v) => {
										const active = v.key === following;
										const label = active ? t("stopFollowing", v.name) : t("follow", v.name);
										return (
											<Button
												key={v.key}
												data-systemmap-present={v.identity}
												aria-label={label}
												title={label}
												aria-pressed={active}
												density="compact"
												hierarchy={active ? "secondary" : "tertiary"}
												style={{ color: cursorColor(v.identity) }}
												onClick={() => setFollowing(active ? undefined : v.key)}
											>
												{active ? t("following", v.name) : v.name}
											</Button>
										);
									})}
								</fieldset>
							)}
							<IconButton
								ref={opener}
								aria-label={t("spec")}
								title={t("spec")}
								aria-expanded={open}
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
				<SpecPanel
					snapshot={snapshot}
					edit={edit}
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
				{read && session && <SendToAgent read={read} selection={selection} summary={summary} />}
			</footer>
		</div>
	);
}
