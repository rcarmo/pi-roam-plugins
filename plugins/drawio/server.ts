import { pluginFile } from "@earendil-works/chord/plugins";
import {
	allow,
	type Ctx,
	constant,
	defineFacet,
	deny,
	forbidden,
	invalid,
	isFullPath,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { callerOfPrincipal, Http, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { placeReachNow, reachablePath } from "@earendil-works/pi-roam/v1/server/files";
import { serveAgentFiles } from "./agent-files.server.ts";
import { CLIENT_ARCHIVE, loadClientArchive } from "./client-archive.ts";
import { type DiagramTarget, DrawioService, FRAME_ROUTE } from "./contract.ts";
import {
	diagramFilePath,
	fileRevision,
	fileText,
	parseForPath,
	readBytes,
	reason,
	requireDiagramPath,
} from "./file-ops.ts";
import { makeFrames } from "./frame.ts";
import { serveDiagramThings } from "./thing.server.ts";

export default defineFacet((host, self) => {
	const frames = makeFrames(() => loadClientArchive(pluginFile(CLIENT_ARCHIVE)));
	self.contribute(Http, {
		csp: { "frame-src": ["'self'"] },
		routes: { [`GET ${FRAME_ROUTE}/:token/*`]: { crossSite: true, handler: frames.handle } },
	});
	// Use one guard across service holds, even if they connect with different principals.
	const saving = new Set<string>();
	serveDiagramThings(host, frames);
	serveAgentFiles(host, saving);
	host.serve(
		DrawioService,
		(_params, _principal, _admitted, svc) => {
			const things = svc.get(Things, {});
			const keep = svc.registry(MachineConnections);
			async function targetOf(target: DiagramTarget, ctx: Ctx<PiRoamPrincipal>, write = false) {
				if (ctx.principal?.kind !== "person") throw forbidden("Draw.io requires a signed-in person.");
				const { workspace, machine, path } = target;
				if (!isFullPath(path)) throw invalid("args", "Draw.io needs a full file path.");
				const kind = requireDiagramPath(path);
				const reach = await placeReachNow(things, { workspace, machine }, callerOfPrincipal(ctx.principal), ctx);
				if (reach.kind === "none") throw forbidden(reach.denial.text, { message: reach.denial.message });
				if (write && reach.kind !== "use") throw forbidden("Saving a diagram requires Use on the machine.");
				const at = await reachMachine(things, keep.value, workspace, machine, ctx);
				if (!at) throw forbidden("Draw.io could not reach the requested machine.");
				let resolved: string;
				try {
					resolved = await reachablePath(at, reach, workspace, path, ctx);
				} catch (error) {
					if (write) {
						const info = await at.env.fileInfo(path, ctx);
						if (!info.ok && info.error.code === "not_found") return undefined;
					}
					throw error;
				}
				// Do not let an alias make a non-diagram file a write target.
				if (requireDiagramPath(resolved) !== kind)
					throw invalid("args", "Diagram path changes format through a symbolic link.");
				return { env: at.env, path: resolved, writable: reach.kind === "use" };
			}
			return {
				async resolve({ workspace, machine, path }, ctx) {
					if (ctx.principal?.kind !== "person") throw forbidden("Draw.io requires a signed-in person.");
					const caller = callerOfPrincipal(ctx.principal);
					const reach = await placeReachNow(things, { workspace, machine }, caller, ctx);
					if (reach.kind === "none") throw forbidden(reach.denial.text, { message: reach.denial.message });
					const at = await reachMachine(things, keep.value, workspace, machine, ctx);
					if (!at) throw forbidden("Draw.io could not reach the requested machine.");
					const full = diagramFilePath(path, at.home);
					const found = await targetOf({ workspace, machine, path: full }, ctx);
					const info = found && (await found.env.fileInfo(found.path, ctx));
					if (!info?.ok || info.value.kind !== "file") throw invalid("args", "Expected an existing diagram file.");
					return { path: full };
				},
				async open(target, ctx) {
					const at = await targetOf(target, ctx);
					if (!at) throw invalid("args", "Diagram was not found.");
					const bytes = await readBytes(at.env, at.path, ctx);
					if (!bytes) throw invalid("args", "Diagram was not found.");
					const parsed = parseForPath(at.path, fileText(bytes));
					const snapshot = { xml: parsed.xml, revision: fileRevision(at.path, bytes), writable: at.writable };
					try {
						return { ...snapshot, frame: await frames.issue(at.writable) };
					} catch (error) {
						return { ...snapshot, setupError: reason(error) };
					}
				},
				async save({ target, content, expected }, ctx) {
					const conflict = { ok: false, conflict: true } as const;
					const at = await targetOf(target, ctx, true);
					if (!at) return conflict;
					parseForPath(at.path, content);
					const key = `${at.env.id}\0${at.path}`;
					if (saving.has(key)) return conflict;
					saving.add(key);
					try {
						const current = await readBytes(at.env, at.path, ctx);
						if (!current || fileRevision(at.path, current) !== expected) return conflict;
						const data = new TextEncoder().encode(content);
						// pi-env has no compare-and-swap. Another process can still write between the read and this write.
						const written = await at.env.writeFile(at.path, data, ctx);
						if (!written.ok) throw invalid("args", `Could not save diagram: ${written.error.message}`);
						return { ok: true as const, revision: fileRevision(at.path, data) };
					} finally {
						saving.delete(key);
					}
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal?.kind === "person" ? allow({}) : deny("Draw.io requires a signed-in person.")),
		},
	);
});
