# Navigation controls

Use `ZoomStrip` for zoom, fit and reset actions on a diagram, document or timeline. Use `OverviewMap` to show where the current view lies within a diagram and let the reader recenter it.

## Add controls to a web facet

```tsx
<ZoomStrip
  value={labelledScale}
  labels={labels}
  onStep={step}
  onFit={fit}
  onFitSelection={selected ? fitSelection : undefined}
/>
<OverviewMap
  marks={boxes}
  visible={worldRect}
  label={t("overview")}
  instructions={t("overviewKeys")}
  onCentre={moveCameraTo}
/>
```

Import [`ZoomStrip`](zoom-strip.tsx) and [`OverviewMap`](overview-map.tsx) separately. The strip takes a formatted scale and does not import a camera. The caller implements bounds, step size, reset, fit semantics and command shortcuts. Pass `canZoomIn` or `canZoomOut` as false at the corresponding bound to disable that direction. Set `focusableAtBounds` on a compact strip to keep keyboard focus when a step reaches a limit. Only supply a fit-selection label for a surface with this feature. Undefined selection action disables it.

The overview uses world-space boxes from the same layout as the diagram. Press or drag on it to move the viewport without zooming. When it has keyboard focus, arrows move by a quarter of the viewport, and Enter or Space recentres on the content. Describe those keys in `instructions`. Since the overview includes both content and the current view, a reader can get back from empty space. The minimap fits the content and the current viewport throughout a drag, so the viewport outline stays inside the minimap. Pointer input uses the projection from the start of the drag and stops at the minimap’s edges. Releasing the pointer does not move the camera again.

The caller may pass up to eight admitted peer rectangles to draw dashed outlines. Each needs a unique view ID. Peer boxes never change the projection, take focus, or initiate a local move. The caller owns access, expiry and any accessible list of peers, and clears stale boxes before rendering. Keep fit and recenter local. Put the overview outside the content gesture layer or exclude `[data-canvas-navigation]` from that layer's gesture hit tests. Leave enough room to read the diagram, and make the overview optional in narrow panes.

Run `bun test shared/navigation-controls/overview-projection.test.ts`. The pure projection test covers offscreen views and invalid geometry. The browser test checks live fitting, captured pointer input, cancellation and keyboard focus. Run consumer tests with `SELECTED_PLUGINS=mindmap,puck,systemmap bun run test:plugins`.

## Source

Projection, pointer capture and box rendering adapt [Kurowire's minimap at 8699742](https://github.com/pasevin/kurowire/blob/869974225e197ad592db5c8f6eea120a32da1650/controls/minimap.tsx). We use props, keep the captured pointer mapping separate from the live display, and add keyboard access. The strip combines the control order in Kurowire's `controls/zoom.tsx` with the catalogue's Elanor controls. See the [MIT notice](../kurowire-MIT.txt).

## Floating grid controls

Mindmap uses `grid={{actions, keys: {in: "=", out: "−", reset: "0", fit: "⇧ 1"}}}` on `ZoomStrip` and `grid` on `OverviewMap`. Pass local actions as elements. Size and position the enclosing dock in the consumer. `NavigationHint` uses an Elanor tooltip on the original trigger. System Map and Office use the same triggers without the grid layout or Mindmap shortcuts. Test all three with `SELECTED_PLUGINS=mindmap,systemmap,office bun run test:plugins`.

The floating layout, dot grid and control treatments follow [Kurowire 0.17.0](https://github.com/pasevin/kurowire), `controls/zoom.tsx`, `controls/dock.tsx` and `controls/controls.module.css`, under the [MIT notice](../kurowire-MIT.txt). No runtime import is needed.
