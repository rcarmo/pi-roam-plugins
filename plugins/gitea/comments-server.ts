import {
	allow,
	BACKGROUND_CONTEXT,
	constant,
	deny,
	type FacetHost,
	type Host,
	type NativeWatchable,
	type PiRoamPrincipal,
	type SessionId,
	Workspace,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	admitOwner,
	callerKey,
	OwnerAccess,
	ServerRuntime,
	SessionAccess,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import {
	COMMENT_QUEUE_LIMIT,
	COMMENT_TTL,
	CommentProposals,
	CommentReviews,
	commentRequested,
} from "./comments-contract.ts";
import type { CommentAccess, Store, Vault } from "./store.ts";

type Caller = Exclude<PiRoamPrincipal, { kind: "server" }>;
const refusal = deny("Gitea comment review requires live session access");
const read = (ticks: readonly string[] | undefined) => ticks?.includes("read") === true;
const send = (ticks: readonly string[] | undefined) => read(ticks) && ticks?.includes("send") === true;

function stopped(signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal.aborted) resolve();
		else signal.addEventListener("abort", () => resolve(), { once: true });
	});
}

// A server-owned, bounded lease lives independently of the worker call or pane.
// A lost answer closes it permanently, even if the caller regains access later.
async function commentAccess(
	host: Host<PiRoamPrincipal>,
	session: SessionId,
	caller: Caller,
	lifetime: AbortSignal,
): Promise<CommentAccess | undefined> {
	const end = new AbortController();
	const signal = AbortSignal.any([end.signal, lifetime, AbortSignal.timeout(COMMENT_TTL + 5000)]);
	const ready = Promise.withResolvers<CommentAccess | undefined>();
	const start = setTimeout(() => end.abort(), 5000);
	start.unref();
	void host
		.root(
			async (ctx) => {
				const key = callerKey(caller);
				const { answer } = await ctx.get(SessionAccess, { session, callerKey: key });
				const { info } = await ctx.get(Workspace, { workspace: session });
				const owner = caller.kind === "person" ? (await ctx.get(OwnerAccess, { callerKey: key })).owner : undefined;
				const things = await ctx.get(Things, {});
				const agent = answer.value?.agentThing;
				const label = info.value.name;
				const close = () => end.abort();
				const allowed = () => {
					if (signal.aborted) return false;
					try {
						const current = answer.value;
						return Boolean(
							agent &&
								current?.agentThing === agent &&
								info.value.present &&
								info.value.name === label &&
								(caller.kind === "worker"
									? caller.session === session && read(current?.ticks)
									: owner?.value && send(current?.ticks)),
						);
					} catch {
						return false;
					}
				};
				const fresh = async () => {
					if (!allowed()) return false;
					try {
						const [row] = await things.archivedOf({ workspaces: [session] }, ctx);
						if (row?.workspace === session && !row.archived && allowed()) return true;
					} catch {
						/* Missing or aborted checks cannot grant authority. */
					}
					close();
					return false;
				};
				if (!agent || !label || label.length > 200 || !(await fresh())) return;
				const follow = async <T>(source: NativeWatchable<T>, valid: (value: T) => boolean) => {
					const watch = await source.watch(ctx);
					void watch.closed.then(close);
					watch.start(async (event) => {
						if (event.kind !== "value" || !valid(event.value) || !allowed()) close();
					});
					return watch;
				};
				const watches = await Promise.all([
					follow(
						answer,
						(value) =>
							value?.agentThing === agent && (caller.kind === "worker" ? read(value.ticks) : send(value.ticks)),
					),
					follow(info, (value) => value.present && value.name === label),
					...(owner ? [follow(owner, Boolean)] : []),
				]);
				try {
					if (!allowed()) return;
					clearTimeout(start);
					ready.resolve({ session, agent, label, signal, allowed, fresh, close });
					// Archive status has a method but no live field. Check it during the
					// lease. Review and execution also ask for a fresh answer.
					let checking = false;
					const check = setInterval(() => {
						if (checking) return;
						checking = true;
						void fresh().finally(() => {
							checking = false;
						});
					}, 10_000);
					check.unref();
					try {
						await stopped(signal);
					} finally {
						clearInterval(check);
					}
				} finally {
					for (const watch of watches) await watch.stop();
				}
			},
			withAbortSignal(signal, BACKGROUND_CONTEXT),
		)
		.catch(() => undefined)
		.finally(() => {
			clearTimeout(start);
			end.abort();
			ready.resolve(undefined);
		});
	return ready.promise;
}

export function serveComments(
	host: FacetHost<PiRoamPrincipal>,
	ensure: (dir: string) => Store,
	vaultFor: (self: import("@earendil-works/pi-roam/v1").Self<PiRoamPrincipal>) => Vault,
	workerVault: () => Vault | undefined,
	lifetime: AbortSignal,
) {
	let starting = 0;
	const bySession = new Map<SessionId, number>();
	function reserve(session: SessionId) {
		const count = bySession.get(session) ?? 0;
		if (starting >= COMMENT_QUEUE_LIMIT || count >= 4 || lifetime.aborted) return undefined;
		starting++;
		bySession.set(session, count + 1);
		return () => {
			starting--;
			const remaining = (bySession.get(session) ?? 1) - 1;
			if (remaining > 0) bySession.set(session, remaining);
			else bySession.delete(session);
		};
	}

	host.serve(
		CommentProposals,
		(_params, principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			return {
				propose: async (input, ctx) => {
					if (
						principal.kind === "worker" &&
						ctx.principal?.kind === "worker" &&
						ctx.principal.session === principal.session
					) {
						const service = ensure(runtime.value.dataDir);
						const scope = service.commentScope(input);
						// The worker will release this RPC after its acknowledgement. The
						// runner's vault reference stays live for the detached enqueue.
						const vault = workerVault();
						const release = scope && vault && reserve(principal.session);
						if (scope && vault && release)
							void commentAccess(runtime.value.host, principal.session, principal, lifetime)
								.then((access) => {
									if (access) return service.enqueueComment(input, scope, access, vault);
								})
								.catch(() => undefined)
								.finally(release);
					}
					return commentRequested;
				},
			};
		},
		{
			admit: (_params, principal, self) => {
				if (principal.kind !== "worker") return constant(deny("Gitea comment proposals require a session worker"));
				const { answer } = self.get(SessionAccess, { session: principal.session, callerKey: callerKey(principal) });
				return self.derive([answer], ([access]) => (read(access?.ticks) ? allow({}) : refusal));
			},
		},
	);
	host.serve(
		CommentReviews,
		({ session }, principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const service = ensure(runtime.value.dataDir);
			const vault = vaultFor(self);
			const pending = self.writable(service.pendingComments(session));
			const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
			const { owner } = self.get(OwnerAccess, { callerKey: callerKey(principal) });
			const reviewer = (caller: PiRoamPrincipal | undefined) =>
				principal.kind === "person" &&
				caller?.kind === "person" &&
				caller.person === principal.person &&
				owner.value &&
				send(answer.value?.ticks)
					? caller
					: undefined;
			self.onLive(async (ctx) => {
				const signal = ctx.abortSignal;
				if (!signal) return;
				const sync = () => {
					if (!signal.aborted) pending.set(service.pendingComments(session));
				};
				service.commentListeners.add(sync);
				try {
					sync();
					await stopped(signal);
				} finally {
					service.commentListeners.delete(sync);
				}
			});
			return {
				pending: self.derive([pending], ([value]) => value),
				preview: async ({ id }, ctx) => {
					const person = reviewer(ctx.principal);
					if (!person || !service.pendingComments(session).some((row) => row.id === id)) return null;
					const release = reserve(session);
					if (!release) return null;
					try {
						const access = await commentAccess(runtime.value.host, session, person, lifetime);
						return access
							? await service.previewComment(id, person.person, access, vault, ctx.abortSignal)
							: null;
					} finally {
						release();
					}
				},
				cancel: async ({ id }, ctx) => Boolean(reviewer(ctx.principal) && service.cancelComment(session, id)),
				approve: async ({ ticket }, ctx) => {
					const person = reviewer(ctx.principal);
					return person
						? service.approveComment(session, person.person, ticket, vault, ctx.abortSignal)
						: "refused";
				},
			};
		},
		{
			admit: (params, principal, self) => {
				if (principal.kind !== "person") return constant(refusal);
				const owner = admitOwner(params, principal, self);
				const { answer } = self.get(SessionAccess, { session: params.session, callerKey: callerKey(principal) });
				return self.derive([owner, answer], ([admission, access]) => (send(access?.ticks) ? admission : refusal));
			},
		},
	);
}
