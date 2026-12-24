# Draw.io client bundle provenance

The ZIP contains 3,276 client assets (39,234,630 bytes, or 37.42 MiB) from the [upstream 31.4.2 WAR](https://github.com/jgraph/drawio/releases/download/v31.4.2/draw.war). It includes the same assets the route allowed in 0.1.0, with no server classes or other WAR files. Like the [PiClaw add-on](https://github.com/rcarmo/piclaw-addons/tree/32b8d692/addons/drawio-editor), it ships a client subset. PiClaw's UI hooks run in its wrapper and are separate from its vendored client. Pi Roam keeps its own sandbox and runtime hooks; the ZIP preserves upstream asset bytes.

To rebuild the ZIP as a maintainer, verify the upstream WAR against the [release metadata](https://api.github.com/repos/jgraph/drawio/releases/tags/v31.4.2) and pass its local path:

```sh
bun plugins/drawio/scripts/vendor-drawio.ts /path/to/draw.war
```

The script checks the WAR's 53,634,352 bytes and SHA-256 (`cfc35c3da0ad40f7b16f163e60eaef75b267919a97f939f6bf2f6f2ee608239b`). It writes a deterministic ZIP at `plugins/drawio/vendor/drawio-client-31.4.2.zip` and prints its size, entry count and SHA-256 (`42bf333237552886d837666767ebf8ec75bc9208f0f015d5df09c2a97eb3183d`). For a new upstream version, update the source pins, archive pins and notices, and retest the runtime hooks against the new editor.
