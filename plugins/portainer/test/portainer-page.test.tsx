import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, invalid } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import {
	type MakeState,
	PageView,
	ThingPart,
	useHostedRoute,
	usePageView,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import {
	EndpointKind,
	EndpointView,
	PortainerDefaultFilterPreference,
	PortainerDraft,
	type PortainerEndpointConfig,
	type PortainerEndpointInput,
	type PortainerEndpointSummary,
	type PortainerOverview,
	PortainerPanePreference,
} from "../contract.ts";
import { portainerPaneRoute } from "../contract.web.ts";
import portainerWeb, { PortainerEndpointMake, PortainerIcon, PortainerSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("portainer-session");
const endpointA = ids.thing("portainer-main", EndpointKind);
const endpointB = ids.thing("portainer-edge", EndpointKind);
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

const BUILT_INS = [
	"things",
	"chrome",
	"commands",
	"preferences",
	"providers",
	"sessions",
	"transcript",
	"mentions",
	"layout",
	"coding",
] as const;

const SAMPLE_SUMMARY: PortainerEndpointSummary = {
	baseUrlHost: "portainer.lan:9443",
	keyConfigured: true,
	keyHint: "ptr_••••9988",
	allowInsecureTls: false,
	readOnly: true,
	allowDestructive: false,
	status: {
		state: "connected",
		checkedAt: Date.parse("2026-12-24T12:00:00Z"),
		portainerVersion: "2.27.6",
		environmentCount: 2,
		onlineEnvironmentCount: 2,
		stackCount: 1,
		activeStackCount: 1,
		containerCount: 3,
		runningContainerCount: 2,
		imageCount: 5,
		volumeCount: 3,
		lastError: null,
	},
};

const SAMPLE_CONFIG: PortainerEndpointConfig = {
	baseUrl: "https://portainer.lan:9443/api",
	origin: "https://portainer.lan:9443",
	keyConfigured: true,
	keyHint: "ptr_••••9988",
	allowInsecureTls: false,
	readOnly: true,
	allowDestructive: false,
};

function makeOverview(environmentId = 1): PortainerOverview {
	return {
		summary: SAMPLE_SUMMARY,
		selectedEnvironmentId: environmentId,
		environments: [
			{
				id: 1,
				name: "local",
				status: "online",
				url: "unix:///var/run/docker.sock",
				dockerVersion: "27.4.1",
				totalCpu: 8,
				totalMemBytes: 32 * 1024 ** 3,
				runningContainerCount: 2,
				stoppedContainerCount: 1,
				healthyContainerCount: 2,
				unhealthyContainerCount: 0,
				stackCount: 1,
				imageCount: 5,
				volumeCount: 3,
			},
			{
				id: 2,
				name: "nas-docker",
				status: "online",
				url: "tcp://10.0.0.20:2375",
				dockerVersion: "26.1.4",
				totalCpu: 4,
				totalMemBytes: 16 * 1024 ** 3,
				runningContainerCount: 1,
				stoppedContainerCount: 0,
				healthyContainerCount: 1,
				unhealthyContainerCount: 0,
				stackCount: 0,
				imageCount: 2,
				volumeCount: 1,
			},
		],
		stacks:
			environmentId === 1
				? [
						{
							id: 7,
							name: "gitea",
							endpointId: 1,
							status: "active",
							kind: "compose",
						},
					]
				: [],
		containers:
			environmentId === 1
				? [
						{
							id: "e90e346568061111222233334444555566667777888899990000aaaabbbbcccc",
							shortId: "e90e34656806",
							name: "gitea-web",
							image: "gitea/gitea:1.22",
							state: "running",
							status: "Up 2 days (healthy)",
							ports: "3000->3000/tcp",
							stack: "gitea",
						},
						{
							id: "a1b2c3d4e5f61111222233334444555566667777888899990000ccccddddeeee",
							shortId: "a1b2c3d4e5f6",
							name: "uptime-kuma",
							image: "louislam/uptime-kuma:1",
							state: "running",
							status: "Up 5 days",
							ports: "3001->3001/tcp",
							stack: null,
						},
						{
							id: "f00dbabe12341111222233334444555566667777888899990000eeeeffff0000",
							shortId: "f00dbabe1234",
							name: "restic-prune",
							image: "restic/restic:latest",
							state: "exited",
							status: "Exited (0) 3 hours ago",
							ports: "",
							stack: null,
						},
					]
				: [
						{
							id: "9988776655441111222233334444555566667777888899990000111122223333",
							shortId: "998877665544",
							name: "jellyfin",
							image: "jellyfin/jellyfin:latest",
							state: "running",
							status: "Up 9 days",
							ports: "8096->8096/tcp",
							stack: null,
						},
					],
		warnings: [],
		diskUsage: {
			imagesCount: 5,
			imagesSizeBytes: 2 * 1024 ** 3,
			containersSizeBytes: 64 * 1024 ** 2,
			volumesCount: 3,
			volumesSizeBytes: 6 * 1024 ** 3,
			buildCacheSizeBytes: 0,
		},
	};
}

function Page() {
	return <PageView current page={usePageView()} />;
}

function StandalonePortainerPane() {
	const route = useHostedRoute(portainerPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ width: "460px", height: "640px" }}>
			<PortainerSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function PreferencesProbe() {
	const Root = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const side = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.portainer.pane");
	return (
		<>
			<span data-portainer-opens={side?.slot === "side" ? side.opens : "none"} hidden />
			<span data-portainer-icon-probe="">
				<PortainerIcon size={16} />
			</span>
			{Root === undefined ? null : <Root />}
		</>
	);
}

let page: PageStandIns | undefined;

beforeEach(() => {
	page = undefined;
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("renders EndpointView and PortainerSidePane with environment switching, SegmentedControl filtering, and search", async () => {
	const summaryCell = standInValue(SAMPLE_SUMMARY);
	const configCell = standInValue(SAMPLE_CONFIG);
	const edgeSummary = { ...SAMPLE_SUMMARY, baseUrlHost: "edge.lan:9443" };
	const edgeSummaryCell = standInValue(edgeSummary);
	const longEnvironment = `nas-docker-${"remote-site-".repeat(10)}production`;
	const longEndpoint = `Edge Portainer ${"remote site ".repeat(10)}production`;
	const [local, nas] = makeOverview().environments;
	assert.ok(local && nas);
	let environments = [local, { ...nas, name: longEnvironment }, { ...nas, id: 3, name: "Staging" }];
	const refreshRequests: (number | undefined)[] = [];

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [
					{ thing: endpointA, kind: EndpointKind.name, name: "Lab Portainer", ticks: ["use"] },
					{ thing: endpointB, kind: EndpointKind.name, name: longEndpoint, ticks: ["use"] },
				],
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Ops session" }],
			},
			preferences: [
				[PortainerPanePreference, true],
				[PortainerDefaultFilterPreference, "all"],
			],
			serve: [
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
					},
				},
				standIn(EndpointKind, ({ self, thing }) => ({
					summary: () => (thing === endpointA ? summaryCell : edgeSummaryCell).watch(self),
					config: () => configCell.watch(self),
					overview: async ({ environmentId, refresh }) => {
						if (refresh) refreshRequests.push(environmentId);
						const targets = thing === endpointA ? environments : [local];
						const selected = targets.find((env) => env.id === environmentId) ?? targets[0];
						return {
							...makeOverview(selected?.id),
							summary: thing === endpointA ? SAMPLE_SUMMARY : edgeSummary,
							environments: targets,
							selectedEnvironmentId: selected?.id ?? null,
							...(selected ? {} : { stacks: [], containers: [], diskUsage: null }),
						};
					},
					workflow: async () => ({ workflow: "endpoint.list" as const, summary: "ok", result: [] }),
					request: async () => ({
						mode: "single" as const,
						ok: true as const,
						response: { status: 200, method: "GET" as const, path: "/api/status", body: {} },
					}),
					setConnection: async () => configCell.value,
					setApiKey: async () => configCell.value,
					clearApiKey: async () => configCell.value,
					setSafety: async () => configCell.value,
					testConnection: async () => ({
						ok: true,
						checkedAt: Date.now(),
						latencyMs: 14,
						portainerVersion: "2.27.6",
						environmentCount: 2,
						onlineEnvironmentCount: 2,
						stackCount: 1,
						containerCount: 3,
						error: null,
					}),
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.portainer", facet: portainerWeb }],
			address: `/w/${pi}/t/${endpointA}?view=${EndpointView}`,
		},
		context,
	);
	page.render(<Page />);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-portainer-icon]") !== null, true);
		assert.match(document.querySelector("[data-portainer-environments]")?.textContent ?? "", /local/);
		assert.match(document.querySelector("[data-portainer-stacks]")?.textContent ?? "", /gitea/);
		assert.match(document.querySelector("[data-portainer-containers]")?.textContent ?? "", /gitea-web/);
		assert.match(document.querySelector("[data-portainer-containers]")?.textContent ?? "", /uptime-kuma/);
		assert.match(document.querySelector("[data-portainer-containers]")?.textContent ?? "", /restic-prune/);
	});

	// Filter to Standalone only via Elanor SegmentedControl
	const standaloneTab = document.querySelector<HTMLElement>('[data-portainer-filter="standalone"]')!;
	await page.user.click(standaloneTab);
	await waitFor(() => {
		const text = document.querySelector("[data-portainer-containers]")?.textContent ?? "";
		assert.equal(text.includes("gitea-web"), false);
		assert.equal(text.includes("uptime-kuma"), true);
		assert.equal(text.includes("restic-prune"), true);
	});

	// Filter to Running only
	await page.user.click(document.querySelector<HTMLElement>('[data-portainer-filter="running"]')!);
	await waitFor(() => {
		const text = document.querySelector("[data-portainer-containers]")?.textContent ?? "";
		assert.equal(text.includes("restic-prune"), false);
		assert.equal(text.includes("gitea-web"), true);
		assert.equal(text.includes("uptime-kuma"), true);
	});

	// Search by port
	const search = document.querySelector<HTMLInputElement>("[data-portainer-container-search]")!;
	fireEvent.change(search, { target: { value: "3001" } });
	await waitFor(() => {
		const text = document.querySelector("[data-portainer-containers]")?.textContent ?? "";
		assert.equal(text.includes("uptime-kuma"), true);
		assert.equal(text.includes("gitea-web"), false);
	});

	// Switch environment by keyboard. The full name remains available in the option and control value.
	fireEvent.change(search, { target: { value: "" } });
	const envName = "Docker environment";
	const envTrigger = page.screen.getByRole("combobox", { name: envName });
	envTrigger.focus();
	await page.user.keyboard("{Enter}");
	await page.screen.findByRole("option", { name: "local (#1)", selected: true });
	await page.screen.findByRole("option", { name: `${longEnvironment} (#2)` });
	await page.user.keyboard("{ArrowDown}{Enter}");
	await page.screen.findByText("jellyfin", { selector: "[data-portainer-container] span" });
	assert.equal(envTrigger.textContent, `${longEnvironment} (#2)`);
	await waitFor(() => assert.ok(document.activeElement === envTrigger, "focus returns to the picker trigger"));

	// When the selected environment disappears, use the service's fallback on the same picker.
	environments = environments.filter((env) => env.id !== 2);
	await page.user.click(page.screen.getByRole("button", { name: "Refresh" }));
	await waitFor(() => assert.equal(envTrigger.textContent, "local (#1)"));
	assert.deepEqual(refreshRequests, [2]);
	assert.ok(page.screen.getByRole("combobox", { name: envName }) === envTrigger, "refresh keeps the same trigger");
	await page.user.click(envTrigger);
	await page.screen.findByRole("option", { name: "local (#1)", selected: true });
	assert.ok(!page.screen.queryByRole("option", { name: `${longEnvironment} (#2)` }));
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(document.activeElement === envTrigger, "focus returns to the picker trigger"));

	environments = [];
	await page.user.click(page.screen.getByRole("button", { name: "Refresh" }));
	await page.screen.findByText("No Docker environments reported by Portainer.");
	assert.ok(!page.screen.queryByRole("combobox", { name: envName }));
	environments = [local, nas];

	// Switch inherited endpoints without losing focus when the dashboard remounts.
	page.render(<StandalonePortainerPane />);
	const endpointName = "Portainer endpoint";
	const endpointTrigger = await page.screen.findByRole("combobox", { name: endpointName });
	await page.user.click(endpointTrigger);
	await page.user.click(await page.screen.findByRole("option", { name: "Lab Portainer" }));
	await page.screen.findByText("portainer.lan:9443");
	await page.user.click(endpointTrigger);
	await page.screen.findByRole("option", { name: "Lab Portainer", selected: true });
	await page.user.click(await page.screen.findByRole("option", { name: longEndpoint }));
	await page.screen.findByText("edge.lan:9443");
	assert.equal(endpointTrigger.textContent, longEndpoint);
	await waitFor(() => assert.ok(document.activeElement === endpointTrigger, "focus returns to the picker trigger"));
	await page.screen.findByText("local", { selector: "[data-portainer-env] span" });
	assert.ok(!page.screen.queryByRole("combobox", { name: envName }), "one environment needs no picker");

	page.behavior.setTicks(endpointB, []);
	await page.screen.findByText("portainer.lan:9443");
	assert.ok(!page.screen.queryByRole("combobox", { name: endpointName }));
	page.behavior.setTicks(endpointA, []);
	await page.screen.findByText("No Portainer endpoint applies to this session.");
	assert.deepEqual(page.errors, []);
});

it("renders editable EndpointSettings with Edit tick, surfaces refusals, and falls back to read-only with Use alone", async () => {
	const summaryCell = standInValue(SAMPLE_SUMMARY);
	const configCell = standInValue(SAMPLE_CONFIG);
	let refuseConnectionSave = false;

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: endpointA, kind: EndpointKind.name, name: "Homelab Portainer", ticks: ["use", "edit"] }],
			},
			serve: [
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
					},
				},
				{
					serve: (host) => {
						host.serve(
							PortainerDraft,
							() => ({
								stageKey: async () => ({
									keyHandle: "0123456789abcdef0123456789abcdef",
									keyHint: "ptr_••••5555",
								}),
								dropKey: async () => ({ dropped: true }),
								testDraft: async () => ({
									ok: true,
									checkedAt: Date.now(),
									latencyMs: 11,
									portainerVersion: "2.27.6",
									environmentCount: 2,
									onlineEnvironmentCount: 2,
									stackCount: 1,
									containerCount: 3,
									error: null,
								}),
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
				standIn(EndpointKind, ({ self }) => ({
					summary: () => summaryCell.watch(self),
					config: () => configCell.watch(self),
					overview: async () => makeOverview(1),
					workflow: async () => ({ workflow: "endpoint.list" as const, summary: "ok", result: [] }),
					request: async () => ({
						mode: "single" as const,
						ok: true as const,
						response: { status: 200, method: "GET" as const, path: "/api/status", body: {} },
					}),
					setConnection: async ({ baseUrl, allowInsecureTls }) => {
						if (refuseConnectionSave) {
							throw invalid("args", "Changing the Portainer API URL requires entering the API key again.");
						}
						const next = {
							...configCell.value,
							...(baseUrl ? { baseUrl } : {}),
							...(allowInsecureTls !== undefined ? { allowInsecureTls } : {}),
						};
						configCell.set(next);
						return next;
					},
					setApiKey: async () => {
						const next = {
							...configCell.value,
							keyConfigured: true,
							keyHint: "ptr_••••5555",
						};
						configCell.set(next);
						return next;
					},
					clearApiKey: async () => {
						const next = { ...configCell.value, keyConfigured: false, keyHint: null };
						configCell.set(next);
						return next;
					},
					setSafety: async ({ readOnly, allowDestructive }) => {
						const next = {
							...configCell.value,
							...(readOnly !== undefined ? { readOnly } : {}),
							...(allowDestructive !== undefined ? { allowDestructive } : {}),
						};
						configCell.set(next);
						return next;
					},
					testConnection: async () => ({
						ok: true,
						checkedAt: Date.now(),
						latencyMs: 13,
						portainerVersion: "2.27.6",
						environmentCount: 2,
						onlineEnvironmentCount: 2,
						stackCount: 1,
						containerCount: 3,
						error: null,
					}),
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.portainer", facet: portainerWeb }],
			address: "/",
		},
		context,
	);

	page.render(
		<div>
			<ThingPart part="Status" thing={endpointA} workspace={pi} />
			<ThingPart part="Settings" thing={endpointA} workspace={pi} />
		</div>,
	);

	await waitFor(() => {
		assert.equal(document.querySelector('[data-portainer-settings="editable"]') !== null, true);
		assert.equal(document.querySelector("[data-portainer-key-hint]")?.textContent, "ptr_••••9988");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-portainer-test-connection] button")!);
	await waitFor(() => {
		assert.match(
			document.querySelector('[data-portainer-settings-notice="ok"]')?.textContent ?? "",
			/Portainer 2\.27\.6/,
		);
	});

	const secretField = document.querySelector<HTMLInputElement>('[data-portainer-input="settings-secret"]')!;
	fireEvent.change(secretField, { target: { value: "ptr_new_secret_5555" } });
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-portainer-seal-key] button")!);
	await waitFor(() => {
		assert.equal(secretField.value, "");
		assert.equal(document.querySelector("[data-portainer-key-hint]")?.textContent, "ptr_••••5555");
	});

	refuseConnectionSave = true;
	const urlField = document.querySelector<HTMLInputElement>('[data-portainer-input="settings-url"]')!;
	fireEvent.change(urlField, { target: { value: "https://other.example:9443/api" } });
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-portainer-save-connection] button")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-error-line]") !== null, true);
	});

	page.behavior.setTicks(endpointA, ["use"]);
	await waitFor(() => {
		assert.equal(document.querySelector('[data-portainer-settings="readonly"]') !== null, true);
		assert.equal(document.querySelector('[data-portainer-input="settings-secret"]') === null, true);
		assert.equal(document.querySelector("[data-portainer-test-connection]") === null, true);
	});
	assert.deepEqual(page.errors, []);
});

it("enforces safe defaults in KindMake before Make and wires Your preferences -> Portainer", async () => {
	let latestMakeState: MakeState<PortainerEndpointInput> | undefined;

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: endpointA, kind: EndpointKind.name, name: "Homelab Portainer", ticks: ["use", "edit"] }],
			},
			preferences: [
				[PortainerPanePreference, true],
				[PortainerDefaultFilterPreference, "all"],
			],
			serve: [
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
					},
				},
				{
					serve: (host) => {
						host.serve(
							PortainerDraft,
							() => ({
								stageKey: async () => ({
									keyHandle: "abcdef0123456789abcdef0123456789",
									keyHint: "ptr_••••1234",
								}),
								dropKey: async () => ({ dropped: true }),
								testDraft: async () => ({
									ok: false,
									checkedAt: Date.now(),
									latencyMs: 7,
									portainerVersion: null,
									environmentCount: 0,
									onlineEnvironmentCount: 0,
									stackCount: 0,
									containerCount: 0,
									error: "ECONNREFUSED",
								}),
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.portainer", facet: portainerWeb }],
			address: "/?modal=pi.chrome.me/portainer",
		},
		context,
	);

	page.render(
		<PortainerEndpointMake
			blocked={false}
			onState={(st) => {
				latestMakeState = st;
			}}
			workspace={pi}
		/>,
	);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-portainer-make]") !== null, true);
		assert.equal(latestMakeState?.kind, "missing");
	});

	fireEvent.change(document.querySelector<HTMLInputElement>('[data-portainer-input="make-url"]')!, {
		target: { value: "portainer.lan" },
	});
	fireEvent.change(document.querySelector<HTMLInputElement>('[data-portainer-input="make-secret"]')!, {
		target: { value: "ptr_raw_secret_1234" },
	});

	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-portainer-normalized-url]")?.textContent,
			"https://portainer.lan:9443/api",
		);
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-portainer-make-test] button")!);
	await waitFor(() => {
		assert.equal(document.querySelector('[data-portainer-test-result="error"]') !== null, true);
		assert.equal(latestMakeState?.kind, "missing");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-portainer-save-anyway] button")!);
	await waitFor(() => {
		assert.equal(latestMakeState?.kind, "ready");
		if (latestMakeState?.kind === "ready") {
			const input = latestMakeState.input as PortainerEndpointInput;
			assert.equal(input.baseUrl, "https://portainer.lan:9443/api");
			assert.equal(input.allowInsecureTls, false);
			assert.equal(input.readOnly, true);
			assert.equal(input.allowDestructive, false);
			assert.equal(input.keyHandle, "abcdef0123456789abcdef0123456789");
			assert.equal(JSON.stringify(input).includes("ptr_raw_secret_1234"), false);
		}
	});

	page.render(<PreferencesProbe />);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-portainer-preferences]") !== null, true);
		assert.equal(document.querySelector("[data-portainer-opens]")?.getAttribute("data-portainer-opens"), "menu");
		assert.match(document.querySelector("[data-portainer-global-endpoints]")?.textContent ?? "", /Homelab Portainer/);
	});

	await page.user.click(document.querySelector<HTMLElement>('[data-portainer-pref-filter="standalone"]')!);
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-portainer-filter-pick]")?.getAttribute("data-portainer-filter-pick"),
			"standalone",
		);
	});

	await page.user.click(document.querySelector<HTMLElement>("[data-portainer-pane-checkbox]")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-portainer-opens]")?.getAttribute("data-portainer-opens"), "open");
	});
	assert.deepEqual(page.errors, []);
});
