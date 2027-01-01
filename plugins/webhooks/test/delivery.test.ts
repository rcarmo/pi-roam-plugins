import assert from "node:assert/strict";
import { test } from "node:test";
import { admitPrompt, executeDecision } from "../delivery.ts";

const model = {} as NonNullable<Parameters<typeof admitPrompt>[0]["model"]>;
const location = {} as NonNullable<Parameters<typeof admitPrompt>[0]["location"]>;

function fixture(stop?: "move" | "moved-after-folder" | "archived-before-write") {
	const order: string[] = [];
	let available = true;
	return {
		order,
		actions: {
			checkPlace: async () => {
				order.push("scope");
				if (!available) throw new Error("Stale scope");
			},
			moveLocation: async () => {
				order.push("folder");
				if (stop === "moved-after-folder") available = false;
				return stop !== "move";
			},
			setModel: async () => {
				order.push("model");
			},
			submit: async (beforeWrite: () => Promise<void>) => {
				if (stop === "archived-before-write") available = false;
				await beforeWrite();
				order.push("submit");
			},
		},
	};
}

test("the queued prompt path verifies scope and applies folder, model and admission in order", async () => {
	const { order, actions } = fixture();
	assert.equal(await admitPrompt({ model, location }, actions), null);
	assert.deepEqual(order, ["scope", "folder", "scope", "model", "scope", "submit"]);
	order.length = 0;
	assert.equal(await admitPrompt({ model: null, location: null }, actions), null);
	assert.deepEqual(order, ["scope", "submit"]);
});

test("folder or scope changes stop a queued delivery before setting a stale model or admitting a prompt", async () => {
	const move = fixture("move");
	await assert.rejects(admitPrompt({ model, location }, move.actions), /folder could not be set/);
	assert.deepEqual(move.order, ["scope", "folder"]);
	const moved = fixture("moved-after-folder");
	await assert.rejects(admitPrompt({ model, location }, moved.actions), /Stale scope/);
	assert.deepEqual(moved.order, ["scope", "folder", "scope"]);
	const archived = fixture("archived-before-write");
	await assert.rejects(admitPrompt({ model, location }, archived.actions), /Stale scope/);
	assert.deepEqual(archived.order, ["scope", "folder", "scope", "model", "scope"]);
});

test("redirect-only and ignore never call prompt setup; combined decisions admit exactly once before redirecting", async () => {
	const trace: string[] = [];
	const noop = { ok: true, error: null, prompt: null };
	const testUrl = "https://example.org/done";
	const actions = {
		findDestination: (name: string) => {
			trace.push(`find:${name}`);
			return name === "default" ? testUrl : null;
		},
		checkCurrent: async () => {
			trace.push("current");
		},
		submit: async (prompt: string) => {
			trace.push(`prompt:${prompt}`);
		},
	};
	assert.deepEqual(await executeDecision(noop, actions), { kind: "complete", sent: false });
	assert.deepEqual(trace.splice(0), []);
	assert.deepEqual(await executeDecision({ ...noop, redirectTo: "default" }, actions), {
		kind: "redirect",
		name: "default",
		url: testUrl,
		sent: false,
	});
	assert.deepEqual(trace.splice(0), ["find:default", "current"]);
	assert.deepEqual(await executeDecision({ ...noop, prompt: "queue" }, actions), { kind: "complete", sent: true });
	assert.deepEqual(trace.splice(0), ["current", "prompt:queue"]);
	assert.deepEqual(await executeDecision({ ...noop, prompt: "queue", redirectTo: "default" }, actions), {
		kind: "redirect",
		name: "default",
		url: testUrl,
		sent: true,
	});
	assert.deepEqual(trace.splice(0), ["find:default", "current", "prompt:queue", "current"]);
	const invalid = await executeDecision({ ...noop, prompt: "never", redirectTo: "missing" }, actions);
	assert.equal(invalid.kind, "failed");
	assert.equal(invalid.sent, false);
	assert.deepEqual(trace.splice(0), ["find:missing"]);
	const combined = { ...noop, prompt: "queue", redirectTo: "default" };
	const failed = await executeDecision(combined, {
		...actions,
		submit: async () => {
			trace.push("refused");
			throw new Error("No admission");
		},
	});
	assert.deepEqual([failed.kind, failed.sent], ["failed", false]);
	assert.deepEqual(trace.splice(0), ["find:default", "current", "refused"]);
	const stale = await executeDecision(combined, {
		...actions,
		checkCurrent: async () => {
			if (trace.includes("prompt:queue")) throw new Error("Moved after admission");
			trace.push("current");
		},
	});
	assert.deepEqual([stale.kind, stale.sent], ["failed", true]);
	assert.deepEqual(trace, ["find:default", "current", "prompt:queue"]);
});
