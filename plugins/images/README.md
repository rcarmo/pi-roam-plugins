# Images

Ask the agent to resize, crop or convert a workspace image instead of opening a separate editor. Images adds the tools it uses; there is no image editor pane.

ImageMagick WASM handles raster images, and resvg renders SVGs. Both use bundled Inter and Niphra fonts or a font explicitly supplied from the workspace.

## Choose a Code Mode tool

For example, ask “Resize photos/cover.jpg to 1200 pixels wide”. The agent saves the result beside the original, such as `photos/cover-resize.jpg`.

- **`rcarmo__images__tools__process` — one standard action.** Inspect an image, resize it, convert its format, rasterise an SVG or turn a spritesheet into a GIF. Actions have built-in defaults. For edits that write a file, omit `output` to use a filename derived from the input.
- **`rcarmo__images__tools__magick` — finer control or several steps.** Run one ImageMagick primitive or chain up to 12 in one job. For example, crop, resize and adjust colour before saving, with no intermediate image files. A pipeline that changes the image needs an explicit `output` path. Omit `output` for inspection-only pipelines.
- **`rcarmo__images__tools__help` — find the right operation.** Look up a standard action or recipe, or search for a Magick primitive and its exact arguments.

The tools accept JPEG, PNG, WebP, GIF, TIFF, AVIF and a restricted SVG subset. Output is always raster. The Magick inventory accounts for 267 binding methods, with 190 callable operations and 64 drawing members available through typed commands.

`median` samples the full `median_size` × `median_size` neighbourhood at every pixel. Its cost therefore grows with the image area and the square of the window size. A large image or window can exhaust the shared five-second native operation limit even when it passes the pixel and input limits. Resize or crop the image, or use a smaller odd window; the plugin does not silently reduce the requested window.

Paths are relative to the conversation’s working folder. The agent needs Work on its session machine. Replacing a regular file requires an explicit output and `overwrite: true`. Frame extraction only creates a new directory. Processing remote workspace files transfers bounded bytes to the Pi worker for local encoding. It does not install a tool on the remote machine, contact external sites or call a model.

SVG rendering accepts shapes, text, gradients and local fragment references. It refuses URLs, stylesheets, scripts, embedded images and foreign markup. Inter is the default. Choose Niphra Sans, Serif or Mono, or declare a workspace TTF or OTF for one job. This does not load system fonts or reproduce the browser’s full font fallback stack. Use `strip_metadata: true` when preparing a file to share; supported profiles can otherwise survive encoding.

The authored code is MIT. [Third-party notices](https://github.com/rcarmo/pi-roam-plugins/blob/main/plugins/images/vendor/PROVENANCE.md) document the codec, resvg and bundled font licences, exact assets and replacement instructions.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.images
```
