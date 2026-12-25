# Presence cursor

`PresenceCursor` renders the eight-pixel dot and name badge used on Pi Roam boards, and [`motion.ts`](motion.ts) plans natural curved trajectories for live agent cursor walks. Both respect reduced motion and keep facets separate so worker code never imports React or DOM modules.

## Render in a web facet

Render `PresenceCursor` in a positioned overlay above the content, outside any pan or zoom transform:

```tsx
import { PresenceCursor } from "../../shared/presence-cursor/presence-cursor.tsx";

<PresenceCursor identity={callerKeyOf(caller)} name={name || t("agent")}
  x={offsetX + point.x * zoom} y={offsetY + point.y * zoom}
  bounds={{width, height}} pulseKey={changeSeq} />
```

Pass CSS pixels relative to the overlay. With `bounds`, the badge flips near the right edge and the cursor disappears outside the viewport. Keep one stable React key per participant (`identity`) for smooth transitions and consistent Elanor sender colours. Pass `glide` when jumping between discrete targets without ~30 fps streamed frames, and bump `pulseKey` when an edit or annotation lands under the dot to show a brief touch ring.

The consumer checks access, publishes and receives coordinates, excludes the local view, and removes stale cursors. Send a separate accessible status message for meaningful actions.

## Walk an agent cursor from a worker

Import pure helpers from [`motion.ts`](motion.ts) in worker or test code:

```ts
import { createCursorMemory, enclosingCursorRegion, walkCursorTargets } from "../../shared/presence-cursor/motion.ts";
```

- `sampleCursorArc(from, to, steps, bendSign)` samples a quadratic Bezier arc with Flash & Hogan minimum-jerk velocity (`0` velocity and acceleration at both endpoints).
- `walkCursorTargets({ targets, from, move, onTarget, signal })` streams ~30 fps frames across targets within a bounded time budget (`1600 ms` default) and invokes `onTarget` as the cursor lands on each item so staged changes animate in live.
- `enclosingCursorRegion(targets, padding)` returns `{ x, y, w, h }` around the walked boxes so viewers following the agent frame the active region.
- `createCursorMemory(ttlMs)` remembers the last resting coordinate per surface so consecutive tool calls glide smoothly from the previous position.
