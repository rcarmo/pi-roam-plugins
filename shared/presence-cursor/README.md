# Presence cursor

`PresenceCursor` renders the eight-pixel dot and name badge used on Pi Roam boards. It uses Elanor sender colours and respects reduced motion. The overlay ignores pointer events and keyboard focus. It does not move the system pointer.

[System Map](../system-map/system-map.tsx) uses it for agents and other viewers. To add it to another web facet, render it in a positioned overlay above the content, outside any pan or zoom transform:

```tsx
import { PresenceCursor } from "../../shared/presence-cursor/presence-cursor.tsx";

<PresenceCursor identity={callerKeyOf(caller)} name={name || t("agent")}
  x={offsetX + point.x * zoom} y={offsetY + point.y * zoom}
  bounds={{width, height}} />
```

Pass CSS pixels relative to the overlay. With `bounds`, the badge flips near the right edge and the cursor disappears outside the viewport. Keep one stable React key per remote view and use the same `identity` across views for a consistent colour. The consumer checks access, publishes and receives coordinates, excludes the local view, and removes stale cursors. Send a separate accessible status message for meaningful actions. No Canvas plugin or server import is required.
