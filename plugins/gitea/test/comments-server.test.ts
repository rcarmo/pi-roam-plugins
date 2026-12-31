import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type KindName, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { CommentProposals, CommentReviews } from "../comments-contract.ts";
import { TrackerV2 } from "../contract.ts";
import { loopbackHttps, trustLoopback } from "./loopback-tls.ts";

it("exposes only the fixed Code Mode acknowledgement and lets the session owner review and post once", async (test) => {
	const dir = await mkdtemp(join(tmpdir(), "gitea-comment-rpc-"));
	const plugin = await stagePlugin(dir, "gitea");
	const server = await testServer({ plugins: [dir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	test.after(async () => {
		await server.close(context);
		await rm(dir, { recursive: true, force: true });
	});
	const harness = await testHarness(server, { plugins: [plugin, TEST_PLACES] }, context);
	try {
		const session = harness.session;
		const body = "\n  Here's **literal markdown** <b>safe</b>\n\n\tLast line.  \n";
		const input = { repo: "team/demo", number: 7, pr: true, body };
		const user = { id: 21, login: "alice" };
		const repo = {
			id: 12,
			full_name: input.repo,
			private: true,
			archived: false,
			has_issues: false,
			has_pull_requests: true,
			has_code: false,
		};
		const issue = {
			id: 78,
			number: 7,
			title: "Example PR",
			pull_request: { merged: false },
			repository: repo,
			state: "open",
			is_locked: false,
			updated_at: "2026-12-10T00:00:00Z",
		};
		const calls: { path: string; method: string; body: string | undefined }[] = [];
		trustLoopback(test);
		const origin = await loopbackHttps(test, (request, response) => {
			const path = new URL(request.url ?? "/", origin).pathname;
			const method = request.method ?? "GET";
			const json = (value: object, status = 200) =>
				response
					.writeHead(status, {
						"content-type": "application/json",
						"x-total-count": "1",
					})
					.end(JSON.stringify(value));
			if (path === "/api/v1/repos/team/demo/issues/7/comments" && method === "POST") {
				let received = "";
				request.setEncoding("utf8");
				request.on("data", (part) => {
					received += part;
				});
				request.on("end", () => {
					calls.push({ path, method, body: received });
					json({ id: 42, user, body, pull_request_url: `${origin}/team/demo/pulls/7`, issue_url: "" }, 201);
				});
				return;
			}
			calls.push({ path, method, body: undefined });
			if (path === "/api/v1/user") return json(user);
			if (path === "/api/v1/user/repos") return json([repo]);
			if (path === "/api/v1/repos/team/demo") return json(repo);
			if (path === "/api/v1/repos/team/demo/issues/7") return json(issue);
			response.writeHead(404).end();
		});
		await server.host.root(async (call) => {
			const vault = await call.get(OneThing, { kind: "pi.secrets.file" as KindName });
			await until(vault.thing, Boolean, within("comment fixture vault", call));
		}, context);
		const administrator = await owner(server, context);
		const client = await server.client(administrator, context);
		const viewer = await server.client(
			await person(server, { name: "Session viewer", in: [harness.workspace], role: "viewer" }, context),
			context,
		);
		await assert.rejects(viewer.root((call) => call.get(CommentReviews, { session }), context));
		await assert.rejects(client.root((call) => call.get(CommentProposals, {}), context));
		await assert.rejects(
			server.host.root((call) => call.get(CommentReviews, { session }), context, {
				principal: { kind: "worker", session },
			}),
		);
		await client.root(async (call) => {
			const tracker = await call.get(TrackerV2, {});
			const reviews = await call.get(CommentReviews, { session });
			assert.equal(
				await tracker.connect(
					{ origin, token: "comment-fixture-token", binding: "", allowInsecureTls: false },
					call,
				),
				true,
			);
			const { binding } = await until(tracker.snapshot, (value) => value.origin === origin, call);
			await tracker.discover({ force: true }, call);
			await tracker.configure({ repos: [input.repo], enabled: false, start: 0, end: 0, binding, revision: 0 }, call);
			calls.length = 0;
			await harness.host.root(async (agent) => {
				harness.respond([
					() =>
						fauxAssistantMessage(
							fauxToolCall(CODEMODE_TOOL_NAME, {
								code: `return [await tools.rcarmo__gitea__comment__propose(${JSON.stringify(input)}), await tools.rcarmo__gitea__comment__propose(${JSON.stringify({ ...input, repo: "not/tracked" })}), await tools.rcarmo__gitea__comment__propose(${JSON.stringify({ ...input, body: "comment-fixture-token" })})]`,
							}),
							{ stopReason: "toolUse" },
						),
					() => fauxAssistantMessage("Done."),
				]);
				assert.equal((await harness.ask("Propose three test comments", agent)).status, "done");
				const result = harness.results().at(-1);
				assert.ok(result && !result.isError, result?.text);
				assert.deepEqual(JSON.parse(result.text.split("\nOutput:\n")[1]), [
					{ requested: true },
					{ requested: true },
					{ requested: true },
				]);
			}, context);
			const pending = await until(
				reviews.pending,
				(rows) => rows.length === 1,
				within("worker comment in owner queue", call),
			);
			assert.deepEqual(calls, [], "enqueue performs no Gitea reads");
			assert.deepEqual(Object.keys(pending[0]).sort(), ["expires", "id", "requester"]);
			const first = await reviews.preview({ id: pending[0].id }, call);
			const second = await reviews.preview({ id: pending[0].id }, call);
			assert.ok(first && second);
			assert.notEqual(first.ticket, second.ticket);
			assert.equal(first.body, body);
			assert.equal(first.title, issue.title);
			assert.equal(first.visibility, "private");
			assert.equal(first.account, user.login);
			assert.equal(first.session, session);
			assert.equal(await reviews.approve({ ticket: first.ticket }, call), "posted");
			assert.equal(await reviews.approve({ ticket: second.ticket }, call), "refused");
			assert.equal(await reviews.approve({ ticket: first.ticket }, call), "refused");
			assert.deepEqual(
				await until(
					reviews.pending,
					(rows) => rows.length === 0,
					within("no echoed-token or untracked proposals", call),
				),
				[],
			);
			assert.deepEqual(
				calls.map(({ method }) => method),
				["GET", "GET", "GET", "GET", "GET", "GET", "GET", "GET", "GET", "POST"],
			);
			assert.deepEqual(calls.at(-1), {
				path: "/api/v1/repos/team/demo/issues/7/comments",
				method: "POST",
				body: JSON.stringify({ body }),
			});
		}, context);
		assert.deepEqual(server.errors, []);
	} finally {
		await harness.close(context);
	}
});
