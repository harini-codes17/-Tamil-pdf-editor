import type { FormFieldModel, PageModel } from '@chuvadi/document-model';
import { loadPdfLibDocument } from '@chuvadi/pdf-engine-adapters';
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
} from 'pdf-lib';
import { createFontResourceBundle, regenerateFieldAppearance } from './appearance';

function parseHexRgb(hex: string | undefined): [number, number, number] {
  if (!hex) return [0, 0, 0];
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r / 255, g / 255, b / 255];
    }
  }
  return [0, 0, 0];
}

function buildFieldFlags(field: FormFieldModel): number {
  let ff = 0;
  if (field.readOnly) ff |= 1 << 0;
  if (field.required) ff |= 1 << 1;
  if (field.fieldType === 'BtnRadio') ff |= 1 << 15;
  if (field.fieldType === 'BtnPush') ff |= 1 << 16;
  if (field.fieldType === 'ChCombo') ff |= 1 << 17;
  if (field.fieldType === 'ChList' && Array.isArray(field.value)) ff |= 1 << 21;
  return ff;
}

function mapPdfFt(fieldType: FormFieldModel['fieldType']): string {
  switch (fieldType) {
    case 'Tx':
      return 'Tx';
    case 'BtnCheck':
    case 'BtnRadio':
    case 'BtnPush':
      return 'Btn';
    case 'ChCombo':
    case 'ChList':
      return 'Ch';
    case 'Sig':
      return 'Sig';
  }
}

function makeDefaultAppearanceString(field: FormFieldModel): string {
  const [r, g, b] = parseHexRgb(field.color);
  const name = field.fontName || 'Helv';
  const size = field.fontSize || 11;
  return `/${name} ${size} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`;
}

/**
 * Writes `pages[i].formFields` cleanly into `pdfBytes`, regenerating `/AP << /N ... >>`
 * on every field, preserving non-widget annotations, and setting `/Tabs /S` or `/R`.
 */
export async function writeFormFieldsToPdf(
  pdfBytes: Uint8Array,
  pages: readonly PageModel[]
): Promise<{
  readonly bytes: Uint8Array;
  readonly needAppearancesFallback: boolean;
}> {
  const doc = await loadPdfLibDocument(pdfBytes, { ignoreEncryption: true });
  const pdfPages = doc.getPages();
  const allFields = pages.flatMap((p) => p.formFields);
  const bundle = await createFontResourceBundle(doc, allFields);

  const rootFieldRefs: PDFRef[] = [];
  const radioGroups = new Map<
    string,
    {
      sample: FormFieldModel;
      kidRefs: PDFRef[];
      selectedValue: string;
    }
  >();

  let needAppearancesFallback = false;
  let hasSigField = false;

  for (let pageIdx = 0; pageIdx < pdfPages.length; pageIdx++) {
    const pdfPage = pdfPages[pageIdx];
    const pageModel = pages[pageIdx];
    if (!pageModel) continue;

    // Preserve non-Widget annotations on the page
    const nonWidgetRefs: PDFRef[] = [];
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
        if (!(subtype instanceof PDFName && subtype.decodeText() === 'Widget')) {
          nonWidgetRefs.push(entry instanceof PDFRef ? entry : doc.context.register(dict));
        }
      }
    }

    const sortedFields = [...pageModel.formFields].sort((a, b) => a.tabIndex - b.tabIndex);
    const pageWidgetRefs: PDFRef[] = [];

    for (const field of sortedFields) {
      if (field.fieldType === 'Sig') hasSigField = true;
      const rectArr = [
        field.rect.x,
        field.rect.y,
        field.rect.x + Math.max(4, field.rect.width),
        field.rect.y + Math.max(4, field.rect.height),
      ];

      if (field.fieldType === 'BtnRadio') {
        const widgetDict = doc.context.obj({
          Type: 'Annot',
          Subtype: 'Widget',
          Rect: rectArr,
          P: pdfPage.ref,
          F: 4,
        }) as PDFDict;
        const { fallbackNeeded } = await regenerateFieldAppearance(doc, widgetDict, field, bundle);
        if (fallbackNeeded) needAppearancesFallback = true;

        const widgetRef = doc.context.register(widgetDict);
        pageWidgetRefs.push(widgetRef);

        const group = radioGroups.get(field.name) ?? {
          sample: field,
          kidRefs: [],
          selectedValue: field.radioGroupValue ?? '',
        };
        group.kidRefs.push(widgetRef);
        if (field.radioGroupValue) group.selectedValue = field.radioGroupValue;
        else if (field.value === true && field.exportValue) group.selectedValue = field.exportValue;
        radioGroups.set(field.name, group);
        continue;
      }

      const fieldDict = doc.context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: mapPdfFt(field.fieldType),
        T: PDFHexString.fromText(field.name),
        Ff: buildFieldFlags(field),
        Rect: rectArr,
        P: pdfPage.ref,
        F: 4,
        DA: PDFString.of(makeDefaultAppearanceString(field)),
      }) as PDFDict;

      if (field.label) {
        fieldDict.set(PDFName.of('TU'), PDFHexString.fromText(field.label));
      }
      if (field.maxLen !== undefined && field.maxLen > 0) {
        fieldDict.set(PDFName.of('MaxLen'), PDFNumber.of(field.maxLen));
      }
      if (field.options && field.options.length > 0) {
        fieldDict.set(
          PDFName.of('Opt'),
          doc.context.obj(field.options.map((o) => PDFHexString.fromText(o)))
        );
      }

      if (field.fieldType === 'BtnCheck') {
        const onName = field.exportValue || 'Yes';
        const checked = field.value === true || field.value === onName;
        fieldDict.set(PDFName.of('V'), PDFName.of(checked ? onName : 'Off'));
        if (field.defaultValue !== undefined) {
          fieldDict.set(
            PDFName.of('DV'),
            PDFName.of(field.defaultValue === true ? onName : 'Off')
          );
        }
      } else if (field.fieldType === 'ChList' && Array.isArray(field.value)) {
        fieldDict.set(
          PDFName.of('V'),
          doc.context.obj(field.value.map((v) => PDFHexString.fromText(String(v))))
        );
      } else if (field.fieldType !== 'BtnPush' && field.fieldType !== 'Sig') {
        const strVal =
          typeof field.value === 'string'
            ? field.value
            : Array.isArray(field.value)
              ? (field.value[0] ?? '')
              : '';
        fieldDict.set(PDFName.of('V'), PDFHexString.fromText(strVal));
        if (typeof field.defaultValue === 'string') {
          fieldDict.set(PDFName.of('DV'), PDFHexString.fromText(field.defaultValue));
        }
      }

      const { fallbackNeeded } = await regenerateFieldAppearance(doc, fieldDict, field, bundle);
      if (fallbackNeeded) needAppearancesFallback = true;

      const fieldRef = doc.context.register(fieldDict);
      rootFieldRefs.push(fieldRef);
      pageWidgetRefs.push(fieldRef);
    }

    const combined = [...nonWidgetRefs, ...pageWidgetRefs];
    if (combined.length > 0) {
      pdfPage.node.set(PDFName.of('Annots'), doc.context.obj(combined));
    } else {
      pdfPage.node.delete(PDFName.of('Annots'));
    }
    if (pageWidgetRefs.length > 0 && !pdfPage.node.has(PDFName.of('Tabs'))) {
      pdfPage.node.set(PDFName.of('Tabs'), PDFName.of('S'));
    }
  }

  // Create parent field dicts for Radio Groups and link /Parent on kids
  for (const [groupName, group] of radioGroups.entries()) {
    const parentDict = doc.context.obj({
      FT: 'Btn',
      T: PDFHexString.fromText(groupName),
      Ff: buildFieldFlags(group.sample),
      Kids: group.kidRefs,
      DA: PDFString.of(makeDefaultAppearanceString(group.sample)),
    }) as PDFDict;
    if (group.sample.label) {
      parentDict.set(PDFName.of('TU'), PDFHexString.fromText(group.sample.label));
    }
    if (group.selectedValue) {
      parentDict.set(PDFName.of('V'), PDFName.of(group.selectedValue));
    }
    const parentRef = doc.context.register(parentDict);
    for (const kidRef of group.kidRefs) {
      const kidDict = doc.context.lookupMaybe(kidRef, PDFDict);
      kidDict?.set(PDFName.of('Parent'), parentRef);
    }
    rootFieldRefs.push(parentRef);
  }

  if (rootFieldRefs.length > 0) {
    const drFont = doc.context.obj({ Helv: bundle.latinFont.ref });
    if (bundle.tamilFont) {
      drFont.set(PDFName.of('NotoTamil'), bundle.tamilFont.ref);
    }
    const acroDict = doc.context.obj({
      Fields: rootFieldRefs,
      DA: PDFString.of('/Helv 11 Tf 0 g'),
      DR: { Font: drFont },
      NeedAppearances: needAppearancesFallback ? PDFBool.True : PDFBool.False,
    }) as PDFDict;
    if (hasSigField) {
      acroDict.set(PDFName.of('SigFlags'), PDFNumber.of(1));
    }
    const acroRef = doc.context.register(acroDict);
    doc.catalog.set(PDFName.of('AcroForm'), acroRef);
  } else {
    doc.catalog.delete(PDFName.of('AcroForm'));
  }

  return {
    bytes: await doc.save({ useObjectStreams: false }),
    needAppearancesFallback,
  };
}
