// Web facet for `rcarmo.usage`: contributes the `Usage` session split pane (`~side/rcarmo.usage.pane`)
// and `Your preferences -> Usage` ("Enable usage pane").
// Loosely coupled with `rcarmo.telemetry`: only shows the `This instance | All instances` switch
// and remote server status badge when `rcarmo.telemetry` is installed and active (`remoteAvailable`).

import { IconButton, Stack } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	contribute,
	defineFacet,
	type SessionId,
	Translations,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CheckRow,
	type Command,
	command,
	ErrorLine,
	type Held,
	pageHold,
	RefreshIcon,
	RowList,
	RowNote,
	SettingsIcon,
	useAction,
	useCommand,
	useEvents,
	useHeld,
	useMe,
	useMessages,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	type SidePartProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CacheRebillDiagnosticsCard, UsageCachingChart, UsageTokenChart } from "./charts.tsx";
import {
	LEGACY_TELEMETRY_PANE_PREF_KEY,
	messages,
	UsageAdmin,
	type UsageLiveStatus,
	UsagePaneClose,
	UsagePanePreference,
	type UsageReport,
	type UsageScope,
	type UsageWindowDays,
} from "./contract.ts";
import { UsagePane, UsageScopeSlot, UsageWindowSlot } from "./contract.web.ts";
import { UsageIcon } from "./icon.tsx";
import { usagePlugin } from "./plugin.ts";
import styles from "./usage.module.css";

export {
	assignRouteColors,
	CacheRebillDiagnosticsCard,
	providerModelColor,
	UsageCachingChart,
	UsageTokenChart,
} from "./charts.tsx";
export { UsageIcon } from "./icon.tsx";

const STATUS_READ = ["status"] as const;
const CURRENT_PREFS = ["current"] as const;
// The tab-name reporter is mounted for background tabs too; the pane content need not stay mounted.
const CLOSE_READ = [] as const;

function PaneCloseWatcher({ session }: { readonly session: SessionId }) {
	const tabs = useSessionTabs();
	const hold = useHeld(UsagePaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const prefix = `side:${UsagePane.part}`;
		const ids = tabs.views
			.filter(({ pane, closable }) => {
				if (!closable || (pane !== prefix && !pane.startsWith(`${prefix}/`))) return false;
				return true;
			})
			.map((view) => view.pane);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

export const OpenUsagePaneCommand: Command = {
	id: usagePlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: UsageIcon,
};

export const OpenUsageSettingsCommand: Command = {
	id: usagePlugin.id("open-settings"),
	title: messages.message("commandOpenSettings"),
	icon: SettingsIcon,
};

function UsageSessionCommands({ open }: SideCommandsProps<undefined>) {
	useCommand(OpenUsagePaneCommand, () => open());
	return null;
}

function makeUsageSidePart(inMenu: boolean): SessionPart {
	return sidePart({
		token: UsagePane,
		title: messages.message("paneTitle"),
		icon: UsageIcon,
		component: UsageSidePane,
		tabName: PaneCloseWatcher,
		route: { parse: () => ({ value: undefined, inner: [] }), format: () => [] },

		opens: inMenu ? "menu" : "open",
		...(inMenu ? { commands: UsageSessionCommands } : {}),
	});
}

const USAGE_MENU_PARTS: readonly SessionPart[] = [makeUsageSidePart(true)];
const USAGE_HIDDEN_PARTS: readonly SessionPart[] = [makeUsageSidePart(false)];

export default defineFacet((host, self) => {
	self.contribute(Translations, messages.translations);

	let setMenuInParts: ((inMenu: boolean) => void) | undefined;
	contribute(host, usagePlugin.id("session-parts"), (contribSelf) => {
		let currentInMenu = true;
		const partsCell = contribSelf.writable<readonly SessionPart[]>(USAGE_MENU_PARTS);
		setMenuInParts = (inMenu) => {
			if (currentInMenu === inMenu) return;
			currentInMenu = inMenu;
			partsCell.set(inMenu ? USAGE_MENU_PARTS : USAGE_HIDDEN_PARTS);
		};
		contribSelf.contribute(SessionParts, partsCell);
	});

	const handleMenuChange = (on: boolean) => setMenuInParts?.(on);
	const UsagePageHold = () => <UsagePreferenceFollower onChange={handleMenuChange} />;
	pageHold(self, UsagePageHold);

	command(self, OpenUsagePaneCommand);
	command(self, OpenUsageSettingsCommand);

	preferenceSection(self, {
		name: "usage",
		title: messages.message("sectionTitle"),
		icon: UsageIcon,
		component: UsagePreferenceSection,
	});
});

function UsagePreferenceFollower({ onChange }: { readonly onChange: (enabled: boolean) => void }) {
	const me = useMe();
	const usageHold = useHeld(MyPreferences, { key: UsagePanePreference.name }, CURRENT_PREFS);
	const legacyHold = useHeld(MyPreferences, { key: LEGACY_TELEMETRY_PANE_PREF_KEY }, CURRENT_PREFS);

	// Seamless preference migration: honour legacy `rcarmo.telemetry.telemetry-pane` when `usage-pane` is unset.
	let enabled = UsagePanePreference.default;
	if (
		usageHold.kind === "ready" &&
		usageHold.held.data.current !== null &&
		usageHold.held.data.current !== undefined
	) {
		enabled = readPreferenceValue(UsagePanePreference, usageHold.held.data.current);
	} else if (
		legacyHold.kind === "ready" &&
		legacyHold.held.data.current !== null &&
		legacyHold.held.data.current !== undefined &&
		typeof (legacyHold.held.data.current as { value?: unknown }).value === "boolean"
	) {
		enabled = Boolean((legacyHold.held.data.current as { value: boolean }).value);
	}

	useLayoutEffect(() => {
		onChange(enabled);
	}, [enabled, onChange]);

	const signedIn = me?.kind === "person";
	useCommand(OpenUsageSettingsCommand, signedIn ? () => openModalRoute(MeModalRoute, ["usage"]) : undefined);
	return null;
}

function UsagePreferenceSection() {
	const { t } = useMessages(messages);
	const [enabled, setEnabled] = usePreference(UsagePanePreference);
	const action = useAction();

	return (
		<div data-usage-settings="">
			<Stack gap="medium">
				<RowNote>{t("sectionLead")}</RowNote>
				<RowList>
					<CheckRow
						checked={enabled}
						data={{ "data-usage-pane-checkbox": "" }}
						description={t("usagePaneDescription")}
						disabled={action.pending}
						label={t("usagePaneLabel")}
						onChange={(next) => void action.run((ctx) => setEnabled(next, ctx))}
					/>
				</RowList>
				<ErrorLine text={action.error} />
			</Stack>
		</div>
	);
}

export function UsageSidePane(_props?: Partial<SidePartProps<undefined>>) {
	const { t } = useMessages(messages);
	const hold = useHeld(UsageAdmin, {}, STATUS_READ);

	if (hold.kind === "unavailable") {
		return (
			<div className={styles.pane} data-usage-pane="unavailable">
				<div className={styles.paneInner}>
					<RowNote>{t("ownerOnly")}</RowNote>
				</div>
			</div>
		);
	}

	if (hold.kind === "loading") {
		return (
			<div className={styles.pane} data-usage-pane="loading">
				<div className={styles.paneInner}>
					<RowNote>{t("loading")}</RowNote>
				</div>
			</div>
		);
	}

	if (hold.kind === "failed") {
		return (
			<div className={styles.pane} data-usage-pane="failed">
				<div className={styles.paneInner}>
					<ErrorLine text={hold.error} />
				</div>
			</div>
		);
	}

	return <UsageChartsView held={hold.held} status={hold.held.data.status} />;
}

export function UsageChartsView({
	held,
	status,
}: {
	readonly held: Held<typeof UsageAdmin, typeof STATUS_READ>;
	readonly status: UsageLiveStatus;
}) {
	const { t } = useMessages(messages);
	const [storedScope, setStoredScope] = usePageSlot(UsageScopeSlot);
	const [windowDays, setWindowDays] = usePageSlot(UsageWindowSlot);
	const [report, setReport] = useState<UsageReport | null>(null);
	const [loading, setLoading] = useState(false);
	const [queryError, setQueryError] = useState<string | null>(null);
	const inflightRef = useRef<AbortController | null>(null);

	// Only allow `all` scope when `rcarmo.telemetry` is installed and active!
	const telemetryInstalled = status.remoteAvailable;
	const effectiveScope: UsageScope = telemetryInstalled && status.remoteConfigured ? storedScope : "instance";

	const runQuery = useCallback(
		(targetScope: UsageScope, targetWindow: UsageWindowDays) => {
			inflightRef.current?.abort();
			const controller = new AbortController();
			inflightRef.current = controller;
			setLoading(true);
			setQueryError(null);
			void held.plain
				.queryUsage(
					{ scope: targetScope, windowDays: targetWindow },
					withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
				)
				.then(
					(result) => {
						if (controller.signal.aborted) return;
						setReport(result);
						setLoading(false);
					},
					(err: unknown) => {
						if (controller.signal.aborted) return;
						setQueryError(err instanceof Error ? err.message : String(err));
						setLoading(false);
					},
				);
		},
		[held.plain],
	);

	const querySignature = `${status.revision}|${status.remoteAvailable}|${status.remoteConfigured}|${status.remoteLabel ?? ""}`;
	useEffect(() => {
		void querySignature;
		runQuery(effectiveScope, windowDays);
		return () => inflightRef.current?.abort();
	}, [effectiveScope, querySignature, runQuery, windowDays]);

	return (
		<div aria-busy={loading} className={styles.pane} data-usage-pane="ready">
			<div className={styles.paneInner}>
				<header className={styles.paneHeader}>
					<div className={styles.paneTitleGroup}>
						<div className={styles.paneTitleRow}>
							<h2 className={styles.paneTitle}>{t("paneTitle")}</h2>
							{telemetryInstalled && status.remoteLabel ? (
								<span className={styles.paneMeta} data-usage-remote-server="">
									{status.remoteLabel}
								</span>
							) : null}
						</div>
					</div>

					<div className={styles.paneControls}>
						<fieldset aria-label="Time window" className={styles.scopeSwitch} data-usage-window-switch="">
							<button
								aria-pressed={windowDays === 7}
								className={styles.scopeOption}
								data-usage-window="7"
								onClick={() => setWindowDays(7)}
								type="button"
							>
								{t("window7d")}
							</button>
							<button
								aria-pressed={windowDays === 30}
								className={styles.scopeOption}
								data-usage-window="30"
								onClick={() => setWindowDays(30)}
								type="button"
							>
								{t("window30d")}
							</button>
						</fieldset>

						{telemetryInstalled ? (
							<fieldset aria-label="Instance scope" className={styles.scopeSwitch} data-usage-scope-switch="">
								<button
									aria-pressed={effectiveScope === "instance"}
									className={styles.scopeOption}
									data-usage-scope="instance"
									onClick={() => setStoredScope("instance")}
									type="button"
								>
									{t("scopeThisInstance")}
								</button>
								<button
									aria-pressed={effectiveScope === "all"}
									className={styles.scopeOption}
									data-usage-scope="all"
									disabled={!status.remoteConfigured}
									onClick={() => setStoredScope("all")}
									type="button"
								>
									{t("scopeAllInstances")}
								</button>
							</fieldset>
						) : null}

						<div className={styles.paneActions}>
							{telemetryInstalled ? (
								<span data-usage-open-telemetry="" style={{ display: "contents" }}>
									<IconButton
										aria-label={t("openTelemetrySettings")}
										density="compact"
										hierarchy="tertiary"
										onClick={() => openModalRoute(MeModalRoute, ["telemetry"])}
										title={t("openTelemetrySettings")}
									>
										<SettingsIcon />
									</IconButton>
								</span>
							) : null}

							<span data-usage-refresh="" style={{ display: "contents" }}>
								<IconButton
									aria-label={t("refreshAction")}
									density="compact"
									disabled={loading}
									hierarchy="tertiary"
									onClick={() => runQuery(effectiveScope, windowDays)}
									title={t("refreshAction")}
								>
									<RefreshIcon />
								</IconButton>
							</span>
						</div>
					</div>
				</header>

				{queryError ? <ErrorLine text={queryError} /> : null}

				{report ? (
					<>
						<UsageTokenChart report={report} />
						<UsageCachingChart report={report} />
						<CacheRebillDiagnosticsCard rebills={report.cacheRebills} />

						<footer className={styles.paneFootnotes}>
							<p className={styles.footnote}>{t("partialDayFootnote")}</p>
							<p className={styles.footnote}>{t("retentionFootnote")}</p>
						</footer>
					</>
				) : null}
			</div>
		</div>
	);
}
