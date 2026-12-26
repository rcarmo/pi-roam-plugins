import { Button, SegmentedControl } from "@earendil-works/elanor-react";
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import { type Access, ErrorLine, RowNote, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { type ReactNode, useEffect, useId, useState } from "react";
import { MetricCell, MetricGrid } from "../../shared/metric-grid/metric-grid.tsx";
import { Freshness } from "../../shared/resource-dashboard/freshness.tsx";
import { ResourceCard, ResourceSection } from "../../shared/resource-dashboard/resource-section.tsx";
import type { ResourceReference } from "../../shared/resource-dashboard/resource-send.tsx";
import { readContainerStats } from "./container-stats.ts";
import {
	type EndpointKind,
	messages,
	type PortainerContainerFilter,
	type PortainerContainerOverviewRow,
	PortainerDefaultFilterPreference,
	type PortainerEnvironmentSummary,
	type PortainerOverview,
} from "./contract.ts";
import styles from "./portainer.module.css";

export type EndpointUse = Access<typeof EndpointKind.contract, "use">;
const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const staleSeconds = 300;

export function formatBytesCompact(bytes: number | null): string {
	if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return "–";
	const units = ["B", "KiB", "MiB", "GiB", "TiB"];
	let val = bytes;
	let idx = 0;
	while (val >= 1024 && idx < units.length - 1) {
		val /= 1024;
		idx += 1;
	}
	return `${val >= 100 || idx === 0 ? intFmt.format(val) : val.toFixed(1)} ${units[idx]}`;
}

function useSectionLabels(title: string) {
	const { t } = useMessages(messages);
	return {
		collapse: t("collapseSection", title),
		expand: t("expandSection", title),
		previous: t("previousPage", title),
		next: t("nextPage", title),
		matchCount: (matches: string, total: string) => t("matches", matches, total),
		loading: t("loading"),
	};
}

function ResourceName({
	action,
	name,
	status,
	label,
}: {
	action?: ReactNode;
	name: string;
	status: string;
	label?: string;
}) {
	return (
		<div className={styles.itemHead}>
			<strong>{name}</strong>
			<span className={styles.itemMeta}>
				<span aria-hidden="true" className={styles.dot} data-state={status} />
				{label ?? status}
				{action}
			</span>
		</div>
	);
}

export function HostCards({
	reference,
	environments,
	selected,
	loading,
	onSelect,
	detailId,
}: {
	reference: ResourceReference;
	environments: readonly PortainerEnvironmentSummary[];
	selected: number | undefined;
	loading: boolean;
	onSelect: (id: number) => void;
	detailId: string;
}) {
	const { t } = useMessages(messages);
	const title = t("hostsHeading");
	const labels = useSectionLabels(title);
	return (
		<ResourceSection
			title={title}
			labels={labels}
			items={environments}
			loading={loading}
			pageSize={6}
			placeholder={t("searchHosts")}
			clearLabel={t("clearHostSearch")}
			searchData={{ "data-portainer-host-search": "" }}
			listData={{ "data-portainer-environments": "" }}
			searchText={(host) => `${host.name} #${host.id} ${host.status} ${host.dockerVersion ?? ""}`}
			empty={t(environments.length ? "noMatchingHosts" : "emptyEnvironments")}
			render={(host) => {
				const active = host.id === selected;
				return (
					<ResourceCard key={host.id} data-portainer-env={host.id} className={active ? styles.selectedHost : ""}>
						<ResourceName
							action={reference(t("sendHost", host.id, host.name))}
							name={host.name}
							status={host.status}
							label={host.status === "unknown" ? t("unknown") : t(host.status)}
						/>
						<div className={styles.itemMeta}>
							<span>#{host.id}</span>
							{host.dockerVersion ? <span className={styles.kindPill}>Docker {host.dockerVersion}</span> : null}
							{host.totalCpu === null ? null : <span>{t("cores", host.totalCpu)}</span>}
							{host.totalMemBytes === null ? null : (
								<span>{t("memoryCapacity", formatBytesCompact(host.totalMemBytes))}</span>
							)}
						</div>
						<div className={styles.itemHead}>
							{(host.containerCountsKnown ??
							Boolean(host.runningContainerCount || host.stoppedContainerCount)) ? (
								<span className={styles.itemMeta}>
									{t("hostContainers", host.runningContainerCount, host.stoppedContainerCount)}
								</span>
							) : null}
							<Button
								density="compact"
								hierarchy="tertiary"
								aria-label={t("viewNamedHost", host.name)}
								aria-pressed={active}
								aria-controls={detailId}
								onClick={() => onSelect(host.id)}
							>
								{t(active ? "selectedHost" : "viewHost")}
							</Button>
						</div>
						{host.snapshotAt ? (
							<Freshness at={host.snapshotAt} label={(age) => t("hostSnapshotAge", age)} />
						) : null}
					</ResourceCard>
				);
			}}
		/>
	);
}

export function HostResources({
	reference,
	overview,
	host,
	access,
	refresh,
}: {
	reference: ResourceReference;
	overview: PortainerOverview;
	host: PortainerEnvironmentSummary;
	access: EndpointUse;
	refresh: number;
}) {
	const { t } = useMessages(messages);
	const [prefFilter, setPrefFilter] = usePreference(PortainerDefaultFilterPreference);
	const [localFilter, setLocalFilter] = useState<PortainerContainerFilter | null>(null);
	const [expanded, setExpanded] = useState<string>();
	const filterAction = useAction();
	const containerFilter = localFilter ?? prefFilter;
	const stacks = overview.stacks.filter((stack) => stack.endpointId === host.id);
	const containers = overview.containers.filter((container) =>
		containerFilter === "running"
			? container.state === "running"
			: containerFilter === "standalone"
				? container.stack === null
				: true,
	);
	const disk = overview.diskUsage;
	const diskCategories = disk
		? ([
				{ key: "images", title: t("images"), size: disk.imagesSizeBytes, count: disk.imagesCount },
				{ key: "volumes", title: t("volumes"), size: disk.volumesSizeBytes, count: disk.volumesCount },
				{ key: "layers", title: t("containerLayers"), size: disk.containersSizeBytes },
				{ key: "cache", title: t("buildCache"), size: disk.buildCacheSizeBytes },
			] as const)
		: [];
	const stacksTitle = t("stacksHeading");
	const containersTitle = t("containersHeading");
	const diskTitle = t("diskHeading");
	const stacksLabels = useSectionLabels(stacksTitle);
	const containersLabels = useSectionLabels(containersTitle);
	const diskLabels = useSectionLabels(diskTitle);
	const canReadContainers = host.status !== "offline" && overview.availability?.containers !== false;
	const canReadStacks = overview.availability?.stacks !== false;
	return (
		<>
			<ErrorLine text={filterAction.error} />
			{host.status === "offline" ? <RowNote>{t("hostOffline")}</RowNote> : null}
			<ResourceSection
				title={stacksTitle}
				labels={stacksLabels}
				items={stacks}
				placeholder={t("searchStacks")}
				clearLabel={t("clearStackSearch")}
				searchData={{ "data-portainer-stack-search": "" }}
				listData={{ "data-portainer-stacks": "" }}
				searchText={(stack) => `${stack.name} #${stack.id} ${stack.kind} ${stack.status}`}
				empty={t(stacks.length ? "noMatchingStacks" : "emptyStacks")}
				unavailable={canReadStacks ? undefined : t("stacksUnavailable")}
				render={(stack) => (
					<ResourceCard key={stack.id} data-portainer-stack={stack.id}>
						<ResourceName
							action={reference(t("sendStack", stack.id, stack.name, host.id))}
							name={stack.name}
							status={stack.status}
							label={stack.status === "unknown" ? t("unknown") : t(stack.status)}
						/>
						<div className={styles.itemMeta}>
							<span className={styles.kindPill}>{t(stack.kind)}</span>
							<span>#{stack.id}</span>
						</div>
					</ResourceCard>
				)}
			/>
			<ResourceSection
				title={containersTitle}
				labels={containersLabels}
				items={containers}
				total={overview.containers.length}
				placeholder={t("searchContainersPlaceholder")}
				clearLabel={t("clearContainerSearch")}
				searchData={{ "data-portainer-container-search": "" }}
				listData={{ "data-portainer-containers": "" }}
				searchText={(container) =>
					`${container.name} #${container.shortId} ${container.image} ${container.state} ${container.stack ?? t("standalone")} ${container.ports}`
				}
				empty={t(overview.containers.length ? "emptyContainers" : "noContainersOnHost")}
				unavailable={canReadContainers ? undefined : t("containersUnavailable")}
				controls={(resetPage) => (
					<SegmentedControl.Root<PortainerContainerFilter>
						aria-label={t("defaultFilterLabel")}
						data-portainer-container-filter=""
						density="compact"
						disabled={filterAction.pending}
						onValueChange={([next]) => {
							if (!next) return;
							setLocalFilter(next);
							resetPage();
							void filterAction.run((ctx) => setPrefFilter(next, ctx)).then(() => setLocalFilter(null));
						}}
						value={[containerFilter]}
					>
						{(["all", "running", "standalone"] as const).map((value) => (
							<SegmentedControl.Item key={value} data-portainer-filter={value} value={value}>
								{t(value === "all" ? "filterAll" : value === "running" ? "filterRunning" : "filterStandalone")}
							</SegmentedControl.Item>
						))}
					</SegmentedControl.Root>
				)}
				render={(container) => (
					<ContainerCard
						action={reference(t("sendContainer", container.name, container.shortId, host.id))}
						key={container.id}
						container={container}
						hostId={host.id}
						access={access}
						refresh={refresh}
						open={expanded === container.id}
						toggle={() => setExpanded(expanded === container.id ? undefined : container.id)}
					/>
				)}
			/>
			<ResourceSection
				title={diskTitle}
				labels={diskLabels}
				items={diskCategories}
				placeholder={t("searchDisk")}
				clearLabel={t("clearDiskSearch")}
				searchData={{ "data-portainer-disk-search": "" }}
				listData={{ "data-portainer-disk": "" }}
				searchText={(category) => category.title}
				empty={t("noMatchingDisk")}
				unavailable={disk === null ? t("diskUnavailable") : undefined}
				render={(category) => (
					<ResourceCard key={category.key} data-portainer-disk-category={category.key}>
						<div className={styles.itemHead}>
							<strong>{category.title}</strong>
							<span className={styles.itemMeta}>
								{disk?.unavailableCategories?.includes(category.key)
									? t("metricUnknown")
									: formatBytesCompact(category.size)}
								{!disk?.unavailableCategories?.includes(category.key) &&
									reference(t("sendDisk", category.title, host.id))}
							</span>
						</div>
						{!("count" in category) || disk?.unavailableCategories?.includes(category.key) ? null : (
							<span className={styles.itemMeta}>{t("items", category.count)}</span>
						)}
					</ResourceCard>
				)}
			/>
		</>
	);
}

function ContainerCard({
	action,
	container,
	hostId,
	access,
	refresh,
	open,
	toggle,
}: {
	action: ReactNode;
	container: PortainerContainerOverviewRow;
	hostId: number;
	access: EndpointUse;
	refresh: number;
	open: boolean;
	toggle: () => void;
}) {
	const { t } = useMessages(messages);
	const detailsId = useId();
	return (
		<ResourceCard data-portainer-container={container.name}>
			<ResourceName action={action} name={container.name} status={container.state} />
			<div className={styles.itemMeta}>
				<span>{container.image}</span>
				<span className={styles.kindPill}>{container.stack ?? t("standalone")}</span>
				<span>#{container.shortId}</span>
			</div>
			<div className={styles.itemHead}>
				{container.status ? <span className={styles.itemMeta}>{container.status}</span> : null}
				<Button
					density="compact"
					hierarchy="tertiary"
					aria-expanded={open}
					aria-controls={detailsId}
					aria-label={t(open ? "hideContainerDetails" : "viewContainerDetails", container.name)}
					onClick={toggle}
				>
					{t(open ? "hideDetails" : "showDetails")}
				</Button>
			</div>
			<div id={detailsId} hidden={!open} className={styles.containerDetails}>
				{open ? (
					<>
						{container.ports ? <span className={styles.itemMeta}>{container.ports}</span> : null}
						{container.state === "running" ? (
							<ContainerStats access={access} hostId={hostId} containerId={container.id} refresh={refresh} />
						) : (
							<p className={styles.emptyText}>{t("statsOffline")}</p>
						)}
					</>
				) : null}
			</div>
		</ResourceCard>
	);
}

function ContainerStats({
	access,
	hostId,
	containerId,
	refresh,
}: {
	access: EndpointUse;
	hostId: number;
	containerId: string;
	refresh: number;
}) {
	const { t } = useMessages(messages);
	const { overlap, pending } = useAction(access);
	const [stats, setStats] = useState<ReturnType<typeof readContainerStats>>();
	const [error, setError] = useState<string>();
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		void refresh;
		void attempt;
		const abort = new AbortController();
		setError(undefined);
		void overlap(async (ctx) => {
			// The ID comes from this host's inventory. The one-shot response is bounded and read-only.
			const response = await access.request(
				{
					method: "GET",
					path: `/api/endpoints/${hostId}/docker/containers/${encodeURIComponent(containerId)}/stats`,
					query: { stream: false },
					timeout_ms: 5000,
				},
				withAbortSignal(abort.signal, ctx),
			);
			return readContainerStats(response.mode === "single" ? response.response.body : null);
		}).then((result) => {
			if (abort.signal.aborted) return;
			if (result.kind === "done") setStats(result.value);
			else setError(result.error);
		});
		return () => abort.abort();
	}, [access, hostId, containerId, overlap, refresh, attempt]);
	const hasStats =
		stats &&
		[
			stats.cpuRatio,
			stats.memoryBytes,
			stats.netInBytes,
			stats.netOutBytes,
			stats.diskReadBytes,
			stats.diskWriteBytes,
		].some((value) => value !== null);
	return (
		<div className={styles.stats} data-portainer-stats="" aria-busy={pending}>
			<div className={styles.itemHead}>
				<strong>{t("liveSnapshot")}</strong>
				<Button density="compact" hierarchy="tertiary" disabled={pending} onClick={() => setAttempt((n) => n + 1)}>
					{t("refreshStats")}
				</Button>
			</div>
			<ErrorLine text={error} />
			{pending ? <output className={styles.emptyText}>{t("fetchingStats")}</output> : null}
			{hasStats ? (
				<>
					<MetricGrid>
						<MetricCell
							label={t("cpu")}
							value={stats.cpuRatio === null ? "–" : percent.format(stats.cpuRatio)}
							detail={t("cpuPerCore")}
						/>
						<MetricCell
							label={t("memory")}
							value={formatBytesCompact(stats.memoryBytes)}
							detail={stats.memoryLimit ? t("memoryLimit", formatBytesCompact(stats.memoryLimit)) : undefined}
						/>
						<MetricCell label={t("networkIn")} value={formatBytesCompact(stats.netInBytes)} />
						<MetricCell label={t("networkOut")} value={formatBytesCompact(stats.netOutBytes)} />
						<MetricCell label={t("blockRead")} value={formatBytesCompact(stats.diskReadBytes)} />
						<MetricCell label={t("blockWrite")} value={formatBytesCompact(stats.diskWriteBytes)} />
					</MetricGrid>
					<div className={styles.itemHead}>
						<span className={styles.itemMeta}>{t("counterTotal")}</span>
						{stats.at === null ? (
							<span className={styles.itemMeta}>{t("statsUnknownAge")}</span>
						) : (
							<Freshness
								at={stats.at}
								staleAfterSeconds={staleSeconds}
								label={(age, stale) => t(stale ? "staleStatsAge" : "statsAge", age)}
							/>
						)}
					</div>
				</>
			) : !pending && !error ? (
				<p className={styles.emptyText}>{t("statsUnavailable")}</p>
			) : null}
		</div>
	);
}
