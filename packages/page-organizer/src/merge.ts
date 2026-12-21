import { createPdfLibDocument, loadPdfLibDocument } from '@chuvadi/pdf-engine-adapters';
import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  type PDFDocument,
  type PDFObject,
} from 'pdf-lib';

export type MergePdfInput = Uint8Array | { readonly bytes: Uint8Array; readonly name?: string };

export interface MergePdfsResult {
  readonly bytes: Uint8Array;
  readonly pageCount: number;
  readonly deduplicatedStreamCount: number;
  readonly renamedFieldCount: number;
  readonly mergedBookmarkCount: number;
}

interface ExtractedOutlineItem {
  readonly title: string;
  readonly pageIndex: number | null;
  readonly top?: number;
  readonly children: ExtractedOutlineItem[];
}

interface ExtractedDest {
  readonly name: string;
  readonly pageIndex: number;
  readonly top?: number;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function readPdfTextValue(obj: PDFObject | undefined): string {
  if (obj instanceof PDFString) return obj.decodeText();
  if (obj instanceof PDFHexString) return obj.decodeText();
  return '';
}

function resolvePageIndexFromDest(
  doc: PDFDocument,
  destObj: PDFObject | undefined,
  pageRefKeyToIndex: ReadonlyMap<string, number>
): { pageIndex: number | null; top?: number } {
  const resolved = destObj instanceof PDFRef ? doc.context.lookup(destObj) : destObj;
  if (!(resolved instanceof PDFArray) || resolved.size() === 0) {
    return { pageIndex: null };
  }
  const first = resolved.get(0);
  if (!(first instanceof PDFRef)) return { pageIndex: null };
  const pageIndex = pageRefKeyToIndex.get(`${first.objectNumber} ${first.generationNumber}`) ?? null;
  if (pageIndex === null) return { pageIndex: null };
  const topObj = resolved.size() > 3 ? resolved.get(3) : undefined;
  const top = topObj instanceof PDFNumber ? topObj.asNumber() : undefined;
  return { pageIndex, top };
}

function extractNamedDestsFromDoc(
  doc: PDFDocument,
  pageRefKeyToIndex: ReadonlyMap<string, number>
): ExtractedDest[] {
  const out: ExtractedDest[] = [];

  // 1. Catalog /Dests dictionary (PDF 1.1)
  const catDests = doc.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict);
  if (catDests) {
    for (const key of catDests.keys()) {
      const name = key.asString().replace(/^\//, '');
      const val = catDests.get(key);
      const resolved = resolvePageIndexFromDest(doc, val, pageRefKeyToIndex);
      if (resolved.pageIndex !== null) {
        out.push({ name, pageIndex: resolved.pageIndex, top: resolved.top });
      }
    }
  }

  // 2. Catalog /Names /Dests name tree (PDF 1.2+)
  const namesDict = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  const destsTree = namesDict?.lookupMaybe(PDFName.of('Dests'), PDFDict);
  if (destsTree) {
    const walkTree = (node: PDFDict) => {
      const namesArr = node.lookupMaybe(PDFName.of('Names'), PDFArray);
      if (namesArr) {
        for (let i = 0; i + 1 < namesArr.size(); i += 2) {
          const k = readPdfTextValue(namesArr.get(i));
          const v = namesArr.get(i + 1);
          const vLookup = v instanceof PDFRef ? doc.context.lookup(v) : v;
          const destTarget =
            vLookup instanceof PDFDict ? vLookup.get(PDFName.of('D')) : vLookup;
          const resolved = resolvePageIndexFromDest(doc, destTarget, pageRefKeyToIndex);
          if (k && resolved.pageIndex !== null) {
            out.push({ name: k, pageIndex: resolved.pageIndex, top: resolved.top });
          }
        }
      }
      const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
      if (kids) {
        for (let i = 0; i < kids.size(); i++) {
          const kidRef = kids.get(i);
          const kidDict = kidRef instanceof PDFRef ? doc.context.lookupMaybe(kidRef, PDFDict) : undefined;
          if (kidDict) walkTree(kidDict);
        }
      }
    };
    walkTree(destsTree);
  }

  return out;
}

function extractOutlinesFromDoc(
  doc: PDFDocument,
  pageRefKeyToIndex: ReadonlyMap<string, number>,
  destMapByName: ReadonlyMap<string, { pageIndex: number; top?: number }>
): ExtractedOutlineItem[] {
  const outlinesDict = doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  if (!outlinesDict) return [];

  const visited = new Set<string>();
  const walkSiblings = (firstRef: PDFObject | undefined): ExtractedOutlineItem[] => {
    const items: ExtractedOutlineItem[] = [];
    let cur = firstRef;

    while (cur instanceof PDFRef) {
      const key = `${cur.objectNumber} ${cur.generationNumber}`;
      if (visited.has(key)) break;
      visited.add(key);

      const dict = doc.context.lookupMaybe(cur, PDFDict);
      if (!dict) break;

      const title = readPdfTextValue(dict.get(PDFName.of('Title'))) || 'Untitled';
      let pageIndex: number | null = null;
      let top: number | undefined;

      const directDest = dict.get(PDFName.of('Dest'));
      const action = dict.lookupMaybe(PDFName.of('A'), PDFDict);
      const rawDest = directDest ?? action?.get(PDFName.of('D'));

      if (rawDest instanceof PDFString || rawDest instanceof PDFHexString || rawDest instanceof PDFName) {
        const destName =
          rawDest instanceof PDFName
            ? rawDest.asString().replace(/^\//, '')
            : readPdfTextValue(rawDest);
        const found = destMapByName.get(destName);
        if (found) {
          pageIndex = found.pageIndex;
          top = found.top;
        }
      } else if (rawDest) {
        const resolved = resolvePageIndexFromDest(doc, rawDest, pageRefKeyToIndex);
        pageIndex = resolved.pageIndex;
        top = resolved.top;
      }

      const children = walkSiblings(dict.get(PDFName.of('First')));
      items.push({ title, pageIndex, top, children });
      cur = dict.get(PDFName.of('Next'));
    }

    return items;
  };

  return walkSiblings(outlinesDict.get(PDFName.of('First')));
}

function writeOutlinesTree(
  doc: PDFDocument,
  items: readonly ExtractedOutlineItem[]
): number {
  if (items.length === 0) return 0;
  const pages = doc.getPages();
  const rootRef = doc.context.nextRef();
  let totalCount = 0;

  const buildLevel = (
    nodes: readonly ExtractedOutlineItem[],
    parentRef: PDFRef
  ): { first: PDFRef; last: PDFRef; visibleCount: number } => {
    const refs = nodes.map(() => doc.context.nextRef());
    let visibleCount = nodes.length;

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const ref = refs[i];
      totalCount += 1;
      const dict = doc.context.obj({
        Title: PDFHexString.fromText(node.title),
        Parent: parentRef,
      }) as PDFDict;

      if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
      if (i < nodes.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);

      if (node.pageIndex !== null && node.pageIndex >= 0 && node.pageIndex < pages.length) {
        const targetPage = pages[node.pageIndex];
        dict.set(
          PDFName.of('Dest'),
          doc.context.obj([
            targetPage.ref,
            PDFName.of('XYZ'),
            0,
            node.top ?? targetPage.getHeight(),
            null,
          ])
        );
      }

      if (node.children.length > 0) {
        const sub = buildLevel(node.children, ref);
        dict.set(PDFName.of('First'), sub.first);
        dict.set(PDFName.of('Last'), sub.last);
        dict.set(PDFName.of('Count'), PDFNumber.of(sub.visibleCount));
        visibleCount += sub.visibleCount;
      }

      doc.context.assign(ref, dict);
    }

    return { first: refs[0], last: refs[refs.length - 1], visibleCount };
  };

  const rootLevel = buildLevel(items, rootRef);
  doc.context.assign(
    rootRef,
    doc.context.obj({
      Type: 'Outlines',
      First: rootLevel.first,
      Last: rootLevel.last,
      Count: rootLevel.visibleCount,
    })
  );
  doc.catalog.set(PDFName.of('Outlines'), rootRef);
  return totalCount;
}

function renameCollidingAcroFormFields(
  srcDoc: PDFDocument,
  docIndex: number,
  seenFieldNames: Set<string>
): number {
  let renamedCount = 0;
  const acroForm = srcDoc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  const visited = new Set<string>();

  const renameFieldDict = (dict: PDFDict) => {
    const tObj = dict.get(PDFName.of('T'));
    const rawName = readPdfTextValue(tObj);
    if (rawName) {
      if (seenFieldNames.has(rawName)) {
        const nextName = `m${docIndex}_${rawName}`;
        dict.set(PDFName.of('T'), PDFHexString.fromText(nextName));
        seenFieldNames.add(nextName);
        renamedCount += 1;
      } else {
        seenFieldNames.add(rawName);
      }
    }
    const kids = dict.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (kids) {
      for (let i = 0; i < kids.size(); i++) {
        const k = kids.get(i);
        if (k instanceof PDFRef) {
          const key = `${k.objectNumber} ${k.generationNumber}`;
          if (visited.has(key)) continue;
          visited.add(key);
          const kDict = srcDoc.context.lookupMaybe(k, PDFDict);
          if (kDict) renameFieldDict(kDict);
        }
      }
    }
  };

  if (acroForm) {
    const fields = acroForm.lookupMaybe(PDFName.of('Fields'), PDFArray);
    if (fields) {
      for (let i = 0; i < fields.size(); i++) {
        const ref = fields.get(i);
        if (ref instanceof PDFRef) {
          const key = `${ref.objectNumber} ${ref.generationNumber}`;
          if (visited.has(key)) continue;
          visited.add(key);
          const fDict = srcDoc.context.lookupMaybe(ref, PDFDict);
          if (fDict) renameFieldDict(fDict);
        }
      }
    }
  }

  // Also scan widget annotations directly in case a field wasn't listed under /AcroForm /Fields
  for (const page of srcDoc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (!(ref instanceof PDFRef)) continue;
      const key = `${ref.objectNumber} ${ref.generationNumber}`;
      if (visited.has(key)) continue;
      visited.add(key);
      const annot = srcDoc.context.lookupMaybe(ref, PDFDict);
      if (!annot) continue;
      const subtype = annot.get(PDFName.of('Subtype'));
      if (subtype instanceof PDFName && subtype.asString() === '/Widget') {
        renameFieldDict(annot);
      }
    }
  }

  return renamedCount;
}

function collectCopiedAcroFormFields(mergedDoc: PDFDocument): void {
  const collectedRefs: PDFRef[] = [];
  const seen = new Set<string>();

  for (const page of mergedDoc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (!(ref instanceof PDFRef)) continue;
      const annot = mergedDoc.context.lookupMaybe(ref, PDFDict);
      if (!annot) continue;
      const subtype = annot.get(PDFName.of('Subtype'));
      if (!(subtype instanceof PDFName) || subtype.asString() !== '/Widget') continue;

      // Walk up /Parent if this widget belongs to a parent field (e.g. radio group)
      let topRef: PDFRef = ref;
      let cur: PDFDict = annot;
      while (true) {
        const parent = cur.get(PDFName.of('Parent'));
        if (!(parent instanceof PDFRef)) break;
        const parentDict = mergedDoc.context.lookupMaybe(parent, PDFDict);
        if (!parentDict) break;
        topRef = parent;
        cur = parentDict;
      }

      const key = `${topRef.objectNumber} ${topRef.generationNumber}`;
      if (!seen.has(key)) {
        seen.add(key);
        collectedRefs.push(topRef);
      }
    }
  }

  if (collectedRefs.length > 0) {
    mergedDoc.catalog.set(
      PDFName.of('AcroForm'),
      mergedDoc.context.obj({
        Fields: collectedRefs,
        NeedAppearances: true,
      })
    );
  }
}

async function deduplicateMergedStreams(mergedDoc: PDFDocument): Promise<number> {
  const canonicalBySignature = new Map<string, PDFRef>();
  const redirectMap = new Map<string, PDFRef>();
  const toDelete: PDFRef[] = [];

  for (const [ref, obj] of mergedDoc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    const typeName = dict.get(PDFName.of('Type'))?.toString() ?? '';
    const subtypeName = dict.get(PDFName.of('Subtype'))?.toString() ?? '';
    // Deduplicate XObjects (Image / Form) and identical content/font streams safely
    const isDeduplicatable =
      subtypeName === '/Image' ||
      subtypeName === '/Form' ||
      typeName === '/XObject' ||
      dict.has(PDFName.of('Length1'));
    if (!isDeduplicatable) continue;

    // Skip streams with nested /SMask or /Resources refs that might vary unless serialized
    const digest = await sha256Hex(obj.getContents());
    const sigParts = [
      typeName,
      subtypeName,
      dict.get(PDFName.of('Width'))?.toString() ?? '',
      dict.get(PDFName.of('Height'))?.toString() ?? '',
      dict.get(PDFName.of('ColorSpace'))?.toString() ?? '',
      dict.get(PDFName.of('BitsPerComponent'))?.toString() ?? '',
      dict.get(PDFName.of('Filter'))?.toString() ?? '',
      dict.get(PDFName.of('BBox'))?.toString() ?? '',
      dict.get(PDFName.of('SMask'))?.toString() ?? '',
      digest,
    ];
    const signature = sigParts.join('|');
    const existing = canonicalBySignature.get(signature);
    if (existing) {
      redirectMap.set(`${ref.objectNumber} ${ref.generationNumber}`, existing);
      toDelete.push(ref);
    } else {
      canonicalBySignature.set(signature, ref);
    }
  }

  if (redirectMap.size === 0) return 0;

  const rewriteDictRefs = (dict: PDFDict) => {
    for (const key of dict.keys()) {
      const val = dict.get(key);
      if (val instanceof PDFRef) {
        const mapped = redirectMap.get(`${val.objectNumber} ${val.generationNumber}`);
        if (mapped) dict.set(key, mapped);
      } else if (val instanceof PDFDict) {
        rewriteDictRefs(val);
      } else if (val instanceof PDFArray) {
        rewriteArrayRefs(val);
      }
    }
  };

  const rewriteArrayRefs = (arr: PDFArray) => {
    for (let i = 0; i < arr.size(); i++) {
      const val = arr.get(i);
      if (val instanceof PDFRef) {
        const mapped = redirectMap.get(`${val.objectNumber} ${val.generationNumber}`);
        if (mapped) arr.set(i, mapped);
      } else if (val instanceof PDFDict) {
        rewriteDictRefs(val);
      } else if (val instanceof PDFArray) {
        rewriteArrayRefs(val);
      }
    }
  };

  for (const [, obj] of mergedDoc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict) {
      rewriteDictRefs(obj);
    } else if (obj instanceof PDFArray) {
      rewriteArrayRefs(obj);
    } else if (obj instanceof PDFRawStream) {
      rewriteDictRefs(obj.dict);
    }
  }

  for (const ref of toDelete) {
    mergedDoc.context.delete(ref);
  }

  return toDelete.length;
}

export async function mergePdfs(inputs: readonly MergePdfInput[]): Promise<MergePdfsResult> {
  if (inputs.length === 0) {
    throw new Error('mergePdfs requires at least one input PDF.');
  }

  const mergedDoc = await createPdfLibDocument();
  const seenFieldNames = new Set<string>();
  const seenDestNames = new Set<string>();
  const allOutlines: ExtractedOutlineItem[] = [];
  const allDests: ExtractedDest[] = [];

  let renamedFieldCount = 0;
  let pageOffset = 0;

  for (let idx = 0; idx < inputs.length; idx++) {
    const item = inputs[idx];
    const bytes = item instanceof Uint8Array ? item : item.bytes;
    const srcDoc = await loadPdfLibDocument(bytes, { ignoreEncryption: true });

    renamedFieldCount += renameCollidingAcroFormFields(srcDoc, idx, seenFieldNames);

    const srcPages = srcDoc.getPages();
    const pageRefKeyToIndex = new Map<string, number>();
    srcPages.forEach((p, i) => {
      pageRefKeyToIndex.set(`${p.ref.objectNumber} ${p.ref.generationNumber}`, i);
    });

    const localDests = extractNamedDestsFromDoc(srcDoc, pageRefKeyToIndex);
    const localDestLookup = new Map<string, { pageIndex: number; top?: number }>();
    for (const d of localDests) {
      localDestLookup.set(d.name, { pageIndex: d.pageIndex, top: d.top });
      const uniqueName = seenDestNames.has(d.name) ? `m${idx}_${d.name}` : d.name;
      seenDestNames.add(uniqueName);
      allDests.push({
        name: uniqueName,
        pageIndex: pageOffset + d.pageIndex,
        top: d.top,
      });
    }

    const localOutlines = extractOutlinesFromDoc(srcDoc, pageRefKeyToIndex, localDestLookup);
    const offsetOutlines = (nodes: readonly ExtractedOutlineItem[]): ExtractedOutlineItem[] =>
      nodes.map((n) => ({
        title: n.title,
        pageIndex: n.pageIndex !== null ? pageOffset + n.pageIndex : null,
        top: n.top,
        children: offsetOutlines(n.children),
      }));
    allOutlines.push(...offsetOutlines(localOutlines));

    const indices = srcPages.map((_, i) => i);
    const copiedPages = await mergedDoc.copyPages(srcDoc, indices);
    for (const cp of copiedPages) {
      mergedDoc.addPage(cp);
    }

    pageOffset += srcPages.length;
  }

  collectCopiedAcroFormFields(mergedDoc);
  const mergedBookmarkCount = writeOutlinesTree(mergedDoc, allOutlines);

  if (allDests.length > 0) {
    const mergedPages = mergedDoc.getPages();
    const namesPairs: (PDFString | PDFArray)[] = [];
    const sortedDests = [...allDests].sort((a, b) => a.name.localeCompare(b.name));
    for (const d of sortedDests) {
      const targetPage = mergedPages[d.pageIndex];
      if (!targetPage) continue;
      namesPairs.push(
        PDFString.of(d.name),
        mergedDoc.context.obj([
          targetPage.ref,
          PDFName.of('XYZ'),
          0,
          d.top ?? targetPage.getHeight(),
          null,
        ]) as PDFArray
      );
    }
    if (namesPairs.length > 0) {
      const destsTreeRef = mergedDoc.context.register(
        mergedDoc.context.obj({
          Names: namesPairs,
        })
      );
      mergedDoc.catalog.set(
        PDFName.of('Names'),
        mergedDoc.context.obj({ Dests: destsTreeRef })
      );
    }
  }

  const deduplicatedStreamCount = await deduplicateMergedStreams(mergedDoc);
  const outBytes = await mergedDoc.save({ useObjectStreams: false });

  return {
    bytes: outBytes,
    pageCount: mergedDoc.getPageCount(),
    deduplicatedStreamCount,
    renamedFieldCount,
    mergedBookmarkCount,
  };
}
