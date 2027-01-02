// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor, within } from "@testing-library/dom";
import { fixturePage, standIn, standInValue } from "../../../shared/test/component.ts";
import { Hydra, type LinkPath } from "../contract.ts";
import web from "../web.tsx";

function Page() {
	return <PageView current page={usePageView()} />;
}
for (const [width, setup] of [
	[375, "automatic"],
	[1280, "automatic"],
	[375, "manual"],
	[1280, "manual"],
	[375, "non-owner"],
	[1280, "read-only"],
] as const)
	it(`${setup} machine settings at ${width}px`, async () => {
		const owner = setup !== "non-owner";
		const readOnly = setup === "read-only";
		const manual = setup === "manual";
		const content = manual ? "private record fixture" : "private command fixture";
		const pi = ids.workspace("pi");
		const thing = ids.thing("hydra", Hydra);
		const paired = standInValue<boolean>(false);
		const issued: unknown[] = [];
		const revoked: number[] = [];
		const path = standInValue<LinkPath>("unpaired");
		const mode = standInValue<string>("auto");
		const suggestedLabel = standInValue<string>("lab-pi");
		const orphanedLabel = standInValue<string>("");
		const bonjourAdvertise = standInValue<boolean>(false);
		const bonjourToggles: boolean[] = [];
		const viewport = { phone: width < 600, width, height: 800 };
		const page = await fixturePage(
			{
				viewport,
				as: { person: ids.person("owner"), name: "Alex", owner },
				tree: {
					workspace: pi,
					kind: ids.kind("pi.things.pi"),
					name: "Root",
					things: [{ thing, kind: Hydra.name, name: "Lab", ticks: readOnly ? ["read"] : ["read", "use", "pair"] }],
				},
				serve: [
					standIn(Hydra, ({ self }) => ({
						status: self.derive([paired.watch(self)], ([p]) =>
							p ? ("ready" as const) : ("unavailable" as const),
						),
						paired: paired.watch(self),
						setupMode: mode.watch(self),
						linkPath: path.watch(self),
						pairingRevision: self.derive([paired.watch(self)], ([isPaired]) => (isPaired ? 123 : 0)),
						suggestedLabel: suggestedLabel.watch(self),
						orphanedLabel: orphanedLabel.watch(self),
						bonjourAdvertise: bonjourAdvertise.watch(self),
						setBonjourAdvertise: async (enabled) => {
							bonjourToggles.push(enabled);
							bonjourAdvertise.set(enabled);
							return null;
						},
						revoke: async (revision) => {
							revoked.push(revision);
							paired.set(false);
							path.set("unpaired");
							orphanedLabel.set("lab-pi");
							return null;
						},
						invite: async () => {
							throw new Error("expected explicit options");
						},
						inviteWith: async (options) => {
							issued.push({ method: "automatic", options });
							return content;
						},
						inviteRecord: async (options) => {
							issued.push({ method: "manual", options });
							return content;
						},
					})),
				],
				builtIns: ["things", "environments", "transcript", "mentions", "preferences"],
				facets: [{ name: "rcarmo.hydra", facet: web }],
				address: `/w/${pi}/t/${thing}/settings`,
			},
			ctx,
		);
		try {
			page.render(<Page />);
			if (!owner || readOnly) {
				const status = await page.screen.findByRole("status", { name: "Link status" });
				assert.equal(status.textContent, "Waiting for pairing");
				await page.loaded();
				assert.ok(page.screen.queryByRole("combobox", { name: /Installation method/ }) === null);
				assert.ok(page.screen.queryByRole("textbox", { name: "Linux execution account" }) === null);
				assert.ok(page.screen.queryByRole("textbox", { name: "Namespace label" }) === null);
				assert.equal(page.screen.queryByText("Masters"), null);
				assert.equal(page.screen.queryByText("Bonjour"), null);
				assert.ok(page.screen.queryByRole("checkbox", { name: /Advertise this instance/ }) === null);
				assert.ok(page.screen.queryByRole("button", { name: "Create pairing record" }) === null);
				assert.ok(page.screen.queryByRole("button", { name: "Create installation command" }) === null);
				assert.deepEqual(issued, []);
				paired.set(true);
				path.set("direct");
				await waitFor(() => assert.equal(status.textContent, "Connected · Direct"));
				assert.ok(page.screen.queryByRole("button", { name: "Revoke pairing" }) === null);
				assert.equal(page.screen.queryByText("Masters"), null);
				return;
			}
			const method = await page.screen.findByRole("combobox", {
				name: "Installation method Automatic installation",
			});
			const bonjour = await page.screen.findByRole("checkbox", {
				name: /Advertise this instance on the local network/,
			});
			assert.equal(bonjour.getAttribute("aria-checked"), "false");
			await page.user.click(bonjour);
			await waitFor(() => assert.deepEqual(bonjourToggles, [true]));
			await waitFor(() =>
				assert.equal(
					page.screen.getByRole("checkbox", { name: /Advertise this instance/ }).getAttribute("aria-checked"),
					"true",
				),
			);
			const relaySettings = await page.screen.findByText("Relay settings · Iroh public · Discovery on", {
				selector: "summary",
			});
			assert.ok(method.compareDocumentPosition(relaySettings) & Node.DOCUMENT_POSITION_FOLLOWING);
			const details = relaySettings.closest("details")!;
			assert.equal(details.open, false);
			const rendezvous = !manual && width < 600;
			const relay = manual && width < 600 ? "https://relay.example.test" : "";
			if (!rendezvous) {
				relaySettings.focus();
				await page.user.keyboard("{Enter}");
				assert.equal(details.open, true);
				const discovery = await page.screen.findByRole("checkbox", { name: "Rendezvous discovery" });
				discovery.focus();
				await page.user.keyboard(" ");
				assert.equal(relaySettings.textContent, "Relay settings · Iroh public · Discovery off");
				assert.equal(page.screen.queryByRole("textbox", { name: "Relay URL" }) === null, true);
				if (relay) {
					await page.user.click(page.screen.getByRole("combobox", { name: "Relay Iroh public" }));
					await page.user.click(await page.screen.findByRole("option", { name: "Custom" }));
					const url = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Relay URL" });
					await page.user.type(url, "http://wrong.example.test");
					await page.behavior.setViewport(viewport, "dark");
					assert.equal(document.activeElement === url, true);
					assert.equal(details.open, true);
					await page.user.click(relaySettings);
					assert.equal(details.open, false);
					assert.ok(page.screen.getByText(/Enter an HTTPS origin without a path/));
					assert.equal(
						page.screen.getByRole<HTMLButtonElement>("button", { name: "Create installation command" }).disabled,
						true,
					);
					await page.user.click(relaySettings);
					await page.user.clear(url);
					await page.user.type(url, relay);
					assert.equal(page.screen.queryByText(/Enter an HTTPS origin without a path/), null);
				}
				relaySettings.focus();
				await page.user.keyboard("{Enter}");
				assert.equal(details.open, false);
				assert.equal(
					relaySettings.textContent,
					`Relay settings · ${relay ? "Custom relay" : "Iroh public"} · Discovery off`,
				);
			}
			if (manual) {
				method.focus();
				await page.user.keyboard("{Enter}");
				const option = await page.screen.findByRole("option", { name: "Manual installation" });
				await page.user.click(option);
				await waitFor(() => assert.ok(document.activeElement === method));
				assert.ok(page.screen.getByRole("link", { name: "Hydra releases" }));
				assert.ok(page.screen.getByText("sh ./install.sh --name lab-pi"));
				assert.ok(page.screen.getByText(/Enter pairing record: prompt/));
			}
			const issue = (await page.screen.findByRole("button", {
				name: manual ? "Create pairing record" : "Create installation command",
			})) as HTMLButtonElement;
			const field = (await page.screen.findByRole("textbox", {
				name: "Linux execution account",
			})) as HTMLInputElement;
			await page.user.type(field, "root");
			assert.ok(issue.disabled);
			if (manual) assert.equal(page.screen.queryByText("sh ./install.sh --name lab-pi"), null);
			issue.click();
			assert.deepEqual(issued, []);
			await page.user.clear(field);
			const executionUser = manual || width > 600 ? "_lab_user2" : "";
			if (executionUser) await page.user.type(field, executionUser);
			await page.behavior.setViewport(viewport, "dark");
			await waitFor(() => assert.ok(document.activeElement === field));
			assert.equal(field.value, executionUser);
			assert.ok(!issue.disabled);
			if (manual) assert.ok(page.screen.getByText(`sh ./install.sh --user ${executionUser} --name lab-pi`));
			const labelField = (await page.screen.findByRole("textbox", {
				name: "Namespace label",
			})) as HTMLInputElement;
			assert.equal(labelField.value, "lab-pi");
			await page.user.clear(labelField);
			await page.user.type(labelField, "Bad Label");
			assert.ok(issue.disabled);
			assert.ok(page.screen.getByText(/Current and previous are reserved/));
			await page.user.clear(labelField);
			await page.user.type(labelField, "lab-pi");
			assert.ok(!issue.disabled);
			for (const control of [method, field, labelField, issue]) {
				const rect = control.getBoundingClientRect();
				assert.ok(rect.left >= 0 && rect.right <= width && rect.width > 0);
			}
			issue.focus();
			await page.user.keyboard("{Enter}");
			const copy = await page.screen.findByRole("button", {
				name: manual ? "Copy pairing record" : "Copy installation command",
			});
			assert.deepEqual(issued, [
				{ method: setup, options: { mode: "auto", rendezvous, relay, executionUser, label: "lab-pi" } },
			]);
			assert.ok(page.screen.getByText(/Waiting for the machine to claim/));
			await waitFor(() => assert.ok(document.activeElement === copy));
			await page.behavior.setViewport(viewport, "light");
			await waitFor(() => assert.ok(document.activeElement === copy));
			assert.ok(!document.body.textContent?.includes(content));
			assert.ok(!document.body.innerHTML.includes(content));
			await page.user.keyboard("{Enter}");
			await waitFor(async () => assert.equal((await navigator.clipboard.readText()) === content, true));
			paired.set(true);
			path.set("connecting");
			await waitFor(() => assert.ok(!copy.isConnected));
			const status = await page.screen.findByRole("status", { name: "Link status" });
			assert.equal(status.textContent, "Connecting");
			for (const [category, label] of [
				["relay", "Connected · Relay"],
				["direct", "Connected · Direct"],
				["offline", "Offline"],
				["unavailable", "Status unavailable"],
			] as const) {
				path.set(category);
				await waitFor(() => assert.equal(status.textContent, label));
			}
			// Masters section: this instance, honest other-masters line, and
			// guided add-another-master disclosure.
			assert.ok(page.screen.getByText("Masters"));
			assert.ok(page.screen.getByText(/Namespace “lab-pi” · Status unavailable/));
			assert.ok(page.screen.getByText(/managed in their own Pi instance/));
			assert.ok(page.screen.getByText(/systemctl list-units 'pi-hydra@\*'/));
			const addMaster = page.screen.getByText("Add another master", { selector: "summary" });
			addMaster.focus();
			await page.user.keyboard("{Enter}");
			assert.ok(page.screen.getByText(/Create a Hydra machine in the other Pi Roam instance/));
			const newLabel = (await page.screen.findByRole("textbox", {
				name: "Namespace label for the new master",
			})) as HTMLInputElement;
			await page.user.type(newLabel, "other-pi");
			assert.ok(page.screen.getByText(/add --name other-pi to the installer invocation/));
			assert.ok(page.screen.getByText("sh ./install.sh --name other-pi"));
			assert.ok(page.screen.getByText(/share one execution account and home/));
			assert.ok(page.screen.getByText(/may upgrade the shared Hydra client/));
			const revoke = await page.screen.findByRole("button", { name: "Revoke pairing" });
			revoke.focus();
			await page.user.keyboard("{Enter}");
			let dialog = await page.screen.findByRole("dialog", { name: "Revoke this machine’s pairing?" });
			assert.ok(within(dialog).getByText(/disconnects this Pi instance only/));
			assert.ok(within(dialog).getByText(/shared home, files and terminals are untouched/));
			const cancel = within(dialog).getByRole("button", { name: "Cancel" });
			await waitFor(() => assert.equal(document.activeElement === cancel, true));
			await page.behavior.setViewport(viewport, "dark");
			await waitFor(() => assert.equal(document.activeElement === cancel, true));
			await page.user.keyboard("{Enter}");
			await waitFor(() => assert.equal(document.activeElement === revoke, true));
			assert.deepEqual(revoked, []);
			await page.user.keyboard("{Enter}");
			dialog = await page.screen.findByRole("dialog", { name: "Revoke this machine’s pairing?" });
			await page.user.click(within(dialog).getByRole("button", { name: "Revoke pairing" }));
			await page.screen.findByRole("button", { name: "Create installation command" });
			assert.deepEqual(revoked, [123]);
			assert.equal(status.textContent, "Waiting for pairing");
			// The orphaned namespace cleanup command stays in the unpaired state.
			assert.ok(page.screen.getByText("Remove the revoked namespace"));
			assert.ok(page.screen.getByText("sh install.sh unpair --name lab-pi"));
			assert.ok(page.screen.getByRole("button", { name: "Copy cleanup command" }));
			if (rendezvous) {
				mode.set("private-auto");
				await page.screen.findByText("Relay settings · Parent’s relay · Discovery on", { selector: "summary" });
				mode.set("private");
				await page.screen.findByText("Relay settings · Parent’s relay · Discovery off", { selector: "summary" });
				mode.set("direct");
				await waitFor(() => assert.equal(page.screen.queryByText(/Relay settings ·/), null));
				assert.ok(page.screen.getByRole("button", { name: "Create installation command" }));
				mode.set("unavailable");
				await page.screen.findByText(/Check the parent configuration/);
				assert.equal(page.screen.queryByRole("button", { name: "Create installation command" }), null);
				assert.equal(issued.length, 1);
			}
			assert.deepEqual(page.errors, []);
		} finally {
			await page.close(ctx);
		}
	});
