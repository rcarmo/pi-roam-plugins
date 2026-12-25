import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { cursorColor, PresenceCursor } from "./presence-cursor.tsx";

test("presence cursor uses sender colours, escapes names and clips to the view", () => {
	const render = (x: number) =>
		renderToStaticMarkup(
			<PresenceCursor identity="a" name="<Pi>" x={x} y={42} bounds={{ width: 300, height: 180 }} />,
		);
	assert.equal(cursorColor("a"), "var(--semantic-color-text-message-sender-2)");
	assert.match(render(288), /data-left="true"/);
	assert.match(render(24), /aria-hidden="true"/);
	assert.match(render(24), /left:24px;top:42px/);
	assert.match(render(24), /&lt;Pi&gt;/);
	for (const x of [-1, 300, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(render(x), "");
});
