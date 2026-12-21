import type { AnnotationModel, PageModel } from '@chuvadi/document-model';
import {
  loadBundledFontBytes,
  loadPdfLibDocument,
  shapeTextWithHarfBuzz,
} from '@chuvadi/pdf-engine-adapters';
import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  StandardFonts,
  type PDFDocument,
  type PDFFont,
} from 'pdf-lib';
import {
  generateAnnotationAppearanceStream,
  parseHexColorRgb,
  rectToQuadPoints,
} from './appearance';
import type { WriteAnnotationsResult } from './types';

function formatPdfDate(isoOrDate?: string): string {
  const d = isoOrDate ? new Date(isoOrDate) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const yyyy = String(safe.getUTCFullYear()).padStart(4, '0');
  const mm = String(safe.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(safe.getUTCDate()).padStart(2, '0');
  const hh = String(safe.getUTCHours()).padStart(2, '0');
  const mi = String(safe.getUTCMinutes()).padStart(2, '0');
  const ss = String(safe.getUTCSeconds()).padStart(2, '0');
  return `D:${yyyy}${mm}${dd}${hh}${mi}${ss}Z`;
}

function hasNonAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 126) return true;
  }
  return false;
}

function mapStampName(stampText?: string): string {
  const raw = (stampText ?? 'Approved').trim().toLowerCase();
  if (raw.includes('confidential')) return 'Confidential';
  if (raw.includes('draft')) return 'Draft';
  if (raw.includes('final')) return 'Final';
  if (raw.includes('void')) return 'Void';
  if (raw.includes('expired')) return 'Expired';
  if (raw.includes('top secret')) return 'TopSecret';
  return 'Approved';
}

function buildPageIdLookup(pages: readonly PageModel[]): Map<string, number> {
  const map = new Map<string, number>();
  pages.forEach((p, idx) => {
    map.set(p.id, idx);
  });
  return map;
}

function buildAppearanceXObjectRef(
  doc: PDFDocument,
  annot: AnnotationModel,
  latinFont: PDFFont,
  unicodeFontInfo?: { font: PDFFont; bytes: Uint8Array; shapedGlyphHex?: string }
): PDFRef {
  const result = generateAnnotationAppearanceStream(annot, {
    fontResourceName: 'F1',
    extGStateName: 'GS0',
  });

  let streamOps = result.streamOperators;
  let activeFontRef: PDFRef = latinFont.ref;

  if (result.usesFont && result.fontText && hasNonAscii(result.fontText) && unicodeFontInfo) {
    activeFontRef = unicodeFontInfo.font.ref;
    if (unicodeFontInfo.shapedGlyphHex !== undefined) {
      // Replace the literal Tj string with shaped glyph hex for Type0 CID font
      streamOps = streamOps.replace(
        /\([^)]*\)\s+Tj/,
        `<${unicodeFontInfo.shapedGlyphHex}> Tj`
      );
    }
  }

  const resourcesDict = doc.context.obj({});
  if (result.usesFont) {
    resourcesDict.set(PDFName.of('Font'), doc.context.obj({ F1: activeFontRef }));
  }
  if (result.usesOpacity) {
    const opacity = Math.max(0.05, Math.min(1, annot.opacity ?? 1));
    const gsDict = doc.context.obj({
      Type: 'ExtGState',
      ca: opacity,
      CA: opacity,
    });
    if (annot.subtype === 'Highlight') {
      gsDict.set(PDFName.of('BM'), PDFName.of('Multiply'));
    }
    const gsRef = doc.context.register(gsDict);
    resourcesDict.set(PDFName.of('ExtGState'), doc.context.obj({ GS0: gsRef }));
  }

  const apStream = doc.context.flateStream(streamOps, {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [...result.bbox],
    Matrix: [1, 0, 0, 1, 0, 0],
    Resources: resourcesDict,
  });

  return doc.context.register(apStream);
}

/**
 * Writes annotations from `pages` into `pdfBytes`, generating ISO 32000
 * Form XObject `/AP << /N ... >>` appearance streams on every annotation
 * while preserving existing `/Subtype /Widget` form fields on every page.
 */
export async function writeAnnotationsToPdf(
  pdfBytes: Uint8Array,
  pages: readonly PageModel[]
): Promise<WriteAnnotationsResult> {
  const doc = await loadPdfLibDocument(pdfBytes, { ignoreEncryption: true });
  const pdfPages = doc.getPages();
  const latinFont = await doc.embedFont(StandardFonts.Helvetica);

  // Lazily embed NotoSansTamil if any FreeText/Stamp uses non-ASCII text
  let tamilFont: PDFFont | null = null;
  let tamilBytes: Uint8Array | null = null;
  const needsUnicodeFont = pages.some((p) =>
    p.annotations.some(
      (a) =>
        (a.subtype === 'FreeText' || a.subtype === 'Stamp') &&
        hasNonAscii(a.contents ?? a.stampText ?? '')
    )
  );
  if (needsUnicodeFont) {
    try {
      tamilBytes = await loadBundledFontBytes('NotoSansTamil-Regular.ttf');
      tamilFont = await doc.embedFont(tamilBytes, { subset: false });
      await tamilFont.embed();
    } catch {
      tamilFont = null;
      tamilBytes = null;
    }
  }

  const pageIdToIndex = buildPageIdLookup(pages);
  let writtenCount = 0;

  for (let pageIdx = 0; pageIdx < pdfPages.length; pageIdx++) {
    const pdfPage = pdfPages[pageIdx];
    const pageModel = pages[pageIdx];
    if (!pageModel) continue;

    // Preserve existing Widget annotations so AcroForms stay intact
    const preservedRefs: PDFRef[] = [];
    const existingAnnots = pdfPage.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (existingAnnots) {
      for (let i = 0; i < existingAnnots.size(); i++) {
        const entry = existingAnnots.get(i);
        const dict =
          entry instanceof PDFRef
            ? doc.context.lookupMaybe(entry, PDFDict)
            : entry instanceof PDFDict
              ? entry
              : undefined;
        if (!dict) continue;
        const subtype = dict.get(PDFName.of('Subtype'));
        if (subtype instanceof PDFName && subtype.decodeText() === 'Widget') {
          if (entry instanceof PDFRef) {
            preservedRefs.push(entry);
          } else {
            preservedRefs.push(doc.context.register(dict));
          }
        }
      }
    }

    const newAnnotRefs: PDFRef[] = [];
    for (const annot of pageModel.annotations) {
      let unicodeInfo:
        | { font: PDFFont; bytes: Uint8Array; shapedGlyphHex?: string }
        | undefined;
      if (
        tamilFont &&
        tamilBytes &&
        (annot.subtype === 'FreeText' || annot.subtype === 'Stamp')
      ) {
        const txt =
          annot.subtype === 'Stamp'
            ? (annot.stampText ?? annot.contents ?? 'APPROVED').toUpperCase()
            : (annot.contents ?? '');
        if (hasNonAscii(txt)) {
          const shaped = await shapeTextWithHarfBuzz(txt, tamilBytes, 'auto');
          const glyphHex = shaped.glyphs
            .map((g) => g.glyphId.toString(16).padStart(4, '0'))
            .join('');
          unicodeInfo = { font: tamilFont, bytes: tamilBytes, shapedGlyphHex: glyphHex };
        }
      }

      const apRef = buildAppearanceXObjectRef(doc, annot, latinFont, unicodeInfo);
      const [r, g, b] = parseHexColorRgb(annot.color, [0.06, 0.46, 0.43]);
      const rectArr = [
        annot.rect.x,
        annot.rect.y,
        annot.rect.x + Math.max(1, annot.rect.width),
        annot.rect.y + Math.max(1, annot.rect.height),
      ];

      const annotDict = doc.context.obj({
        Type: 'Annot',
        Subtype: annot.subtype,
        Rect: rectArr,
        P: pdfPage.ref,
        F: 4, // Print flag
        C: [r, g, b],
        CA: Math.max(0, Math.min(1, annot.opacity ?? 1)),
        NM: PDFString.of(annot.id),
        M: PDFString.of(formatPdfDate(annot.modifiedAt)),
        AP: { N: apRef },
        BS: { W: Math.max(0, annot.strokeWidth ?? 1.5), S: 'S' },
      }) as PDFDict;

      if (annot.author) {
        annotDict.set(PDFName.of('T'), PDFHexString.fromText(annot.author));
      }
      if (annot.contents !== undefined) {
        annotDict.set(PDFName.of('Contents'), PDFHexString.fromText(annot.contents));
      }
      if (annot.fillColor) {
        const [fr, fg, fb] = parseHexColorRgb(annot.fillColor);
        annotDict.set(PDFName.of('IC'), doc.context.obj([fr, fg, fb]));
      }

      switch (annot.subtype) {
        case 'Highlight':
        case 'Underline':
        case 'Squiggly':
        case 'StrikeOut': {
          const quads =
            annot.quadPoints && annot.quadPoints.length >= 8
              ? [...annot.quadPoints]
              : rectToQuadPoints(annot.rect);
          annotDict.set(PDFName.of('QuadPoints'), doc.context.obj(quads));
          break;
        }

        case 'Ink': {
          const inkList = (annot.inkPaths ?? []).map((path) => {
            const nums: number[] = [];
            for (const pt of path) {
              nums.push(pt.x, pt.y);
            }
            return nums;
          });
          annotDict.set(PDFName.of('InkList'), doc.context.obj(inkList));
          break;
        }

        case 'Line': {
          const x1 = annot.rect.x;
          const y1 = annot.rect.y + annot.rect.height / 2;
          const x2 = annot.rect.x + annot.rect.width;
          const y2 = y1;
          annotDict.set(PDFName.of('L'), doc.context.obj([x1, y1, x2, y2]));
          if (annot.arrowEnd && annot.arrowEnd !== 'none') {
            const endStyle = annot.arrowEnd === 'closed' ? 'ClosedArrow' : 'OpenArrow';
            annotDict.set(
              PDFName.of('LE'),
              doc.context.obj([PDFName.of('None'), PDFName.of(endStyle)])
            );
          }
          break;
        }

        case 'Text': {
          annotDict.set(PDFName.of('Name'), PDFName.of('Comment'));
          annotDict.set(PDFName.of('Open'), doc.context.obj(false));
          annotDict.set(PDFName.of('StateModel'), PDFString.of('Review'));
          annotDict.set(
            PDFName.of('State'),
            PDFString.of(annot.resolved ? 'Accepted' : 'None')
          );
          break;
        }

        case 'Stamp': {
          annotDict.set(PDFName.of('Name'), PDFName.of(mapStampName(annot.stampText)));
          break;
        }

        case 'FreeText': {
          annotDict.set(
            PDFName.of('DA'),
            PDFString.of(`/Helv 11 Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`)
          );
          annotDict.set(PDFName.of('Q'), PDFNumber.of(0));
          break;
        }

        case 'Link': {
          annotDict.set(PDFName.of('Border'), doc.context.obj([0, 0, 0]));
          if (annot.linkTarget?.kind === 'uri') {
            annotDict.set(
              PDFName.of('A'),
              doc.context.obj({
                Type: 'Action',
                S: 'URI',
                URI: PDFString.of(annot.linkTarget.uri),
              })
            );
          } else if (annot.linkTarget?.kind === 'goto') {
            const targetIdx = pageIdToIndex.get(annot.linkTarget.pageId) ?? 0;
            const targetPdfPage = pdfPages[Math.min(pdfPages.length - 1, Math.max(0, targetIdx))];
            if (targetPdfPage) {
              const dest = doc.context.obj([
                targetPdfPage.ref,
                PDFName.of('XYZ'),
                null,
                annot.linkTarget.top ?? null,
                null,
              ]);
              annotDict.set(
                PDFName.of('A'),
                doc.context.obj({
                  Type: 'Action',
                  S: 'GoTo',
                  D: dest,
                })
              );
            }
          }
          break;
        }

        case 'Square':
        case 'Circle':
          break;
      }

      const annotRef = doc.context.register(annotDict);
      newAnnotRefs.push(annotRef);
      writtenCount += 1;
    }

    const combined = [...preservedRefs, ...newAnnotRefs];
    if (combined.length > 0) {
      pdfPage.node.set(PDFName.of('Annots'), doc.context.obj(combined));
    } else {
      pdfPage.node.delete(PDFName.of('Annots'));
    }
  }

  const bytes = await doc.save({ useObjectStreams: false });
  return { bytes, writtenCount };
}
