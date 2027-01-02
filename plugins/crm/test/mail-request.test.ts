import assert from "node:assert/strict";
import { test } from "node:test";
import { MailRequestSlot } from "../mail-request-slot.ts";

test("late browse replies cannot restore selections or create downloads after replacement, cancellation or unmount", async () => {
	const slot = new MailRequestSlot();
	const applied: string[] = [];
	const hold = () => {
		const request = slot.begin()!;
		const answer = Promise.withResolvers<string>();
		const complete = answer.promise.then((label) => request.apply(() => applied.push(label)));
		return { ...answer, complete, signal: request.signal };
	};
	assert.equal(slot.begin(), undefined);
	slot.mount();
	const first = hold();
	const second = hold();
	assert.equal(first.signal.aborted, true);
	second.resolve("latest selection");
	first.resolve("stale selection");
	await Promise.all([first.complete, second.complete]);
	const closed = hold();
	slot.cancel();
	assert.equal(closed.signal.aborted, true);
	closed.resolve("closed preview");
	await closed.complete;
	const revoked = hold();
	slot.unmount();
	slot.mount();
	assert.equal(revoked.signal.aborted, true);
	revoked.resolve("stale browser download");
	await revoked.complete;
	assert.deepEqual(applied, ["latest selection"]);
});
