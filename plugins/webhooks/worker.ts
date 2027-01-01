// Worker facet for `rcarmo.webhooks`:
// - serves the server-only evaluation and delivery bridge; only delivery accesses the conversation;
// - gives the session's agents `rcarmo__webhooks__webhook` tools, each opening the webhook with the tick it needs
//   (Read to inspect, Edit to configure, reveal or rotate the token and test). The rate limit is people-only.

import {
	allow,
	arr,
	type Context,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	type FacetHost,
	int,
	lit,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
	ThingPlace,
	until,
	type Watchable,
	WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { type CodemodeSandboxBase, chord, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	HarnessPlugins,
	MAKER_NOTE,
	makeAsAgents,
	type OpenHarness,
	SessionHarness,
	type SessionObjects,
	Shows,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	Invocation,
	ScriptOutcome,
	WEBHOOK_SCRIPT_MAX_CHARS,
	WebhookAddress,
	WebhookId,
	WebhookInputFields,
	WebhookKind,
	WebhookLimit,
	WebhookRedirects,
	WebhookSettings,
	WebhookTestRequest,
	webhookUrl,
} from "./contract.ts";
import { admitPrompt } from "./delivery.ts";
import { SessionWebhookScripts, SessionWebhooksBridge } from "./own.ts";
import { serveWebhooksPaneClose, WebhooksPaneCloseRequests } from "./pane-close.worker.ts";
import { webhooksPlugin } from "./plugin.ts";
import { KeyedQueue } from "./policy.ts";
import { runWebhookScript, webhookSandbox } from "./script.ts";

const HARNESS_OPEN_TIMEOUT_MS = 15_000;

export default defineFacet((host: FacetHost<PiRoamPrincipal>, self) => {
	let sandbox: CodemodeSandboxBase | undefined;
	// One delivery at a time per conversation: its model, folder and prompt go together, never interleaved with
	// another webhook's.
	const turns = new KeyedQueue();
	const inTurn = <T>(conversation: string, run: () => Promise<T>): Promise<T> => turns.run(conversation, run);

	const serverOnly = (_params: unknown, principal: PiRoamPrincipal | undefined) =>
		principal?.kind === "server" ? constant(allow({})) : constant(deny("rcarmo.webhooks: the server's only"));
	host.serve(
		SessionWebhookScripts,
		(_params, _principal, _admitted, bridgeSelf) => {
			const runtime = bridgeSelf.registry(WorkerRuntime);
			const makeSandbox = () => {
				sandbox ??= webhookSandbox(runtime.value.codemode.worker);
				return sandbox;
			};
			return {
				evaluate: ({ script, request }, ctx) => runWebhookScript(makeSandbox, script, request, "", ctx.abortSignal),
			};
		},
		{ admit: serverOnly },
	);

	host.serve(
		SessionWebhooksBridge,
		({ session }, _principal, _admitted, bridgeSelf) => {
			const runtime = bridgeSelf.registry(WorkerRuntime);
			const harness = bridgeSelf.registry(SessionHarness);

			const requireOpen = async (ctx: Context): Promise<OpenHarness> => {
				const open = await until(harness, (value) => value !== undefined, ctx);
				if (!open || open.closing || runtime.value.ending) throw new Error("The target session is unavailable.");
				return open;
			};

			return {
				deliver: (send, ctx) =>
					inTurn(send.conversation, async () => {
						// Check admission at the turn's head, after waiting for earlier deliveries and the harness.
						// ThingPlace denies moved-out, deleted and archived Things rather than returning an old scope.
						const checkPlace = async (call: typeof ctx) => {
							const place = await call.get(ThingPlace, { thing: send.webhook });
							try {
								if ((await until(place.workspace, () => true, call)) !== session) {
									throw new Error("The webhook moved out of the target session.");
								}
							} finally {
								place.release();
							}
						};
						const open = await requireOpen(withAbortSignal(AbortSignal.timeout(HARNESS_OPEN_TIMEOUT_MS), ctx));
						const conversation = await open.durable.conversation(conversationId(send.conversation), ctx);
						if (!conversation) throw new Error(`Conversation "${send.conversation}" not found.`);
						const overrides = send.model !== null || send.location !== null;
						if (overrides) await open.ready(ctx);
						const agent = overrides ? open.objects?.agent : undefined;
						const moveLocation = agent?.moveLocation;
						const setModel = agent?.setModel;
						return admitPrompt(send, {
							checkPlace: () => checkPlace(ctx),
							...(moveLocation
								? {
										moveLocation: async (location) =>
											(await moveLocation({ conversation: send.conversation, location }, ctx)) !== null,
									}
								: {}),
							...(setModel
								? { setModel: (model) => setModel({ conversation: send.conversation, model }, ctx) }
								: {}),
							submit: (beforeWrite) =>
								open.submit(
									send.conversation,
									{
										text: send.prompt,
										author: { kind: "plugin", plugin: webhooksPlugin.name, name: "Webhooks" },
										whenBusy: "followUp",
										requestId: send.requestId,
										mentions: async () => {
											await beforeWrite();
											return { text: send.prompt, mentions: [] };
										},
									},
									ctx,
								),
						});
					}),
			};
		},
		{ admit: serverOnly },
	);

	contribute(host, webhooksPlugin.id("sandbox"), (sandboxSelf) => {
		sandboxSelf.open(
			async () => null,
			async () => {
				await sandbox?.close();
				sandbox = undefined;
			},
		);
	});

	serveWebhooksPaneClose(host);
	contribute(host, webhooksPlugin.id("pane-tools"), (paneSelf) => {
		paneSelf.contribute(HarnessPlugins, [
			defineExtension({
				name: webhooksPlugin.id("pane-tools"),
				namespace: {
					name: "rcarmo__webhooks__pane",
					description: "Open or close the session's Webhooks side pane (its webhooks and their last invocations).",
				},
				tools: [openPane(), closePane()],
			}),
		]);
	});

	thingTools(self, WebhookKind, {
		description:
			"Webhooks: incoming URLs (GET/POST, Bearer token or ?token=) that start work in the session they live in, " +
			"or redirect the caller to a configured HTTPS destination.",
		tools: ({ here }) => [make(here), inspect(), configure(), token(), rotateToken(), test()],
	});
});

/** Where a webhook's id comes from, as the tools' descriptions say it. */
const WEBHOOK_FROM =
	'`webhook` from pi__things__workspace__things({ kind: "rcarmo__webhooks__webhook" }) or a make\'s answer';

const SCRIPT_NOTE =
	"A script is an async function body run in the code mode sandbox with `request` ({ method, path, query, headers, " +
	"body, bodyIsUtf8, json, form, webhook, receivedAt }; the token, Authorization and Cookie left out) and `crypto.hash`, `crypto.hmac`, " +
	"`crypto.timingSafeEqual`, `crypto.randomUUID`, `crypto.randomBytes` and `crypto.encode`; no network, files or " +
	"tools. Return { prompt, ...data } to submit a prompt (extra keys are appended as JSON), " +
	"{ redirect: { to: 'default' } } or a configured name to redirect without a prompt, or null to ignore. " +
	"Returning both requires prompt admission before redirecting. A script never redirects implicitly. " +
	"Without a script, a default destination redirects without a prompt; otherwise Pi submits the legacy framed prompt.";

async function current<T>(member: Watchable<T> | undefined, ctx: Context): Promise<T> {
	if (member === undefined) throw new Error("rcarmo.webhooks: that member isn't readable here");
	return until(member, () => true, ctx);
}

const Inspected = obj({
	settings: WebhookSettings,
	rateLimit: WebhookLimit,
	address: WebhookAddress,
	urls: arr(str()),
	history: arr(Invocation),
	total: int({ min: 0 }),
});

const Revealed = obj({ token: str(), urls: arr(str()), bookmarkletUrls: arr(str()) });

function urlsOf(address: { readonly path: string; readonly origins: readonly string[] }, token?: string): string[] {
	return address.origins.map((origin) => webhookUrl(origin, address.path, token));
}

/** rcarmo__webhooks__pane__open */
function openPane() {
	return defineTool({
		name: "rcarmo__webhooks__pane__open",
		description:
			"Open the Webhooks side pane beside the conversation for everyone viewing this session. It lists the session's " +
			"webhooks; open one with pi__things__workspace__open({ thing }).",
		parameters: obj({}),
		structuredOutputSchema: obj({ opened: lit(true) }),
		replay: "safe",
		execute: async (_args, _api, context) => {
			await chord(
				async (ctx) => (await ctx.get(Shows, {})).showPart({ part: webhooksPlugin.id("pane"), value: "" }, ctx),
				context,
			);
			return answered({ opened: true as const });
		},
	});
}

/** rcarmo__webhooks__pane__close */
function closePane() {
	return defineTool({
		name: "rcarmo__webhooks__pane__close",
		description:
			"Ask this session's pages to close their Webhooks side-pane tabs. Answers { requested: true }; it can't confirm a tab closed.",
		parameters: obj({}),
		structuredOutputSchema: obj({ requested: lit(true) }),
		replay: "unsafe",
		execute: async (_args, _api, context) => {
			await chord(async (ctx) => (await ctx.get(WebhooksPaneCloseRequests, {})).close({}, ctx), context);
			return answered({ requested: true as const });
		},
	});
}

/** rcarmo__webhooks__webhook__make */
function make(here: SessionObjects["here"]) {
	return defineTool({
		name: "make",
		description:
			`Makes a webhook in your session, or in a session you may make one in (${WORKSPACE_FROM}). It delivers to the ` +
			'session it lives in. `methods` defaults to ["POST"]; `model` (from the session\'s offered models) and ' +
			"`location` are enforced on each delivery; null keeps the session's own. " +
			`${SCRIPT_NOTE} Answers { webhook }. ${MAKER_NOTE}`,
		parameters: obj({ workspace: opt(WorkspaceId), name: str({ min: 1, max: 200 }), ...WebhookInputFields }),
		structuredOutputSchema: obj({ webhook: WebhookId }),
		execute: async ({ workspace, name, ...input }, _api, context) =>
			answered({
				webhook: await chord((ctx) => makeAsAgents(here, workspace, WebhookKind, { name, input }, ctx), context),
			}),
	});
}

/** rcarmo__webhooks__webhook__inspect */
function inspect() {
	return defineTool({
		name: "inspect",
		description:
			`Reads a webhook (${WEBHOOK_FROM}): its settings and script, its rate limit, its URLs on every host name of ` +
			"this Pi (without the token) and its last invocations from the 30-day history.",
		parameters: obj({ webhook: WebhookId }),
		structuredOutputSchema: Inspected,
		execute: async ({ webhook }, _api, context) =>
			answered(
				await chord(async (ctx: Ctx<PiRoamPrincipal>) => {
					const ref = await getThingWith(WebhookKind, webhook, "read", ctx);
					const address = await current(ref.address, ctx);
					const history = await current(ref.history, ctx);
					return {
						settings: await current(ref.settings, ctx),
						rateLimit: await current(ref.rateLimit, ctx),
						address,
						urls: urlsOf(address),
						history: history.rows,
						total: history.total,
					};
				}, context),
			),
	});
}

/** rcarmo__webhooks__webhook__configure */
function configure() {
	return defineTool({
		name: "configure",
		description:
			`Changes a webhook you may edit (${WEBHOOK_FROM}): the fields given replace its own (methods, script, model, ` +
			`location, enabled, redirects), the others stay. ${SCRIPT_NOTE} Its rate limit is set by people only. Answers its settings.`,
		parameters: obj({ webhook: WebhookId, ...WebhookInputFields, expectedRedirects: opt(WebhookRedirects) }),
		structuredOutputSchema: WebhookSettings,
		execute: async ({ webhook, ...patch }, _api, context) =>
			answered(
				await chord(
					async (ctx: Ctx<PiRoamPrincipal>) =>
						(await getThingWith(WebhookKind, webhook, "edit", ctx)).configure(patch, ctx),
					context,
				),
			),
	});
}

/** rcarmo__webhooks__webhook__token */
function token() {
	return defineTool({
		name: "token",
		description:
			`Reads a webhook's token from Pi's vault (${WEBHOOK_FROM}; needs Edit). Answers { token, urls, bookmarkletUrls }: ` +
			"send the token as `Authorization: Bearer <token>`, or use a bookmarklet URL (token in `?token=`). " +
			"Anyone with it can invoke the webhook: never write it into files, messages or transcripts.",
		parameters: obj({ webhook: WebhookId }),
		structuredOutputSchema: Revealed,
		execute: async ({ webhook }, _api, context) =>
			answered(
				await chord(async (ctx: Ctx<PiRoamPrincipal>) => {
					const ref = await getThingWith(WebhookKind, webhook, "edit", ctx);
					const { token: value } = await ref.token(ctx);
					const address = await current(ref.address, ctx);
					return { token: value, urls: urlsOf(address), bookmarkletUrls: urlsOf(address, value) };
				}, context),
			),
	});
}

/** rcarmo__webhooks__webhook__rotate-token */
function rotateToken() {
	return defineTool({
		name: "rotate-token",
		description: `Replaces a webhook's token (${WEBHOOK_FROM}; needs Edit): the old one stops working at once. Answers as \`token\` does.`,
		parameters: obj({ webhook: WebhookId }),
		structuredOutputSchema: Revealed,
		execute: async ({ webhook }, _api, context) =>
			answered(
				await chord(async (ctx: Ctx<PiRoamPrincipal>) => {
					const ref = await getThingWith(WebhookKind, webhook, "edit", ctx);
					const { token: value } = await ref.rotateToken(ctx);
					const address = await current(ref.address, ctx);
					return { token: value, urls: urlsOf(address), bookmarkletUrls: urlsOf(address, value) };
				}, context),
			),
	});
}

/** rcarmo__webhooks__webhook__test */
function test() {
	return defineTool({
		name: "test",
		description:
			`Runs a webhook's script, or \`script\` (a draft, not saved), on a sample request (${WEBHOOK_FROM}; needs Edit). ` +
			"Does not submit a prompt or navigate. Answers { ok, prompt, value, output, error, redirect? }, where redirect is { to, url } (null URL means unconfigured).",
		parameters: obj({
			webhook: WebhookId,
			request: WebhookTestRequest,
			script: opt(str({ max: WEBHOOK_SCRIPT_MAX_CHARS })),
		}),
		structuredOutputSchema: ScriptOutcome,
		execute: async ({ webhook, request, script }, _api, context) =>
			answered(
				await chord(
					async (ctx: Ctx<PiRoamPrincipal>) =>
						(await getThingWith(WebhookKind, webhook, "edit", ctx)).test(
							script === undefined ? { request } : { request, script },
							ctx,
						),
					context,
				),
			),
	});
}
