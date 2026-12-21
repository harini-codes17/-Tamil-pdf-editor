import type { Rect } from '@chuvadi/document-model';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRef,
  PDFString,
} from 'pdf-lib';
import { rectsIntersect } from './stream-redactor';

function readPdfTextValue(obj: unknown): string {
  if (obj instanceof PDFString) return obj.decodeText();
  if (obj instanceof PDFHexString) return obj.decodeText();
  return '';
}

function readRectFromDict(dict: PDFDict): Rect | null {
  const arr = dict.lookupMaybe(PDFName.of('Rect'), PDFArray);
  if (!arr || arr.size() < 4) return null;
  const x0 = arr.lookupMaybe(0, PDFNumber)?.asNumber();
  const y0 = arr.lookupMaybe(1, PDFNumber)?.asNumber();
  const x1 = arr.lookupMaybe(2, PDFNumber)?.asNumber();
  const y1 = arr.lookupMaybe(3, PDFNumber)?.asNumber();
  if (x0 === undefined || y0 === undefined || x1 === undefined || y1 === undefined) return null;
  const minX = Math.min(x0, x1);
  const minY = Math.min(y0, y1);
  return {
    x: minX,
    y: minY,
    width: Math.max(0, Math.max(x0, x1) - minX),
    height: Math.max(0, Math.max(y0, y1) - minY),
  };
}

function matchesAnyTarget(
  text: string,
  terms: readonly string[],
  patterns: readonly RegExp[]
): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  for (const term of terms) {
    if (term.length >= 2 && lower.includes(term.toLowerCase())) {
      return true;
    }
  }
  for (const re of patterns) {
    const flags = re.flags.replace('g', '');
    if (new RegExp(re.source, flags).test(text)) {
      return true;
    }
  }
  return false;
}

export function stripIntersectingAnnotationsAndFields(
  doc: PDFDocument,
  rectsByPageIndex: ReadonlyMap<number, readonly Rect[]>,
  terms: readonly string[],
  patterns: readonly RegExp[]
): {
  readonly strippedAnnotations: number;
  readonly strippedFormFields: number;
  readonly capturedTextTargets: string[];
} {
  let strippedAnnotations = 0;
  let strippedFormFields = 0;
  const capturedTextTargets: string[] = [];
  const removedWidgetRefs = new Set<PDFRef>();

  for (const [pageIdx, rects] of rectsByPageIndex.entries()) {
    if (rects.length === 0) continue;
    const page = doc.getPage(pageIdx);
    const annots = page.node.Annots();
    if (!annots) continue;

    const keptRefs: PDFObject[] = [];
    for (let i = 0; i < annots.size(); i++) {
      const rawRef = annots.get(i);
      const dict = rawRef instanceof PDFRef ? doc.context.lookupMaybe(rawRef, PDFDict) : rawRef instanceof PDFDict ? rawRef : undefined;
      if (!dict) {
        keptRefs.push(rawRef);
        continue;
      }

      const annotRect = readRectFromDict(dict);
      const subtype = dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString() ?? '';
      const contentsText = readPdfTextValue(dict.lookup(PDFName.of('Contents')));
      const valueText = readPdfTextValue(dict.lookup(PDFName.of('V')));
      const rcText = readPdfTextValue(dict.lookup(PDFName.of('RC')));

      const intersects = annotRect ? rects.some((r) => rectsIntersect(annotRect, r)) : false;
      const textHit =
        matchesAnyTarget(contentsText, terms, patterns) ||
        matchesAnyTarget(valueText, terms, patterns) ||
        matchesAnyTarget(rcText, terms, patterns);

      if (intersects || textHit) {
        if (contentsText) capturedTextTargets.push(contentsText);
        if (valueText) capturedTextTargets.push(valueText);
        if (subtype === '/Widget') {
          strippedFormFields += 1;
          if (rawRef instanceof PDFRef) removedWidgetRefs.add(rawRef);
        } else {
          strippedAnnotations += 1;
        }
      } else {
        keptRefs.push(rawRef);
      }
    }

    if (keptRefs.length === 0) {
      page.node.delete(PDFName.of('Annots'));
    } else if (keptRefs.length !== annots.size()) {
      page.node.set(PDFName.of('Annots'), doc.context.obj(keptRefs));
    }
  }

  // Also scrub matching fields from /AcroForm /Fields
  const acroForm = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  if (acroForm) {
    const fields = acroForm.lookupMaybe(PDFName.of('Fields'), PDFArray);
    if (fields) {
      const keptFields: PDFObject[] = [];
      for (let i = 0; i < fields.size(); i++) {
        const ref = fields.get(i);
        const fDict = ref instanceof PDFRef ? doc.context.lookupMaybe(ref, PDFDict) : ref instanceof PDFDict ? ref : undefined;
        if (!fDict) {
          keptFields.push(ref);
          continue;
        }
        const val = readPdfTextValue(fDict.lookup(PDFName.of('V')));
        const defVal = readPdfTextValue(fDict.lookup(PDFName.of('DV')));
        const isRemovedWidget = ref instanceof PDFRef && removedWidgetRefs.has(ref);
        const kids = fDict.lookupMaybe(PDFName.of('Kids'), PDFArray);
        let kidRemoved = false;
        if (kids) {
          const keptKids: PDFObject[] = [];
          for (let k = 0; k < kids.size(); k++) {
            const kRef = kids.get(k);
            if (kRef instanceof PDFRef && removedWidgetRefs.has(kRef)) {
              kidRemoved = true;
            } else {
              keptKids.push(kRef);
            }
          }
          if (kidRemoved) {
            fDict.set(PDFName.of('Kids'), doc.context.obj(keptKids));
          }
        }

        const valMatches = matchesAnyTarget(val, terms, patterns) || matchesAnyTarget(defVal, terms, patterns);
        if (isRemovedWidget || valMatches || (kids && (fDict.lookupMaybe(PDFName.of('Kids'), PDFArray)?.size() ?? 0) === 0 && kidRemoved)) {
          if (val) capturedTextTargets.push(val);
          if (defVal) capturedTextTargets.push(defVal);
          fDict.delete(PDFName.of('V'));
          fDict.delete(PDFName.of('DV'));
          fDict.delete(PDFName.of('AP'));
          if (!isRemovedWidget && !valMatches) {
            keptFields.push(ref);
          } else {
            strippedFormFields += 1;
          }
        } else {
          keptFields.push(ref);
        }
      }
      if (keptFields.length === 0) {
        acroForm.set(PDFName.of('Fields'), doc.context.obj([]));
      } else if (keptFields.length !== fields.size()) {
        acroForm.set(PDFName.of('Fields'), doc.context.obj(keptFields));
      }
    }
  }

  return { strippedAnnotations, strippedFormFields, capturedTextTargets };
}

export function stripMatchingBookmarks(
  doc: PDFDocument,
  terms: readonly string[],
  patterns: readonly RegExp[]
): number {
  const outlinesRef = doc.catalog.get(PDFName.of('Outlines'));
  const outlines = outlinesRef instanceof PDFRef ? doc.context.lookupMaybe(outlinesRef, PDFDict) : undefined;
  if (!outlines) return 0;

  let removedCount = 0;

  const pruneSiblings = (parentDict: PDFDict): number => {
    const firstRef = parentDict.get(PDFName.of('First'));
    if (!(firstRef instanceof PDFRef)) return 0;

    const kept: Array<{ ref: PDFRef; dict: PDFDict; visibleChildren: number }> = [];
    const visited = new Set<PDFRef>();
    let currRef: unknown = firstRef;

    while (currRef instanceof PDFRef && !visited.has(currRef)) {
      visited.add(currRef);
      const currDict = doc.context.lookupMaybe(currRef, PDFDict);
      if (!currDict) break;
      const nextRef = currDict.get(PDFName.of('Next'));
      const title = readPdfTextValue(currDict.lookup(PDFName.of('Title')));

      if (matchesAnyTarget(title, terms, patterns)) {
        removedCount += 1;
      } else {
        const childCount = pruneSiblings(currDict);
        kept.push({ ref: currRef, dict: currDict, visibleChildren: childCount });
      }
      currRef = nextRef;
    }

    if (kept.length === 0) {
      parentDict.delete(PDFName.of('First'));
      parentDict.delete(PDFName.of('Last'));
      parentDict.set(PDFName.of('Count'), PDFNumber.of(0));
      return 0;
    }

    let totalVisible = kept.length;
    for (let i = 0; i < kept.length; i++) {
      const node = kept[i];
      if (i > 0) node.dict.set(PDFName.of('Prev'), kept[i - 1].ref);
      else node.dict.delete(PDFName.of('Prev'));

      if (i < kept.length - 1) node.dict.set(PDFName.of('Next'), kept[i + 1].ref);
      else node.dict.delete(PDFName.of('Next'));

      totalVisible += node.visibleChildren;
    }

    parentDict.set(PDFName.of('First'), kept[0].ref);
    parentDict.set(PDFName.of('Last'), kept[kept.length - 1].ref);
    parentDict.set(PDFName.of('Count'), PDFNumber.of(totalVisible));
    return totalVisible;
  };

  const remaining = pruneSiblings(outlines);
  if (remaining === 0) {
    doc.catalog.delete(PDFName.of('Outlines'));
  }

  return removedCount;
}

export function scrubStructTreeRoot(
  doc: PDFDocument,
  terms: readonly string[],
  patterns: readonly RegExp[]
): number {
  const structRoot = doc.catalog.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict);
  if (!structRoot) return 0;

  let scrubbedCount = 0;
  const visited = new Set<PDFRef>();

  const walk = (nodeOrRef: unknown): void => {
    if (nodeOrRef instanceof PDFRef) {
      if (visited.has(nodeOrRef)) return;
      visited.add(nodeOrRef);
      const resolved = doc.context.lookup(nodeOrRef);
      walk(resolved);
      return;
    }
    if (nodeOrRef instanceof PDFArray) {
      for (let i = 0; i < nodeOrRef.size(); i++) {
        walk(nodeOrRef.get(i));
      }
      return;
    }
    if (nodeOrRef instanceof PDFDict) {
      for (const attr of ['ActualText', 'Alt', 'E']) {
        const val = readPdfTextValue(nodeOrRef.lookup(PDFName.of(attr)));
        if (val && (terms.length === 0 || matchesAnyTarget(val, terms, patterns))) {
          nodeOrRef.delete(PDFName.of(attr));
          scrubbedCount += 1;
        }
      }
      const k = nodeOrRef.get(PDFName.of('K'));
      if (k) walk(k);
    }
  };

  walk(structRoot);
  return scrubbedCount;
}

export function sanitizeDocumentMetadata(doc: PDFDocument): void {
  doc.setTitle('');
  doc.setAuthor('');
  doc.setSubject('');
  doc.setKeywords([]);
  doc.setCreator('');
  doc.setProducer('');

  const infoRef = doc.context.trailerInfo.Info;
  if (infoRef instanceof PDFRef) {
    const infoDict = doc.context.lookupMaybe(infoRef, PDFDict);
    if (infoDict) {
      for (const [k] of [...infoDict.entries()]) {
        infoDict.delete(k);
      }
    }
  }

  doc.catalog.delete(PDFName.of('Metadata'));
  doc.catalog.delete(PDFName.of('PieceInfo'));

  for (const page of doc.getPages()) {
    page.node.delete(PDFName.of('Thumb'));
    page.node.delete(PDFName.of('PieceInfo'));
  }
}
