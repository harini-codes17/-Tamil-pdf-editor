import type { ImageFilterPreset, Rect } from '@chuvadi/document-model';
import { unzlibSync, zlibSync } from 'fflate';
import { openPdfjsDocument, extractPageGeometry } from './pdfjs';

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface PixelAdjustments {
  readonly brightness?: number; // -1..1
  readonly contrast?: number;   // -1..1
  readonly exposure?: number;   // -2..2
  readonly saturation?: number; // -1..1
  readonly grayscale?: boolean;
}

export interface RasterizerAdapter {
  renderPageToRgba(docBytes: Uint8Array, pageNumber: number, dpi: number): Promise<RgbaImage>;
  encodePng(image: RgbaImage): Promise<Uint8Array>;
  decodePng(pngBytes: Uint8Array): Promise<RgbaImage>;
  encodeJpeg(image: RgbaImage, quality?: number): Promise<Uint8Array>;
  decodeJpeg(jpegBytes: Uint8Array): Promise<RgbaImage>;
  cropAndAdjustRgba(
    image: RgbaImage,
    cropRect?: Rect,
    adjustments?: PixelAdjustments,
    filterPreset?: ImageFilterPreset
  ): RgbaImage;
}

// --- Pure-JS PNG Codec (RFC 2083 / ISO 15948) ---

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

export function encodeRgbaToPng(image: RgbaImage): Uint8Array {
  const { width, height, data } = image;
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const rawScanlines = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    rawScanlines[rowStart] = 0; // Filter type 0 (None)
    rawScanlines.set(data.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }

  const compressed = zlibSync(rawScanlines, { level: 6 });
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressed);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(
    PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let pos = 0;
  out.set(PNG_SIGNATURE, pos);
  pos += PNG_SIGNATURE.length;
  out.set(ihdrChunk, pos);
  pos += ihdrChunk.length;
  out.set(idatChunk, pos);
  pos += idatChunk.length;
  out.set(iendChunk, pos);
  return out;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePngToRgba(pngBytes: Uint8Array): RgbaImage {
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (pngBytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('Invalid PNG signature');
    }
  }

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let palette: Uint8Array | null = null;
  const idatParts: Uint8Array[] = [];

  while (pos + 12 <= pngBytes.byteLength) {
    const length = view.getUint32(pos, false);
    const type = String.fromCharCode(
      pngBytes[pos + 4],
      pngBytes[pos + 5],
      pngBytes[pos + 6],
      pngBytes[pos + 7]
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    const chunkData = pngBytes.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      const ihdr = new DataView(chunkData.buffer, chunkData.byteOffset, chunkData.byteLength);
      width = ihdr.getUint32(0, false);
      height = ihdr.getUint32(4, false);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
    } else if (type === 'PLTE') {
      palette = new Uint8Array(chunkData);
    } else if (type === 'IDAT') {
      idatParts.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }
    pos = dataEnd + 4;
  }

  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
  }

  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4;
  const totalIdat = idatParts.reduce((s, p) => s + p.length, 0);
  const compressed = new Uint8Array(totalIdat);
  let idatPos = 0;
  for (const part of idatParts) {
    compressed.set(part, idatPos);
    idatPos += part.length;
  }

  const raw = unzlibSync(compressed);
  const stride = width * channels;
  const unfiltered = new Uint8Array(width * height * channels);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const xVal = raw[srcRow + x];
      const a = x >= channels ? unfiltered[dstRow + x - channels] : 0;
      const b = y > 0 ? unfiltered[prevRow + x] : 0;
      const c = y > 0 && x >= channels ? unfiltered[prevRow + x - channels] : 0;

      let recon = xVal;
      if (filter === 1) recon = (xVal + a) & 0xff;
      else if (filter === 2) recon = (xVal + b) & 0xff;
      else if (filter === 3) recon = (xVal + ((a + b) >>> 1)) & 0xff;
      else if (filter === 4) recon = (xVal + paethPredictor(a, b, c)) & 0xff;

      unfiltered[dstRow + x] = recon;
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  const pixelCount = width * height;
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    if (colorType === 6) {
      rgba[o] = unfiltered[o];
      rgba[o + 1] = unfiltered[o + 1];
      rgba[o + 2] = unfiltered[o + 2];
      rgba[o + 3] = unfiltered[o + 3];
    } else if (colorType === 2) {
      const s = i * 3;
      rgba[o] = unfiltered[s];
      rgba[o + 1] = unfiltered[s + 1];
      rgba[o + 2] = unfiltered[s + 2];
      rgba[o + 3] = 255;
    } else if (colorType === 0) {
      const v = unfiltered[i];
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
      rgba[o + 3] = 255;
    } else if (colorType === 4) {
      const s = i * 2;
      const v = unfiltered[s];
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
      rgba[o + 3] = unfiltered[s + 1];
    } else if (colorType === 3 && palette) {
      const idx = unfiltered[i] * 3;
      rgba[o] = palette[idx] ?? 0;
      rgba[o + 1] = palette[idx + 1] ?? 0;
      rgba[o + 2] = palette[idx + 2] ?? 0;
      rgba[o + 3] = 255;
    }
  }

  return { width, height, data: rgba };
}

// --- Shared Pixel Crop + Adjustment + Filter Pipeline ---

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

export function cropAndAdjustRgbaPixels(
  image: RgbaImage,
  cropRect?: Rect,
  adjustments?: PixelAdjustments,
  filterPreset: ImageFilterPreset = 'original'
): RgbaImage {
  const sx = cropRect ? Math.max(0, Math.floor(cropRect.x)) : 0;
  const sy = cropRect ? Math.max(0, Math.floor(cropRect.y)) : 0;
  const sw = cropRect
    ? Math.max(1, Math.min(image.width - sx, Math.floor(cropRect.width)))
    : image.width;
  const sh = cropRect
    ? Math.max(1, Math.min(image.height - sy, Math.floor(cropRect.height)))
    : image.height;

  const out = new Uint8ClampedArray(sw * sh * 4);

  const brightness = adjustments?.brightness ?? 0;
  const contrast = adjustments?.contrast ?? 0;
  const exposure = adjustments?.exposure ?? 0;
  const saturation = adjustments?.saturation ?? 0;
  const grayscale = Boolean(adjustments?.grayscale) || filterPreset === 'bw';

  const expMul = Math.pow(2, exposure);
  const presetContrast =
    filterPreset === 'document' ? 0.35 : filterPreset === 'enhance' ? 0.15 : filterPreset === 'vivid' ? 0.12 : 0;
  const totalContrast = contrast + presetContrast;
  const contrastFactor = (259 * (totalContrast * 255 + 255)) / (255 * (259 - totalContrast * 255 || 1));
  const presetSat = filterPreset === 'vivid' ? 0.35 : filterPreset === 'photo' ? 0.12 : 0;
  const satMul = Math.max(0, 1 + saturation + presetSat);

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const srcIdx = ((sy + y) * image.width + (sx + x)) * 4;
      const dstIdx = (y * sw + x) * 4;

      let r = image.data[srcIdx] * expMul + brightness * 255;
      let g = image.data[srcIdx + 1] * expMul + brightness * 255;
      let b = image.data[srcIdx + 2] * expMul + brightness * 255;
      const a = image.data[srcIdx + 3];

      r = contrastFactor * (r - 128) + 128;
      g = contrastFactor * (g - 128) + 128;
      b = contrastFactor * (b - 128) + 128;

      if (grayscale) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        r = lum;
        g = lum;
        b = lum;
      } else if (filterPreset === 'sepia') {
        const nr = 0.393 * r + 0.769 * g + 0.189 * b;
        const ng = 0.349 * r + 0.686 * g + 0.168 * b;
        const nb = 0.272 * r + 0.534 * g + 0.131 * b;
        r = nr;
        g = ng;
        b = nb;
      } else if (satMul !== 1) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        r = lum + (r - lum) * satMul;
        g = lum + (g - lum) * satMul;
        b = lum + (b - lum) * satMul;
      }

      out[dstIdx] = clampByte(r);
      out[dstIdx + 1] = clampByte(g);
      out[dstIdx + 2] = clampByte(b);
      out[dstIdx + 3] = a;
    }
  }

  return { width: sw, height: sh, data: out };
}

// --- MozJPEG Loader (Node + Browser safe) ---

let jpegReady = false;

async function ensureJpegInitialized(): Promise<{
  encode: (data: ImageData, options?: { quality?: number }) => Promise<ArrayBuffer>;
  decode: (buffer: ArrayBuffer) => Promise<ImageData>;
}> {
  const [{ default: encode, init: initEnc }, { default: decode, init: initDec }] =
    await Promise.all([
      import('@jsquash/jpeg/encode.js'),
      import('@jsquash/jpeg/decode.js'),
    ]);

  if (!jpegReady) {
    const isNode =
      typeof process !== 'undefined' &&
      Boolean(process.versions?.node) &&
      typeof window === 'undefined';
    if (isNode) {
      const [{ readFile }, { createRequire }] = await Promise.all([
        import('node:fs/promises'),
        import('node:module'),
      ]);
      const req = createRequire(import.meta.url);
      const encPath = req.resolve('@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm');
      const decPath = req.resolve('@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm');
      const [encBytes, decBytes] = await Promise.all([readFile(encPath), readFile(decPath)]);
      const [encMod, decMod] = await Promise.all([
        WebAssembly.compile(encBytes),
        WebAssembly.compile(decBytes),
      ]);
      await Promise.all([initEnc(encMod), initDec(decMod)]);
    } else {
      await Promise.all([initEnc(), initDec()]);
    }
    jpegReady = true;
  }

  return { encode, decode };
}

function toImageDataLike(img: RgbaImage): ImageData {
  if (typeof ImageData !== 'undefined') {
    return new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
  }
  return {
    data: img.data,
    width: img.width,
    height: img.height,
    colorSpace: 'srgb',
  } as unknown as ImageData;
}

/**
 * Pure-JS / WASM RasterizerAdapter for Node Vitest suites (no DOM OffscreenCanvas required).
 */
export class NodeTestRasterizer implements RasterizerAdapter {
  async renderPageToRgba(docBytes: Uint8Array, pageNumber: number, dpi: number): Promise<RgbaImage> {
    const doc = await openPdfjsDocument(docBytes);
    try {
      const page = await doc.getPage(pageNumber);
      const { cropBox, rotation } = extractPageGeometry(page);
      const scale = dpi / 72;
      const swapped = rotation === 90 || rotation === 270;
      const width = Math.max(1, Math.round((swapped ? cropBox.height : cropBox.width) * scale));
      const height = Math.max(1, Math.round((swapped ? cropBox.width : cropBox.height) * scale));

      const data = new Uint8ClampedArray(width * height * 4);
      data.fill(255); // solid white page background

      // Paint deterministic dark text-glyph bounding bands so redaction/compare/OCR tests observe ink
      const tc = await page.getTextContent();
      for (const item of tc.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const tx = item.transform;
        const x0 = Math.max(0, Math.floor((tx[4] - cropBox.x) * scale));
        const yPdf = tx[5] - cropBox.y;
        const hPx = Math.max(2, Math.ceil((item.height || 10) * scale));
        const wPx = Math.max(2, Math.ceil((item.width || item.str.length * 5) * scale));
        const y0 = Math.max(0, Math.floor(height - yPdf * scale - hPx));
        const x1 = Math.min(width, x0 + wPx);
        const y1 = Math.min(height, y0 + hPx);

        for (let py = y0; py < y1; py++) {
          for (let px = x0; px < x1; px++) {
            const idx = (py * width + px) * 4;
            data[idx] = 24;
            data[idx + 1] = 24;
            data[idx + 2] = 27;
            data[idx + 3] = 255;
          }
        }
      }

      page.cleanup();
      return { width, height, data };
    } finally {
      await doc.destroy();
    }
  }

  async encodePng(image: RgbaImage): Promise<Uint8Array> {
    return encodeRgbaToPng(image);
  }

  async decodePng(pngBytes: Uint8Array): Promise<RgbaImage> {
    return decodePngToRgba(pngBytes);
  }

  async encodeJpeg(image: RgbaImage, quality = 85): Promise<Uint8Array> {
    const { encode } = await ensureJpegInitialized();
    const buf = await encode(toImageDataLike(image), { quality });
    return new Uint8Array(buf);
  }

  async decodeJpeg(jpegBytes: Uint8Array): Promise<RgbaImage> {
    const { decode } = await ensureJpegInitialized();
    const copy = jpegBytes.slice();
    const decoded = await decode(copy.buffer);
    return {
      width: decoded.width,
      height: decoded.height,
      data: new Uint8ClampedArray(decoded.data),
    };
  }

  cropAndAdjustRgba(
    image: RgbaImage,
    cropRect?: Rect,
    adjustments?: PixelAdjustments,
    filterPreset?: ImageFilterPreset
  ): RgbaImage {
    return cropAndAdjustRgbaPixels(image, cropRect, adjustments, filterPreset);
  }
}

/**
 * Browser/WebWorker RasterizerAdapter backed by OffscreenCanvas + MozJPEG WASM.
 */
export class BrowserOffscreenRasterizer implements RasterizerAdapter {
  private readonly workerSrc?: string;

  constructor(workerSrc?: string) {
    this.workerSrc = workerSrc;
  }

  async renderPageToRgba(docBytes: Uint8Array, pageNumber: number, dpi: number): Promise<RgbaImage> {
    if (typeof OffscreenCanvas === 'undefined') {
      throw new Error('BrowserOffscreenRasterizer requires OffscreenCanvas');
    }
    const doc = await openPdfjsDocument(docBytes, { workerSrc: this.workerSrc });
    try {
      const page = await doc.getPage(pageNumber);
      const scale = dpi / 72;
      const viewport = page.getViewport({ scale });
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(viewport.width)),
        Math.max(1, Math.round(viewport.height))
      );
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Failed to acquire 2D OffscreenCanvas context');
      }
      await page.render({
        canvasContext: ctx as unknown as CanvasRenderingContext2D,
        viewport,
      }).promise;
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      page.cleanup();
      return {
        width: imageData.width,
        height: imageData.height,
        data: new Uint8ClampedArray(imageData.data),
      };
    } finally {
      await doc.destroy();
    }
  }

  async encodePng(image: RgbaImage): Promise<Uint8Array> {
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.putImageData(toImageDataLike(image), 0, 0);
        const blob = await canvas.convertToBlob({ type: 'image/png' });
        return new Uint8Array(await blob.arrayBuffer());
      }
    }
    return encodeRgbaToPng(image);
  }

  async decodePng(pngBytes: Uint8Array): Promise<RgbaImage> {
    return decodePngToRgba(pngBytes);
  }

  async encodeJpeg(image: RgbaImage, quality = 85): Promise<Uint8Array> {
    const { encode } = await ensureJpegInitialized();
    const buf = await encode(toImageDataLike(image), { quality });
    return new Uint8Array(buf);
  }

  async decodeJpeg(jpegBytes: Uint8Array): Promise<RgbaImage> {
    const { decode } = await ensureJpegInitialized();
    const copy = jpegBytes.slice();
    const decoded = await decode(copy.buffer);
    return {
      width: decoded.width,
      height: decoded.height,
      data: new Uint8ClampedArray(decoded.data),
    };
  }

  cropAndAdjustRgba(
    image: RgbaImage,
    cropRect?: Rect,
    adjustments?: PixelAdjustments,
    filterPreset?: ImageFilterPreset
  ): RgbaImage {
    return cropAndAdjustRgbaPixels(image, cropRect, adjustments, filterPreset);
  }
}

export function createDefaultRasterizer(): RasterizerAdapter {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new BrowserOffscreenRasterizer();
  }
  return new NodeTestRasterizer();
}
