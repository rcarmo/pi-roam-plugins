// Server facet for `rcarmo.powertoys`:
// - Registers personal PowerToys preferences.
// - Serves demand-driven host/process/storage/I/O/runtime/worker/GPU telemetry (`PowertoysSystemMetrics`).
// - Serves `PowertoysTerminalUpload` for `<uploads>/<session>/` file drop & clipboard image paste,
//   enforcing Pi Roam's machine access rule (`checkMachine`).

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	allow,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	idOf,
	invalid,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	RolePlaces,
	ThingsList,
	untilAborted,
	type Watchable,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Machines } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { ModelProvider, type ProviderId, type ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import {
	admitOwner,
	callerOfPrincipal,
	ServerRuntime,
	serveSelections,
	Things,
	thingAs,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
	checkMachine,
	MachineConnections,
	machineAnswer,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { PaneReadCache } from "../../shared/pane-read-cache/cache.ts";
import { serveAgentContext } from "./active-agent-context.server.ts";
import { ActiveAgentSessions } from "./active-agents.ts";
import {
	ActiveAgentsPreference,
	ComposerResizePreference,
	FocusTitlePreference,
	HandoffRequestPreference,
	HideInvitePreference,
	HorizontalTerminalTabsPreference,
	IPadScribblePreference,
	LinkPreviewsPreference,
	LocalImagesPreference,
	MachineLocationIconPreference,
	ModelAllowlistPreference,
	messages,
	PaneControlsPreference,
	PowertoysLinkPreviews,
	PowertoysModelCatalog,
	PowertoysSettingsKind,
	PowertoysSystemMetrics,
	PowertoysTerminalUpload,
	QuestionReminderPreference,
	quoteTerminalUploadPaths,
	SystemMetersPreference,
	type SystemMetricsSnapshot,
	TerminalDropPastePreference,
	TimingPanePreference,
	VoiceDictationPreference,
} from "./contract.ts";
import { powertoysPlugin } from "./plugin.ts";
import { SqlitePreviewCache } from "./preview-cache.ts";
import { previewService } from "./preview-service.ts";
import { serveSubagentModelSelection } from "./subagent-model-selection.server.ts";
import { SystemMetricsSampler } from "./system-metrics.ts";
import { checkUploadSession, saveTerminalUploads } from "./terminal-upload.server.ts";
import { soleTerminalUploadMachine } from "./terminal-upload.ts";

async function valueOnce<T>(member: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await member.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

async function listCallerWorkspaces(callCtx: Ctx<PiRoamPrincipal>): Promise<readonly WorkspaceId[]> {
	const ids = new Set<WorkspaceId>();
	try {
		const rootWs = await callCtx.get(Workspace, { workspace: PI_WORKSPACE });
		const rootInfo = await valueOnce(rootWs.info, callCtx);
		if (rootInfo.workspace) ids.add(rootInfo.workspace);
	} catch {
		// Continue to RolePlaces.
	}
	try {
		const places = await callCtx.get(RolePlaces, {
			under: PI_WORKSPACE,
			kind: "",
			containers: false,
			makes: "",
			activity: false,
		});
		const listed = await valueOnce(places.list, callCtx);
		for (const row of listed.rows) {
			if (row.workspace) ids.add(row.workspace);
		}
	} catch {
		// Keep discovered root workspace.
	}
	return [...ids];
}

export default defineFacet((host, self) => {
	serveSelections(host, [ActiveAgentSessions]);
	serveAgentContext(host);
	serveSubagentModelSelection(host);
	thingServer(host, PowertoysSettingsKind, { implement: () => ({}) });
	self.contribute(Preferences, [
		TimingPanePreference,
		SystemMetersPreference,
		ActiveAgentsPreference,
		HandoffRequestPreference,
		QuestionReminderPreference,
		ComposerResizePreference,
		VoiceDictationPreference,
		IPadScribblePreference,
		HideInvitePreference,
		LinkPreviewsPreference,
		LocalImagesPreference,
		FocusTitlePreference,
		PaneControlsPreference,
		TerminalDropPastePreference,
		HorizontalTerminalTabsPreference,
		MachineLocationIconPreference,
		ModelAllowlistPreference,
	]);

	host.serve(
		PowertoysModelCatalog,
		(_params, _principal, _admitted, svcSelf) => {
			const asProvider = thingAs(svcSelf, ModelProvider);
			return {
				list: async (_args, callCtx) => {
					if (callCtx.principal?.kind !== "person") throw forbidden("rcarmo.powertoys: sign-in required");
					const workspaces = await listCallerWorkspaces(callCtx);
					const seen = new Set<ProviderId>();
					const rows: ProviderRows[] = [];

					for (const workspace of workspaces) {
						const things = await callCtx
							.get(ThingsList, { workspace, kind: ModelProvider.name, from: "here" })
							.catch(() => null);
						if (!things) continue;
						const listed = await valueOnce(things.list, callCtx).catch(() => null);
						if (!listed) continue;

						for (const row of listed.rows) {
							if (!row.letIn || row.hidden) continue;
							const provider = idOf(ModelProvider, row);
							if (!provider || seen.has(provider)) continue;
							seen.add(provider);

							const ref = await asProvider({ workspace, thing: provider }, callCtx).catch(() => null);
							if (!ref) continue;
							const [info, modelList] = await Promise.all([
								valueOnce(ref.info, callCtx).catch(() => null),
								valueOnce(ref.models, callCtx).catch(() => null),
							]);
							if (!modelList || modelList.rows.length === 0) continue;
							const providerName = info?.providerName ?? row.name;
							rows.push({
								provider,
								name: row.name.trim() || providerName,
								providerName,
								models: [...modelList.rows],
							});
						}
					}

					return { rows };
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal?.kind === "person" ? constant(allow({})) : constant(deny("rcarmo.powertoys: sign-in required")),
		},
	);

	let openPreviewCache: (() => SqlitePreviewCache | undefined) | undefined;
	contribute(host, powertoysPlugin.id("preview-cache"), (cacheSelf) => {
		const runtime = cacheSelf.registry(ServerRuntime);
		cacheSelf.onLive(async (ctx) => {
			const { abortSignal } = ctx;
			if (!abortSignal || abortSignal.aborted) return;
			const file = join(runtime.value.dataDir, "powertoys-preview-cache", "v1.sqlite");
			let cache: SqlitePreviewCache | undefined;
			let attempted = false;
			const open = () => {
				if (abortSignal.aborted) return undefined;
				if (!attempted) {
					attempted = true;
					try {
						cache = new SqlitePreviewCache(file);
					} catch {
						// Fetch without caching when the data directory cannot be opened.
					}
				}
				return cache;
			};
			openPreviewCache = open;
			// Resume expiry for an existing cache, without creating one before previews are used.
			if (existsSync(file)) open();
			try {
				await untilAborted(ctx);
			} finally {
				if (openPreviewCache === open) openPreviewCache = undefined;
				cache?.close();
			}
		});
	});

	// The caller must be an owner and have opted in. Do not expose a general HTTP tool to workers.
	const preview = previewService({ cache: () => openPreviewCache?.() });
	host.serve(
		PowertoysLinkPreviews,
		() => ({
			read: async ({ url }, ctx) => {
				if (ctx.principal?.kind !== "person") return null;
				const settings = await ctx.get(MyPreferences, { key: LinkPreviewsPreference.name });
				if (!readPreferenceValue(LinkPreviewsPreference, await valueOnce(settings.current, ctx))) return null;
				return preview(ctx.principal.person, url);
			},
		}),
		{ admit: admitOwner },
	);

	let sampler: SystemMetricsSampler | undefined;
	// Host metrics do not vary by caller. Only admitted readers reach this facet-local sample.
	const samples = new PaneReadCache<SystemMetricsSnapshot>(1);
	const sampleScope = {};

	host.serve(
		PowertoysSystemMetrics,
		(_params, _principal, _admitted, objSelf) => {
			const runtime = objSelf.registry(ServerRuntime);

			return {
				read: (_args, ctx) =>
					samples.consume(
						sampleScope,
						"host",
						async (signal) => {
							sampler ??= new SystemMetricsSampler({ storagePath: () => runtime.value.dataDir });
							const server = runtime.value;
							const runner = await server
								.runner(withAbortSignal(signal, BACKGROUND_CONTEXT))
								.catch(() => undefined);
							signal.throwIfAborted();
							return sampler.read(
								server.machine.hostname,
								runner ? { states: runner.state(), pids: runner.pids() } : undefined,
								signal,
							);
						},
						{ expiresAt: (at, sample) => at + Math.min(1_000, sample.sampleIntervalMs / 2) },
						ctx.abortSignal,
					),
			};
		},
		{
			admit: (params, principal, admitSelf) =>
				principal?.kind === "worker" || principal?.kind === "server"
					? constant(allow({}))
					: admitOwner(params, principal, admitSelf),
		},
	);

	host.serve(
		PowertoysTerminalUpload,
		(_params, _principal, _admitted, svcSelf) => {
			const things = svcSelf.get(Things, {});
			const keep = svcSelf.registry(MachineConnections);

			return {
				uploadFiles: async ({ session, machine, files }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.powertoys: authentication required");
					checkUploadSession(session);
					const caller = callerOfPrincipal(callCtx.principal);
					const machines = await callCtx.get(Machines, { workspace: session });
					try {
						const listed = await valueOnce(machines.machines, callCtx);
						if (soleTerminalUploadMachine(listed.rows) !== machine) {
							throw invalid("args", "Terminal upload needs one unambiguous machine.", {
								message: messages.message("terminalUploadUnknownTarget"),
							});
						}
					} finally {
						machines.release();
					}

					// Require `Use` tick on the machine (`Read`-only "Watching only" viewers cannot upload or type).
					const answer = await machineAnswer(things, session, machine, caller, callCtx);
					checkMachine(machine, caller, answer);

					const machineHost = await reachMachine(things, keep.value, session, machine, callCtx);
					if (!machineHost) {
						throw invalid("args", `rcarmo.powertoys: machine ${machine} cannot be reached.`);
					}

					const savedPaths = await saveTerminalUploads(machineHost, session, files, callCtx);

					return {
						machine,
						paths: savedPaths,
						quotedText: quoteTerminalUploadPaths(savedPaths, machineHost.platform),
					};
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal !== undefined ? constant(allow({})) : constant(deny("rcarmo.powertoys: authentication required")),
		},
	);
});
