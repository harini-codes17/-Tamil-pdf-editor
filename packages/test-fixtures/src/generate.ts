import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPdfLibDocument,
  createStandaloneSubsetTtf,
  drawShapedUnicodeText,
  encodeRgbaToPng,
  loadBundledFontBytes,
  qpdfEncrypt,
} from '@chuvadi/pdf-engine-adapters';
import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  StandardFonts,
  degrees,
  rgb,
  type PDFDocument,
  type PDFPage,
} from 'pdf-lib';

export const FIXTURE_FILENAMES = [
  'large-520p.pdf',
  'mixed-rotated.pdf',
  'tamil-unicode.pdf',
  'tamil-subset-limited.pdf',
  'vector-outline.pdf',
  'encrypted-aes256.pdf',
  'acroform-rich.pdf',
  'images-mixed.pdf',
  'scanned-skewed.pdf',
  'pii-redaction.pdf',
  'compare-a.pdf',
  'compare-b.pdf',
  'tables-convert.pdf',
  'damaged-xref.pdf',
] as const;

export type FixtureFilename = (typeof FIXTURE_FILENAMES)[number];

const FIXED_DATE = new Date('2026-01-15T10:00:00.000Z');

export function getDefaultFixturesDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../generated');
}

function setDeterministicMeta(doc: PDFDocument, title: string): void {
  doc.setTitle(title);
  doc.setAuthor('Chuvadi Studio Test Fixtures');
  doc.setSubject(title);
  doc.setCreator('Chuvadi Studio Fixture Generator');
  doc.setProducer('Chuvadi Studio');
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
}

function addOutlinesTree(
  doc: PDFDocument,
  items: ReadonlyArray<{ title: string; pageIndex: number; children?: ReadonlyArray<{ title: string; pageIndex: number }> }>
): void {
  const pages = doc.getPages();
  const outlineRootRef = doc.context.nextRef();
  const itemRefs: PDFRef[] = [];

  interface BuiltItem {
    ref: PDFRef;
    title: string;
    pageRef: PDFRef;
    children: Array<{ ref: PDFRef; title: string; pageRef: PDFRef }>;
  }

  const built: BuiltItem[] = items.map((item) => {
    const ref = doc.context.nextRef();
    itemRefs.push(ref);
    const pageRef = pages[Math.min(pages.length - 1, Math.max(0, item.pageIndex))].ref;
    const children = (item.children ?? []).map((child) => ({
      ref: doc.context.nextRef(),
      title: child.title,
      pageRef: pages[Math.min(pages.length - 1, Math.max(0, child.pageIndex))].ref,
    }));
    return { ref, title: item.title, pageRef, children };
  });

  const totalTop = built.length;
  for (let i = 0; i < totalTop; i++) {
    const curr = built[i];
    const dict = doc.context.obj({
      Title: PDFHexString.fromText(curr.title),
      Parent: outlineRootRef,
      Dest: [curr.pageRef, PDFName.of('XYZ'), 0, 842, null],
    }) as PDFDict;

    if (i > 0) dict.set(PDFName.of('Prev'), built[i - 1].ref);
    if (i < totalTop - 1) dict.set(PDFName.of('Next'), built[i + 1].ref);
    if (curr.children.length > 0) {
      dict.set(PDFName.of('First'), curr.children[0].ref);
      dict.set(PDFName.of('Last'), curr.children[curr.children.length - 1].ref);
      dict.set(PDFName.of('Count'), PDFNumber.of(curr.children.length));
      for (let c = 0; c < curr.children.length; c++) {
        const ch = curr.children[c];
        const chDict = doc.context.obj({
          Title: PDFHexString.fromText(ch.title),
          Parent: curr.ref,
          Dest: [ch.pageRef, PDFName.of('XYZ'), 0, 842, null],
        }) as PDFDict;
        if (c > 0) chDict.set(PDFName.of('Prev'), curr.children[c - 1].ref);
        if (c < curr.children.length - 1) chDict.set(PDFName.of('Next'), curr.children[c + 1].ref);
        doc.context.assign(ch.ref, chDict);
      }
    }
    doc.context.assign(curr.ref, dict);
  }

  let totalVisible = totalTop;
  for (const b of built) totalVisible += b.children.length;

  const rootDict = doc.context.obj({
    Type: 'Outlines',
    First: built[0].ref,
    Last: built[built.length - 1].ref,
    Count: totalVisible,
  });
  doc.context.assign(outlineRootRef, rootDict);
  doc.catalog.set(PDFName.of('Outlines'), outlineRootRef);
}

function makeSolidRgbaPatch(
  width: number,
  height: number,
  fn: (x: number, y: number) => [number, number, number, number]
): Uint8Array {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fn(x, y);
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  return encodeRgbaToPng({ width, height, data });
}

async function buildLarge520p(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'Large 520-Page Synthetic Fixture');
  const font = await doc.embedFont(StandardFonts.Helvetica);

  for (let i = 1; i <= 520; i++) {
    const page = doc.addPage([595, 842]);
    if (i === 1 || i % 50 === 0 || i === 520) {
      page.drawText(`Chuvadi Studio Large Document - Section Page ${i}`, {
        x: 54,
        y: 780,
        size: 14,
        font,
      });
    } else {
      page.drawText(`Page ${i} body content for virtualization benchmark.`, {
        x: 54,
        y: 780,
        size: 11,
        font,
      });
    }
    page.drawText(`Page ${i} of 520`, { x: 260, y: 28, size: 9, font });
  }

  addOutlinesTree(doc, [
    { title: 'Cover Page', pageIndex: 0 },
    {
      title: 'Part I (Pages 100-250)',
      pageIndex: 99,
      children: [{ title: 'Chapter 250', pageIndex: 249 }],
    },
    { title: 'Part II (Page 400)', pageIndex: 399 },
    { title: 'Appendix (Page 520)', pageIndex: 519 },
  ]);

  return doc.save({ useObjectStreams: true });
}

async function buildMixedRotated(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'Mixed Sizes, Rotations, and Non-Zero CropBox Origins');
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // Page 1: A4 portrait with non-zero MediaBox & CropBox origins
  const p1 = doc.addPage([660, 910]);
  p1.setMediaBox(-30, -20, 660, 910);
  p1.setCropBox(20, 30, 595, 842);
  p1.setRotation(degrees(0));
  p1.drawText('Page 1: A4 Portrait non-zero CropBox (20,30)', { x: 60, y: 780, size: 13, font });

  // Page 2: Letter Landscape rotated 90
  const p2 = doc.addPage([612, 792]);
  p2.setCropBox(12, 18, 588, 756);
  p2.setRotation(degrees(90));
  p2.drawText('Page 2: Rotation 90 CW', { x: 60, y: 700, size: 13, font });

  // Page 3: 180 rotation
  const p3 = doc.addPage([595, 842]);
  p3.setRotation(degrees(180));
  p3.drawText('Page 3: Rotation 180', { x: 60, y: 760, size: 13, font });

  // Page 4: 270 rotation + landscape mediaBox
  const p4 = doc.addPage([792, 612]);
  p4.setRotation(degrees(270));
  p4.drawText('Page 4: Letter Landscape Rotation 270', { x: 60, y: 540, size: 13, font });

  return doc.save({ useObjectStreams: false });
}

async function buildTamilUnicode(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'Tamil Unicode Complex Script Fixture');
  const tamilBytes = await loadBundledFontBytes('NotoSansTamil-Regular.ttf');
  const tamilBoldBytes = await loadBundledFontBytes('NotoSansTamil-Bold.ttf');
  const tamilFont = await doc.embedFont(tamilBytes, { subset: false });
  const tamilBold = await doc.embedFont(tamilBoldBytes, { subset: false });

  const page = doc.addPage([595, 842]);
  await drawShapedUnicodeText(doc, page, {
    text: 'சுவடி ஸ்டுடியோ — தமிழ் யூனிகோட் ஆவணம்',
    fontBytes: tamilBoldBytes,
    pdfFont: tamilBold,
    x: 48,
    y: 770,
    size: 16,
  });
  await drawShapedUnicodeText(doc, page, {
    text: 'வணக்கம் தமிழ்! ஸ்ரீ க்ஷ க்ஷௌ ஞா ழூ றொ.',
    fontBytes: tamilBytes,
    pdfFont: tamilFont,
    x: 48,
    y: 730,
    size: 13,
  });
  await drawShapedUnicodeText(doc, page, {
    text: 'அகர முதல எழுத்தெல்லாம் ஆதி பகவன் முதற்றே உலகு.',
    fontBytes: tamilBytes,
    pdfFont: tamilFont,
    x: 48,
    y: 695,
    size: 12,
  });

  return doc.save({ useObjectStreams: false });
}

async function buildTamilSubsetLimited(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'Tamil Limited Subset Font Fixture');
  const tamilBytes = await loadBundledFontBytes('NotoSansTamil-Regular.ttf');
  // Deliberately subset ONLY vowels 'அ ஆ இ' so editing with 'ஸ்ரீ க்ஷ ழ' triggers fallback notice
  const limitedSubset = createStandaloneSubsetTtf(tamilBytes, 'அ ஆ இ', 'NotoSansTamilSubset');
  const limitedFont = await doc.embedFont(limitedSubset, { subset: false });

  const page = doc.addPage([595, 842]);
  page.drawText('அ ஆ இ', { x: 48, y: 760, size: 16, font: limitedFont });

  return doc.save({ useObjectStreams: false });
}

async function buildVectorOutline(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'Vector Outline Text Fixture (No Text Operators)');
  const page = doc.addPage([595, 842]);

  // Draw geometric vector letterforms ("H I") strictly with PDF vector paths (no Tj/TJ operators)
  page.drawRectangle({ x: 60, y: 680, width: 14, height: 80, color: rgb(0.1, 0.1, 0.15) });
  page.drawRectangle({ x: 106, y: 680, width: 14, height: 80, color: rgb(0.1, 0.1, 0.15) });
  page.drawRectangle({ x: 74, y: 713, width: 32, height: 14, color: rgb(0.1, 0.1, 0.15) });
  page.drawRectangle({ x: 150, y: 680, width: 14, height: 80, color: rgb(0.1, 0.1, 0.15) });
  page.drawSvgPath('M 200 760 L 240 680 L 280 760 Z', {
    x: 0,
    y: 0,
    borderColor: rgb(0.1, 0.1, 0.15),
    borderWidth: 3,
  });

  return doc.save({ useObjectStreams: false });
}

async function buildEncryptedAes256(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'AES-256 Encrypted Fixture');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('Encrypted AES-256 Document Content', { x: 54, y: 760, size: 14, font });
  const plain = await doc.save({ useObjectStreams: false });

  return qpdfEncrypt(plain, {
    userPassword: 'chuvadi-user',
    ownerPassword: 'chuvadi-owner',
    keyBits: 256,
    permissions: {
      print: 'low',
      modify: 'none',
      extract: false,
      accessibility: true,
    },
  });
}

async function buildAcroformRich(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'Rich AcroForm Fixture');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('AcroForm Rich Test Form', { x: 48, y: 790, size: 15, font });

  const form = doc.getForm();
  const fullName = form.createTextField('full_name');
  fullName.setText('Arun Kumar');
  fullName.addToPage(page, { x: 48, y: 730, width: 240, height: 24 });
  fullName.acroField.dict.delete(PDFName.of('DA'));
  for (const w of fullName.acroField.getWidgets()) {
    w.dict.delete(PDFName.of('DA'));
  }
  fullName.acroField.dict.set(PDFName.of('TU'), PDFString.of('Full Name'));

  const agree = form.createCheckBox('agree_terms');
  agree.check();
  agree.addToPage(page, { x: 48, y: 690, width: 18, height: 18 });
  agree.acroField.dict.set(PDFName.of('TU'), PDFString.of('Agree to terms'));

  const plan = form.createRadioGroup('plan_tier');
  plan.addOptionToPage('Standard', page, { x: 48, y: 650, width: 16, height: 16 });
  plan.addOptionToPage('Pro', page, { x: 140, y: 650, width: 16, height: 16 });
  plan.select('Pro');
  plan.acroField.dict.set(PDFName.of('TU'), PDFString.of('Plan Tier'));

  const country = form.createDropdown('country');
  country.addOptions(['India', 'Singapore', 'Canada', 'United Kingdom']);
  country.select('India');
  country.addToPage(page, { x: 48, y: 600, width: 200, height: 24 });
  country.acroField.dict.set(PDFName.of('TU'), PDFString.of('Country'));

  const langs = form.createOptionList('languages');
  langs.addOptions(['Tamil', 'English', 'Malay', 'French']);
  langs.select(['Tamil', 'English']);
  langs.addToPage(page, { x: 48, y: 500, width: 200, height: 70 });
  langs.acroField.dict.set(PDFName.of('TU'), PDFString.of('Languages'));

  const submitBtn = form.createButton('submit_btn');
  submitBtn.addToPage('Submit', page, { x: 48, y: 450, width: 100, height: 28 });
  submitBtn.acroField.dict.set(PDFName.of('TU'), PDFString.of('Submit Form'));

  // Set page tab order to row order (/Tabs /R) and inherited /DA on /AcroForm
  page.node.set(PDFName.of('Tabs'), PDFName.of('R'));
  const acroFormDict = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  if (acroFormDict) {
    acroFormDict.set(PDFName.of('DA'), PDFString.of('/Helv 11 Tf 0 g'));
  }

  form.updateFieldAppearances(font);
  fullName.acroField.dict.delete(PDFName.of('DA'));
  for (const w of fullName.acroField.getWidgets()) {
    w.dict.delete(PDFName.of('DA'));
  }

  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

function appendRawContentStream(doc: PDFDocument, page: PDFPage, contentAscii: string): void {
  const bytes = new TextEncoder().encode(contentAscii);
  const stream = doc.context.stream(bytes);
  const ref = doc.context.register(stream);
  const existing = page.node.get(PDFName.of('Contents'));
  if (existing instanceof PDFArray) {
    existing.push(ref);
  } else if (existing instanceof PDFRef) {
    const arr = doc.context.obj([existing, ref]);
    page.node.set(PDFName.of('Contents'), arr);
  } else {
    page.node.set(PDFName.of('Contents'), ref);
  }
}

async function buildImagesMixed(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'Mixed Image ColorSpaces, SMask, Inline Image, and Rotated CTM');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('Images Mixed ColorSpace & CTM Fixture', { x: 48, y: 800, size: 14, font });

  // 1. Transparent RGBA PNG (produces Image XObject + /SMask)
  const smaskPngBytes = makeSolidRgbaPatch(48, 48, (x, y) => [
    Math.min(255, x * 5),
    120,
    Math.min(255, y * 5),
    x + y < 48 ? 255 : 90,
  ]);
  const smaskImg = await doc.embedPng(smaskPngBytes);
  page.drawImage(smaskImg, { x: 48, y: 680, width: 96, height: 96 });

  // 2. Rotated CTM Image XObject
  page.drawImage(smaskImg, {
    x: 240,
    y: 680,
    width: 80,
    height: 80,
    rotate: degrees(25),
  });

  // 3. Explicit /DeviceGray Image XObject
  const grayPixels = new Uint8Array(32 * 32);
  for (let i = 0; i < grayPixels.length; i++) grayPixels[i] = (i * 7) & 0xff;
  const grayStream = PDFRawStream.of(
    doc.context.obj({
      Type: 'XObject',
      Subtype: 'Image',
      Width: 32,
      Height: 32,
      ColorSpace: 'DeviceGray',
      BitsPerComponent: 8,
      Length: grayPixels.byteLength,
    }),
    grayPixels
  );
  const grayRef = doc.context.register(grayStream);

  // 4. Explicit /DeviceCMYK Image XObject
  const cmykPixels = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i++) {
    cmykPixels[i * 4] = 200;
    cmykPixels[i * 4 + 1] = 40;
    cmykPixels[i * 4 + 2] = 0;
    cmykPixels[i * 4 + 3] = 20;
  }
  const cmykStream = PDFRawStream.of(
    doc.context.obj({
      Type: 'XObject',
      Subtype: 'Image',
      Width: 16,
      Height: 16,
      ColorSpace: 'DeviceCMYK',
      BitsPerComponent: 8,
      Length: cmykPixels.byteLength,
    }),
    cmykPixels
  );
  const cmykRef = doc.context.register(cmykStream);

  let resources = page.node.Resources();
  if (!resources) {
    resources = doc.context.obj({});
    page.node.set(PDFName.of('Resources'), resources);
  }
  const xobjDict = resources.lookupMaybe(PDFName.of('XObject'), PDFDict) ?? doc.context.obj({});
  xobjDict.set(PDFName.of('ImGray'), grayRef);
  xobjDict.set(PDFName.of('ImCmyk'), cmykRef);
  resources.set(PDFName.of('XObject'), xobjDict);

  // Place DeviceGray, DeviceCMYK, and inline BI..ID..EI 4x4 RGB image
  const inlineRgbHex = 'FF0000 00FF00 0000FF FFFF00 00FFFF FF00FF 888888 222222 '.repeat(2).trim();
  const inlineBytes = new Uint8Array(4 * 4 * 3);
  for (let i = 0; i < 16; i++) {
    inlineBytes[i * 3] = (i * 15) & 0xff;
    inlineBytes[i * 3 + 1] = 120;
    inlineBytes[i * 3 + 2] = 200;
  }
  void inlineRgbHex;
  const asciiPart1 =
    'q 80 0 0 80 48 540 cm /ImGray Do Q\n' +
    'q 80 0 0 80 160 540 cm /ImCmyk Do Q\n' +
    'q 64 0 0 64 280 540 cm\nBI /W 4 /H 4 /CS /RGB /BPC 8\nID ';
  const asciiPart2 = '\nEI\nQ\n';
  const enc = new TextEncoder();
  const p1 = enc.encode(asciiPart1);
  const p2 = enc.encode(asciiPart2);
  const combined = new Uint8Array(p1.byteLength + inlineBytes.byteLength + p2.byteLength);
  combined.set(p1, 0);
  combined.set(inlineBytes, p1.byteLength);
  combined.set(p2, p1.byteLength + inlineBytes.byteLength);
  const extraStream = doc.context.stream(combined);
  const extraRef = doc.context.register(extraStream);
  const existingContents = page.node.get(PDFName.of('Contents'));
  if (existingContents instanceof PDFRef) {
    page.node.set(PDFName.of('Contents'), doc.context.obj([existingContents, extraRef]));
  }

  return doc.save({ useObjectStreams: false });
}

async function buildScannedSkewed(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'Scanned 300 DPI Skewed 2.5deg Image-Only PDF');
  const page = doc.addPage([595, 842]);

  // Create a 600x840 raster image simulating 2.5-degree skewed horizontal text baselines
  const w = 600;
  const h = 840;
  const data = new Uint8ClampedArray(w * h * 4);
  data.fill(250);
  const slope = Math.tan((2.5 * Math.PI) / 180);

  for (let line = 0; line < 14; line++) {
    const baseY = 90 + line * 46;
    for (let x = 60; x < 520; x++) {
      // Simulate word gaps every ~52px
      if (x % 52 > 42) continue;
      const yCenter = Math.round(baseY + (x - 60) * slope);
      for (let dy = -4; dy <= 4; dy++) {
        const py = yCenter + dy;
        if (py >= 0 && py < h) {
          const idx = (py * w + x) * 4;
          data[idx] = 28;
          data[idx + 1] = 28;
          data[idx + 2] = 32;
          data[idx + 3] = 255;
        }
      }
    }
  }

  const pngBytes = encodeRgbaToPng({ width: w, height: h, data });
  const img = await doc.embedPng(pngBytes);
  page.drawImage(img, { x: 0, y: 0, width: 595, height: 842 });

  return doc.save({ useObjectStreams: false });
}

async function buildPiiRedaction(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'PII Redaction Fixture - Alice SSN 123-45-6789');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);

  // Standard drawText PII
  page.drawText('Employee: Alice Smith | SSN: 123-45-6789', { x: 50, y: 760, size: 12, font });
  page.drawText('Email: alice@chuvadi.test | Phone: (415) 555-0199', { x: 50, y: 736, size: 12, font });
  page.drawText('Card: 4111-1111-1111-1111', { x: 50, y: 712, size: 12, font });

  // Intersecting image behind PII area
  const bgPng = makeSolidRgbaPatch(64, 32, () => [220, 235, 245, 255]);
  const bgImg = await doc.embedPng(bgPng);
  page.drawImage(bgImg, { x: 48, y: 660, width: 220, height: 32 });

  // Form XObject containing PII
  const xobjBytes = new TextEncoder().encode(
    'BT /F1 11 Tf 50 670 Td (XObject Secret: 987-65-4321) Tj ET\n'
  );
  const xobj = doc.context.stream(xobjBytes, {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 0, 595, 842],
    Resources: { Font: { F1: font.ref } },
  });
  const xobjRef = doc.context.register(xobj);
  let piiResources = page.node.Resources();
  if (!piiResources) {
    piiResources = doc.context.obj({});
    page.node.set(PDFName.of('Resources'), piiResources);
  }
  let existingXObjects = piiResources.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!existingXObjects) {
    existingXObjects = doc.context.obj({});
    piiResources.set(PDFName.of('XObject'), existingXObjects);
  }
  existingXObjects.set(PDFName.of('FmPii'), xobjRef);

  // Content stream using ' and " text-showing operators + Form XObject Do
  appendRawContentStream(
    doc,
    page,
    `BT /F1 11 Tf 14 TL 50 630 Td (Normal Prefix) Tj\n(QuoteOp SSN 123-45-6789) '\n0.5 0.2 (DoubleQuote alice@chuvadi.test) " ET\n/FmPii Do\n`
  );

  // Annotation containing PII
  const annotRef = doc.context.register(
    doc.context.obj({
      Type: 'Annot',
      Subtype: 'Text',
      Rect: [50, 750, 260, 780],
      Contents: PDFString.of('Review SSN 123-45-6789'),
      T: PDFString.of('Reviewer'),
    })
  );
  page.node.set(PDFName.of('Annots'), doc.context.obj([annotRef]));

  // Form field containing PII
  const form = doc.getForm();
  const ssnField = form.createTextField('ssn_value');
  ssnField.setText('123-45-6789');
  ssnField.addToPage(page, { x: 50, y: 560, width: 180, height: 22 });

  // StructTreeRoot with /ActualText and /Alt carrying PII
  const structElemRef = doc.context.register(
    doc.context.obj({
      Type: 'StructElem',
      S: 'P',
      Alt: PDFString.of('Alt PII 123-45-6789'),
      ActualText: PDFString.of('Actual PII alice@chuvadi.test'),
    })
  );
  const structRootRef = doc.context.register(
    doc.context.obj({
      Type: 'StructTreeRoot',
      K: [structElemRef],
    })
  );
  doc.catalog.set(PDFName.of('StructTreeRoot'), structRootRef);

  // Bookmark containing PII
  addOutlinesTree(doc, [{ title: 'Confidential SSN 123-45-6789', pageIndex: 0 }]);

  return doc.save({ useObjectStreams: false });
}

async function buildComparePair(): Promise<{ a: Uint8Array; b: Uint8Array }> {
  const docA = await createPdfLibDocument();
  setDeterministicMeta(docA, 'Compare Baseline A');
  const fontA = await docA.embedFont(StandardFonts.Helvetica);
  const a1 = docA.addPage([595, 842]);
  a1.drawText('Chuvadi Studio Agreement Section One', { x: 50, y: 780, size: 14, font: fontA });
  a1.drawText('Payment terms are net thirty days from invoice date.', { x: 50, y: 740, size: 11, font: fontA });
  a1.drawRectangle({ x: 50, y: 600, width: 100, height: 50, color: rgb(0.1, 0.4, 0.5) });
  const a2 = docA.addPage([595, 842]);
  a2.drawText('Closing Signatures Page', { x: 50, y: 780, size: 14, font: fontA });

  const docB = await createPdfLibDocument();
  setDeterministicMeta(docB, 'Compare Revised B');
  const fontB = await docB.embedFont(StandardFonts.Helvetica);
  const b1 = docB.addPage([595, 842]);
  b1.drawText('Chuvadi Studio Agreement Section One', { x: 50, y: 780, size: 14, font: fontB });
  b1.drawText('Payment terms are net forty five days from invoice date.', { x: 50, y: 740, size: 11, font: fontB });
  b1.drawRectangle({ x: 90, y: 580, width: 100, height: 50, color: rgb(0.1, 0.4, 0.5) });
  // Inserted page with different dimensions (Letter)
  const bInserted = docB.addPage([612, 792]);
  bInserted.drawText('Inserted Addendum Schedule A', { x: 50, y: 730, size: 14, font: fontB });
  const b3 = docB.addPage([595, 842]);
  b3.drawText('Closing Signatures Page', { x: 50, y: 780, size: 14, font: fontB });

  return {
    a: await docA.save({ useObjectStreams: false }),
    b: await docB.save({ useObjectStreams: false }),
  };
}

async function buildTablesConvert(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'Tables & Layout Conversion Fixture');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);

  // Heading + body + bullet list
  page.drawText('1. Quarterly Report', { x: 48, y: 785, size: 18, font: bold });
  page.drawText('This report summarizes regional revenue and conversion metrics.', {
    x: 48,
    y: 758,
    size: 11,
    font: regular,
  });
  page.drawText('- Browser-local processing verified', { x: 64, y: 734, size: 11, font: regular });
  page.drawText('- Zero document upload confirmed', { x: 64, y: 716, size: 11, font: regular });

  // Ruled lattice table
  page.drawText('2. Lattice Table', { x: 48, y: 682, size: 14, font: bold });
  const tx = 48;
  const tyTop = 670;
  const colWidths = [160, 140, 140];
  const rowHeight = 24;
  const rows = [
    ['Region', 'Units', 'Revenue'],
    ['Chennai', '1200', '48000'],
    ['Coimbatore', '850', '34000'],
  ];
  const totalW = colWidths.reduce((a, b) => a + b, 0);
  for (let r = 0; r <= rows.length; r++) {
    const y = tyTop - r * rowHeight;
    page.drawLine({ start: { x: tx, y }, end: { x: tx + totalW, y }, thickness: 1 });
  }
  let curX = tx;
  for (let c = 0; c <= colWidths.length; c++) {
    page.drawLine({
      start: { x: curX, y: tyTop },
      end: { x: curX, y: tyTop - rows.length * rowHeight },
      thickness: 1,
    });
    if (c < colWidths.length) curX += colWidths[c];
  }
  for (let r = 0; r < rows.length; r++) {
    let cx = tx + 6;
    const cy = tyTop - r * rowHeight - 16;
    for (let c = 0; c < rows[r].length; c++) {
      page.drawText(rows[r][c], {
        x: cx,
        y: cy,
        size: 10,
        font: r === 0 ? bold : regular,
      });
      cx += colWidths[c];
    }
  }

  // Whitespace-aligned stream table (no ruling lines)
  page.drawText('3. Stream Table', { x: 48, y: 550, size: 14, font: bold });
  const streamRows = [
    ['Module', 'Owner', 'Status'],
    ['Viewer', 'M1', 'Active'],
    ['Redaction', 'M4', 'Ready'],
  ];
  for (let r = 0; r < streamRows.length; r++) {
    const sy = 526 - r * 20;
    page.drawText(streamRows[r][0], { x: 48, y: sy, size: 10, font: r === 0 ? bold : regular });
    page.drawText(streamRows[r][1], { x: 210, y: sy, size: 10, font: r === 0 ? bold : regular });
    page.drawText(streamRows[r][2], { x: 360, y: sy, size: 10, font: r === 0 ? bold : regular });
  }

  // Embedded image
  const badgePng = makeSolidRgbaPatch(40, 40, (x, y) => [15, 118, 110, x + y > 20 ? 255 : 200]);
  const badge = await doc.embedPng(badgePng);
  page.drawImage(badge, { x: 48, y: 390, width: 60, height: 60 });

  return doc.save({ useObjectStreams: false });
}

async function buildDamagedXref(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  setDeterministicMeta(doc, 'Damaged Xref Repair Fixture');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('Recovered Document Body After Xref Repair', { x: 54, y: 760, size: 14, font });
  const valid = await doc.save({ useObjectStreams: false });

  // Truncate xref/startxref cleanly at ASCII boundary so repair-on-open recovers all objects
  const marker = new TextEncoder().encode('startxref');
  let markerPos = -1;
  for (let i = valid.byteLength - marker.length; i >= 0; i--) {
    let ok = true;
    for (let j = 0; j < marker.length; j++) {
      if (valid[i + j] !== marker[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      markerPos = i;
      break;
    }
  }
  const out = new Uint8Array(markerPos + 24);
  out.set(valid.subarray(0, markerPos), 0);
  out.set(new TextEncoder().encode('startxref\n999999\n%%EOF\n'), markerPos);
  return out;
}

export async function generateAllFixtures(
  outDir: string = getDefaultFixturesDir()
): Promise<Record<FixtureFilename, string>> {
  await mkdir(outDir, { recursive: true });
  const comparePair = await buildComparePair();

  const payloads: Record<FixtureFilename, Uint8Array> = {
    'large-520p.pdf': await buildLarge520p(),
    'mixed-rotated.pdf': await buildMixedRotated(),
    'tamil-unicode.pdf': await buildTamilUnicode(),
    'tamil-subset-limited.pdf': await buildTamilSubsetLimited(),
    'vector-outline.pdf': await buildVectorOutline(),
    'encrypted-aes256.pdf': await buildEncryptedAes256(),
    'acroform-rich.pdf': await buildAcroformRich(),
    'images-mixed.pdf': await buildImagesMixed(),
    'scanned-skewed.pdf': await buildScannedSkewed(),
    'pii-redaction.pdf': await buildPiiRedaction(),
    'compare-a.pdf': comparePair.a,
    'compare-b.pdf': comparePair.b,
    'tables-convert.pdf': await buildTablesConvert(),
    'damaged-xref.pdf': await buildDamagedXref(),
  };

  const written = {} as Record<FixtureFilename, string>;
  for (const name of FIXTURE_FILENAMES) {
    const filePath = path.join(outDir, name);
    await writeFile(filePath, payloads[name]);
    written[name] = filePath;
  }
  return written;
}
