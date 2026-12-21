import type { FormFieldModel } from '@chuvadi/document-model';
import {
  loadBundledFontBytes,
  loadPdfLibDocument,
  shapeTextWithHarfBuzz,
} from '@chuvadi/pdf-engine-adapters';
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
  StandardFonts,
  type PDFFont,
} from 'pdf-lib';
import { parseAcroFormTree } from './parser';
import type { RegenerateAppearancesResult } from './types';

function parseHexRgb(hex: string | undefined, fallback: readonly [number, number, number] = [0, 0, 0]): [number, number, number] {
  if (!hex) return [fallback[0], fallback[1], fallback[2]];
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r / 255, g / 255, b / 255];
    }
  }
  return [fallback[0], fallback[1], fallback[2]];
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(3).replace(/\.?0+$/, '') || '0' : '0';
}

function escapePdfLiteral(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (ch === '\\') out += '\\\\';
    else if (ch === '(') out += '\\(';
    else if (ch === ')') out += '\\)';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (code >= 32 && code <= 126) out += ch;
    else out += ' ';
  }
  return out;
}

function hasNonAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 126) return true;
  }
  return false;
}

export interface FontResourceBundle {
  readonly latinFont: PDFFont;
  readonly tamilFont?: PDFFont | null;
  readonly tamilBytes?: Uint8Array | null;
}

export async function createFontResourceBundle(
  doc: PDFDocument,
  fields: readonly FormFieldModel[]
): Promise<FontResourceBundle> {
  const latinFont = await doc.embedFont(StandardFonts.Helvetica);
  const needsUnicode = fields.some((f) => {
    const textVal =
      typeof f.value === 'string'
        ? f.value
        : Array.isArray(f.value)
          ? f.value.join(' ')
          : '';
    return hasNonAscii(textVal) || hasNonAscii(f.label ?? '') || (f.options ?? []).some(hasNonAscii);
  });

  if (!needsUnicode) {
    return { latinFont, tamilFont: null, tamilBytes: null };
  }

  try {
    const tamilBytes = await loadBundledFontBytes('NotoSansTamil-Regular.ttf');
    const tamilFont = await doc.embedFont(tamilBytes, { subset: false });
    await tamilFont.embed();
    return { latinFont, tamilFont, tamilBytes };
  } catch {
    return { latinFont, tamilFont: null, tamilBytes: null };
  }
}

async function encodeFieldTextCommand(
  text: string,
  bundle: FontResourceBundle
): Promise<{ fontRef: PDFRef; tjOperand: string; usedFallback: boolean }> {
  if (hasNonAscii(text)) {
    if (bundle.tamilFont && bundle.tamilBytes) {
      const shaped = await shapeTextWithHarfBuzz(text, bundle.tamilBytes, 'auto');
      const hex = shaped.glyphs.map((g) => g.glyphId.toString(16).padStart(4, '0')).join('');
      return { fontRef: bundle.tamilFont.ref, tjOperand: `<${hex}>`, usedFallback: false };
    }
    return {
      fontRef: bundle.latinFont.ref,
      tjOperand: `(${escapePdfLiteral(text)})`,
      usedFallback: true,
    };
  }
  return {
    fontRef: bundle.latinFont.ref,
    tjOperand: `(${escapePdfLiteral(text)})`,
    usedFallback: false,
  };
}

function makeFormXObject(
  doc: PDFDocument,
  w: number,
  h: number,
  ops: string,
  fontRef?: PDFRef
): PDFRef {
  const resources = doc.context.obj({});
  if (fontRef) {
    resources.set(PDFName.of('Font'), doc.context.obj({ F1: fontRef }));
  }
  const stream = doc.context.flateStream(ops, {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [0, 0, w, h],
    Matrix: [1, 0, 0, 1, 0, 0],
    Resources: resources,
  });
  return doc.context.register(stream);
}

/**
 * Generates and attaches `/AP << /N ... >>` on the given widget dictionary for `field`.
 * Returns `fallbackNeeded: true` only when glyph rendering had to fall back to `/NeedAppearances`.
 */
export async function regenerateFieldAppearance(
  doc: PDFDocument,
  widgetDict: PDFDict,
  field: FormFieldModel,
  bundle: FontResourceBundle
): Promise<{ readonly fallbackNeeded: boolean }> {
  const w = Math.max(8, field.rect.width);
  const h = Math.max(8, field.rect.height);
  const [tr, tg, tb] = parseHexRgb(field.color, [0.05, 0.05, 0.08]);
  const fontSize = Math.max(6, Math.min(24, field.fontSize || 11));
  let fallbackNeeded = false;

  if (field.fieldType === 'BtnCheck') {
    const onName = field.exportValue || 'Yes';
    const isChecked = field.value === true || field.value === onName;
    const offOps = [
      'q',
      '1 1 1 rg 0.25 0.25 0.3 RG 1 w',
      `0.5 0.5 ${fmt(w - 1)} ${fmt(h - 1)} re B`,
      'Q',
    ].join('\n');
    const onOps = [
      'q',
      '1 1 1 rg 0.06 0.46 0.43 RG 1.2 w',
      `0.5 0.5 ${fmt(w - 1)} ${fmt(h - 1)} re B`,
      '0.06 0.46 0.43 RG 1.8 w 1 J 1 j',
      `${fmt(w * 0.2)} ${fmt(h * 0.5)} m ${fmt(w * 0.42)} ${fmt(h * 0.24)} l ${fmt(w * 0.8)} ${fmt(h * 0.76)} l S`,
      'Q',
    ].join('\n');
    const onRef = makeFormXObject(doc, w, h, onOps);
    const offRef = makeFormXObject(doc, w, h, offOps);
    const nDict = doc.context.obj({});
    nDict.set(PDFName.of(onName), onRef);
    nDict.set(PDFName.of('Off'), offRef);
    widgetDict.set(PDFName.of('AP'), doc.context.obj({ N: nDict }));
    widgetDict.set(PDFName.of('AS'), PDFName.of(isChecked ? onName : 'Off'));
    return { fallbackNeeded };
  }

  if (field.fieldType === 'BtnRadio') {
    const onName = field.exportValue || 'Choice1';
    const isSelected =
      field.value === true ||
      (field.radioGroupValue !== undefined && field.radioGroupValue === onName);
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.max(3, Math.min(w, h) / 2 - 1);
    const k = 0.5522847498;
    const circlePath = (radius: number) => {
      const o = radius * k;
      return [
        `${fmt(cx + radius)} ${fmt(cy)} m`,
        `${fmt(cx + radius)} ${fmt(cy + o)} ${fmt(cx + o)} ${fmt(cy + radius)} ${fmt(cx)} ${fmt(cy + radius)} c`,
        `${fmt(cx - o)} ${fmt(cy + radius)} ${fmt(cx - radius)} ${fmt(cy + o)} ${fmt(cx - radius)} ${fmt(cy)} c`,
        `${fmt(cx - radius)} ${fmt(cy - o)} ${fmt(cx - o)} ${fmt(cy - radius)} ${fmt(cx)} ${fmt(cy - radius)} c`,
        `${fmt(cx + o)} ${fmt(cy - radius)} ${fmt(cx + radius)} ${fmt(cy - o)} ${fmt(cx + radius)} ${fmt(cy)} c`,
      ].join('\n');
    };
    const offOps = ['q', '1 1 1 rg 0.3 0.3 0.35 RG 1 w', circlePath(r), 'B', 'Q'].join('\n');
    const onOps = [
      'q',
      '1 1 1 rg 0.06 0.46 0.43 RG 1.2 w',
      circlePath(r),
      'B',
      '0.06 0.46 0.43 rg',
      circlePath(r * 0.52),
      'f',
      'Q',
    ].join('\n');
    const onRef = makeFormXObject(doc, w, h, onOps);
    const offRef = makeFormXObject(doc, w, h, offOps);
    const nDict = doc.context.obj({});
    nDict.set(PDFName.of(onName), onRef);
    nDict.set(PDFName.of('Off'), offRef);
    widgetDict.set(PDFName.of('AP'), doc.context.obj({ N: nDict }));
    widgetDict.set(PDFName.of('AS'), PDFName.of(isSelected ? onName : 'Off'));
    return { fallbackNeeded };
  }

  if (field.fieldType === 'BtnPush') {
    const caption =
      (typeof field.value === 'string' && field.value) ||
      field.label ||
      field.name ||
      'Button';
    const enc = await encodeFieldTextCommand(caption, bundle);
    if (enc.usedFallback) fallbackNeeded = true;
    const ops = [
      'q',
      '0.94 0.96 0.97 rg 0.55 0.62 0.65 RG 1 w',
      `0.5 0.5 ${fmt(w - 1)} ${fmt(h - 1)} re B`,
      'BT',
      `${fmt(tr)} ${fmt(tg)} ${fmt(tb)} rg`,
      `/F1 ${fmt(fontSize)} Tf`,
      `1 0 0 1 8 ${fmt(Math.max(4, (h - fontSize * 0.72) / 2))} Tm`,
      `${enc.tjOperand} Tj`,
      'ET',
      'Q',
    ].join('\n');
    const apRef = makeFormXObject(doc, w, h, ops, enc.fontRef);
    widgetDict.set(PDFName.of('AP'), doc.context.obj({ N: apRef }));
    return { fallbackNeeded };
  }

  if (field.fieldType === 'ChList') {
    const options = field.options ?? [];
    const selectedSet = new Set(
      Array.isArray(field.value)
        ? field.value.map(String)
        : typeof field.value === 'string' && field.value
          ? [field.value]
          : []
    );
    const rowH = Math.max(fontSize + 4, 14);
    const lines: string[] = [
      'q',
      '1 1 1 rg 0.6 0.64 0.68 RG 1 w',
      `0.5 0.5 ${fmt(w - 1)} ${fmt(h - 1)} re B`,
      `1 1 ${fmt(Math.max(1, w - 2))} ${fmt(Math.max(1, h - 2))} re W n`,
    ];
    let activeFontRef = bundle.latinFont.ref;
    for (let idx = 0; idx < options.length; idx++) {
      const opt = options[idx];
      const yTop = h - 2 - idx * rowH;
      const yBottom = yTop - rowH;
      if (yTop < 0) break;
      const enc = await encodeFieldTextCommand(opt, bundle);
      if (enc.usedFallback) fallbackNeeded = true;
      if (enc.fontRef !== bundle.latinFont.ref) activeFontRef = enc.fontRef;
      const selected = selectedSet.has(opt);
      if (selected) {
        lines.push(`0.06 0.46 0.43 rg 1 ${fmt(yBottom)} ${fmt(Math.max(1, w - 2))} ${fmt(rowH)} re f`);
      }
      lines.push('BT');
      lines.push(selected ? '1 1 1 rg' : `${fmt(tr)} ${fmt(tg)} ${fmt(tb)} rg`);
      lines.push(`/F1 ${fmt(Math.min(fontSize, rowH - 3))} Tf`);
      lines.push(`1 0 0 1 5 ${fmt(yBottom + 4)} Tm`);
      lines.push(`${enc.tjOperand} Tj`);
      lines.push('ET');
    }
    lines.push('Q');
    const apRef = makeFormXObject(doc, w, h, lines.join('\n'), activeFontRef);
    widgetDict.set(PDFName.of('AP'), doc.context.obj({ N: apRef }));
    return { fallbackNeeded };
  }

  if (field.fieldType === 'Sig') {
    const label = field.label || 'Signature Field';
    const enc = await encodeFieldTextCommand(label, bundle);
    if (enc.usedFallback) fallbackNeeded = true;
    const ops = [
      'q',
      '0.98 0.99 0.99 rg 0.45 0.55 0.58 RG 1 w [4 2] 0 d',
      `0.5 0.5 ${fmt(w - 1)} ${fmt(h - 1)} re B`,
      'BT',
      '0.35 0.42 0.45 rg',
      `/F1 ${fmt(Math.min(10, fontSize))} Tf`,
      `1 0 0 1 6 ${fmt(Math.max(4, h / 2 - 4))} Tm`,
      `${enc.tjOperand} Tj`,
      'ET',
      'Q',
    ].join('\n');
    const apRef = makeFormXObject(doc, w, h, ops, enc.fontRef);
    widgetDict.set(PDFName.of('AP'), doc.context.obj({ N: apRef }));
    return { fallbackNeeded };
  }

  // 'Tx' and 'ChCombo'
  const textValue =
    typeof field.value === 'string'
      ? field.value
      : Array.isArray(field.value)
        ? (field.value[0] ?? '')
        : '';
  const enc = await encodeFieldTextCommand(textValue, bundle);
  if (enc.usedFallback) fallbackNeeded = true;

  const ops: string[] = [
    'q',
    '1 1 1 rg 0.55 0.6 0.65 RG 1 w',
    `0.5 0.5 ${fmt(w - 1)} ${fmt(h - 1)} re B`,
  ];
  if (field.fieldType === 'ChCombo' && w > 18) {
    ops.push(
      '0.92 0.94 0.96 rg',
      `${fmt(w - 16)} 1 15 ${fmt(Math.max(1, h - 2))} re f`,
      '0.3 0.35 0.4 rg',
      `${fmt(w - 12)} ${fmt(h * 0.58)} m ${fmt(w - 5)} ${fmt(h * 0.58)} l ${fmt(w - 8.5)} ${fmt(h * 0.38)} l h f`
    );
  }
  ops.push(
    '/Tx BMC',
    'q',
    `2 2 ${fmt(Math.max(1, w - (field.fieldType === 'ChCombo' ? 20 : 4)))} ${fmt(Math.max(1, h - 4))} re W n`,
    'BT',
    `${fmt(tr)} ${fmt(tg)} ${fmt(tb)} rg`,
    `/F1 ${fmt(fontSize)} Tf`,
    `1 0 0 1 4 ${fmt(Math.max(3, (h - fontSize * 0.72) / 2))} Tm`,
    `${enc.tjOperand} Tj`,
    'ET',
    'Q',
    'EMC',
    'Q'
  );

  const apRef = makeFormXObject(doc, w, h, ops.join('\n'), enc.fontRef);
  widgetDict.set(PDFName.of('AP'), doc.context.obj({ N: apRef }));
  return { fallbackNeeded };
}

/**
 * Regenerates `/AP << /N ... >>` on every existing AcroForm field in `pdfBytes`,
 * disabling `/NeedAppearances` unless fallback is required.
 */
export async function regenerateAllFormAppearances(
  pdfBytes: Uint8Array
): Promise<RegenerateAppearancesResult> {
  const doc = await loadPdfLibDocument(pdfBytes, { ignoreEncryption: true });
  const parsed = await parseAcroFormTree(doc);
  const acroForm = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  if (!acroForm || parsed.fields.length === 0) {
    return {
      bytes: await doc.save({ useObjectStreams: false }),
      regeneratedCount: 0,
      needAppearancesFallback: false,
    };
  }

  const bundle = await createFontResourceBundle(doc, parsed.fields);
  const fieldById = new Map(parsed.fields.map((f) => [f.id, f]));
  let regeneratedCount = 0;
  let needAppearancesFallback = false;

  const walkAndRegen = async (ref: PDFRef | undefined, dict: PDFDict): Promise<void> => {
    const kids = dict.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (kids && kids.size() > 0 && !dict.has(PDFName.of('Rect'))) {
      for (let i = 0; i < kids.size(); i++) {
        const kidRef = kids.get(i);
        const kidDict =
          kidRef instanceof PDFRef
            ? doc.context.lookupMaybe(kidRef, PDFDict)
            : kidRef instanceof PDFDict
              ? kidRef
              : undefined;
        if (kidDict) {
          await walkAndRegen(kidRef instanceof PDFRef ? kidRef : undefined, kidDict);
        }
      }
      return;
    }

    if (ref) {
      const id = `field_${ref.objectNumber}_${ref.generationNumber}`;
      const model = fieldById.get(id);
      if (model) {
        const { fallbackNeeded } = await regenerateFieldAppearance(doc, dict, model, bundle);
        if (fallbackNeeded) needAppearancesFallback = true;
        regeneratedCount += 1;
      }
    }
  };

  const fieldsArr = acroForm.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (fieldsArr) {
    for (let i = 0; i < fieldsArr.size(); i++) {
      const entry = fieldsArr.get(i);
      const dict =
        entry instanceof PDFRef
          ? doc.context.lookupMaybe(entry, PDFDict)
          : entry instanceof PDFDict
            ? entry
            : undefined;
      if (dict) {
        await walkAndRegen(entry instanceof PDFRef ? entry : undefined, dict);
      }
    }
  }

  // Ensure /DR /Font includes Helv and F1
  let dr = acroForm.lookupMaybe(PDFName.of('DR'), PDFDict);
  if (!dr) {
    dr = doc.context.obj({});
    acroForm.set(PDFName.of('DR'), dr);
  }
  const drFont = dr.lookupMaybe(PDFName.of('Font'), PDFDict) ?? doc.context.obj({});
  drFont.set(PDFName.of('Helv'), bundle.latinFont.ref);
  if (bundle.tamilFont) {
    drFont.set(PDFName.of('NotoTamil'), bundle.tamilFont.ref);
  }
  dr.set(PDFName.of('Font'), drFont);

  if (needAppearancesFallback) {
    acroForm.set(PDFName.of('NeedAppearances'), PDFBool.True);
  } else {
    acroForm.set(PDFName.of('NeedAppearances'), PDFBool.False);
  }

  return {
    bytes: await doc.save({ useObjectStreams: false }),
    regeneratedCount,
    needAppearancesFallback,
  };
}
