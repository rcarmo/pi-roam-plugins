// Web facet for `rcarmo.restic`: registers the repository Thing's Make form, Settings, Status,
// and Snapshots view via `thingPage`. Credentials are staged through `ResticDraft` and sealed
// server-side; the password field is cleared as soon as staging succeeds.

import { Button, Checkbox, Collapsible, Field, Input, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	ConfirmSheet,
	ErrorLine,
	type MakeProps,
	type MakeState,
	RowHeading,
	RowList,
	RowNote,
	type ThingSettingsProps,
	type ThingViewProps,
	thingPage,
	useAction,
	useHeld,
	useMakeState,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import {
	type CredentialHandle,
	type PrunePreview,
	type RepositoryInput,
	RepositoryKind,
	type RepositorySummary,
	RepositoryView,
	ResticDraft,
	type RestoreSelection,
	type Retention,
	type SnapshotListing,
	type SnapshotRow,
} from "./contract.ts";
import { ResticIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import styles from "./restic.module.css";
import { SnapshotBrowser, SnapshotComparison } from "./snapshot-inspector.tsx";
import {
	effectiveBackupPaths,
	parseCredentialEnv,
	retentionKeepsSomething,
	validateBackupOptions,
	validateBackupPaths,
	validateRepositoryUri,
} from "./validate.ts";

const SUMMARY_READ = ["summary"] as const;
const SETTINGS_READ = ["summary", "schedule"] as const;
const EMPTY_READ = [] as const;

export default defineFacet((_host, self) => {
	thingPage(self, RepositoryKind, {
		title: messages.message("kindTitle"),
		icon: ResticIcon,
		configuration: true,
		views: [
			{
				id: RepositoryView,
				title: messages.message("viewTitle"),
				area: "main",
				component: RepositoryScreen,
				read: SUMMARY_READ,
			},
		],
		make: { component: RepositoryMake },
		settings: { component: RepositorySettings, read: SETTINGS_READ },
		status: { component: RepositoryStatus, read: SUMMARY_READ },
	});
	self.contribute(Translations, messages.translations);
});

function retentionFrom(fields: Record<string, string>): Retention {
	const count = (value: string) => {
		const parsed = Number.parseInt(value, 10);
		return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
	};
	return {
		keepLast: count(fields.keepLast ?? ""),
		keepDaily: count(fields.keepDaily ?? ""),
		keepWeekly: count(fields.keepWeekly ?? ""),
		keepMonthly: count(fields.keepMonthly ?? ""),
	};
}

function RetentionFields({
	values,
	onChange,
	disabled,
}: {
	readonly values: Record<string, string>;
	readonly onChange: (key: string, value: string) => void;
	readonly disabled?: boolean;
}) {
	const { t } = useMessages(messages);
	const fields = [
		["keepLast", t("keepLastLabel")],
		["keepDaily", t("keepDailyLabel")],
		["keepWeekly", t("keepWeeklyLabel")],
		["keepMonthly", t("keepMonthlyLabel")],
	] as const;
	return (
		<Stack gap="small">
			<RowHeading>{t("retentionHeading")}</RowHeading>
			<div className={styles.retention}>
				{fields.map(([key, label]) => (
					<Field.Root disabled={disabled} key={key}>
						<Field.Label>{label}</Field.Label>
						<Input
							data-restic-input={key}
							inputMode="numeric"
							onValueChange={(next) => onChange(key, next)}
							value={values[key] ?? ""}
						/>
					</Field.Root>
				))}
			</div>
		</Stack>
	);
}

const textLines = (value: string) => value.split(/\r?\n/).filter(Boolean);

function BackupOptionFields({
	excludes,
	tags,
	setExcludes,
	setTags,
	disabled,
}: {
	readonly excludes: string;
	readonly tags: string;
	readonly setExcludes: (value: string) => void;
	readonly setTags: (value: string) => void;
	readonly disabled: boolean;
}) {
	const { t } = useMessages(messages);
	return (
		<Stack gap="small">
			<Field.Root disabled={disabled}>
				<Field.Label>{t("excludeLabel")}</Field.Label>
				<TextArea value={excludes} onValueChange={setExcludes} />
			</Field.Root>
			<Field.Root disabled={disabled}>
				<Field.Label>{t("tagsLabel")}</Field.Label>
				<TextArea value={tags} onValueChange={setTags} />
			</Field.Root>
			<RowNote>{t("backupOptionsNote")}</RowNote>
		</Stack>
	);
}

function MachinePicker({
	workspace,
	value,
	onChange,
	disabled,
}: {
	readonly workspace: WorkspaceId;
	readonly value: MachineId | undefined;
	readonly onChange: (machine: MachineId) => void;
	readonly disabled?: boolean;
}) {
	const { t } = useMessages(messages);
	const machines = useMachines(workspace);
	if (machines.kind === "loading") return <RowNote>{t("machineLabel")}…</RowNote>;
	if (machines.kind !== "ready") return <ErrorLine text={t("machineMissing")} />;
	const items = machines.rows
		.filter((row) => row.access === "use" && row.status !== "unavailable")
		.map(({ machine, name }) => ({ value: machine, label: name }));
	return (
		<Stack gap="small">
			<RowHeading>{t("machineLabel")}</RowHeading>
			{items.length === 0 ? (
				<ErrorLine text={t("machineMissing")} />
			) : disabled ? (
				<Text>{items.find(({ value: id }) => id === value)?.label ?? t("machineMissing")}</Text>
			) : (
				<TargetPicker
					items={items}
					label={t("machineLabel")}
					onChange={onChange}
					value={value ?? null}
					placeholder={t("machineMissing")}
				/>
			)}
		</Stack>
	);
}

export function RepositoryMake({ workspace, onState, blocked, prefill }: MakeProps<RepositoryInput>) {
	const { t } = useMessages(messages);
	const draftHold = useHeld(ResticDraft, {}, EMPTY_READ);
	const draft = draftHold.kind === "ready" ? draftHold.held.plain : undefined;
	const stageAction = useAction();
	const [repository, setRepository] = useState(prefill?.repository ?? "");
	const [machine, setMachine] = useState<MachineId | undefined>(prefill?.machine);
	const [pathsText, setPathsText] = useState((prefill?.paths ?? []).join("\n"));
	const [excludes, setExcludes] = useState((prefill?.excludes ?? []).join("\n"));
	const [tags, setTags] = useState((prefill?.tags ?? []).join("\n"));
	const [password, setPassword] = useState("");
	const [envText, setEnvText] = useState("");
	const [retention, setRetention] = useState<Record<string, string>>({
		keepLast: String(prefill?.retention?.keepLast ?? 7),
		keepDaily: String(prefill?.retention?.keepDaily ?? 7),
		keepWeekly: String(prefill?.retention?.keepWeekly ?? 4),
		keepMonthly: String(prefill?.retention?.keepMonthly ?? 6),
	});
	const [staged, setStaged] = useState<CredentialHandle | null>(null);

	const paths = useMemo(
		() =>
			pathsText
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean),
		[pathsText],
	);
	const repositoryOk = (() => {
		try {
			validateRepositoryUri(repository);
			return true;
		} catch {
			return false;
		}
	})();
	const pathsOk = (() => {
		try {
			validateBackupPaths(paths);
			return true;
		} catch {
			return false;
		}
	})();

	useMakeState(onState, (): MakeState<RepositoryInput> => {
		if (draftHold.kind === "loading" || stageAction.pending) return { kind: "waiting" };
		if (!repositoryOk) return { kind: "missing", line: t("makeMissingRepository") };
		if (!machine) return { kind: "missing", line: t("machineMissing") };
		if (!pathsOk) return { kind: "missing", line: t("makeMissingPaths") };
		if (!staged) return { kind: "missing", line: t("makeMissingPassword") };
		let options: ReturnType<typeof validateBackupOptions>;
		try {
			options = validateBackupOptions(textLines(excludes), textLines(tags));
		} catch {
			return { kind: "missing", line: t("invalidOptions") };
		}
		return {
			kind: "ready",
			input: {
				repository: validateRepositoryUri(repository),
				machine,
				paths: validateBackupPaths(paths),
				retention: retentionFrom(retention),
				...options,
				credentialHandle: staged,
			},
		};
	}, [
		draftHold.kind,
		stageAction.pending,
		repositoryOk,
		machine,
		pathsOk,
		staged,
		repository,
		paths,
		retention,
		excludes,
		tags,
		t,
	]);

	const busy = blocked || stageAction.pending;
	return (
		<Stack data-restic-make="" gap="small">
			<Field.Root disabled={busy}>
				<Field.Label>{t("repositoryLabel")}</Field.Label>
				<Input
					autoComplete="off"
					data-restic-input="repository"
					onValueChange={setRepository}
					placeholder={t("repositoryPlaceholder")}
					value={repository}
				/>
			</Field.Root>
			<MachinePicker disabled={busy} onChange={setMachine} value={machine} workspace={workspace} />
			<Field.Root disabled={busy}>
				<Field.Label>{t("pathsLabel")}</Field.Label>
				<TextArea
					data-restic-input="paths"
					onValueChange={setPathsText}
					placeholder={t("pathsPlaceholder")}
					value={pathsText}
				/>
			</Field.Root>
			<BackupOptionFields
				disabled={busy}
				excludes={excludes}
				tags={tags}
				setExcludes={setExcludes}
				setTags={setTags}
			/>
			<RetentionFields
				disabled={busy}
				onChange={(key, value) => setRetention((prev) => ({ ...prev, [key]: value }))}
				values={retention}
			/>
			<Field.Root disabled={busy}>
				<Field.Label>{t("passwordLabel")}</Field.Label>
				<Input
					autoComplete="off"
					data-restic-input="password"
					onValueChange={(next) => {
						setPassword(next);
						setStaged(null);
					}}
					placeholder={t("passwordPlaceholder")}
					type="password"
					value={password}
				/>
			</Field.Root>
			<Field.Root disabled={busy}>
				<Field.Label>{t("envLabel")}</Field.Label>
				<TextArea
					data-restic-input="env"
					onValueChange={(next) => {
						setEnvText(next);
						setStaged(null);
					}}
					placeholder={t("envPlaceholder")}
					value={envText}
				/>
			</Field.Root>
			<Button
				disabled={busy || !draft || !password}
				onClick={() =>
					void stageAction.run(async (ctx) => {
						const env = parseCredentialEnv(envText);
						const result = await draft!.stageCredential(
							{ password, ...(Object.keys(env).length ? { env } : {}) },
							ctx,
						);
						setStaged(result.credentialHandle);
						setPassword("");
						setEnvText("");
					})
				}
				pending={stageAction.pending}
			>
				{t("stageCredential")}
			</Button>
			{staged ? <RowNote>{t("credentialStaged")}</RowNote> : null}
			<ErrorLine text={stageAction.error} />
		</Stack>
	);
}

export function RepositoryStatus({ held }: ThingSettingsProps<typeof RepositoryKind, typeof SUMMARY_READ>) {
	const { t } = useMessages(messages);
	const { summary } = held.data;
	return (
		<Text data-restic-status={summary.running ?? "idle"}>
			{summary.running
				? t("running")
				: summary.history[0]
					? summary.history[0].ok
						? t("lastRunOk")
						: t("lastRunFailed")
					: t("neverRun")}
		</Text>
	);
}

function formatDate(value: string | number, exact = false): string {
	const date = new Date(value);
	return Number.isFinite(date.valueOf())
		? new Intl.DateTimeFormat(undefined, {
				dateStyle: "medium",
				timeStyle: exact ? "long" : "short",
			}).format(date)
		: "—";
}

function RunFailure(result: { ok: boolean; summary: string; exitCode: number }) {
	if (!result.ok) throw new Error(`${result.summary} (${result.exitCode})`);
}

function SnapshotItem({
	snapshot,
	browse,
	browseDisabled,
	browser,
	restore,
}: {
	readonly snapshot: SnapshotRow;
	readonly browse?: ((trigger: HTMLButtonElement) => void) | undefined;
	readonly browseDisabled?: boolean;
	readonly browser?: ReactNode;
	readonly restore?: (() => void) | undefined;
}) {
	const { t } = useMessages(messages);
	return (
		<li>
			<Collapsible.Root>
				<div className={styles.snapshotRow}>
					<div>
						<strong>{formatDate(snapshot.time)}</strong>
						<RowNote>
							{snapshot.hostname || "—"} · <code>{snapshot.shortId}</code> ·{" "}
							{t("pathCount", snapshot.paths.length)}
						</RowNote>
					</div>
					<div className={styles.actions}>
						<Collapsible.Trigger
							aria-label={t("snapshotDetailsFor", snapshot.shortId)}
							render={<Button hierarchy="tertiary" density="compact" />}
						>
							{t("snapshotDetails")}
						</Collapsible.Trigger>
						{browse ? (
							<Button
								aria-label={t("browseSnapshotFor", snapshot.shortId)}
								disabled={browseDisabled}
								density="compact"
								hierarchy="tertiary"
								onClick={(event) => browse(event.currentTarget)}
							>
								{t("browseFiles")}
							</Button>
						) : null}
						{restore ? (
							<Button
								aria-label={t("restoreSnapshotFor", snapshot.shortId)}
								density="compact"
								hierarchy="tertiary"
								onClick={restore}
							>
								{t("reviewRestore")}
							</Button>
						) : null}
					</div>
				</div>
				<Collapsible.Panel className={styles.details}>
					<dl className={styles.facts}>
						<div>
							<dt>{t("snapshotId")}</dt>
							<dd>
								<code>{snapshot.id}</code>
							</dd>
						</div>
						<div>
							<dt>{t("snapshotCreated")}</dt>
							<dd>{formatDate(snapshot.time, true)}</dd>
						</div>
						<div>
							<dt>{t("snapshotHost")}</dt>
							<dd>{snapshot.hostname || "—"}</dd>
						</div>
						<div>
							<dt>{t("snapshotPaths")}</dt>
							<dd>
								{snapshot.paths.length ? (
									<ul>
										{snapshot.paths.map((path, i) => (
											<li key={`${i}:${path}`}>
												<code>{path}</code>
											</li>
										))}
									</ul>
								) : (
									t("none")
								)}
							</dd>
						</div>
						<div>
							<dt>{t("snapshotTags")}</dt>
							<dd>{snapshot.tags.join(", ") || t("none")}</dd>
						</div>
					</dl>
				</Collapsible.Panel>
			</Collapsible.Root>
			{browser}
		</li>
	);
}

function RunStatus({ summary }: { readonly summary: RepositorySummary }) {
	const { t } = useMessages(messages);
	const { running, progress, history } = summary;
	if (!running)
		return <RowNote>{history[0] ? t(history[0].ok ? "lastRunOk" : "lastRunFailed") : t("neverRun")}</RowNote>;
	return (
		<Stack gap="small">
			<RowNote>
				{t("operationRunning", t(`run_${running}`))}
				{progress ? ` · ${formatDate(progress.startedAt)}` : ""}
			</RowNote>
			{progress?.percent != null ? (
				<progress aria-label={t("runProgress")} max={100} value={progress.percent}>
					{progress.percent}%
				</progress>
			) : null}
			{progress?.filesDone != null && progress.totalFiles != null ? (
				<RowNote>{t("runFiles", progress.filesDone, progress.totalFiles)}</RowNote>
			) : null}
		</Stack>
	);
}

type Review =
	| {
			readonly kind: "restore";
			readonly snapshot: SnapshotRow;
			readonly summary: RepositorySummary;
			readonly selection?: RestoreSelection;
	  }
	| {
			readonly kind: "forget";
			readonly summary: RepositorySummary;
			readonly plan: PrunePreview & { readonly previewId: string };
	  }
	| { readonly kind: "init"; readonly summary: RepositorySummary };

function RepositoryReview({
	review,
	close,
	run,
}: {
	readonly review: Review;
	readonly close: () => void;
	readonly run: (
		input: { confirm: string; target: string },
		ctx: Parameters<Parameters<typeof ConfirmSheet>[0]["onConfirm"]>[0],
	) => Promise<unknown>;
}) {
	const { t } = useMessages(messages);
	const [confirm, setConfirm] = useState("");
	const [target, setTarget] = useState("");
	const token = review.kind === "restore" ? review.snapshot.shortId : review.kind === "forget" ? "prune" : "init";
	const { repository, machine, retention } = review.summary;
	const selection = review.kind === "restore" ? review.selection : undefined;
	return (
		<ConfirmSheet
			act={t(review.kind === "restore" ? "restore" : review.kind === "forget" ? "prune" : "initRepository")}
			title={t(
				review.kind === "restore" ? "reviewRestore" : review.kind === "forget" ? "reviewPrune" : "reviewInit",
			)}
			text={t(
				review.kind === "restore"
					? selection
						? "selectionConsequence"
						: "restoreConsequence"
					: review.kind === "forget"
						? "pruneConsequence"
						: "initConsequence",
			)}
			onClose={close}
			onConfirm={(ctx) => run({ confirm, target }, ctx)}
			data={{ "data-restic-review": review.kind }}
		>
			<Stack gap="small">
				<dl className={styles.facts}>
					<div>
						<dt>{t("repositoryLabel")}</dt>
						<dd>
							<code>{repository}</code>
						</dd>
					</div>
					<div>
						<dt>{t("machineLabel")}</dt>
						<dd>{machine}</dd>
					</div>
					{review.kind === "restore" ? (
						<div>
							<dt>{t("snapshotId")}</dt>
							<dd>
								<code>{review.snapshot.id}</code> · {review.snapshot.hostname} ·{" "}
								{formatDate(review.snapshot.time)}
							</dd>
						</div>
					) : null}
					{review.kind === "forget" ? (
						<>
							<div>
								<dt>{t("keepLastLabel")}</dt>
								<dd>{retention.keepLast}</dd>
							</div>
							<div>
								<dt>{t("keepDailyLabel")}</dt>
								<dd>{retention.keepDaily}</dd>
							</div>
							<div>
								<dt>{t("keepWeeklyLabel")}</dt>
								<dd>{retention.keepWeekly}</dd>
							</div>
							<div>
								<dt>{t("keepMonthlyLabel")}</dt>
								<dd>{retention.keepMonthly}</dd>
							</div>
						</>
					) : null}
				</dl>
				{review.kind === "forget" ? (
					<>
						<RowHeading>{t("pruneSnapshotCount", review.plan.snapshotIds.length)}</RowHeading>
						<ul className={styles.pruneIds} aria-label={t("pruneSnapshotList")}>
							{review.plan.snapshotIds.map((id) => (
								<li key={id}>
									<code>{id}</code>
								</li>
							))}
						</ul>
						<RowNote>{t("prunePreviewExpiry", formatDate(review.plan.expiresAt))}</RowNote>
					</>
				) : null}
				{selection ? (
					<>
						<RowHeading>{t("selectionReviewTitle")}</RowHeading>
						<ul className={styles.pruneIds} aria-label={t("selectionReviewTitle")}>
							{selection.paths.map((path) => (
								<li key={path}>
									<code>{path}</code>
								</li>
							))}
						</ul>
						<RowNote>{t("selectionExpiry", formatDate(selection.expiresAt))}</RowNote>
					</>
				) : null}
				{review.kind === "restore" ? (
					<Field.Root>
						<Field.Label>{t("restoreTargetLabel")}</Field.Label>
						<Input onValueChange={setTarget} value={target} />
					</Field.Root>
				) : null}
				<Field.Root>
					<Field.Label>{t("confirmText", token)}</Field.Label>
					<Input onValueChange={setConfirm} value={confirm} autoComplete="off" />
				</Field.Root>
			</Stack>
		</ConfirmSheet>
	);
}

export function RepositoryScreen({ held }: Pick<ThingViewProps<typeof RepositoryKind, typeof SUMMARY_READ>, "held">) {
	const { t } = useMessages(messages);
	const { summary } = held.data;
	const { run, inspect, destructive } = held.can;
	const action = useAction(held);
	const [review, setReview] = useState<Review | null>(null);
	const busy = action.pending || summary.running !== null || !summary.credentialConfigured;
	const [folder, setFolder] = useState<{
		snapshotId: string;
		directory: string;
		revision: number;
		listing: SnapshotListing;
		trigger: HTMLButtonElement;
	} | null>(null);
	useEffect(() => {
		if (
			folder &&
			(!inspect ||
				folder.revision !== summary.configRevision ||
				!summary.snapshots.some(({ id }) => id === folder.snapshotId))
		)
			setFolder(null);
	}, [folder, inspect, summary.configRevision, summary.snapshots]);
	const browse = (snapshot: SnapshotRow, directory: string, trigger: HTMLButtonElement) => {
		if (busy || !inspect) return;
		const revision = summary.configRevision;
		void action.run(async (ctx) => {
			const listing = await inspect.browseSnapshot(
				{ snapshotId: snapshot.id, directory, expectedRevision: revision },
				ctx,
			);
			setFolder({ snapshotId: snapshot.id, directory, revision, listing, trigger });
		});
	};
	return (
		<Stack data-restic-view="" gap="small">
			<Text>{summary.repository}</Text>
			{!summary.credentialConfigured ? <RowNote>{t("credentialMissing")}</RowNote> : null}
			<RunStatus summary={summary} />
			<RowHeading>{t("snapshotsHeading")}</RowHeading>
			{summary.snapshotsAt !== null ? (
				<RowNote>{t("snapshotsRefreshed", formatDate(summary.snapshotsAt))}</RowNote>
			) : null}
			{run ? (
				<div className={styles.actions}>
					<Button
						density="compact"
						disabled={busy}
						onClick={() => void action.run(async (ctx) => RunFailure(await run.backup({}, ctx)))}
					>
						{t("runBackup")}
					</Button>
					<Button
						hierarchy="secondary"
						density="compact"
						disabled={busy}
						onClick={() => void action.run(async (ctx) => RunFailure(await run.check({}, ctx)))}
					>
						{t("runCheck")}
					</Button>
					<Button
						hierarchy="tertiary"
						density="compact"
						disabled={busy}
						onClick={() => void action.run((ctx) => run.listSnapshots({}, ctx))}
					>
						{t("refreshSnapshots")}
					</Button>
				</div>
			) : (
				<RowNote>{t("readOnlyNote")}</RowNote>
			)}
			<ErrorLine text={action.error} />
			{inspect && summary.snapshots.length > 1 ? (
				<SnapshotComparison
					key={`${summary.configRevision}:${summary.snapshotsAt}`}
					snapshots={summary.snapshots}
					ready={!busy}
					compare={(snapshotId, otherSnapshotId, ctx) =>
						inspect.diffSnapshots({ snapshotId, otherSnapshotId, expectedRevision: summary.configRevision }, ctx)
					}
				/>
			) : null}
			{summary.snapshots.length ? (
				<ul className={styles.snapshots}>
					{summary.snapshots.map((snapshot) => (
						<SnapshotItem
							key={snapshot.id}
							snapshot={snapshot}
							browse={inspect ? (trigger) => browse(snapshot, "/", trigger) : undefined}
							browseDisabled={busy}
							browser={
								inspect && folder?.snapshotId === snapshot.id && folder.revision === summary.configRevision ? (
									<SnapshotBrowser
										key={folder.directory}
										directory={folder.directory}
										listing={folder.listing}
										busy={busy}
										navigate={(path) => browse(snapshot, path, folder.trigger)}
										close={() => {
											setFolder(null);
											folder.trigger.focus();
										}}
										review={
											destructive
												? (paths) =>
														void action.run(async (ctx) => {
															const selection = await destructive.previewRestore(
																{
																	snapshotId: snapshot.id,
																	paths,
																	expectedRevision: summary.configRevision,
																},
																ctx,
															);
															setReview({ kind: "restore", snapshot, summary, selection });
														})
												: undefined
										}
									/>
								) : null
							}
							restore={
								destructive && !busy ? () => setReview({ kind: "restore", snapshot, summary }) : undefined
							}
						/>
					))}
				</ul>
			) : (
				<RowNote>{t(summary.snapshotsAt === null ? "noSnapshots" : "emptySnapshots")}</RowNote>
			)}
			<RowHeading>{t("historyHeading")}</RowHeading>
			{summary.history.length ? (
				<RowList>
					{summary.history.map((entry, i) => (
						<ValueRow
							key={`${entry.startedAt}-${entry.kind}-${i}`}
							label={`${t(`run_${entry.kind}`)} · ${formatDate(entry.startedAt)}`}
							value={`${entry.trigger ? `${t(entry.trigger === "scheduled" ? "triggerScheduled" : "triggerManual")} · ` : ""}${t(entry.ok ? "runSucceeded" : "runFailed")} · ${entry.summary}`}
						/>
					))}
				</RowList>
			) : (
				<RowNote>{t("noHistory")}</RowNote>
			)}
			{destructive && review?.kind === "restore" ? (
				<RepositoryReview
					review={review}
					close={() => setReview(null)}
					run={async ({ confirm, target }, ctx) =>
						RunFailure(
							await destructive.restore(
								{
									confirm,
									target,
									snapshotId: review.snapshot.id,
									...(review.selection ? { selectionId: review.selection.selectionId } : {}),
									expectedRevision: review.summary.configRevision,
								},
								ctx,
							),
						)
					}
				/>
			) : null}
		</Stack>
	);
}

function BackupScheduleAudit({
	thing,
	workspace,
}: Pick<ThingSettingsProps<typeof RepositoryKind>, "thing" | "workspace">) {
	const { t } = useMessages(messages);
	const hold = useHeld(RepositoryKind.contract, { thing, workspace }, ["scheduleAudit"] as const);
	if (hold.kind !== "ready" || !hold.held.data.scheduleAudit?.length) return null;
	const labels = {
		blocked: t("scheduleBlocked"),
		busy: t("scheduleBusy"),
		failed: t("scheduleFailed"),
		interrupted: t("scheduleInterrupted"),
		missed: t("scheduleMissed"),
		succeeded: t("scheduleSucceeded"),
		rotated: t("scheduleRotated"),
		"rotation-failed": t("scheduleRotationFailed"),
		"rotation-uncertain": t("scheduleRotationUncertain"),
	};
	return (
		<>
			<RowHeading>{t("scheduleAuditHeading")}</RowHeading>
			<RowNote>{t("scheduleAuditNote")}</RowNote>
			<RowList>
				{hold.held.data.scheduleAudit.map((attempt, index) => (
					<ValueRow
						key={`${attempt.at}-${index}`}
						label={`${labels[attempt.outcome]} · ${formatDate(attempt.at)}`}
						value={attempt.detail ?? attempt.authorizer ?? t("scheduleUnknownAuthorizer")}
					/>
				))}
			</RowList>
		</>
	);
}

function BackupSchedule({
	held,
	readOnly,
	workspace,
}: Pick<ThingSettingsProps<typeof RepositoryKind, typeof SETTINGS_READ>, "held" | "readOnly"> & {
	readonly workspace: WorkspaceId;
}) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const { summary, schedule } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const [cron, setCron] = useState(schedule?.cron ?? "0 3 * * *");
	const [timezone, setTimezone] = useState(
		schedule?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
	);
	// Use the schedule this form was opened on, so a stale draft cannot overwrite another editor's changes.
	const [expected, setExpected] = useState(schedule?.revision ?? null);
	const [autoRotate, setAutoRotate] = useState(schedule?.autoRotate ?? false);
	const [rotationHost, setRotationHost] = useState(schedule?.rotationHost ?? "");
	const machines = useMachines(workspace);
	const machineName =
		machines.kind === "ready"
			? (machines.rows.find((row) => row.machine === summary.machine)?.name ?? String(summary.machine))
			: String(summary.machine);
	const [configRevision] = useState(summary.configRevision);
	const effectivePaths = useMemo(() => {
		try {
			return effectiveBackupPaths(summary.paths);
		} catch {
			return [];
		}
	}, [summary.paths]);
	const staleDraft = expected !== schedule?.revision && !(expected === null && schedule === null);
	const changed = summary.configRevision !== configRevision;
	const needsReview = schedule !== null && schedule.configRevision !== summary.configRevision;
	const next = schedule?.nextAt;
	const format = (at: number) =>
		new Intl.DateTimeFormat(undefined, {
			dateStyle: "medium",
			timeStyle: "short",
			timeZone: schedule?.timezone,
		}).format(at);
	const outcome = schedule?.last?.outcome;
	const labels = {
		blocked: t("scheduleBlocked"),
		busy: t("scheduleBusy"),
		failed: t("scheduleFailed"),
		interrupted: t("scheduleInterrupted"),
		missed: t("scheduleMissed"),
		succeeded: t("scheduleSucceeded"),
		rotated: t("scheduleRotated"),
		"rotation-failed": t("scheduleRotationFailed"),
		"rotation-uncertain": t("scheduleRotationUncertain"),
	};
	return (
		<Stack gap="small">
			<RowHeading>{t("scheduleHeading")}</RowHeading>
			<RowNote>{t("scheduleNote")}</RowNote>
			{schedule?.rotationDisarmed && <ErrorLine text={schedule.rotationDisarmed} />}
			<RowList>
				<ValueRow
					label={t("scheduleNext")}
					value={needsReview ? t("scheduleNeedsReview") : next == null ? t("scheduleOff") : format(next)}
				/>
				{schedule?.running ? (
					<ValueRow label={t("scheduleLast")} value={t("scheduleRunning")} />
				) : (
					outcome && (
						<ValueRow label={t("scheduleLast")} value={`${labels[outcome]} · ${format(schedule.last!.at)}`} />
					)
				)}
			</RowList>
			{edit && (
				<>
					<Field.Root>
						<Field.Label>{t("scheduleCron")}</Field.Label>
						<Input value={cron} onValueChange={setCron} maxLength={128} />
					</Field.Root>
					<Field.Root>
						<Field.Label>{t("scheduleTimezone")}</Field.Label>
						<Input value={timezone} onValueChange={setTimezone} maxLength={100} />
					</Field.Root>
					<Field.Root>
						<Field.Label>{t("scheduleAutoRotate")}</Field.Label>
						<Checkbox.Root
							aria-label={t("scheduleAutoRotate")}
							checked={autoRotate}
							onCheckedChange={(checked) => setAutoRotate(checked === true)}
						>
							<Checkbox.Indicator />
						</Checkbox.Root>
						<RowNote>{t("scheduleAutoRotateNote")}</RowNote>
					</Field.Root>
					{autoRotate && (
						<Stack gap="xSmall" data-restic-rotation-review="">
							<Field.Root>
								<Field.Label>{t("scheduleRotationHost")}</Field.Label>
								<Input value={rotationHost} onValueChange={setRotationHost} maxLength={256} />
							</Field.Root>
							<RowList>
								<ValueRow label={t("repositoryLabel")} value={summary.repository} />
								<ValueRow label={t("machineLabel")} value={machineName} />
								<ValueRow label={t("scheduleRotationPaths")} value={effectivePaths.join("\n")} />
								<ValueRow
									label={t("scheduleRotationTags")}
									value={summary.tags.length ? summary.tags.join("\n") : t("scheduleRotationUntagged")}
								/>
								<ValueRow
									label={t("retentionHeading")}
									value={t("scheduleRotationRetention", summary.retention)}
								/>
								<ValueRow label={t("scheduleRotationCap")} value="32" />
							</RowList>
							<RowNote>{t("scheduleAutoRotateConsequence")}</RowNote>
						</Stack>
					)}
					{(staleDraft || changed) && <RowNote>{t("scheduleReload")}</RowNote>}
					<div className={styles.actions}>
						<Button
							disabled={
								action.pending ||
								changed ||
								staleDraft ||
								!cron.trim() ||
								!timezone.trim() ||
								!summary.credentialConfigured ||
								(autoRotate &&
									(!rotationHost.trim() ||
										effectivePaths.length === 0 ||
										!retentionKeepsSomething(summary.retention))) ||
								summary.running !== null
							}
							pending={action.pending}
							onClick={() =>
								void action.run(async (ctx) => {
									const saved = await edit.setSchedule(
										{
											expectedRevision: configRevision,
											expectedSchedule: expected,
											cron,
											timezone,
											...(autoRotate ? { rotation: { host: rotationHost, maxDeletes: 32 } } : {}),
										},
										ctx,
									);
									setExpected(saved);
								})
							}
						>
							{t("scheduleEnable")}
						</Button>
						{(next != null || schedule?.running) && schedule && (
							<Button
								hierarchy="secondary"
								disabled={action.pending || staleDraft}
								onClick={() =>
									void action.run(async (ctx) => {
										setExpected(await edit.pauseSchedule({ expectedSchedule: schedule.revision }, ctx));
									})
								}
							>
								{t("schedulePause")}
							</Button>
						)}
					</div>
				</>
			)}
		</Stack>
	);
}

export function RepositorySettings({
	held,
	thing,
	workspace,
	readOnly,
}: ThingSettingsProps<typeof RepositoryKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const { summary } = held.data;
	const can = held.can;
	const action = useAction(held);
	const draftHold = useHeld(ResticDraft, {}, EMPTY_READ);
	const draft = draftHold.kind === "ready" ? draftHold.held.plain : undefined;
	const [repository, setRepository] = useState(summary.repository);
	const [machine, setMachine] = useState<MachineId | undefined>(summary.machine);
	const [pathsText, setPathsText] = useState(summary.paths.join("\n"));
	const [excludes, setExcludes] = useState(summary.excludes.join("\n"));
	const [tags, setTags] = useState(summary.tags.join("\n"));
	const [retention, setRetention] = useState<Record<string, string>>({
		keepLast: String(summary.retention.keepLast),
		keepDaily: String(summary.retention.keepDaily),
		keepWeekly: String(summary.retention.keepWeekly),
		keepMonthly: String(summary.retention.keepMonthly),
	});
	const [password, setPassword] = useState("");
	const [envText, setEnvText] = useState("");
	const [revision, setRevision] = useState(summary.configRevision);
	const [review, setReview] = useState<Review | null>(null);
	const [pruneNotice, setPruneNotice] = useState(false);

	if (!can.edit || readOnly) {
		return (
			<Stack data-restic-settings="" gap="small">
				<Text>{summary.repository}</Text>
				<RowNote>{t("readOnlyNote")}</RowNote>
				<BackupSchedule held={held} readOnly workspace={workspace} />
			</Stack>
		);
	}
	const edit = can.edit;
	const busy = action.pending || summary.running !== null;
	return (
		<Stack data-restic-settings="" gap="small">
			<Field.Root>
				<Field.Label>{t("repositoryLabel")}</Field.Label>
				<Input data-restic-input="settings-repository" onValueChange={setRepository} value={repository} />
			</Field.Root>
			<MachinePicker onChange={setMachine} value={machine} workspace={workspace} />
			<Field.Root>
				<Field.Label>{t("pathsLabel")}</Field.Label>
				<TextArea data-restic-input="settings-paths" onValueChange={setPathsText} value={pathsText} />
			</Field.Root>
			<BackupOptionFields
				disabled={busy}
				excludes={excludes}
				tags={tags}
				setExcludes={setExcludes}
				setTags={setTags}
			/>
			<RetentionFields
				onChange={(key, value) => setRetention((prev) => ({ ...prev, [key]: value }))}
				values={retention}
			/>
			<Button
				disabled={busy || !machine}
				onClick={() =>
					void action.run(async (ctx) =>
						setRevision(
							(
								await edit.setRepository(
									{
										expectedRevision: revision,
										repository,
										machine: machine!,
										paths: pathsText
											.split("\n")
											.map((line) => line.trim())
											.filter(Boolean),
										retention: retentionFrom(retention),
										...validateBackupOptions(textLines(excludes), textLines(tags)),
									},
									ctx,
								)
							).configRevision,
						),
					)
				}
				pending={action.pending}
			>
				{t("saveSettings")}
			</Button>
			<RowNote>{summary.credentialConfigured ? t("credentialConfigured") : t("credentialMissing")}</RowNote>
			<Field.Root>
				<Field.Label>{t("passwordLabel")}</Field.Label>
				<Input
					autoComplete="off"
					data-restic-input="settings-password"
					onValueChange={setPassword}
					type="password"
					value={password}
				/>
			</Field.Root>
			<Field.Root>
				<Field.Label>{t("envLabel")}</Field.Label>
				<TextArea data-restic-input="settings-env" onValueChange={setEnvText} value={envText} />
			</Field.Root>
			<Button
				disabled={busy || !draft || !password}
				onClick={() =>
					void action.run(async (ctx) => {
						const env = parseCredentialEnv(envText);
						const staged = await draft!.stageCredential(
							{ password, ...(Object.keys(env).length ? { env } : {}) },
							ctx,
						);
						setPassword("");
						setEnvText("");
						try {
							setRevision(
								(
									await edit.setCredential(
										{ credentialHandle: staged.credentialHandle, expectedRevision: revision },
										ctx,
									)
								).configRevision,
							);
						} finally {
							await draft!
								.dropCredential({ credentialHandle: staged.credentialHandle }, ctx)
								.catch(() => undefined);
						}
					})
				}
				pending={action.pending}
			>
				{t("replaceCredential")}
			</Button>
			<Button
				disabled={busy || !summary.credentialConfigured}
				onClick={() =>
					void action.run(async (ctx) =>
						setRevision((await edit.clearCredential({ expectedRevision: revision }, ctx)).configRevision),
					)
				}
				pending={action.pending}
			>
				{t("clearCredential")}
			</Button>
			<RowNote>{t("retargetNote")}</RowNote>
			<BackupSchedule held={held} readOnly={false} workspace={workspace} />
			<BackupScheduleAudit thing={thing} workspace={workspace} />
			<div className={styles.actions}>
				<Button
					hierarchy="tertiary"
					disabled={busy || !summary.credentialConfigured}
					onClick={() => setReview({ kind: "init", summary })}
				>
					{t("reviewInit")}
				</Button>
				{can.destructive ? (
					<Button
						hierarchy="tertiary"
						disabled={busy || !summary.credentialConfigured || !retentionKeepsSomething(summary.retention)}
						onClick={() => {
							const destructive = can.destructive;
							if (!destructive) return;
							void action.run(async (ctx) => {
								setPruneNotice(false);
								const plan = await destructive.previewPrune({ expectedRevision: summary.configRevision }, ctx);
								if (plan.previewId)
									setReview({ kind: "forget", summary, plan: { ...plan, previewId: plan.previewId } });
								else setPruneNotice(true);
							});
						}}
					>
						{t("reviewPrune")}
					</Button>
				) : null}
			</div>
			{pruneNotice && <RowNote>{t("noPruneMatches")}</RowNote>}
			{review && (
				<RepositoryReview
					review={review}
					close={() => setReview(null)}
					run={async ({ confirm }, ctx) => {
						const expectedRevision = review.summary.configRevision;
						if (review.kind === "init") RunFailure(await edit.init({ confirm, expectedRevision }, ctx));
						if (review.kind === "forget" && can.destructive)
							RunFailure(
								await can.destructive.forgetPrune(
									{ confirm, expectedRevision, previewId: review.plan.previewId },
									ctx,
								),
							);
					}}
				/>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}
