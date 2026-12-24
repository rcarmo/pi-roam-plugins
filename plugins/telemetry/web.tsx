// Web facet for `rcarmo.telemetry`: provides `Your preferences -> Telemetry` for configuring
// remote Carbon TCP shipping and VictoriaMetrics / Graphite multi-instance queries in `rcarmo.usage`.

import { Button, Stack } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	CheckRow,
	type Command,
	command,
	ErrorLine,
	type Held,
	pageHold,
	RowHeading,
	RowList,
	RowNote,
	SettingsIcon,
	useAction,
	useCommand,
	useHeld,
	useMe,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { type FormEvent, useEffect, useState } from "react";
import {
	DEFAULT_CARBON_PORT,
	DEFAULT_INTERVAL_MINUTES,
	DEFAULT_METRIC_PREFIX,
	DEFAULT_QUERY_PORT,
	TelemetryAdmin,
	type TelemetryConfig,
	type TelemetryStatus,
	telemetryMetricPrefix,
} from "./contract.ts";
import { TelemetryIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { telemetryPlugin } from "./plugin.ts";
import styles from "./telemetry.module.css";

export { TelemetryIcon } from "./icon.tsx";

const STATUS_READ = ["status"] as const;
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

export const OpenTelemetryCommand: Command = {
	id: telemetryPlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: SettingsIcon,
};

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${intFmt.format(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);

	const TelemetryPageHold = () => <TelemetryCommandFollower />;
	pageHold(self, TelemetryPageHold);
	command(self, OpenTelemetryCommand);

	preferenceSection(self, {
		name: "telemetry",
		title: messages.message("sectionTitle"),
		icon: TelemetryIcon,
		component: TelemetryPreferenceSection,
	});
});

function TelemetryCommandFollower() {
	const me = useMe();
	const signedIn = me?.kind === "person";
	useCommand(OpenTelemetryCommand, signedIn ? () => openModalRoute(MeModalRoute, ["telemetry"]) : undefined);
	return null;
}

export function TelemetryPreferenceSection() {
	const { t } = useMessages(messages);
	const me = useMe();
	const isOwner = me?.kind === "person" && me.owner;
	const hold = useHeld(TelemetryAdmin, isOwner ? {} : undefined, STATUS_READ);

	if (!isOwner || hold.kind === "unavailable") {
		return (
			<div className={styles.section} data-telemetry-settings="readonly">
				<RowNote>{t("ownerOnly")}</RowNote>
			</div>
		);
	}

	if (hold.kind === "loading") {
		return (
			<div className={styles.section} data-telemetry-settings="loading">
				<RowNote>{t("sectionNote")}</RowNote>
			</div>
		);
	}

	if (hold.kind === "failed") {
		return (
			<div className={styles.section} data-telemetry-settings="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return <TelemetryPreferenceForm held={hold.held} status={hold.held.data.status} />;
}

function TelemetryPreferenceForm({
	held,
	status,
}: {
	readonly held: Held<typeof TelemetryAdmin, typeof STATUS_READ>;
	readonly status: TelemetryStatus;
}) {
	const { t } = useMessages(messages);
	const saveAction = useAction();
	const testAction = useAction();
	const flushAction = useAction();
	const discardAction = useAction();

	const [enabled, setEnabled] = useState(status.config.enabled);
	const [host, setHost] = useState(status.config.host);
	const [port, setPort] = useState(String(status.config.port || DEFAULT_CARBON_PORT));
	const [queryPort, setQueryPort] = useState(String(status.config.queryPort || DEFAULT_QUERY_PORT));
	const [prefix, setPrefix] = useState(status.config.prefix || DEFAULT_METRIC_PREFIX);
	const [instance, setInstance] = useState(status.config.instance);
	const [intervalMinutes, setIntervalMinutes] = useState(
		String(status.config.intervalMinutes || DEFAULT_INTERVAL_MINUTES),
	);
	const [dirty, setDirty] = useState(false);
	const [confirmingDiscard, setConfirmingDiscard] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);

	useEffect(() => {
		if (dirty) return;
		setEnabled(status.config.enabled);
		setHost(status.config.host);
		setPort(String(status.config.port));
		setQueryPort(String(status.config.queryPort));
		setPrefix(status.config.prefix);
		setInstance(status.config.instance);
		setIntervalMinutes(String(status.config.intervalMinutes));
	}, [dirty, status.config]);

	const draftConfig = (): TelemetryConfig => ({
		enabled,
		host: host.trim(),
		port: Number(port),
		queryPort: Number(queryPort),
		prefix: prefix.trim(),
		instance: instance.trim(),
		intervalMinutes: Number(intervalMinutes),
	});

	const previewPrefix = `${telemetryMetricPrefix({
		prefix: prefix.trim() || DEFAULT_METRIC_PREFIX,
		instance: instance.trim() || "piroam",
	})}.<provider>.<model>`;

	const busy = saveAction.pending || testAction.pending || flushAction.pending || discardAction.pending;
	const hasQueuedWork = status.pendingSeries > 0 || status.queuedBatches > 0;

	const handleSave = (event: FormEvent) => {
		event.preventDefault();
		setNotice(null);
		void saveAction.run(async (ctx) => {
			await held.plain.configure(draftConfig(), ctx);
			setDirty(false);
			setNotice(t("savedNotice"));
		});
	};

	const handleTest = () => {
		setNotice(null);
		void testAction.run(async (ctx) => {
			const res = await held.plain.test(draftConfig(), ctx);
			setNotice(res.queryBackend === "graphite" ? t("testedGraphiteNotice") : t("testedVmNotice"));
		});
	};

	const handleFlush = () => {
		setNotice(null);
		void flushAction.run(async (ctx) => {
			const res = await held.plain.flushNow({}, ctx);
			setNotice(res.flushedBatches > 0 ? t("flushedNotice") : t("flushedEmptyNotice"));
		});
	};

	const handleDiscard = () => {
		setNotice(null);
		void discardAction.run(async (ctx) => {
			await held.plain.discard({ confirmed: true }, ctx);
			setConfirmingDiscard(false);
			setNotice(t("discardedNotice"));
		});
	};

	const activeError = saveAction.error ?? testAction.error ?? flushAction.error ?? discardAction.error ?? undefined;

	return (
		<form className={styles.section} data-telemetry-settings="ready" onSubmit={handleSave}>
			<RowNote>{t("sectionNote")}</RowNote>

			<RowList>
				<CheckRow
					checked={enabled}
					data={{ "data-telemetry-enable-checkbox": "" }}
					description={t("enableNote")}
					disabled={busy}
					label={t("enableLabel")}
					onChange={(next) => {
						setEnabled(next);
						setDirty(true);
						setNotice(null);
					}}
				/>
			</RowList>

			<div className={styles.formGrid}>
				<label className={`${styles.field} ${styles.fieldWide}`}>
					<span className={styles.label}>{t("hostLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						disabled={busy}
						maxLength={253}
						name="host"
						onChange={(e) => {
							setHost(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						placeholder={t("hostPlaceholder")}
						type="text"
						value={host}
					/>
				</label>

				<label className={styles.field}>
					<span className={styles.label}>{t("portLabel")}</span>
					<input
						className={styles.input}
						disabled={busy}
						max={65535}
						min={1}
						name="port"
						onChange={(e) => {
							setPort(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						required
						type="number"
						value={port}
					/>
				</label>

				<label className={styles.field}>
					<span className={styles.label}>{t("queryPortLabel")}</span>
					<input
						className={styles.input}
						disabled={busy}
						max={65535}
						min={1}
						name="queryPort"
						onChange={(e) => {
							setQueryPort(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						required
						type="number"
						value={queryPort}
					/>
				</label>

				<label className={styles.field}>
					<span className={styles.label}>{t("intervalLabel")}</span>
					<input
						className={styles.input}
						disabled={busy}
						max={60}
						min={1}
						name="intervalMinutes"
						onChange={(e) => {
							setIntervalMinutes(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						required
						type="number"
						value={intervalMinutes}
					/>
				</label>

				<label className={styles.field}>
					<span className={styles.label}>{t("prefixLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						disabled={busy}
						maxLength={64}
						name="prefix"
						onChange={(e) => {
							setPrefix(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						required
						type="text"
						value={prefix}
					/>
				</label>

				<label className={styles.field}>
					<span className={styles.label}>{t("instanceLabel")}</span>
					<input
						autoComplete="off"
						className={styles.input}
						disabled={busy}
						maxLength={80}
						name="instance"
						onChange={(e) => {
							setInstance(e.target.value);
							setDirty(true);
							setNotice(null);
						}}
						required
						type="text"
						value={instance}
					/>
				</label>
			</div>

			<div className={styles.previewBox}>
				<span className={styles.label}>{t("previewLabel")}</span>
				<code className={styles.codePath} data-telemetry-preview="">
					{previewPrefix}
				</code>
			</div>

			<RowNote>{t("securityNote")}</RowNote>

			{activeError ? <ErrorLine text={activeError} /> : null}
			{status.lastError && !activeError ? <ErrorLine text={status.lastError} /> : null}
			{notice ? (
				<output className={styles.notice} data-telemetry-notice="">
					{notice}
				</output>
			) : null}

			<div className={styles.buttonRow}>
				<span data-telemetry-save="" style={{ display: "contents" }}>
					<Button disabled={busy} hierarchy="primary" pending={saveAction.pending} type="submit">
						{t("saveAction")}
					</Button>
				</span>
				<span data-telemetry-test="" style={{ display: "contents" }}>
					<Button
						disabled={busy}
						hierarchy="secondary"
						onClick={handleTest}
						pending={testAction.pending}
						type="button"
					>
						{t("testAction")}
					</Button>
				</span>
				<span data-telemetry-flush="" style={{ display: "contents" }}>
					<Button
						disabled={busy || !status.config.host}
						hierarchy="secondary"
						onClick={handleFlush}
						pending={flushAction.pending}
						type="button"
					>
						{t("flushAction")}
					</Button>
				</span>
			</div>

			<Stack gap="xSmall">
				<RowHeading>{t("statusHeading")}</RowHeading>
				<RowList>
					<ValueRow
						label={t("stateLabel")}
						value={status.config.enabled ? t("statusEnabled") : t("statusDisabled")}
					/>
					<ValueRow label={t("pendingSeriesLabel")} value={intFmt.format(status.pendingSeries)} />
					<ValueRow
						label={t("queuedBatchesLabel")}
						value={`${intFmt.format(status.queuedBatches)} (${formatBytes(status.queuedBytes)})`}
					/>
					<ValueRow label={t("droppedBatchesLabel")} value={intFmt.format(status.droppedBatches)} />
					<ValueRow
						label={t("lastDeliveryLabel")}
						value={status.lastSuccess ? dateFmt.format(new Date(status.lastSuccess)) : t("lastDeliveryNever")}
					/>
				</RowList>
				<RowNote>{t("retentionNote")}</RowNote>
			</Stack>

			{hasQueuedWork ? (
				<div className={styles.buttonRow}>
					{confirmingDiscard ? (
						<>
							<span data-telemetry-confirm-discard="" style={{ display: "contents" }}>
								<Button
									disabled={busy}
									hierarchy="secondary"
									onClick={handleDiscard}
									pending={discardAction.pending}
									semantic="negative"
									type="button"
								>
									{t("confirmDiscardAction")}
								</Button>
							</span>
							<span data-telemetry-cancel-discard="" style={{ display: "contents" }}>
								<Button
									disabled={busy}
									hierarchy="secondary"
									onClick={() => setConfirmingDiscard(false)}
									type="button"
								>
									{t("cancelDiscardAction")}
								</Button>
							</span>
						</>
					) : (
						<span data-telemetry-discard="" style={{ display: "contents" }}>
							<Button
								disabled={busy}
								hierarchy="secondary"
								onClick={() => setConfirmingDiscard(true)}
								type="button"
							>
								{t("discardAction")}
							</Button>
						</span>
					)}
				</div>
			) : null}
		</form>
	);
}
