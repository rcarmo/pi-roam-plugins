import {
	allow,
	type Ctx,
	constant,
	deny,
	type FacetHost,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	pathParts,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { callerOfPrincipal, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { placeReachNow } from "@earendil-works/pi-roam/v1/server/files";
import { resolveWriteTarget } from "../../shared/write-target/worker.ts";
import { DrawioAgentFiles, diagramKind } from "./contract.ts";
import { diagramFilePath, fileRevision, fileText, parseForPath, readBytes, requireDiagramPath } from "./file-ops.ts";

export function serveAgentFiles(host: FacetHost<PiRoamPrincipal>, saving: Set<string>) {
	host.serve(
		DrawioAgentFiles,
		({ session }, _principal, _admitted, self) => {
			const things = self.get(Things, {});
			const keep = self.registry(MachineConnections);
			async function admitted(machine: MachineId, ctx: Ctx<PiRoamPrincipal>) {
				const p = ctx.principal;
				if (p?.kind !== "worker" || p.session !== session)
					throw forbidden("Draw.io file tools require their own session worker.");
				const caller = callerOfPrincipal(p);
				if ((await placeReachNow(things, { workspace: session, machine }, caller, ctx)).kind !== "use")
					throw forbidden("Draw.io file tools require Work on the target machine.");
				const at = await reachMachine(things, keep.value, session, machine, ctx);
				if (!at || (await placeReachNow(things, { workspace: session, machine }, caller, ctx)).kind !== "use")
					throw forbidden("Draw.io could not reach the machine with Work access.");
				return at;
			}
			async function existing(machine: MachineId, path: string, ctx: Ctx<PiRoamPrincipal>) {
				const at = await admitted(machine, ctx);
				const env = at.env;
				const full = diagramFilePath(path, at.home);
				const canonical = await env.canonicalPath(full, ctx);
				if (!canonical.ok) throw invalid("args", canonical.error.message);
				if (diagramKind(canonical.value) !== requireDiagramPath(full))
					throw invalid("args", "Diagram path changes format through a symbolic link.");
				return { env, full, resolved: canonical.value };
			}
			async function recheck(
				machine: MachineId,
				env: Awaited<ReturnType<typeof admitted>>["env"],
				ctx: Ctx<PiRoamPrincipal>,
			) {
				if ((await admitted(machine, ctx)).env !== env)
					throw forbidden("The target machine changed. Open the diagram again.");
			}
			return {
				inspect: async ({ machine, path }, ctx) => {
					const { env, resolved } = await existing(machine, path, ctx);
					const bytes = await readBytes(env, resolved, ctx);
					if (!bytes) throw invalid("args", "Diagram was not found.");
					const parsed = parseForPath(resolved, fileText(bytes));
					await recheck(machine, env, ctx);
					return { ...parsed.inspection, revision: fileRevision(resolved, bytes) };
				},
				open: async ({ machine, path }, ctx) => {
					const { env, full, resolved } = await existing(machine, path, ctx);
					const info = await env.fileInfo(resolved, ctx);
					if (!info.ok || info.value.kind !== "file") throw invalid("args", "Expected an existing diagram file.");
					await recheck(machine, env, ctx);
					return { path: full };
				},
				closeTarget: async ({ machine, path }, ctx) => {
					const at = await admitted(machine, ctx);
					return { path: diagramFilePath(path, at.home) };
				},
				write: async ({ machine, path, folder, xml, expectedRevision, overwrite }, ctx) => {
					const at = await admitted(machine, ctx);
					const env = at.env;
					const full = diagramFilePath(path, at.home);
					const checked = expectedRevision !== undefined;
					if (!checked && diagramKind(full) !== "xml")
						throw invalid("args", "Unchecked writes require a .drawio or .dio target.");
					parseForPath(full, xml);
					const writingEnv = {
						cwd: folder ?? at.home,
						canonicalPath: env.canonicalPath.bind(env),
						createDir: env.createDir.bind(env),
						fileInfo: env.fileInfo.bind(env),
						joinPath: env.joinPath.bind(env),
					};
					await recheck(machine, env, ctx);
					const target = await resolveWriteTarget(writingEnv, full, checked || overwrite, ctx, {
						preview: checked,
					});
					const canonical = await env.canonicalPath(target, ctx);
					const windows = pathParts(target)?.rules.system === "windows";
					if (
						checked &&
						(!canonical.ok ||
							(windows ? canonical.value.toLowerCase() !== target.toLowerCase() : canonical.value !== target))
					)
						throw invalid("args", "Diagram changed or is missing. Inspect it again.");
					const resolved = canonical.ok ? canonical.value : target;
					const key = `${env.id}\0${resolved}`;
					if (saving.has(key)) throw invalid("args", "Another diagram save is in progress. Inspect it again.");
					saving.add(key);
					try {
						if (checked) {
							const current = await readBytes(env, target, ctx);
							if (!current || fileRevision(resolved, current) !== expectedRevision)
								throw invalid("args", "Diagram changed or is missing. Inspect it again.");
						}
						await recheck(machine, env, ctx);
						ctx.abortSignal?.throwIfAborted();
						const bytes = new TextEncoder().encode(xml);
						const written = await env.writeFile(target, bytes, ctx);
						if (!written.ok) throw invalid("args", written.error.message);
						return { path: full, revision: fileRevision(resolved, bytes) };
					} finally {
						saving.delete(key);
					}
				},
			};
		},
		{
			admit: ({ session }, p) =>
				constant(
					p?.kind === "worker" && p.session === session
						? allow({})
						: deny("Draw.io file tools require their own session worker."),
				),
		},
	);
}
