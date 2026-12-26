# DOM change filter

Use `changesSubtree` in a web facet when a host element can move or disappear and the host has no equivalent subscription. It checks the roots and descendants of added and removed nodes, including a whole pane removed in one operation.

```ts
import { changesSubtree } from "../../shared/dom-observer/changes.ts";

const observer = new MutationObserver((records) => {
    if (records.some((record) => changesSubtree(record, "[data-pane-tabs]"))) sync();
});
observer.observe(root, { childList: true, subtree: true });
sync();
return () => observer.disconnect();
```

Use a selector that still matches after the subtree detaches. Check the mutation target separately for text edits, attributes and changes inside an existing element. The consumer owns initial discovery, access checks, updates and cleanup. The filter keeps no node references.
