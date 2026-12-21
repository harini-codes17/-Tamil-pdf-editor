import { loadPdfLibDocument } from '@chuvadi/pdf-engine-adapters';
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFStream,
} from 'pdf-lib';
import { regenerateAllFormAppearances } from './appearance';
import type { FlattenFormResult } from './types';

function resolveNormalAppearanceStream(
  doc: Awaited<ReturnType<typeof loadPdfLibDocument>>,
  widgetDict: PDFDict
): { ref?: PDFRef; stream: PDFStream } | undefined {
  const apDict = widgetDict.lookupMaybe(PDFName.of('AP'), PDFDict);
  if (!apDict) return undefined;
  const nEntry = apDict.get(PDFName.of('N'));
  if (!nEntry) return undefined;
  const resolvedN = nEntry instanceof PDFRef ? doc.context.lookup(nEntry) : nEntry;

  if (resolvedN instanceof PDFStream) {
    return { ref: nEntry instanceof PDFRef ? nEntry : undefined, stream: resolvedN };
  }

  if (resolvedN instanceof PDFDict) {
    const asObj = widgetDict.get(PDFName.of('AS'));
    let stateName = asObj instanceof PDFName ? asObj.decodeText() : undefined;
    if (!stateName) {
      const parentRef = widgetDict.get(PDFName.of('Parent'));
      const parentDict =
        parentRef instanceof PDFRef ? doc.context.lookupMaybe(parentRef, PDFDict) : undefined;
      const vObj = widgetDict.get(PDFName.of('V')) ?? parentDict?.get(PDFName.of('V'));
      if (vObj instanceof PDFName) {
        stateName = vObj.decodeText();
      }
    }
    const candidate =
      (stateName ? resolvedN.get(PDFName.of(stateName)) : undefined) ??
      resolvedN.get(PDFName.of('Off'));
    if (candidate instanceof PDFRef) {
      const stream = doc.context.lookup(candidate);
      return stream instanceof PDFStream ? { ref: candidate, stream } : undefined;
    }
    if (candidate instanceof PDFStream) {
      return { stream: candidate };
    }
  }
  return undefined;
}

function getDictNumberArray(dict: PDFDict, key: string): number[] | undefined {
  const arr = dict.lookupMaybe(PDFName.of(key), PDFArray);
  if (!arr) return undefined;
  const out: number[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const item = arr.get(i);
    if (item instanceof PDFNumber) out.push(item.asNumber());
  }
  return out;
}

/**
 * Flattens all AcroForm widgets by regenerating missing appearances, baking `/AP /N`
 * Form XObjects into page content streams, stripping `/Subtype /Widget` annotations,
 * and removing `/AcroForm` from the catalog.
 */
export async function flattenForm(docBytes: Uint8Array): Promise<FlattenFormResult> {
  // Ensure every widget has an up-to-date /AP /N stream before baking
  const prepared = await regenerateAllFormAppearances(docBytes);
  const doc = await loadPdfLibDocument(prepared.bytes, { ignoreEncryption: true });
  const pages = doc.getPages();

  let flattenedWidgetCount = 0;
  let xobjSeq = 0;

  for (const page of pages) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) continue;

    const remainingRefs: PDFRef[] = [];
    const drawCommands: string[] = [];

    let resources = page.node.Resources();
    if (!resources) {
      resources = doc.context.obj({});
      page.node.set(PDFName.of('Resources'), resources);
    }
    const xobjRes = resources.lookupMaybe(PDFName.of('XObject'), PDFDict) ?? doc.context.obj({});

    for (let i = 0; i < annots.size(); i++) {
      const entry = annots.get(i);
      const dict =
        entry instanceof PDFRef
          ? doc.context.lookupMaybe(entry, PDFDict)
          : entry instanceof PDFDict
            ? entry
            : undefined;
      if (!dict) continue;

      const subtype = dict.get(PDFName.of('Subtype'));
      if (!(subtype instanceof PDFName && subtype.decodeText() === 'Widget')) {
        if (entry instanceof PDFRef) remainingRefs.push(entry);
        else remainingRefs.push(doc.context.register(dict));
        continue;
      }

      const resolvedAp = resolveNormalAppearanceStream(doc, dict);
      const rect = getDictNumberArray(dict, 'Rect');
      if (resolvedAp && rect && rect.length >= 4) {
        const apStream = resolvedAp.stream;
        const rx0 = Math.min(rect[0], rect[2]);
        const ry0 = Math.min(rect[1], rect[3]);
        const rw = Math.max(1, Math.abs(rect[2] - rect[0]));
        const rh = Math.max(1, Math.abs(rect[3] - rect[1]));

        const bbox = getDictNumberArray(apStream.dict, 'BBox') ?? [0, 0, rw, rh];
        const bx0 = Math.min(bbox[0] ?? 0, bbox[2] ?? rw);
        const by0 = Math.min(bbox[1] ?? 0, bbox[3] ?? rh);
        const bw = Math.max(1, Math.abs((bbox[2] ?? rw) - (bbox[0] ?? 0)));
        const bh = Math.max(1, Math.abs((bbox[3] ?? rh) - (bbox[1] ?? 0)));

        const sx = rw / bw;
        const sy = rh / bh;
        const tx = rx0 - bx0 * sx;
        const ty = ry0 - by0 * sy;

        const apRef = resolvedAp.ref ?? doc.context.register(apStream);

        xobjSeq += 1;
        const xobjName = `ChuvadiFlatForm${xobjSeq}`;
        xobjRes.set(PDFName.of(xobjName), apRef);
        drawCommands.push(
          `q ${sx.toFixed(4)} 0 0 ${sy.toFixed(4)} ${tx.toFixed(3)} ${ty.toFixed(3)} cm /${xobjName} Do Q`
        );
      }

      flattenedWidgetCount += 1;
    }

    if (drawCommands.length > 0) {
      resources.set(PDFName.of('XObject'), xobjRes);
      const streamBytes = new TextEncoder().encode(`${drawCommands.join('\n')}\n`);
      const contentRef = doc.context.register(doc.context.stream(streamBytes));
      const existingContents = page.node.get(PDFName.of('Contents'));
      if (existingContents instanceof PDFArray) {
        existingContents.push(contentRef);
      } else if (existingContents instanceof PDFRef) {
        page.node.set(PDFName.of('Contents'), doc.context.obj([existingContents, contentRef]));
      } else {
        page.node.set(PDFName.of('Contents'), contentRef);
      }
    }

    if (remainingRefs.length > 0) {
      page.node.set(PDFName.of('Annots'), doc.context.obj(remainingRefs));
    } else {
      page.node.delete(PDFName.of('Annots'));
    }
  }

  doc.catalog.delete(PDFName.of('AcroForm'));
  return {
    bytes: await doc.save({ useObjectStreams: false }),
    flattenedWidgetCount,
  };
}
