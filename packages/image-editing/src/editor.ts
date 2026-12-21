import {
  createDefaultRasterizer,
  loadPdfLibDocument,
  type RasterizerAdapter,
  type RgbaImage,
} from '@chuvadi/pdf-engine-adapters';
import { inflateSync } from 'fflate';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from 'pdf-lib';
import type { ImageAdjustmentOptions, ImageEditResult, NormalizedCropRect, Rect } from './types';

function decodeStreamBytes(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFRawStream) {
    const filter = stream.dict.lookup(PDFName.of('Filter'));
    const filterName = filter instanceof PDFName ? filter.asString() : '';
    if (filterName === '/FlateDecode') {
      try {
        return inflateSync(stream.contents);
      } catch {
        return stream.contents;
      }
    }
    return stream.contents;
  }
  return new Uint8Array(0);
}

function getPageStreams(doc: PDFDocument, pageNumber: number): Array<{ ref?: PDFRef; stream: PDFStream }> {
  const page = doc.getPage(pageNumber - 1);
  const contents = page.node.get(PDFName.of('Contents'));
  const list: Array<{ ref?: PDFRef; stream: PDFStream }> = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const item = contents.get(i);
      const resolved = item instanceof PDFRef ? doc.context.lookup(item) : item;
      if (resolved instanceof PDFStream) {
        list.push({ ref: item instanceof PDFRef ? item : undefined, stream: resolved });
      }
    }
  } else if (contents instanceof PDFRef) {
    const resolved = doc.context.lookup(contents);
    if (resolved instanceof PDFStream) list.push({ ref: contents, stream: resolved });
  } else if (contents instanceof PDFStream) {
    list.push({ stream: contents });
  }
  return list;
}

/**
 * Rewrites `/{resourceName} Do` inside a content stream: either replacing it with
 * an explicit `q ... cm /{newName} Do Q` or deleting it.
 */
function rewriteDoInStream(
  rawBytes: Uint8Array,
  resourceName: string,
  mode: 'delete' | 'transform',
  targetRect?: Rect,
  newResourceName?: string
): { bytes: Uint8Array; changed: boolean } {
  const dec = new TextDecoder('latin1');
  const enc = new TextEncoder();
  const src = dec.decode(rawBytes);
  const escaped = resourceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`/${escaped}\\s+Do\\b`, 'g');
  if (!re.test(src)) return { bytes: rawBytes, changed: false };

  let out: string;
  if (mode === 'delete') {
    out = src.replace(re, '');
  } else {
    const r = targetRect ?? { x: 0, y: 0, width: 100, height: 100 };
    const nameToUse = newResourceName ?? resourceName;
    // Reset to identity inside q/Q is not trivial if parent CTM is scaled, so wrap with
    // inverse-agnostic direct placement only when replacing or appending:
    // Actually we can strip the preceding `a b c d e f cm` if immediately preceding `/name Do`,
    // or emit `Q q <w> 0 0 <h> <x> <y> cm /<name> Do` when inside `q ... cm /name Do Q`.
    const cmDoRe = new RegExp(
      `([+-]?(?:\\d+\\.?\\d*|\\.\\d+)\\s+){6}cm\\s+/${escaped}\\s+Do\\b`,
      'g'
    );
    if (cmDoRe.test(src)) {
      out = src.replace(
        cmDoRe,
        `${r.width} 0 0 ${r.height} ${r.x} ${r.y} cm /${nameToUse} Do`
      );
    } else {
      out = src.replace(re, `/${nameToUse} Do`);
    }
  }

  return { bytes: enc.encode(out), changed: true };
}

export async function moveResizeImageInPdf(
  pdfBytes: Uint8Array,
  pageNumber: number,
  resourceName: string,
  targetRect: Rect,
  keepAspectRatio = true
): Promise<ImageEditResult> {
  const doc = await loadPdfLibDocument(pdfBytes);
  const page = doc.getPage(pageNumber - 1);
  const xobjDict = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);

  let finalRect = { ...targetRect };
  if (keepAspectRatio && xobjDict) {
    const refOrStream = xobjDict.get(PDFName.of(resourceName));
    const resolved = refOrStream instanceof PDFRef ? doc.context.lookup(refOrStream) : refOrStream;
    if (resolved instanceof PDFStream) {
      const pw = resolved.dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber() ?? 1;
      const ph = resolved.dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber() ?? 1;
      if (pw > 0 && ph > 0) {
        const aspect = pw / ph;
        finalRect = {
          x: targetRect.x,
          y: targetRect.y,
          width: targetRect.width,
          height: Number((targetRect.width / aspect).toFixed(3)),
        };
      }
    }
  }

  let modifiedCount = 0;
  for (const s of getPageStreams(doc, pageNumber)) {
    const decoded = decodeStreamBytes(s.stream);
    const res = rewriteDoInStream(decoded, resourceName, 'transform', finalRect);
    if (res.changed) {
      modifiedCount += 1;
      const newStream = doc.context.flateStream(res.bytes);
      if (s.ref) doc.context.assign(s.ref, newStream);
      else page.node.set(PDFName.of('Contents'), doc.context.register(newStream));
    }
  }

  return {
    bytes: await doc.save({ useObjectStreams: false }),
    modifiedCount,
    reencoded: false,
  };
}

export async function deleteImageInPdf(
  pdfBytes: Uint8Array,
  pageNumber: number,
  resourceName: string
): Promise<ImageEditResult> {
  const doc = await loadPdfLibDocument(pdfBytes);
  const page = doc.getPage(pageNumber - 1);
  let modifiedCount = 0;

  for (const s of getPageStreams(doc, pageNumber)) {
    const decoded = decodeStreamBytes(s.stream);
    const res = rewriteDoInStream(decoded, resourceName, 'delete');
    if (res.changed) {
      modifiedCount += 1;
      const newStream = doc.context.flateStream(res.bytes);
      if (s.ref) doc.context.assign(s.ref, newStream);
      else page.node.set(PDFName.of('Contents'), doc.context.register(newStream));
    }
  }

  return {
    bytes: await doc.save({ useObjectStreams: false }),
    modifiedCount,
    reencoded: false,
  };
}

export async function addImageToPdf(
  pdfBytes: Uint8Array,
  pageNumber: number,
  imageBytes: Uint8Array,
  mimeType: 'image/png' | 'image/jpeg',
  rect: Rect
): Promise<ImageEditResult> {
  const doc = await loadPdfLibDocument(pdfBytes);
  const page = doc.getPage(pageNumber - 1);
  const img = mimeType === 'image/png' ? await doc.embedPng(imageBytes) : await doc.embedJpg(imageBytes);
  page.drawImage(img, { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
  return {
    bytes: await doc.save({ useObjectStreams: false }),
    modifiedCount: 1,
    reencoded: false,
  };
}

export async function replaceImageInPdf(
  pdfBytes: Uint8Array,
  pageNumber: number,
  resourceName: string,
  newImageBytes: Uint8Array,
  mimeType: 'image/png' | 'image/jpeg'
): Promise<ImageEditResult> {
  const doc = await loadPdfLibDocument(pdfBytes);
  const page = doc.getPage(pageNumber - 1);
  const xobjDict = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xobjDict || !xobjDict.has(PDFName.of(resourceName))) {
    return { bytes: pdfBytes, modifiedCount: 0, reencoded: false };
  }

  const embedded = mimeType === 'image/png' ? await doc.embedPng(newImageBytes) : await doc.embedJpg(newImageBytes);
  xobjDict.set(PDFName.of(resourceName), embedded.ref);

  return {
    bytes: await doc.save({ useObjectStreams: false }),
    modifiedCount: 1,
    reencoded: false,
  };
}

async function decodeImageStreamToRgba(
  stream: PDFStream,
  rasterizer: RasterizerAdapter
): Promise<{ rgba: RgbaImage; wasJpeg: boolean }> {
  const width = stream.dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber() ?? 1;
  const height = stream.dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber() ?? 1;
  const filter = stream.dict.lookup(PDFName.of('Filter'));
  const filterName = filter instanceof PDFName ? filter.asString() : '';

  if (filterName === '/DCTDecode' && stream instanceof PDFRawStream) {
    return { rgba: await rasterizer.decodeJpeg(stream.contents), wasJpeg: true };
  }

  const raw = decodeStreamBytes(stream);
  const cs = stream.dict.lookup(PDFName.of('ColorSpace'));
  const csName = cs instanceof PDFName ? cs.asString() : '/DeviceRGB';
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (csName === '/DeviceGray') {
      const g = raw[i] ?? 0;
      rgba[o] = g;
      rgba[o + 1] = g;
      rgba[o + 2] = g;
      rgba[o + 3] = 255;
    } else {
      const s = i * 3;
      rgba[o] = raw[s] ?? 0;
      rgba[o + 1] = raw[s + 1] ?? 0;
      rgba[o + 2] = raw[s + 2] ?? 0;
      rgba[o + 3] = 255;
    }
  }
  return { rgba: { width, height, data: rgba }, wasJpeg: false };
}

async function writeRgbaBackToXObject(
  doc: PDFDocument,
  xobjDict: PDFDict,
  resourceName: string,
  rgba: RgbaImage,
  wasJpeg: boolean,
  rasterizer: RasterizerAdapter
): Promise<void> {
  if (wasJpeg) {
    const jpegBytes = await rasterizer.encodeJpeg(rgba, 90);
    const dict = doc.context.obj({
      Type: 'XObject',
      Subtype: 'Image',
      Width: rgba.width,
      Height: rgba.height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'DCTDecode',
      Length: jpegBytes.byteLength,
    });
    const stream = PDFRawStream.of(dict, jpegBytes);
    xobjDict.set(PDFName.of(resourceName), doc.context.register(stream));
  } else {
    const rgbBytes = new Uint8Array(rgba.width * rgba.height * 3);
    for (let i = 0; i < rgba.width * rgba.height; i++) {
      rgbBytes[i * 3] = rgba.data[i * 4];
      rgbBytes[i * 3 + 1] = rgba.data[i * 4 + 1];
      rgbBytes[i * 3 + 2] = rgba.data[i * 4 + 2];
    }
    const stream = doc.context.flateStream(rgbBytes, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: rgba.width,
      Height: rgba.height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
    });
    xobjDict.set(PDFName.of(resourceName), doc.context.register(stream));
  }
}

export async function cropImageInPdf(
  pdfBytes: Uint8Array,
  pageNumber: number,
  resourceName: string,
  crop: NormalizedCropRect,
  rasterizer: RasterizerAdapter = createDefaultRasterizer()
): Promise<ImageEditResult> {
  const doc = await loadPdfLibDocument(pdfBytes);
  const page = doc.getPage(pageNumber - 1);
  const xobjDict = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xobjDict) return { bytes: pdfBytes, modifiedCount: 0, reencoded: false };

  const refOrStream = xobjDict.get(PDFName.of(resourceName));
  const resolved = refOrStream instanceof PDFRef ? doc.context.lookup(refOrStream) : refOrStream;
  if (!(resolved instanceof PDFStream)) return { bytes: pdfBytes, modifiedCount: 0, reencoded: false };

  const { rgba, wasJpeg } = await decodeImageStreamToRgba(resolved, rasterizer);
  const x0 = Math.max(0, Math.min(rgba.width - 1, Math.floor(crop.x * rgba.width)));
  const y0 = Math.max(0, Math.min(rgba.height - 1, Math.floor(crop.y * rgba.height)));
  const cw = Math.max(1, Math.min(rgba.width - x0, Math.round(crop.width * rgba.width)));
  const ch = Math.max(1, Math.min(rgba.height - y0, Math.round(crop.height * rgba.height)));

  const cropped = new Uint8ClampedArray(cw * ch * 4);
  for (let py = 0; py < ch; py++) {
    for (let px = 0; px < cw; px++) {
      const srcOff = ((y0 + py) * rgba.width + (x0 + px)) * 4;
      const dstOff = (py * cw + px) * 4;
      cropped[dstOff] = rgba.data[srcOff];
      cropped[dstOff + 1] = rgba.data[srcOff + 1];
      cropped[dstOff + 2] = rgba.data[srcOff + 2];
      cropped[dstOff + 3] = rgba.data[srcOff + 3];
    }
  }

  await writeRgbaBackToXObject(
    doc,
    xobjDict,
    resourceName,
    { width: cw, height: ch, data: cropped },
    wasJpeg,
    rasterizer
  );

  return {
    bytes: await doc.save({ useObjectStreams: false }),
    modifiedCount: 1,
    reencoded: true,
  };
}

export async function adjustImageInPdf(
  pdfBytes: Uint8Array,
  pageNumber: number,
  resourceName: string,
  adjustments: ImageAdjustmentOptions,
  rasterizer: RasterizerAdapter = createDefaultRasterizer()
): Promise<ImageEditResult> {
  const doc = await loadPdfLibDocument(pdfBytes);
  const page = doc.getPage(pageNumber - 1);
  const xobjDict = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xobjDict) return { bytes: pdfBytes, modifiedCount: 0, reencoded: false };

  const refOrStream = xobjDict.get(PDFName.of(resourceName));
  const resolved = refOrStream instanceof PDFRef ? doc.context.lookup(refOrStream) : refOrStream;
  if (!(resolved instanceof PDFStream)) return { bytes: pdfBytes, modifiedCount: 0, reencoded: false };

  const { rgba, wasJpeg } = await decodeImageStreamToRgba(resolved, rasterizer);
  const brightnessDelta = (adjustments.brightness ?? 0) * 255;
  const contrast = adjustments.contrast ?? 1;
  const gray = adjustments.grayscale ?? false;
  const out = new Uint8ClampedArray(rgba.data.length);

  for (let i = 0; i < rgba.width * rgba.height; i++) {
    const o = i * 4;
    let r = (rgba.data[o] - 128) * contrast + 128 + brightnessDelta;
    let g = (rgba.data[o + 1] - 128) * contrast + 128 + brightnessDelta;
    let b = (rgba.data[o + 2] - 128) * contrast + 128 + brightnessDelta;
    if (gray) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      r = lum;
      g = lum;
      b = lum;
    }
    out[o] = Math.max(0, Math.min(255, Math.round(r)));
    out[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
    out[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
    out[o + 3] = rgba.data[o + 3];
  }

  await writeRgbaBackToXObject(
    doc,
    xobjDict,
    resourceName,
    { width: rgba.width, height: rgba.height, data: out },
    wasJpeg,
    rasterizer
  );

  return {
    bytes: await doc.save({ useObjectStreams: false }),
    modifiedCount: 1,
    reencoded: true,
  };
}
