import { setTimeout as delay } from "node:timers/promises";
import {
	type Ctx,
	contribute,
	defineFacet,
	forbidden,
	type JsonValue,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import {
	Http,
	type HttpRequest,
	type HttpResponse,
	type HttpRoute,
	OneThing,
	PageHeadScripts,
	People,
	PersonsRemoved,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { SignInFlow, SignInProviders, SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { MyTurnstile } from "./contract.ts";
import { Budget, type Config, randomId, readConfig, validId } from "./guards.ts";
import { messages } from "./messages.ts";
import { turnstilePlugin } from "./plugin.ts";
import { turnstilePage } from "./public-page.ts";
import { type Actor, LocalAuth, provider } from "./service.ts";
import { AVAILABILITY_HEADER, returnToPreferencesScript, signedOutLink } from "./signed-out.ts";
import { applySavedState, Data, VaultAnchor } from "./state.ts";

const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const refusal = (status = 403): HttpResponse => ({
	kind: "json",
	status,
	headers,
	value: { error: "Could not sign in." },
});
const json = (value: unknown): HttpResponse => ({ kind: "json", headers, value: value as JsonValue });
const ceremonyCookie = "__Host-pi-turnstile-ceremony";
function browserId(request: HttpRequest) {
	const prefix = `${ceremonyCookie}=`;
	const values = request.headers
		.get("cookie")
		?.split(";")
		.map((part) => part.trim())
		.filter((part) => part.startsWith(prefix));
	const id = values?.length === 1 ? values[0].slice(prefix.length) : undefined;
	return validId(id) ? id : undefined;
}
function admittedSite(request: HttpRequest, config: Config) {
	const site = config.site(request.origin);
	if (!site) return;
	// Chord already verified Host / allowed port. Never infer a different origin from forwarded headers.
	if (request.provenance.kind === "remote") return site;
}
function bodyRecord(body: unknown): Record<string, unknown> | undefined {
	return body !== null && typeof body === "object" && !Array.isArray(body)
		? (body as Record<string, unknown>)
		: undefined;
}

function routes(c: Config, auth: LocalAuth, paused: () => boolean): Record<string, HttpRoute> {
	const traffic = new Budget();
	const post =
		(
			handler: (
				input: Record<string, unknown>,
				browser: { id: string; peer: string; origin: string },
				ctx: Parameters<HttpRoute>[1],
			) => Promise<unknown>,
			code = false,
		): HttpRoute =>
		async (request, ctx) => {
			const site = admittedSite(request, c);
			if (
				!site ||
				request.headers.get("origin") !== site.origin ||
				request.headers.get("X-Pi-Turnstile") !== "1" ||
				!(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json")
			)
				return refusal();
			const id = browserId(request);
			if (!id) return refusal();
			const peer = request.remoteAddress ?? "connection";
			if (
				!traffic.take([
					["all", 480],
					[peer, 180],
				])
			)
				return refusal(429);
			const input = bodyRecord(await request.json(32 * 1024));
			if (!input) return refusal(400);
			const started = Date.now();
			let answer: unknown;
			try {
				answer = await handler(input, { id, peer, origin: site.origin }, ctx);
			} catch {
				answer = undefined;
			}
			if (code) await delay(Math.max(0, 170 - (Date.now() - started)));
			return answer === undefined ? refusal() : json(answer);
		};
	return {
		"GET /available": async (request) => {
			if (!admittedSite(request, c) || paused()) return { kind: "error", status: 404, headers };
			return { kind: "json", value: null, status: 204, headers: { ...headers, [AVAILABILITY_HEADER]: "1" } };
		},
		"GET /": async (request) => {
			const site = admittedSite(request, c);
			if (!site) return { kind: "error", status: 404, headers };
			const id = browserId(request) ?? randomId();
			const nonce = request.nonce;
			return {
				kind: "html",
				body: turnstilePage(nonce, !!site.rpId),
				headers: {
					...headers,
					"Set-Cookie": `${ceremonyCookie}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=600; Secure`,
					"Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`,
					"Permissions-Policy": "publickey-credentials-get=(self)",
					"X-Frame-Options": "DENY",
				},
			};
		},
		"POST /passkey/start": post(async (input, b) =>
			Object.keys(input).length === 0 ? auth.passkeyStart(b) : undefined,
		),
		"POST /passkey/verify": post(async (input, b, ctx) =>
			validId(input.attempt) ? auth.passkeyVerify(b, input.attempt, input.response, ctx) : undefined,
		),
		"POST /code/start": post(async (input, b, ctx) => {
			if (Object.keys(input).length === 0) return auth.codeStart(b, undefined, ctx);
			if (Object.keys(input).length !== 1 || typeof input.label !== "string" || input.label.length > 254) return;
			return auth.codeStart(b, input.label, ctx);
		}, true),
		"POST /code/verify": post(
			async (input, b, ctx) =>
				validId(input.attempt) ? auth.codeVerify(b, input.attempt, input.code, ctx) : undefined,
			true,
		),
	};
}

export default defineFacet((host, facet) => {
	contribute(host, turnstilePlugin.id("signed-out"), (self) => {
		self.contribute(PageHeadScripts, { when: "signedOut", source: signedOutLink });
	});
	facet.contribute(PageHeadScripts, { when: "always", source: returnToPreferencesScript });
	let service: LocalAuth | undefined;
	thingServer(host, VaultAnchor, { implement: () => ({}) });
	contribute(host, turnstilePlugin.id("service"), (self) => {
		const http = self.registry(Http);
		const config = readConfig(process.env, () => http.value.hosts);
		const data = self.document(Data);
		const owners = self.get(People, {});
		const store = self.get(Secrets, {});
		const anchor = self.get(OneThing, { kind: VaultAnchor.name });
		const flow = self.get(SignInFlow, {});
		const signIns = self.get(SignIns, {});
		const auth = new LocalAuth(
			{
				read: () => data.value,
				save: async (state, ctx) => {
					await data.change((draft) => applySavedState(draft, state), ctx);
				},
				owner: async (ctx) => (await owners.owner({}, ctx)).person,
				exists: async (person, ctx) => (await owners.named({ person }, ctx)) !== null,
				nativeOwnerAge: async (actor, ctx) => {
					let after: string | undefined;
					do {
						const page = await signIns.rows.ofIdentity.page(
							{ provider: "owner", subject: actor.person },
							50,
							ctx,
							after ? { after } : undefined,
						);
						const row = page.items.find(
							(s) =>
								s.signIn === actor.signIn &&
								s.principal.kind === "person" &&
								s.principal.person === actor.person,
						);
						if (row !== undefined) return Date.now() - row.createdAt;
						after = page.next ?? undefined;
					} while (after);
					return Infinity;
				},
				bound: (subject, ctx) => flow.personOf({ provider, subject }, ctx),
				bind: async (subject, person, ctx) => {
					await flow.identify({ provider, subject, person }, ctx);
				},
				complete: async (subject, ctx) => {
					const done = await flow.complete(
						{ provider, subject, name: "Turnstile", makes: "none", label: "Turnstile", kind: "browser" },
						ctx,
					);
					return done.kind === "signed-in" ? { ...done.issued, person: done.person } : undefined;
				},
				revoke: (person, signIn, ctx) => signIns.revoke({ person, signIn }, ctx),
				revokeIdentity: (subject, ctx) => flow.revokeIdentity({ provider, subject }, ctx),
				subjects: async (ctx) => {
					const subjects: string[] = [];
					let after: string | undefined;
					do {
						const page = await flow.identities.ofProvider.page(
							{ provider },
							50,
							ctx,
							after ? { after } : undefined,
						);
						for (const row of page.items) subjects.push(row.subject);
						after = page.next ?? undefined;
					} while (after);
					return subjects;
				},
				anchor: () => anchor.thing.value || undefined,
				put: (thing, value, ctx) => store.put({ thing, value }, ctx),
				get: (thing, token, ctx) => store.get({ thing, token }, ctx),
				remove: (thing, token, ctx) => store.remove({ thing, token }, ctx),
			},
			config,
		);
		service = auth;
		self.contribute(SignInProviders, {
			name: provider,
			title: messages.message("title"),
			routes: routes(config, auth, () => data.value.paused),
		});
		self.contribute(PersonsRemoved, (persons, ctx) => auth.deletePeople(persons, ctx));
		self.onLive((ctx) => auth.reconcileSignIns(ctx));
	});
	host.serve(MyTurnstile, (_params, principal) => {
		if (principal.kind !== "person") throw forbidden("Open Turnstile in a signed-in browser.");
		if (!service) throw forbidden("Turnstile is not ready.");
		const auth = service;
		const person = principal.person;
		// Chord holds this object per person, not per device. The individual call supplies its stamped sign-in and origin.
		const actor = (ctx: Ctx<PiRoamPrincipal>): Actor => {
			const caller = ctx.principal;
			if (caller?.kind !== "person" || caller.person !== person || !caller.signIn || !ctx.admittedOrigin)
				throw forbidden("Open Turnstile in a signed-in browser.");
			return { person, signIn: caller.signIn, origin: ctx.admittedOrigin, displayName: caller.name };
		};
		return {
			read: (_args, ctx) => auth.read(actor(ctx), ctx),
			approve: ({ approval }, ctx) => auth.approve(actor(ctx), approval, ctx),
			makeApproval: ({ person }, ctx) => auth.makeApproval(actor(ctx), person, ctx),
			beginTotp: (_args, ctx) => auth.beginTotp(actor(ctx), ctx),
			finishTotp: ({ attempt, code }, ctx) => auth.finishTotp(actor(ctx), attempt, code, ctx),
			cancel: async ({ attempt }, ctx) => {
				auth.cancel(actor(ctx), attempt);
				return null;
			},
			beginPasskey: ({ name }, ctx) => auth.beginPasskey(actor(ctx), name, ctx),
			finishPasskey: ({ attempt, response }, ctx) => auth.finishPasskey(actor(ctx), attempt, response, ctx),
			renamePasskey: ({ id, name }, ctx) => auth.renamePasskey(actor(ctx), id, name, ctx),
			removePasskey: ({ id }, ctx) => auth.removePasskey(actor(ctx), id, ctx),
			disableTotp: (_args, ctx) => auth.disableTotp(actor(ctx), ctx),
			endLocalSignIns: async (_args, ctx) => {
				await auth.endLocalSignIns(actor(ctx), ctx);
				return null;
			},
			endAllLocalSignIns: async (_args, ctx) => {
				await auth.endAllLocalSignIns(actor(ctx), ctx);
				return null;
			},
			resume: (_args, ctx) => auth.resume(actor(ctx), ctx),
		};
	});
});
