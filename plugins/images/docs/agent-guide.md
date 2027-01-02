# Use Images tools

Inspect or edit images from the active session’s working folder without a model call or native ImageMagick installation.

## Choose a tool

Use `rcarmo__images__tools__process` for one standard action with built-in defaults, such as `info`, `resize` or `svg_render`. For edits that write a file, omit `output` to use the generated filename.

Use `rcarmo__images__tools__magick` for an individual ImageMagick primitive or several steps in one job. Magick does not write intermediate image files. Supply `output` for edits and omit it for inspection-only pipelines.

Call `rcarmo__images__tools__help({})` for the index, or pass `operation` or `workflow` for a standard action or recipe. Pass `scope: "magick"` to search primitives or `primitive: "image.crop"` for one primitive’s exact arguments.

## Run one standard action

For example, resize a photo with `process`:

```js
return await tools.rcarmo__images__tools__process({
  action: "resize", input: "photo.jpg", output: "exports/preview.webp",
  width: 640, height: 640, fit: "inside", strip_metadata: true,
});
```

Inputs and overlays must be workspace-relative regular files. Use JPEG, PNG, WebP, GIF, TIFF, AVIF or a supported SVG. The codec detects input format from bytes; output is JPEG, PNG, WebP, GIF, TIFF or AVIF. Match any explicit output extension to `format`. Use `info` or `metadata` to inspect without writing. `frames` extracts PNG frames to a new directory when there is more than one frame. It never replaces a directory.

## Run a Magick pipeline

In the Magick inventory, `pending` means no qualified adapter; `unavailable` means deliberately excluded. `io` is handled by the tool’s workspace input/output, not by a callable method. Of the 267 inventoried methods, 190 have callable operations, 64 drawing members map to typed `image.draw` commands, and six I/O entry points map to tool parameters. Three methods are pending: `collection.complex`, `drawing.affine` and `drawables.affine`. Two DOM canvas methods and two passphrase methods are unavailable. The inventory counts methods, not unrestricted overloads.

Call `rcarmo__images__tools__magick` with one `input` path, an ordered array of up to eight paths, or `canvas: {width,height,color}`. Add one to twelve `steps`, and an explicit `output` when any step transforms an image. Inputs cannot exceed 32 MiB combined. Auxiliary `sources` map up to four identifiers to workspace paths when an adapter accepts them. Set `frame` to choose the active frame. For multiframe data, use GIF, WebP or TIFF output or choose a frame explicitly. Inspection-only pipelines do not publish files. If a step both transforms the image and returns measurements, those measurements accompany the saved result.

```js
return await tools.rcarmo__images__tools__magick({
  input: "photo.jpg", output: "exports/preview.png",
  steps: [{op:"image.autoOrient"}, {op:"image.resize",args:{width:640,height:480}}, {op:"image.strip"}],
});
```

For drawing, use `image.draw` with a `commands` list, or `image.annotate` for literal text. For example, look up `drawing.line` in help and copy its `callAs` example. `drawables.fontTypeMetrics` reports the selected font’s measurements. For single-frame TIFF output, `image.setCompression` accepts `none`, `lzw` or `zip`. Set it after any step that replaces the frame.

A failed step stops the pipeline before publication. Codec and argument failures return a small structured error; tool admission and cancellation may reject the call. A replacement made from a callback-owned image uses a bounded PNG copy before the binding releases it. Native-only state such as artifacts, write masks and compression preferences may be lost at that boundary. Visible measurements and output format settings are subject to codec limits.

## Select a text face

Inter Regular is the default. The `text` recipe accepts `text_family` (`inter`, `niphra-sans`, `niphra-serif` or `niphra-mono`) and `text_weight` (`regular` or `bold`). In Magick, use `family` and `weight` with `image.annotate`, `image.draw`’s `font` command, `drawables.fontTypeMetrics` or `image.polaroid`. The bundled Niphra faces cover Latin text; they do not include the full browser fallback set. For SVG, use `font-family="Niphra Serif"` and `font-weight="700"`, for example.

To use a workspace font, declare it at job level and select its ID:

```js
return await tools.rcarmo__images__tools__magick({
  fonts: [{id: "brand", path: "assets/Brand-Regular.ttf"}],
  canvas: {width: 480, height: 100, color: "#ffffff"}, output: "label.png",
  steps: [{op: "image.annotate", args: {fontId: "brand", text: "Preview", x: 16, y: 58, size: 32}}],
});
```

Use `text_font_id: "brand"` instead of `text_family` and `text_weight` in `process`. A font ID selects an exact static face, so do not pass it with a bundled family or weight. Polaroid captions accept bundled families only. The font declaration applies to one job and does not install a font.

An SVG uses the declared font’s exact internal family name, weight and style, not the declaration ID. When workspace fonts are supplied, text cannot use family lists or SVG `<use>` references. Declare up to four static, single-face `.ttf` or `.otf` files, at most 2 MiB each and 4 MiB total. The 32 MiB combined input cap includes fonts and images. Work permission and workspace path restrictions apply to font reads. Unsupported files or missing glyphs are refused for a selected workspace font.

## Boundaries and side effects

Use a new path unless the person explicitly asks to replace a file. Replacement needs both `output` and `overwrite: true`. The plugin stages bytes before publishing. The filesystem API does not provide an atomic no-overwrite check or protect against an external directory change between checks. If a call is interrupted after publication begins, check the destination before retrying. Help is replay-safe; processing is not automatically replayed.

Inputs are limited to 16 MiB per file, or 5 MiB for SVG. Jobs accept at most 64 frames, 16,384 px per edge, 16 million aggregate pixels (up to 32 million for a primary JPEG in `process`), and 32 MiB of encoded output. The Pi processes one job at a time per session worker. Remote files are read through the active execution environment and processed on the Pi. No image is sent to a provider. The result names files; use `read` separately when the model needs to see an image.

`median` uses the full `median_size` × `median_size` window at every pixel. Runtime grows with pixel count times window area, so large jobs can exceed the shared five-second native operation limit after passing the size and byte limits. Preserve the requested window and global limits. Resize or crop the image, or choose a smaller odd window, before retrying.

SVGs cannot use external resources, stylesheets, embedded images, scripts or host fonts. Only the bundled faces and explicitly declared workspace fonts are available; bundled faces may lack glyphs. Set `strip_metadata: true` for shared exports when applicable. Inspection returns profile summaries, not raw EXIF, XMP or ICC bytes.

A person must enable Images in Plugins and grant Work where needed. Images has no pane or gallery. It does not change model-tool settings.
