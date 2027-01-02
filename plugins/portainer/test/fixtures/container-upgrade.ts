import type { PortainerLowLevelRequest, PortainerLowLevelResponse } from "../../client.ts";

export const TEST_AUTH = {
	baseUrl: "https://portainer.invalid:9443/api",
	apiKey: "ptr_fixture",
	allowInsecureTls: false,
	readOnly: false,
} as const;
export const RUNNING = {
	Status: "running",
	Running: true,
	Paused: false,
	Restarting: false,
	StartedAt: "2027-01-01T11:00:00Z",
};
export const EXITED = { ...RUNNING, Status: "exited", Running: false };
export const CREATED = { ...EXITED, Status: "created", StartedAt: "0001-01-01T00:00:00Z" };
export const PULLED_IMAGE_ID = `sha256:${"a".repeat(64)}`;
export const CHECK = { Test: ["CMD", "check"], Interval: 1_000_000_000, Timeout: 1_000_000_000, Retries: 1 };
const json = (body: unknown, status = 200) => ({ status, bodyText: JSON.stringify(body) });

type Payload = Record<string, unknown>;
type Reply = PortainerLowLevelResponse;

/** Synthetic Docker state, updated even when a response is intentionally lost. */
export function upgradeFixture(
	options: {
		readonly old?: Payload;
		readonly createdImage?: string;
		readonly refuse?: Readonly<Record<string, number>>;
		readonly mountReplacement?: readonly Payload[];
		readonly health?: readonly (Payload | number)[];
		readonly healthElapsedMs?: number;
		readonly afterPull?: Payload;
		readonly afterReply?: (req: PortainerLowLevelRequest, reply: Reply, transition: string) => Reply | Promise<Reply>;
	} = {},
) {
	let oldExists = true;
	let oldName = "web";
	let oldState: unknown = options.old?.State ?? RUNNING;
	let old = options.old;
	let replacementExists = false;
	let replacementState = CREATED;
	let replacementStarted = false;
	let replacementLook = 0;
	let now = 0;
	let created: Payload | undefined;
	const writes: string[] = [];
	const requests: string[] = [];
	const transport = async (req: PortainerLowLevelRequest): Promise<Reply> => {
		const url = new URL(req.url);
		const path = url.pathname.replace(/^\/api\/endpoints\/1\/docker/, "");
		const transition = `${req.method} ${path}`;
		requests.push(transition);
		if (req.method !== "GET" && path !== "/images/create") writes.push(`${transition}${url.search}`);
		const refusal = options.refuse?.[transition];
		if (refusal !== undefined) return json({ message: "raw refusal body" }, refusal);
		let reply: Reply;
		switch (transition) {
			case "GET /api/stacks":
				reply = json([]);
				break;
			case "GET /containers/json":
				reply = json([
					...(oldExists ? [{ Id: "old-web", Names: [`/${oldName}`], Image: "web:1" }] : []),
					...(replacementExists ? [{ Id: "new-web", Names: ["/web"], Image: "web:2" }] : []),
				]);
				break;
			case "GET /containers/old-web/json":
				reply = oldExists
					? json({
							Mounts: [],
							RestartCount: 0,
							...old,
							HostConfig: { AutoRemove: false, ...(old?.HostConfig as Payload) },
							Id: "old-web",
							Name: `/${oldName}`,
							Image: "sha256:old-image",
							State: oldState,
							Config: { Image: "web:1", ...(old?.Config as Payload) },
						})
					: json({}, 404);
				break;
			case "GET /images/web%3A2/json":
				reply = json({ Id: PULLED_IMAGE_ID });
				break;
			case "POST /images/create":
				old = { ...old, ...options.afterPull };
				oldState = options.afterPull?.State ?? oldState;
				reply = json({ status: "raw pull body - do not disclose" });
				break;
			case "POST /containers/old-web/stop":
				oldState = EXITED;
				reply = json({}, 204);
				break;
			case "POST /containers/old-web/rename":
				oldName = url.searchParams.get("name")!;
				reply = json({}, 204);
				break;
			case "POST /containers/old-web/start":
				oldState = RUNNING;
				reply = json({}, 204);
				break;
			case "DELETE /containers/old-web":
				oldExists = false;
				reply = json({}, 204);
				break;
			case "POST /containers/create":
				created = JSON.parse(req.body!);
				replacementExists = true;
				reply = json({ Id: "new-web", Warnings: ["raw create warning"] }, 201);
				break;
			case "POST /containers/new-web/start":
				replacementState = RUNNING;
				replacementStarted = true;
				reply = json({}, 204);
				break;
			case "POST /containers/new-web/stop":
				replacementState = EXITED;
				replacementStarted = false;
				reply = json({}, 204);
				break;
			case "DELETE /containers/new-web":
				replacementExists = false;
				reply = json({}, 204);
				break;
			case "GET /containers/new-web/json": {
				if (!replacementExists) {
					reply = json({}, 404);
					break;
				}
				let observation: Payload | number | undefined;
				if (replacementStarted) {
					now += options.healthElapsedMs ?? 1000;
					observation = options.health?.[Math.min(replacementLook++, options.health.length - 1)];
				}
				reply =
					typeof observation === "number"
						? json({ message: "raw upstream refusal" }, observation)
						: json({
								Id: "new-web",
								Name: "/web",
								Image: options.createdImage ?? PULLED_IMAGE_ID,
								State: replacementState,
								RestartCount: 0,
								Config: created,
								Mounts: options.mountReplacement ?? old?.Mounts ?? [],
								...observation,
							});
				break;
			}
			default:
				throw new Error(`Unexpected synthetic request: ${transition}`);
		}
		return options.afterReply ? options.afterReply(req, reply, transition) : reply;
	};
	return {
		transport,
		writes,
		requests,
		created: () => created!,
		now: () => now,
		replacementStarted: () => replacementStarted,
	};
}
