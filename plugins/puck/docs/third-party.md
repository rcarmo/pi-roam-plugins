# Puck dependencies and notices

Puck uses permissively licensed dependencies for component rendering and SVG syntax validation. Pi Roam provides React, Elanor and the UI font at runtime.

The editor uses the public CommonJS `Render` export at `@puckeditor/core/rsc` of [Puck 0.24.0](https://github.com/puckeditor/puck/tree/v0.24.0) (MIT). Pi Roam 1.12 compiles facets as synchronous CommonJS. This pin's read-only renderer’s public CommonJS entry passes that build and includes fewer dependencies than the full editor entry. The stock `Puck` editing provider registers document-level shortcuts, so the plugin does not mount it. The plugin does not load Puck CSS, rich-text fields, external services or proprietary editor assets.

[Saxes 6.0.0](https://github.com/lddubeau/saxes/tree/211fa0ebec9b628affc09219199639887174bfc3) (ISC) tokenises SVG on both sides of the file boundary. Puck then validates each tag and attribute against its own allowed subset. Puck does not execute or insert SVG markup directly; it supplies the validated SVG to an image element.

Full texts for the bundled code are in [`notices/THIRD-PARTY.txt`](https://github.com/rcarmo/pi-roam-plugins/blob/main/plugins/puck/notices/THIRD-PARTY.txt). The inventory uses non-zero dependency inputs from browser, server and worker builds with the host packages external, and the dependencies prebundled by the Puck npm package. It includes notices for code in the CommonJS entry even when its editor UI is not mounted. The few local shared canvas adapters carry their Kurowire MIT notice. An isolated production-style npm install resolved the same packages used in the audited facets as the catalogue lock. Recheck the resolved dependency list and preserve the applicable notices when changing the Puck version, runtime dependencies or build entry.

## Verify the browser capture

The catalogue images come from the staged Chromium fixture in `test/browser.test.ts`. From the catalogue root:

```sh
bun install --ignore-scripts --frozen-lockfile
shots=$(mktemp -d)
PI_ROAM_BROWSER_TESTS=1 PI_ROAM_SHOTS="$shots" \
  node --import @earendil-works/pi-roam/v1/testing/register \
    --test plugins/puck/test/browser.test.ts
```

The fixture mounts a saved file and a native Thing, and renders synthetic artwork only. It also checks the 390 px layout and a live theme change with an input focused. Copy only the matching desktop pair into the catalogue.
