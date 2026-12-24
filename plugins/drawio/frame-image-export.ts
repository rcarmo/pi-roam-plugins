import { MAX_EXPORT_BYTES, MAX_PNG_SIDE } from "./contract.ts";

// Runs inside the existing opaque Draw.io frame. The parent only receives the resulting image Blob.
export const FRAME_IMAGE_EXPORT = `
  async function renderStandalone(ui, format) {
    const editor = ui.editor;
    const graph = editor.graph;
    const background = graph.background === mxConstants.NONE ? null : graph.background;
    // Draw the current page, without selection-only cropping, links or embedded diagram XML.
    const svg = graph.getSvg(background, 1, 8, null, null, true, true, null, null,
      graph.shadowVisible, false, Editor.isDarkMode() ? 'dark' : 'light', null, null, false, true);
    if (graph.shadowVisible) graph.addSvgShadow(svg);
    const width = Number.parseFloat(svg.getAttribute('width'));
    const height = Number.parseFloat(svg.getAttribute('height'));
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw Error('bounds');
    const scale = Math.min(1, ${MAX_PNG_SIDE} / width, ${MAX_PNG_SIDE} / height);
    const pixelsWide = Math.ceil(width * scale);
    const pixelsHigh = Math.ceil(height * scale);
    if (format === 'png') {
      svg.setAttribute('width', pixelsWide);
      svg.setAttribute('height', pixelsHigh);
    }

    const ownAssets = new URL('.', location.href);
    const imageData = /^data:image\\/(?:png|jpe?g|gif|webp|avif|svg\\+xml)[;,]/i;
    function removeReferences(inline) {
      for (const element of [svg, ...svg.querySelectorAll('*')]) {
        if (/^(?:script|style|link|iframe|object|embed|audio|video|source|base|meta|form|animate.*|set)$/i.test(element.localName)) {
          element.remove();
          continue;
        }
        for (const attr of Array.from(element.attributes)) {
          const name = attr.localName.toLowerCase();
          const value = attr.value.trim();
          if (name === 'srcset' || name === 'ping' || name === 'action' || name === 'formaction' || name === 'content' ||
            name === 'base' || name.startsWith('on')) {
            element.removeAttributeNode(attr);
          } else if (name === 'href' || name === 'src') {
            if (element.localName !== 'a' && /^#[^\\s]+$/.test(value)) continue;
            if (element.localName === 'image' || element.localName === 'img' || element.localName === 'feImage') {
              if (imageData.test(value)) continue;
              if (!inline && value) {
                try {
                  const candidate = new URL(value, location.href);
                  if (candidate.origin === ownAssets.origin && candidate.pathname.startsWith(ownAssets.pathname)) continue;
                } catch { /* malformed URL */ }
              }
            }
            element.removeAttributeNode(attr);
          } else if (/(?:url|image-set|image|src)\\s*\\(/i.test(value) &&
            !/^url\\([\\s'"]*#[\\w:.-]+[\\s'"]*\\)$/i.test(value)) {
            // Generated paint attributes may refer to a local SVG gradient or clip. Discard external CSS references.
            element.removeAttributeNode(attr);
          }
        }
      }
    }
    Graph.sanitizeNode(svg);
    removeReferences(false);
    // The frame CSP permits only its lease assets. No export server or remote renderer is used.
    await new Promise((resolve) => editor.convertImages(svg, resolve));
    removeReferences(true);
    const xml = new XMLSerializer().serializeToString(svg);
    const vector = new Blob([xml], { type: 'image/svg+xml' });
    if (vector.size > ${MAX_EXPORT_BYTES}) throw Error('size');
    if (format === 'svg') return vector;

    const image = new Image();
    image.src = Editor.createSvgDataUri(xml);
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
    const context = canvas.getContext('2d');
    if (!context) throw Error('canvas');
    context.drawImage(image, 0, 0, pixelsWide, pixelsHigh);
    try {
      const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!png || png.size > ${MAX_EXPORT_BYTES}) throw Error('png');
      return png;
    } finally {
      canvas.width = canvas.height = 0;
    }
  }
`;
