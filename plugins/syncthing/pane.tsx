import { Button, CopyButton, EmptyState, Stack } from "@earendil-works/elanor-react";
import {
	ConfirmPopover,
	ErrorLine,
	Popover,
	RowList,
	RowNote,
	SettingsIcon,
	useAction,
	useHeld,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { DashboardAction } from "../../shared/resource-dashboard/dashboard-action.tsx";
import { RefreshAction } from "../../shared/resource-dashboard/refresh-action.tsx";
import { type Change, type Folder, type Offer, type Snapshot, SyncService } from "./contract.ts";
import { SyncthingPane } from "./contract.web.ts";
import { type Client, type Edit, Editor } from "./forms.tsx";
import { messages } from "./messages.ts";
import { DaemonControls, WithOwner } from "./owner-controls.tsx";
import styles from "./pane.module.css";

const READ = [] as const;
type Props = { preferences?: boolean; closeKey?: string };
export function Management(props: Props) {
	const hold = useHeld(SyncService, {}, READ);
	const { t } = useMessages(messages);
	if (hold.kind === "loading") return <LoadingStatus label={t("loading")} />;
	if (hold.kind === "unavailable") return <RowNote>{t("owner")}</RowNote>;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	return <Dashboard {...props} client={hold.held.plain} />;
}
export function newFolder(snapshot: Snapshot, offer?: Offer): Edit {
	const existing = snapshot.folders.find((d) => d.folder.id === offer?.id)?.folder;
	const base: Folder = existing ?? {
		id: offer?.id ?? crypto.getRandomValues(new Uint32Array(2)).join("-"),
		label: offer?.label ?? "",
		path: "",
		direction: offer ? "receiveonly" : "sendreceive",
		peers: [],
		policy: "trashcan",
		days: 30,
		keep: 5,
	};
	if (!offer) return { kind: "folder", source: "new", folder: base, entries: 0 };
	return {
		kind: "folder",
		source: "offer",
		from: offer.device,
		entries: 0,
		folder: { ...base, peers: [...new Set([...base.peers, offer.device])] },
	};
}
function DeviceIdentity({ id }: { id: string }) {
	const { t } = useMessages(messages);
	return (
		<Stack gap="small">
			<code dir="ltr" data-selectable="" className={styles.code}>
				{id}
			</code>
			<CopyButton value={id} copiedLabel={t("copied")} errorLabel={t("copyFailed")}>
				{t("copy")}
			</CopyButton>
		</Stack>
	);
}
function Dashboard({ client, preferences, closeKey }: Props & { client: Client }) {
	const { t } = useMessages(messages);
	const [state, set] = useState<Snapshot>();
	const [time, checked] = useState("");
	const [draft, edit] = useState<{ snapshot: Snapshot; change: Edit }>();
	const [notice, notify] = useState("");
	const [problem, refuse] = useState<string>();
	const { overlap, error, pending } = useAction();
	const write = useAction();
	const generation = useRef(0);
	const reads = useRef(0);
	const title = useRef<HTMLDivElement>(null);
	const origin = useRef<HTMLElement | null>(null);
	usePaneCloseProtection(SyncthingPane.part, closeKey, !!draft || write.pending);
	const refresh = useCallback(async () => {
		const seq = ++generation.current;
		reads.current++;
		try {
			const result = await overlap((ctx) => client.status({}, ctx));
			if (seq === generation.current && result.kind === "done") {
				set(result.value);
				checked(new Date().toLocaleTimeString());
			}
		} finally {
			reads.current--;
		}
	}, [client, overlap]);
	useEffect(() => {
		void refresh();
		const timer = setInterval(() => {
			if (!document.hidden && reads.current === 0) void refresh();
		}, 15000);
		return () => {
			generation.current++;
			clearInterval(timer);
		};
	}, [refresh]);
	useLayoutEffect(() => {
		if (draft) title.current?.focus();
		else if (origin.current) {
			(origin.current.isConnected ? origin.current : title.current)?.focus();
			origin.current = null;
		}
	}, [draft]);
	const cancel = () => {
		edit(undefined);
		refuse(undefined);
	};
	if (!state)
		return error ? (
			<Stack gap="small">
				<ErrorLine text={error} />
				<Button pending={pending} onClick={() => void refresh()}>
					{t("retry")}
				</Button>
				{/* Preferences show their own daemon controls below this section. */}
				{!preferences && (
					<WithOwner>{(owner) => <DaemonControls owner={owner} onChange={() => void refresh()} />}</WithOwner>
				)}
			</Stack>
		) : (
			<LoadingStatus label={t("loading")} />
		);
	const s = state.settings;
	const start = (change: Edit) => {
		origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		refuse(undefined);
		notify("");
		edit({ change, snapshot: state });
	};
	const apply = async (change: Change) => {
		const revision = draft?.snapshot.revision ?? state.revision;
		notify("");
		refuse(undefined);
		const result = await write.run((ctx) => client.apply({ revision, change }, ctx));
		if (result.kind === "busy") return false;
		if (result.kind === "done") {
			cancel();
			notify(t("saved"));
			if (change.kind === "dismiss" || (change.kind === "control" && change.action === "remove"))
				title.current?.focus();
		} else refuse(result.error);
		await refresh();
		return result.kind === "done";
	};
	const disabled = write.pending || !!draft || !!error;
	const firstRun = !preferences && !state.peers.length && !state.pending.length && !state.folders.length;
	const requests = state.pending.length + state.offers.length;
	const addDevice = () => start({ kind: "peer", source: "manual", peer: { name: "", id: "" } });
	const controls = (target: "folder" | "peer", id: string, name: string, paused: boolean, change: Edit) => {
		const shares =
			target === "peer"
				? state.folders
						.filter((d) => d.folder.peers.includes(id))
						.map((d) => d.folder.label || d.folder.id)
						.join(", ")
				: "";
		return (
			<div className={styles.bar}>
				<Button hierarchy="secondary" density="compact" disabled={disabled} onClick={() => start(change)}>
					{t("edit")}
				</Button>
				<Button
					hierarchy="secondary"
					density="compact"
					disabled={disabled}
					onClick={() => void apply({ kind: "control", target, id, action: paused ? "resume" : "pause" })}
				>
					{t(paused ? "resume" : "pause")}
				</Button>
				<ConfirmPopover
					act={t("remove")}
					title={t("removeTitle", name || id)}
					text={`${shares ? t("affected", shares) : ""} ${t("keepFiles")}`}
					onConfirm={async () => {
						await apply({ kind: "control", target, id, action: "remove" });
					}}
					trigger={
						<Button density="compact" hierarchy="tertiary" disabled={disabled}>
							{t("remove")}
						</Button>
					}
				/>
			</div>
		);
	};
	return (
		<div className={preferences ? undefined : styles.pane}>
			<Stack className={styles.content} gap="medium">
				<div ref={title} tabIndex={-1} className={styles.bar}>
					<strong>
						{s.name} · {state.version}
					</strong>
					<RefreshAction label={t("refresh")} busy={pending} onClick={() => void refresh()} />
					{!preferences && (
						<DashboardAction label={t("prefs")} onClick={() => openModalRoute(MeModalRoute, ["syncthing"])}>
							<SettingsIcon />
						</DashboardAction>
					)}
				</div>
				{!preferences && !firstRun && (
					<Popover.Root>
						<Popover.Trigger render={<Button hierarchy="tertiary" density="compact" />}>
							{t("id")}
						</Popover.Trigger>
						<Popover.Portal>
							<Popover.Positioner align="start" sideOffset={6}>
								<Popover.Popup className={styles.identityPopup}>
									<Popover.Title>{t("id")}</Popover.Title>
									<DeviceIdentity id={state.localID} />
								</Popover.Popup>
							</Popover.Positioner>
						</Popover.Portal>
					</Popover.Root>
				)}
				<RowNote>{t("updated", time)}</RowNote>
				<RowNote>
					{(["local", "global", "relays", "nat"] as const)
						.map((key) => `${t(key)}: ${t(s[key] ? "enabled" : "disabled")}`)
						.join(" · ")}
				</RowNote>
				<ErrorLine text={error} />
				{error && <RowNote>{t("lastKnown")}</RowNote>}
				{error && !preferences && (
					<WithOwner>{(owner) => <DaemonControls owner={owner} onChange={() => void refresh()} />}</WithOwner>
				)}
				{notice && <output>{notice}</output>}
				{draft && (
					<Editor
						client={client}
						initial={draft.change}
						snapshot={draft.snapshot}
						save={apply}
						cancel={cancel}
						busy={write.pending}
						failure={problem}
						unavailable={!!error}
						stale={draft.snapshot.revision !== state.revision}
					/>
				)}
				{!draft && <ErrorLine text={problem} />}
				{preferences ? (
					<Stack gap="medium" className={styles.group}>
						<h2 className={styles.heading}>{t("network")}</h2>
						<RowNote>{t("shared")}</RowNote>
						<RowList>
							<ValueRow
								label={t("listening")}
								value={
									state.listen.length ? (
										<code className={styles.code}>{state.listen.join(", ")}</code>
									) : (
										t("noListener")
									)
								}
							/>
							<ValueRow label={t("root")} value={<code className={styles.code}>{state.root}</code>} />
							{!draft &&
								(["upload", "download"] as const).map((key) => (
									<ValueRow
										key={key}
										label={t(key)}
										value={s[key] ? t("transferLimit", s[key]) : t("unlimited")}
									/>
								))}
						</RowList>
						<Button
							hierarchy="secondary"
							disabled={disabled}
							onClick={() => start({ kind: "settings", settings: s })}
						>
							{t("editSettings")}
						</Button>
					</Stack>
				) : (
					<>
						{firstRun && (
							<EmptyState.Root>
								<EmptyState.Body>
									<EmptyState.Copy>
										<EmptyState.Title level={2}>{t("firstDevice")}</EmptyState.Title>
										<EmptyState.Description>{t("firstDeviceHint")}</EmptyState.Description>
									</EmptyState.Copy>
									<DeviceIdentity id={state.localID} />
									<EmptyState.Actions>
										<Button disabled={disabled} onClick={addDevice}>
											{t("addDevice")}
										</Button>
									</EmptyState.Actions>
								</EmptyState.Body>
							</EmptyState.Root>
						)}
						{requests > 0 && (
							<Stack gap="medium" className={styles.group}>
								<h2 className={styles.heading}>
									{t("pending")} · {requests}
								</h2>
								{state.pending.map((peer) => (
									<Stack key={peer.id} className={styles.item} gap="small">
										<strong>{peer.name || peer.id.slice(0, 7)}</strong>
										<RowNote>{t("wantsToPair", peer.id.slice(0, 7))}</RowNote>
										<div className={styles.bar}>
											<Button
												disabled={disabled}
												onClick={() => start({ kind: "peer", source: "pending", peer })}
											>
												{t("reviewDevice")}
											</Button>
											<Button
												disabled={disabled}
												hierarchy="tertiary"
												onClick={() => void apply({ kind: "dismiss", device: peer.id })}
											>
												{t("dismiss")}
											</Button>
										</div>
									</Stack>
								))}
								{state.offers.map((o) => (
									<Stack gap="small" key={`${o.id}/${o.device}`}>
										<strong>{o.label || o.id}</strong>
										<div className={styles.code}>{o.id}</div>
										<div>
											{t("offers", state.peers.find((p) => p.peer.id === o.device)?.peer.name || o.device)}
											<div className={styles.code}>{o.device}</div>
										</div>
										{o.encrypted && <RowNote>{t("encrypted")}</RowNote>}
										<div className={styles.bar}>
											<Button disabled={disabled || o.encrypted} onClick={() => start(newFolder(state, o))}>
												{t("reviewFolder")}
											</Button>
											<Button
												disabled={disabled}
												hierarchy="tertiary"
												onClick={() => void apply({ kind: "dismiss", device: o.device, folder: o.id })}
											>
												{t("dismiss")}
											</Button>
										</div>
									</Stack>
								))}
							</Stack>
						)}
						<div className={`${styles.group} ${styles.bar}`}>
							<strong>
								{t("folders")} · {state.folders.length}
							</strong>
							<Button disabled={disabled} onClick={() => start(newFolder(state))}>
								{t("addFolder")}
							</Button>
						</div>
						{!state.folders.length && <RowNote>{t("noFolders")}</RowNote>}
						{state.folders.map(
							({ folder: f, completion, paused, state: status, errors, error: reason, needed }) => (
								<Stack key={f.id} className={styles.item} gap="small">
									<div className={styles.bar}>
										<strong>{f.label || f.id}</strong>
										{paused
											? t("paused")
											: reason
												? `${reason} ${t("check")}`
												: errors
													? t("errors", errors)
													: needed
														? t("needed", needed)
														: status === "idle" || status === "scanning" || status === "syncing"
															? t(status)
															: t("unknown")}
									</div>
									<div className={styles.code}>
										{f.id} · {state.root}/{f.path}
									</div>
									<RowNote>
										{t(f.direction)} · {t("versioning")}: {t(f.policy)}
									</RowNote>
									{!f.peers.length && <RowNote>{t("noShares")}</RowNote>}
									{f.peers.map((id) => {
										const peer = state.peers.find((p) => p.peer.id === id);
										const progress = completion.find((p) => p.id === id);
										const peerStatus = () => {
											if (paused || peer?.paused || progress?.state === "paused") return t("paused");
											if (!peer?.connected) return t("offline");
											if (progress?.state === "notSharing") return t("waitingShare");
											if (progress?.state === "valid")
												return progress.percent >= 100 ? t("matched") : t("progress", progress.percent);
											return t("unknown");
										};
										const name = peer?.peer.name || id.slice(0, 7);
										return (
											<Stack key={id} gap="xSmall">
												<span>
													{name} · {peerStatus()}
												</span>
												{!paused &&
													!peer?.paused &&
													peer?.connected &&
													progress?.state === "valid" &&
													progress.percent < 100 && (
														<progress
															className={styles.progress}
															aria-label={t("deviceProgress", name)}
															max={100}
															value={progress.percent}
														/>
													)}
											</Stack>
										);
									})}
									{controls("folder", f.id, f.label, paused, {
										kind: "folder",
										source: "edit",
										folder: f,
										entries: 0,
									})}
								</Stack>
							),
						)}
						{!firstRun && (
							<div className={`${styles.group} ${styles.bar}`}>
								<strong>
									{t("devices")} · {state.peers.length}
								</strong>
								<Button disabled={disabled} onClick={addDevice}>
									{t("addDevice")}
								</Button>
							</div>
						)}
						{!firstRun && !state.peers.length && <RowNote>{t("noPeers")}</RowNote>}
						{state.peers.map(({ peer, paused, connected }) => (
							<Stack key={peer.id} gap="small">
								<div className={styles.bar}>
									<strong>{peer.name}</strong>
									{t(paused ? "paused" : connected ? "connected" : "waiting")}
								</div>
								<div className={styles.code}>{peer.id}</div>
								{peer.address && <div className={styles.code}>{peer.address}</div>}
								{!connected && !paused && !s.global && <RowNote>{t("lanHint")}</RowNote>}
								<RowNote>
									{state.folders
										.filter((d) => d.folder.peers.includes(peer.id))
										.map((d) => d.folder.label || d.folder.id)
										.join(", ") || t("noShares")}
								</RowNote>
								{controls("peer", peer.id, peer.name, paused, { kind: "peer", source: "edit", peer })}
							</Stack>
						))}
					</>
				)}
			</Stack>
		</div>
	);
}
