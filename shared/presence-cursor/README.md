# Presence cursor

`PresenceCursor` renders a labelled pointer. Pass `shape="arrow"` for an agent or use the default eight-pixel dot for other viewers. The coordinates mark the arrow tip or dot centre. The overlay disables transitions and touch rings for reduced motion. Workers can import [`motion.ts`](motion.ts) without React or the DOM.

## Render in a web facet

Render `PresenceCursor` in a positioned overlay above the content, outside any pan or zoom transform:

```tsx
import { PresenceCursor } from "../../shared/presence-cursor/presence-cursor.tsx";

<PresenceCursor identity={callerKeyOf(caller)} name={name || t("agent")}
  x={offsetX + point.x * zoom} y={offsetY + point.y * zoom}
  shape={caller.kind === "agent" ? "arrow" : "dot"} bounds={{width, height}} pulseKey={changeSeq} />
```

Pass CSS pixels relative to the overlay. With `bounds`, the badge flips near the right edge and the cursor disappears outside the viewport. Keep one stable React key per participant (`identity`) for smooth transitions and consistent Elanor sender colours. Pass `glide` when jumping between discrete targets without ~30 fps streamed frames, and bump `pulseKey` when an edit or annotation lands under the pointer to show a brief touch ring.

The consumer checks access, publishes and receives coordinates, excludes the local view, and removes stale cursors. Keep the last frame through short pauses between edits. Remove it on explicit clear, cancellation or idle expiry. The component positions the arrow and badge with one CSS transform. Send a separate accessible status message for meaningful actions.

## Walk an agent cursor from a worker

Import pure helpers from [`motion.ts`](motion.ts) in worker or test code:

```ts
import { createCursorMemory, enclosingCursorRegion, walkCursorTargets } from "../../shared/presence-cursor/motion.ts";
```

- `sampleCursorArc(from, to, steps, bendSign)` samples a quadratic Bezier arc with Flash & Hogan minimum-jerk velocity (`0` velocity and acceleration at both endpoints).
- `walkCursorTargets({ targets, from, move, onTarget, signal })` streams ~30 fps frames across targets and invokes `onTarget` at each landing. Travel normally takes 480–900 ms, followed by a 520 ms pause. Longer walks compress to fit an 8.4 s animation budget. After 12 animated targets the remaining callbacks run without motion.
- `enclosingCursorRegion(targets, padding)` returns `{ x, y, w, h }` around the walked boxes so viewers following the agent frame the active region.
- `createCursorMemory(ttlMs)` remembers the last resting coordinate per surface so consecutive tool calls glide smoothly from the previous position.
