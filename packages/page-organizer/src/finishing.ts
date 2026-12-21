import {
  createDefaultRasterizer,
  createPdfLibDocument,
  drawShapedUnicodeText,
  loadBundledFontBytes,
  loadPdfLibDocument,
  type RasterizerAdapter,
} from '@chuvadi/pdf-engine-adapters';
import {
  PDFArray,
  PDFDict,
  PDFName,
  StandardFonts,
  degrees,
  rgb,
  type PDFDocument,
  type PDFFont,
  type PDFImage,
} from 'pdf-lib';

const TAMIL_CHAR_REGEX = /[\u0B80-\u0BFF]/;
const NON_LATIN1_REGEX = /[^\u0000-\u00ff]/;

function parseHexColor(hex = '#0F766E'): [number, number, number] {
  const cleaned = hex.replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [
      Number.parseInt(cleaned.slice(0, 2), 16) / 255,
      Number.parseInt(cleaned.slice(2, 4), 16) / 255,
      Number.parseInt(cleaned.slice(4, 6), 16) / 255,
    ];
  }
  return [0.06, 0.46, 0.43];
}

function resolveTargetPageIndices(
  totalPages: number,
  pageRange?: readonly number[] | string
): Set<number> {
  if (!pageRange) {
    return new Set(Array.from({ length: totalPages }, (_, i) => i));
  }
  if (Array.isArray(pageRange)) {
    const out = new Set<number>();
    for (const num of pageRange) {
      if (num >= 1 && num <= totalPages) out.add(num - 1);
    }
    return out;
  }
  const out = new Set<number>();
  const raw = String(pageRange).trim();
  if (!raw) {
    return new Set(Array.from({ length: totalPages }, (_, i) => i));
  }
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    const m = /^(\d+)\s*-\s*(\d+)$/.exec(trimmed);
    if (m) {
      const a = Math.max(1, Number.parseInt(m[1], 10));
      const b = Math.min(totalPages, Number.parseInt(m[2], 10));
      for (let p = Math.min(a, b); p <= Math.max(a, b); p++) out.add(p - 1);
    } else if (/^\d+$/.test(trimmed)) {
      const p = Number.parseInt(trimmed, 10);
      if (p >= 1 && p <= totalPages) out.add(p - 1);
    }
  }
  return out;
}

async function embedImageAuto(doc: PDFDocument, imageBytes: Uint8Array): Promise<PDFImage> {
  if (
    imageBytes.length >= 4 &&
    imageBytes[0] === 0x89 &&
    imageBytes[1] === 0x50 &&
    imageBytes[2] === 0x4e &&
    imageBytes[3] === 0x47
  ) {
    return doc.embedPng(imageBytes);
  }
  return doc.embedJpg(imageBytes);
}

export interface WatermarkOptions {
  readonly text?: string;
  readonly imageBytes?: Uint8Array;
  readonly opacity?: number;
  readonly angleDeg?: number;
  readonly fontSize?: number;
  readonly color?: string;
  readonly tile?: boolean;
  readonly pageRange?: readonly number[] | string;
}

export async function applyWatermark(
  docBytes: Uint8Array,
  options: WatermarkOptions
): Promise<Uint8Array> {
  const doc = await loadPdfLibDocument(docBytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const targets = resolveTargetPageIndices(pages.length, options.pageRange);

  const opacity = Math.max(0.05, Math.min(1, options.opacity ?? 0.25));
  const angleDeg = options.angleDeg ?? -35;
  const fontSize = options.fontSize ?? 36;
  const [r, g, b] = parseHexColor(options.color ?? '#0F766E');

  let embeddedImg: PDFImage | null = null;
  if (options.imageBytes && options.imageBytes.byteLength > 0) {
    embeddedImg = await embedImageAuto(doc, options.imageBytes);
  }

  const text = (options.text ?? '').trim();
  const needsTamilFont = TAMIL_CHAR_REGEX.test(text);
  const needsUnicodeFont = NON_LATIN1_REGEX.test(text);
  let font: PDFFont | null = null;
  let unicodeFontBytes: Uint8Array | null = null;

  if (text) {
    if (needsTamilFont) {
      unicodeFontBytes = await loadBundledFontBytes('NotoSansTamil-Regular.ttf');
      font = await doc.embedFont(unicodeFontBytes, { subset: false });
    } else if (needsUnicodeFont) {
      unicodeFontBytes = await loadBundledFontBytes('NotoSans-Regular.ttf');
      font = await doc.embedFont(unicodeFontBytes, { subset: false });
    } else {
      font = await doc.embedFont(StandardFonts.HelveticaBold);
    }
  }

  for (let i = 0; i < pages.length; i++) {
    if (!targets.has(i)) continue;
    const page = pages[i];
    const { width, height } = page.getSize();

    if (embeddedImg) {
      const targetW = Math.min(width * 0.45, embeddedImg.width);
      const scale = targetW / Math.max(1, embeddedImg.width);
      const targetH = embeddedImg.height * scale;
      if (options.tile) {
        const stepX = Math.max(targetW + 48, width / 3);
        const stepY = Math.max(targetH + 48, height / 4);
        for (let y = 40; y < height - 20; y += stepY) {
          for (let x = 40; x < width - 20; x += stepX) {
            page.drawImage(embeddedImg, {
              x,
              y,
              width: targetW * 0.5,
              height: targetH * 0.5,
              opacity,
              rotate: degrees(angleDeg),
            });
          }
        }
      } else {
        page.drawImage(embeddedImg, {
          x: (width - targetW) / 2,
          y: (height - targetH) / 2,
          width: targetW,
          height: targetH,
          opacity,
          rotate: degrees(angleDeg),
        });
      }
    }

    if (text && font) {
      if (needsUnicodeFont && unicodeFontBytes && !options.tile) {
        await drawShapedUnicodeText(doc, page, {
          text,
          fontBytes: unicodeFontBytes,
          pdfFont: font,
          x: width * 0.2,
          y: height * 0.5,
          size: fontSize,
          colorRgb: [r, g, b],
        });
      } else if (options.tile) {
        const stepX = Math.max(160, width / 3);
        const stepY = Math.max(140, height / 4);
        for (let y = 70; y < height - 40; y += stepY) {
          for (let x = 50; x < width - 40; x += stepX) {
            if (needsUnicodeFont && unicodeFontBytes) {
              await drawShapedUnicodeText(doc, page, {
                text,
                fontBytes: unicodeFontBytes,
                pdfFont: font,
                x,
                y,
                size: Math.max(14, fontSize * 0.55),
                colorRgb: [r, g, b],
              });
            } else {
              page.drawText(text, {
                x,
                y,
                size: Math.max(14, fontSize * 0.55),
                font,
                color: rgb(r, g, b),
                opacity,
                rotate: degrees(angleDeg),
              });
            }
          }
        }
      } else {
        const textWidth = font.widthOfTextAtSize(text, fontSize);
        page.drawText(text, {
          x: Math.max(24, (width - textWidth) / 2),
          y: height / 2,
          size: fontSize,
          font,
          color: rgb(r, g, b),
          opacity,
          rotate: degrees(angleDeg),
        });
      }
    }
  }

  return doc.save({ useObjectStreams: false });
}

export interface BatesOptions {
  readonly prefix?: string;
  readonly suffix?: string;
  readonly start?: number;
  readonly digits?: number;
}

export interface HeaderFooterBatesOptions {
  readonly headerLeft?: string;
  readonly headerCenter?: string;
  readonly headerRight?: string;
  readonly footerLeft?: string;
  readonly footerCenter?: string;
  readonly footerRight?: string;
  readonly bates?: BatesOptions;
  readonly filename?: string;
  readonly dateText?: string;
  readonly fontSize?: number;
  readonly margin?: number;
  readonly color?: string;
  readonly pageRange?: readonly number[] | string;
}

function formatBatesNumber(bates: BatesOptions | undefined, offset: number): string {
  if (!bates) return '';
  const start = bates.start ?? 1;
  const digits = Math.max(1, bates.digits ?? 6);
  const numStr = String(start + offset).padStart(digits, '0');
  return `${bates.prefix ?? ''}${numStr}${bates.suffix ?? ''}`;
}

function expandHeaderFooterTokens(
  template: string | undefined,
  ctx: {
    page: number;
    total: number;
    dateText: string;
    filename: string;
    bates: string;
  }
): string {
  if (!template) return '';
  return template
    .replace(/\{page\}/g, String(ctx.page))
    .replace(/\{total\}/g, String(ctx.total))
    .replace(/\{date\}/g, ctx.dateText)
    .replace(/\{filename\}/g, ctx.filename)
    .replace(/\{bates\}/g, ctx.bates);
}

export async function applyHeaderFooterBates(
  docBytes: Uint8Array,
  options: HeaderFooterBatesOptions
): Promise<Uint8Array> {
  const doc = await loadPdfLibDocument(docBytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const total = pages.length;
  const targets = resolveTargetPageIndices(total, options.pageRange);

  const fontSize = options.fontSize ?? 9;
  const margin = options.margin ?? 28;
  const [r, g, b] = parseHexColor(options.color ?? '#334155');
  const dateText = options.dateText ?? new Date().toISOString().slice(0, 10);
  const filename = options.filename ?? 'document.pdf';

  const allTemplates = [
    options.headerLeft,
    options.headerCenter,
    options.headerRight,
    options.footerLeft,
    options.footerCenter,
    options.footerRight,
    options.bates?.prefix,
    options.bates?.suffix,
  ]
    .filter(Boolean)
    .join(' ');

  const needsTamil = TAMIL_CHAR_REGEX.test(allTemplates);
  const needsUnicode = NON_LATIN1_REGEX.test(allTemplates);

  let unicodeFontBytes: Uint8Array | null = null;
  let font: PDFFont;
  if (needsTamil) {
    unicodeFontBytes = await loadBundledFontBytes('NotoSansTamil-Regular.ttf');
    font = await doc.embedFont(unicodeFontBytes, { subset: false });
  } else if (needsUnicode) {
    unicodeFontBytes = await loadBundledFontBytes('NotoSans-Regular.ttf');
    font = await doc.embedFont(unicodeFontBytes, { subset: false });
  } else {
    font = await doc.embedFont(StandardFonts.Helvetica);
  }

  let batesCounter = 0;

  for (let i = 0; i < total; i++) {
    if (!targets.has(i)) continue;
    const page = pages[i];
    const { width, height } = page.getSize();
    const batesStr = formatBatesNumber(options.bates, batesCounter++);
    const ctx = { page: i + 1, total, dateText, filename, bates: batesStr };

    // If bates config is provided and no explicit zone references {bates}, place Bates on footerRight by default
    const hasExplicitBatesToken = [
      options.headerLeft,
      options.headerCenter,
      options.headerRight,
      options.footerLeft,
      options.footerCenter,
      options.footerRight,
    ].some((tpl) => tpl?.includes('{bates}'));

    const zones: Array<{ text: string; align: 'left' | 'center' | 'right'; y: number }> = [
      { text: expandHeaderFooterTokens(options.headerLeft, ctx), align: 'left', y: height - margin },
      { text: expandHeaderFooterTokens(options.headerCenter, ctx), align: 'center', y: height - margin },
      { text: expandHeaderFooterTokens(options.headerRight, ctx), align: 'right', y: height - margin },
      { text: expandHeaderFooterTokens(options.footerLeft, ctx), align: 'left', y: margin - fontSize * 0.5 },
      { text: expandHeaderFooterTokens(options.footerCenter, ctx), align: 'center', y: margin - fontSize * 0.5 },
      {
        text:
          expandHeaderFooterTokens(options.footerRight, ctx) ||
          (options.bates && !hasExplicitBatesToken ? batesStr : ''),
        align: 'right',
        y: margin - fontSize * 0.5,
      },
    ];

    for (const z of zones) {
      if (!z.text) continue;
      const textWidth = needsUnicode
        ? z.text.length * fontSize * 0.55
        : font.widthOfTextAtSize(z.text, fontSize);
      const x =
        z.align === 'left'
          ? margin
          : z.align === 'center'
            ? Math.max(margin, (width - textWidth) / 2)
            : Math.max(margin, width - margin - textWidth);

      if (needsUnicode && unicodeFontBytes) {
        await drawShapedUnicodeText(doc, page, {
          text: z.text,
          fontBytes: unicodeFontBytes,
          pdfFont: font,
          x,
          y: z.y,
          size: fontSize,
          colorRgb: [r, g, b],
        });
      } else {
        page.drawText(z.text, {
          x,
          y: z.y,
          size: fontSize,
          font,
          color: rgb(r, g, b),
        });
      }
    }
  }

  return doc.save({ useObjectStreams: false });
}

export const applyHeaderFooter = applyHeaderFooterBates;

export type FlattenMode =
  | 'annotations'
  | 'forms'
  | 'annotations_forms'
  | 'rasterize'
  | 'overlays';

export interface FlattenDocumentOptions {
  readonly mode: FlattenMode;
  readonly dpi?: number;
  readonly rasterizer?: RasterizerAdapter;
}

export async function flattenDocument(
  docBytes: Uint8Array,
  options: FlattenDocumentOptions
): Promise<Uint8Array> {
  if (options.mode === 'rasterize') {
    const dpi = Math.max(72, Math.min(300, options.dpi ?? 150));
    const rasterizer = options.rasterizer ?? createDefaultRasterizer();
    const srcDoc = await loadPdfLibDocument(docBytes, { ignoreEncryption: true });
    const srcPages = srcDoc.getPages();
    const outDoc = await createPdfLibDocument();

    for (let i = 0; i < srcPages.length; i++) {
      const { width, height } = srcPages[i].getSize();
      const rgba = await rasterizer.renderPageToRgba(docBytes, i + 1, dpi);
      const pngBytes = await rasterizer.encodePng(rgba);
      const img = await outDoc.embedPng(pngBytes);
      const page = outDoc.addPage([width, height]);
      page.drawImage(img, { x: 0, y: 0, width, height });
    }

    return outDoc.save({ useObjectStreams: false });
  }

  const doc = await loadPdfLibDocument(docBytes, { ignoreEncryption: true });

  // Flatten AcroForm fields when mode includes forms/annotations_forms/overlays
  if (
    options.mode === 'forms' ||
    options.mode === 'annotations_forms' ||
    options.mode === 'overlays'
  ) {
    try {
      const form = doc.getForm();
      if (form.getFields().length > 0) {
        form.flatten();
      }
    } catch {
      // Ignore if document has no valid AcroForm
    }
    doc.catalog.delete(PDFName.of('AcroForm'));
  }

  // Bake visual indicator / remove interactive annotations when mode includes annotations/annotations_forms/overlays
  if (
    options.mode === 'annotations' ||
    options.mode === 'annotations_forms' ||
    options.mode === 'overlays'
  ) {
    for (const page of doc.getPages()) {
      const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      if (!annots) continue;

      const keptRefs = [];
      for (let i = 0; i < annots.size(); i++) {
        const item = annots.get(i);
        const dict = doc.context.lookupMaybe(item, PDFDict);
        const subtype = dict?.get(PDFName.of('Subtype'))?.toString();
        // Preserve Link annotations only in pure 'forms' mode; in annotation-flatten modes bake/strip non-link or all annots
        if (options.mode === 'annotations' && subtype === '/Link') {
          keptRefs.push(item);
          continue;
        }
        // If annotation has /Rect and /C color, draw simple flattened mark onto page if it's a markup
        const rectArr = dict?.lookupMaybe(PDFName.of('Rect'), PDFArray);
        if (rectArr && rectArr.size() >= 4 && subtype !== '/Widget' && subtype !== '/Link') {
          const x0 = Number(rectArr.get(0).toString()) || 0;
          const y0 = Number(rectArr.get(1).toString()) || 0;
          const x1 = Number(rectArr.get(2).toString()) || 0;
          const y1 = Number(rectArr.get(3).toString()) || 0;
          const w = Math.abs(x1 - x0);
          const h = Math.abs(y1 - y0);
          if (w > 0 && h > 0) {
            page.drawRectangle({
              x: Math.min(x0, x1),
              y: Math.min(y0, y1),
              width: w,
              height: h,
              borderColor: rgb(0.06, 0.46, 0.43),
              borderWidth: 0.75,
              opacity: 0.25,
            });
          }
        }
      }

      if (keptRefs.length > 0) {
        page.node.set(PDFName.of('Annots'), doc.context.obj(keptRefs));
      } else {
        page.node.delete(PDFName.of('Annots'));
      }
    }
  }

  return doc.save({ useObjectStreams: false });
}
