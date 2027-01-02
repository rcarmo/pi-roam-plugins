import { awaitWithContext, type Context } from "@earendil-works/pi-roam/v1";
import { openProcess } from "@earendil-works/pi-roam/v1/server";
import { type ArchiveDistribution, archivePreparation } from "./setup.ts";

// Fixed installer operation. The transport is trusted to run this once and not log stdin.
// A future transport can adapt this single operation without passing credentials or offering a shell tool.
export type InstallTransport = (
	setup: ArchiveDistribution,
	stdin: () => Promise<string>,
	ctx: Context,
) => Promise<boolean>;

const readyLine = "hydra-installer-ready-v1\n";
const script = [
	`set +x +v`,
	`[ "$(id -u)" = 0 ] && [ "$(uname -s)" = Linux ] && [ -d /run/systemd/system ] || exit 1`,
	`if [ -n "$4" ]; then uid=$(id -u -- "$4"); [ "$uid" != 0 ] || exit 1; fi`,
	`umask 077`,
	// Keep stdout for the readiness marker; sha256sum prints even on success.
	`{`,
	...archivePreparation({ base: "$1", x64: "$2", arm64: "$3" }),
	`} >&2`,
	`printf '%s\\n' '${readyLine.trimEnd()}'`,
	`user=$4; label=$5; set --`,
	`if [ -n "$user" ]; then set -- "$@" --user "$user"; fi`,
	`if [ -n "$label" ]; then set -- "$@" --name "$label"; fi`,
	`/bin/sh ./install.sh "$@"`,
].join("\n");

export function machineInstaller(
	connection: Parameters<typeof openProcess>[0],
	executionUser: string,
	label: string,
): InstallTransport {
	return async (setup, stdin, ctx) => {
		ctx.abortSignal?.throwIfAborted();
		const info = await awaitWithContext(connection.info(), ctx);
		if (info.os !== "linux") throw new Error("Hydra provisioning requires a Linux machine.");
		ctx.abortSignal?.throwIfAborted();
		const ready = Promise.withResolvers<boolean>();
		let received = 0;
		let settled = false;
		const opening = openProcess(connection, {
			cwd: "/",
			argv: [
				"/bin/sh",
				"-eu",
				"-c",
				script,
				"hydra-install",
				setup.base,
				setup.x64,
				setup.arm64,
				executionUser,
				label,
			],
			inheritEnv: false,
			env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" },
			onStdout: (bytes) => {
				if (settled) return;
				for (const byte of bytes) {
					if (byte !== readyLine.charCodeAt(received++)) {
						settled = true;
						ready.resolve(false);
						return;
					}
					if (received === readyLine.length) {
						settled = true;
						ready.resolve(true);
						return;
					}
				}
			},
			onStderr: () => {},
		});
		const proc = await awaitWithContext(opening, ctx).catch((error) => {
			void opening.then(
				(late) => late.close(),
				() => {},
			);
			throw error;
		});
		try {
			const prepared = await awaitWithContext(Promise.race([ready.promise, proc.exited.then(() => false)]), ctx);
			if (!prepared) return false;
			ctx.abortSignal?.throwIfAborted();
			const record = await stdin();
			ctx.abortSignal?.throwIfAborted();
			proc.write(record);
			proc.closeStdin();
			return (await awaitWithContext(proc.exited, ctx)) === 0;
		} finally {
			proc.close();
		}
	};
}
