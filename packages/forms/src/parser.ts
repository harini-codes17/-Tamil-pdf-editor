import type { FormFieldModel, FormFieldType, Rect } from '@chuvadi/document-model';
import { loadPdfLibDocument } from '@chuvadi/pdf-engine-adapters';
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
} from 'pdf-lib';
import type { ParsedAcroFormResult } from './types';

interface InheritedFieldProps {
  readonly ft?: string;
  readonly ff: number;
  readonly vObj?: unknown;
  readonly dvObj?: unknown;
  readonly opt?: string[];
  readonly da?: string;
  readonly q?: number;
  readonly tu?: string;
  readonly maxLen?: number;
}

const FLAG_READ_ONLY = 1 << 0;
const FLAG_REQUIRED = 1 << 1;
const FLAG_RADIO = 1 << 15;
const FLAG_PUSHBUTTON = 1 << 16;
const FLAG_COMBO = 1 << 17;
const FLAG_MULTISELECT = 1 << 21;

function decodePdfText(obj: unknown): string | undefined {
  if (obj instanceof PDFString) return obj.decodeText();
  if (obj instanceof PDFHexString) return obj.decodeText();
  if (obj instanceof PDFName) return obj.decodeText();
  return undefined;
}

function parseDefaultAppearance(da?: string): {
  fontName: string;
  fontSize: number;
  color: string;
} {
  let fontName = 'Helv';
  let fontSize = 11;
  let color = '#000000';
  if (!da) return { fontName, fontSize, color };

  const tfMatch = /\/([^\s]+)\s+([\d.]+)\s+Tf/.exec(da);
  if (tfMatch) {
    fontName = tfMatch[1];
    const sz = Number.parseFloat(tfMatch[2]);
    if (Number.isFinite(sz) && sz > 0) fontSize = sz;
  }

  const rgbMatch = /([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/.exec(da);
  if (rgbMatch) {
    const toHex = (n: string) =>
      Math.max(0, Math.min(255, Math.round(Number.parseFloat(n) * 255)))
        .toString(16)
        .padStart(2, '0');
    color = `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`.toUpperCase();
  } else {
    const gMatch = /([\d.]+)\s+g\b/.exec(da);
    if (gMatch) {
      const v = Math.max(0, Math.min(255, Math.round(Number.parseFloat(gMatch[1]) * 255)))
        .toString(16)
        .padStart(2, '0');
      color = `#${v}${v}${v}`.toUpperCase();
    }
  }

  return { fontName, fontSize, color };
}

function parseOptArray(doc: PDFDocument, rawOpt: unknown): string[] | undefined {
  const arr =
    rawOpt instanceof PDFArray
      ? rawOpt
      : rawOpt instanceof PDFRef
        ? doc.context.lookupMaybe(rawOpt, PDFArray)
        : undefined;
  if (!arr) return undefined;

  const opts: string[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const item = arr.get(i);
    if (item instanceof PDFArray) {
      const displayOrExport = decodePdfText(item.get(1) ?? item.get(0));
      if (displayOrExport !== undefined) opts.push(displayOrExport);
    } else {
      const str = decodePdfText(item);
      if (str !== undefined) opts.push(str);
    }
  }
  return opts;
}

function extractRectFromDict(dict: PDFDict): Rect {
  const rectArr = dict.lookupMaybe(PDFName.of('Rect'), PDFArray);
  if (!rectArr || rectArr.size() < 4) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const n = (idx: number) => {
    const item = rectArr.get(idx);
    return item instanceof PDFNumber ? item.asNumber() : 0;
  };
  const x0 = Math.min(n(0), n(2));
  const y0 = Math.min(n(1), n(3));
  const x1 = Math.max(n(0), n(2));
  const y1 = Math.max(n(1), n(3));
  return {
    x: x0,
    y: y0,
    width: Math.max(0, x1 - x0),
    height: Math.max(0, y1 - y0),
  };
}

function extractExportValueFromWidget(doc: PDFDocument, widgetDict: PDFDict): string | undefined {
  const apDict = widgetDict.lookupMaybe(PDFName.of('AP'), PDFDict);
  const nEntry = apDict?.get(PDFName.of('N'));
  if (!nEntry) return undefined;
  const resolvedN = nEntry instanceof PDFRef ? doc.context.lookup(nEntry) : nEntry;
  const nDict = resolvedN instanceof PDFDict ? resolvedN : undefined;
  if (!nDict) return undefined;
  for (const key of nDict.keys()) {
    const name = key.decodeText();
    if (name !== 'Off') {
      return name;
    }
  }
  return undefined;
}

function mapFieldType(ft: string | undefined, ff: number): FormFieldType {
  if (ft === 'Tx') return 'Tx';
  if (ft === 'Sig') return 'Sig';
  if (ft === 'Ch') {
    return (ff & FLAG_COMBO) !== 0 ? 'ChCombo' : 'ChList';
  }
  if (ft === 'Btn') {
    if ((ff & FLAG_PUSHBUTTON) !== 0) return 'BtnPush';
    if ((ff & FLAG_RADIO) !== 0) return 'BtnRadio';
    return 'BtnCheck';
  }
  return 'Tx';
}

function decodeChoiceOrTextValue(
  doc: PDFDocument,
  rawVal: unknown,
  fieldType: FormFieldType,
  ff: number
): string | boolean | string[] {
  if (rawVal === undefined || rawVal === null) {
    if (fieldType === 'BtnCheck' || fieldType === 'BtnRadio') return false;
    if (fieldType === 'ChList' && (ff & FLAG_MULTISELECT) !== 0) return [];
    return '';
  }

  const resolved = rawVal instanceof PDFRef ? doc.context.lookup(rawVal) : rawVal;

  if (fieldType === 'BtnCheck') {
    const str = decodePdfText(resolved);
    return Boolean(str && str !== 'Off');
  }

  if (fieldType === 'BtnRadio') {
    return decodePdfText(resolved) ?? '';
  }

  if (resolved instanceof PDFArray) {
    const vals: string[] = [];
    for (let i = 0; i < resolved.size(); i++) {
      const txt = decodePdfText(resolved.get(i));
      if (txt !== undefined) vals.push(txt);
    }
    return fieldType === 'ChList' ? vals : (vals[0] ?? '');
  }

  const txt = decodePdfText(resolved) ?? '';
  if (fieldType === 'ChList' && (ff & FLAG_MULTISELECT) !== 0) {
    return txt ? [txt] : [];
  }
  return txt;
}

/**
 * Parses `/Catalog -> /AcroForm` into `FormFieldModel[]` while resolving inherited
 * `/FT`, `/Ff`, `/V`, `/DV`, `/Opt`, `/DA`, `/Q`, `/TU`, and `/AP /N` export values.
 */
export async function parseAcroFormTree(
  input: Uint8Array | PDFDocument
): Promise<ParsedAcroFormResult> {
  const doc =
    input instanceof PDFDocument
      ? input
      : await loadPdfLibDocument(input, { ignoreEncryption: true });

  const acroForm = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  if (!acroForm) {
    return { fields: [], needAppearances: false };
  }

  const needAppObj = acroForm.get(PDFName.of('NeedAppearances'));
  const needAppearances = needAppObj instanceof PDFBool ? needAppObj.asBoolean() : false;
  const rootDa = decodePdfText(acroForm.get(PDFName.of('DA')));
  const rootQObj = acroForm.get(PDFName.of('Q'));
  const rootQ = rootQObj instanceof PDFNumber ? rootQObj.asNumber() : undefined;

  // Build widgetRef -> pageIndex and annot order per page
  const pages = doc.getPages();
  const pageRefToIndex = new Map<string, number>();
  const widgetRefToPageIndex = new Map<string, number>();
  const widgetOrderPerPage = new Map<string, number>();

  pages.forEach((p, idx) => {
    pageRefToIndex.set(p.ref.toString(), idx);
    const annots = p.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (annots) {
      let widgetOrder = 0;
      for (let i = 0; i < annots.size(); i++) {
        const ref = annots.get(i);
        if (ref instanceof PDFRef) {
          widgetRefToPageIndex.set(ref.toString(), idx);
          widgetOrderPerPage.set(ref.toString(), widgetOrder++);
        }
      }
    }
  });

  const fieldsArray = acroForm.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (!fieldsArray) {
    return { fields: [], needAppearances, defaultAppearance: rootDa };
  }

  const parsedFields: FormFieldModel[] = [];
  let seq = 0;

  const walkField = (
    ref: PDFRef | undefined,
    dict: PDFDict,
    parentName: string,
    inherited: InheritedFieldProps
  ): void => {
    const localName = decodePdfText(dict.get(PDFName.of('T')));
    const fullName = localName
      ? parentName
        ? `${parentName}.${localName}`
        : localName
      : parentName;

    const ft = decodePdfText(dict.get(PDFName.of('FT'))) ?? inherited.ft;
    const ffObj = dict.get(PDFName.of('Ff'));
    const ff = ffObj instanceof PDFNumber ? ffObj.asNumber() : inherited.ff;
    const vObj = dict.has(PDFName.of('V')) ? dict.get(PDFName.of('V')) : inherited.vObj;
    const dvObj = dict.has(PDFName.of('DV')) ? dict.get(PDFName.of('DV')) : inherited.dvObj;
    const opt = dict.has(PDFName.of('Opt'))
      ? parseOptArray(doc, dict.get(PDFName.of('Opt')))
      : inherited.opt;
    const da = decodePdfText(dict.get(PDFName.of('DA'))) ?? inherited.da;
    const qObj = dict.get(PDFName.of('Q'));
    const q = qObj instanceof PDFNumber ? qObj.asNumber() : inherited.q;
    const tu = decodePdfText(dict.get(PDFName.of('TU'))) ?? inherited.tu;
    const maxLenObj = dict.get(PDFName.of('MaxLen'));
    const maxLen = maxLenObj instanceof PDFNumber ? maxLenObj.asNumber() : inherited.maxLen;

    const nextInherited: InheritedFieldProps = {
      ft,
      ff,
      vObj,
      dvObj,
      opt,
      da,
      q,
      tu,
      maxLen,
    };

    const kids = dict.lookupMaybe(PDFName.of('Kids'), PDFArray);
    const hasRect = dict.has(PDFName.of('Rect'));

    // If this node has /Kids, check whether kids are child fields or widget annotations
    if (kids && kids.size() > 0) {
      for (let i = 0; i < kids.size(); i++) {
        const kidRef = kids.get(i);
        const kidDict =
          kidRef instanceof PDFRef
            ? doc.context.lookupMaybe(kidRef, PDFDict)
            : kidRef instanceof PDFDict
              ? kidRef
              : undefined;
        if (kidDict) {
          walkField(kidRef instanceof PDFRef ? kidRef : undefined, kidDict, fullName, nextInherited);
        }
      }
      if (!hasRect) {
        return;
      }
    }

    // Leaf widget or merged field+widget
    const fieldType = mapFieldType(ft, ff);
    const pRef = dict.get(PDFName.of('P'));
    let pageIndex = -1;
    if (pRef instanceof PDFRef) {
      pageIndex = pageRefToIndex.get(pRef.toString()) ?? -1;
    }
    if (pageIndex < 0 && ref) {
      pageIndex = widgetRefToPageIndex.get(ref.toString()) ?? -1;
    }
    if (pageIndex < 0) pageIndex = 0;

    const pageId = `page_${pageIndex + 1}`;
    const rect = extractRectFromDict(dict);
    const { fontName, fontSize, color } = parseDefaultAppearance(da);
    const exportValue = extractExportValueFromWidget(doc, dict);
    const decodedV = decodeChoiceOrTextValue(doc, vObj, fieldType, ff);
    const decodedDv =
      dvObj !== undefined ? decodeChoiceOrTextValue(doc, dvObj, fieldType, ff) : undefined;

    seq += 1;
    const rawOrder = ref ? widgetOrderPerPage.get(ref.toString()) : undefined;

    if (fieldType === 'BtnRadio') {
      const resolveRadioOpt = (val: string | undefined): string => {
        if (!val) return '';
        if (opt && /^\d+$/.test(val)) {
          const idx = Number.parseInt(val, 10);
          if (idx >= 0 && idx < opt.length) return opt[idx];
        }
        return val;
      };
      const resolvedExport = resolveRadioOpt(exportValue) || `Option${seq}`;
      const rawGroupVal = typeof decodedV === 'string' ? decodedV : '';
      const groupVal = resolveRadioOpt(rawGroupVal);
      const isSelected = Boolean(
        (exportValue && rawGroupVal && rawGroupVal === exportValue) ||
          (resolvedExport && groupVal && groupVal === resolvedExport)
      );
      parsedFields.push({
        id: ref ? `field_${ref.objectNumber}_${ref.generationNumber}` : `field_${seq}`,
        pageId,
        name: fullName || `radio_${seq}`,
        label: tu,
        fieldType,
        rect,
        value: isSelected,
        defaultValue: typeof decodedDv === 'string' ? resolveRadioOpt(decodedDv) : undefined,
        exportValue: resolvedExport,
        options: opt,
        radioGroupValue: groupVal,
        required: (ff & FLAG_REQUIRED) !== 0,
        readOnly: (ff & FLAG_READ_ONLY) !== 0,
        tabIndex: rawOrder ?? seq - 1,
        fontSize,
        fontName,
        color,
        maxLen,
      });
    } else {
      parsedFields.push({
        id: ref ? `field_${ref.objectNumber}_${ref.generationNumber}` : `field_${seq}`,
        pageId,
        name: fullName || `field_${seq}`,
        label: tu,
        fieldType,
        rect,
        value: decodedV,
        defaultValue: decodedDv,
        exportValue: exportValue ?? (fieldType === 'BtnCheck' ? 'Yes' : undefined),
        options: opt,
        required: (ff & FLAG_REQUIRED) !== 0,
        readOnly: (ff & FLAG_READ_ONLY) !== 0,
        tabIndex: rawOrder ?? seq - 1,
        fontSize,
        fontName,
        color,
        maxLen,
      });
    }
  };

  for (let i = 0; i < fieldsArray.size(); i++) {
    const entry = fieldsArray.get(i);
    const dict =
      entry instanceof PDFRef
        ? doc.context.lookupMaybe(entry, PDFDict)
        : entry instanceof PDFDict
          ? entry
          : undefined;
    if (dict) {
      walkField(entry instanceof PDFRef ? entry : undefined, dict, '', {
        ff: 0,
        da: rootDa,
        q: rootQ,
      });
    }
  }

  // Group radio options onto sibling radio widgets if /Opt wasn't explicitly set
  const radioOptionsByName = new Map<string, string[]>();
  for (const f of parsedFields) {
    if (f.fieldType === 'BtnRadio' && f.exportValue) {
      const list = radioOptionsByName.get(f.name) ?? [];
      if (!list.includes(f.exportValue)) list.push(f.exportValue);
      radioOptionsByName.set(f.name, list);
    }
  }
  const normalized = parsedFields.map((f) => {
    if (f.fieldType === 'BtnRadio' && (!f.options || f.options.length === 0)) {
      return { ...f, options: radioOptionsByName.get(f.name) };
    }
    return f;
  });

  // Sort within each page by tabIndex and normalize 0..N-1 per page
  const byPage = new Map<string, FormFieldModel[]>();
  for (const f of normalized) {
    const list = byPage.get(f.pageId) ?? [];
    list.push(f);
    byPage.set(f.pageId, list);
  }

  const finalFields: FormFieldModel[] = [];
  for (const pageFields of byPage.values()) {
    pageFields.sort((a, b) => a.tabIndex - b.tabIndex);
    pageFields.forEach((f, idx) => {
      finalFields.push({ ...f, tabIndex: idx });
    });
  }

  return {
    fields: finalFields,
    needAppearances,
    defaultAppearance: rootDa,
  };
}
