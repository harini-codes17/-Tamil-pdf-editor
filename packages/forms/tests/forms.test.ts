import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CommandHistory } from '@chuvadi/commands';
import { createDocumentModel, createEmptyPageModel } from '@chuvadi/document-model';
import {
  loadPdfLibDocument,
  openPdfjsDocument,
  qpdfCheck,
} from '@chuvadi/pdf-engine-adapters';
import { getDefaultFixturesDir } from '@chuvadi/test-fixtures';
import { PDFDict, PDFName } from 'pdf-lib';
import {
  createFormFieldCommand,
  deleteFormFieldCommand,
  exportFormData,
  flattenForm,
  importFormData,
  parseAcroFormTree,
  parseFdfPayload,
  regenerateAllFormAppearances,
  reorderFormTabOrderCommand,
  serializeFdfString,
  setFieldValueCommand,
  updateFormFieldPropsCommand,
  writeFormFieldsToPdf,
} from '../src/index';

describe('@chuvadi/forms', () => {
  it('parses acroform-rich.pdf with inherited /DA, /FT, /TU, exportValue, and all field types', async () => {
    const acroPath = path.join(getDefaultFixturesDir(), 'acroform-rich.pdf');
    const acroBytes = new Uint8Array(await readFile(acroPath));
    const parsed = await parseAcroFormTree(acroBytes);

    expect(parsed.defaultAppearance).toBe('/Helv 11 Tf 0 g');
    const fullName = parsed.fields.find((f) => f.name === 'full_name');
    expect(fullName?.fieldType).toBe('Tx');
    expect(fullName?.value).toBe('Arun Kumar');
    expect(fullName?.label).toBe('Full Name');
    expect(fullName?.fontName).toBe('Helv');
    expect(fullName?.fontSize).toBe(11);

    const agree = parsed.fields.find((f) => f.name === 'agree_terms');
    expect(agree?.fieldType).toBe('BtnCheck');
    expect(agree?.value).toBe(true);
    expect(agree?.exportValue).toBeTruthy();

    const radios = parsed.fields.filter((f) => f.name === 'plan_tier');
    expect(radios).toHaveLength(2);
    expect(radios.every((r) => r.fieldType === 'BtnRadio')).toBe(true);
    expect(radios.find((r) => r.exportValue === 'Pro')?.value).toBe(true);
    expect(radios.find((r) => r.exportValue === 'Standard')?.value).toBe(false);
    expect(radios[0].label).toBe('Plan Tier');

    const country = parsed.fields.find((f) => f.name === 'country');
    expect(country?.fieldType).toBe('ChCombo');
    expect(country?.options).toEqual(['India', 'Singapore', 'Canada', 'United Kingdom']);
    expect(country?.value).toBe('India');

    const langs = parsed.fields.find((f) => f.name === 'languages');
    expect(langs?.fieldType).toBe('ChList');
    expect(langs?.value).toEqual(['Tamil', 'English']);

    const submit = parsed.fields.find((f) => f.name === 'submit_btn');
    expect(submit?.fieldType).toBe('BtnPush');
    expect(submit?.label).toBe('Submit Form');
  });

  it('executes form commands, creates all 7 field types, reorders tab order, writes /AP /N, and passes qpdf + pdfjs', async () => {
    const acroPath = path.join(getDefaultFixturesDir(), 'acroform-rich.pdf');
    const acroBytes = new Uint8Array(await readFile(acroPath));
    const parsed = await parseAcroFormTree(acroBytes);

    const page1 = {
      ...createEmptyPageModel({ id: 'page_1', pageNumber: 1 }),
      formFields: parsed.fields,
    };
    const doc = createDocumentModel({
      docId: 'form_doc_1',
      filename: 'acroform-rich.pdf',
      workingBytes: acroBytes,
      pages: [page1],
    });
    const history = new CommandHistory(doc);

    // Update existing text field & switch radio selection
    const fullNameField = parsed.fields.find((f) => f.name === 'full_name')!;
    const stdRadio = parsed.fields.find(
      (f) => f.name === 'plan_tier' && f.exportValue === 'Standard'
    )!;
    await history.execute(setFieldValueCommand(fullNameField.id, 'Meenakshi Sundaram'));
    await history.execute(setFieldValueCommand(stdRadio.id, 'Standard'));
    expect(
      history.getDocument().pages[0].formFields.find((f) => f.exportValue === 'Standard')?.value
    ).toBe(true);
    expect(
      history.getDocument().pages[0].formFields.find((f) => f.exportValue === 'Pro')?.value
    ).toBe(false);

    // Create a Sig field & update properties
    await history.execute(
      createFormFieldCommand({
        id: 'sig_field_1',
        pageId: 'page_1',
        name: 'applicant_sig',
        label: 'Applicant Signature',
        fieldType: 'Sig',
        rect: { x: 320, y: 450, width: 180, height: 48 },
      })
    );
    await history.execute(
      updateFormFieldPropsCommand('sig_field_1', { required: true, label: 'Authorized Signature' })
    );
    expect(
      history.getDocument().pages[0].formFields.find((f) => f.id === 'sig_field_1')?.required
    ).toBe(true);

    // Reorder tab order (move sig_field_1 first)
    const allIds = history.getDocument().pages[0].formFields.map((f) => f.id);
    const reorderedIds = ['sig_field_1', ...allIds.filter((id) => id !== 'sig_field_1')];
    await history.execute(reorderFormTabOrderCommand('page_1', reorderedIds));
    expect(history.getDocument().pages[0].formFields[0].id).toBe('sig_field_1');
    expect(history.getDocument().pages[0].formFields[0].tabIndex).toBe(0);

    // Delete & undo delete
    await history.execute(deleteFormFieldCommand('sig_field_1'));
    expect(
      history.getDocument().pages[0].formFields.find((f) => f.id === 'sig_field_1')
    ).toBeUndefined();
    await history.undo();
    expect(
      history.getDocument().pages[0].formFields.find((f) => f.id === 'sig_field_1')
    ).toBeDefined();

    // Write back to PDF and verify
    const { bytes, needAppearancesFallback } = await writeFormFieldsToPdf(
      history.getDocument().workingBytes,
      history.getDocument().pages
    );
    expect(needAppearancesFallback).toBe(false);

    const check = await qpdfCheck(bytes);
    expect(check.exitCode, check.stderr).toBe(0);

    const reParsed = await parseAcroFormTree(bytes);
    expect(reParsed.needAppearances).toBe(false);
    expect(reParsed.fields.find((f) => f.name === 'full_name')?.value).toBe('Meenakshi Sundaram');
    expect(reParsed.fields.find((f) => f.name === 'applicant_sig')?.fieldType).toBe('Sig');

    const pdfjsDoc = await openPdfjsDocument(bytes);
    try {
      const p1 = await pdfjsDoc.getPage(1);
      const annots = await p1.getAnnotations();
      const widgets = annots.filter((a) => a.subtype === 'Widget');
      expect(widgets.length).toBeGreaterThanOrEqual(7);
      for (const w of widgets) {
        expect(w.hasAppearance).toBe(true);
      }
      p1.cleanup();
    } finally {
      await pdfjsDoc.destroy();
    }
  });

  it('round-trips Tamil UTF-16BE (FE FF) and PDFDocEncoding form values via FDF & JSON', async () => {
    const acroPath = path.join(getDefaultFixturesDir(), 'acroform-rich.pdf');
    const acroBytes = new Uint8Array(await readFile(acroPath));
    const parsed = await parseAcroFormTree(acroBytes);

    const tamilText = 'சுவடி ஸ்டுடியோ — தமிழ் படிவம்';
    const pdfDocText = '€250 — “Approved”';
    const fdfBytes = serializeFdfString(tamilText);
    expect(new TextDecoder().decode(fdfBytes).startsWith('<FEFF')).toBe(true);

    const editedFields = parsed.fields.map((f) => {
      if (f.name === 'full_name') return { ...f, value: tamilText };
      if (f.name === 'country') return { ...f, value: pdfDocText };
      if (f.name === 'agree_terms') return { ...f, value: false };
      if (f.name === 'plan_tier') return { ...f, radioGroupValue: 'Standard', value: f.exportValue === 'Standard' };
      return f;
    });

    // FDF export -> parse -> import into PDF
    const fdfPayload = exportFormData(editedFields, 'fdf');
    const parsedFdf = parseFdfPayload(fdfPayload);
    expect(parsedFdf.full_name).toBe(tamilText);
    expect(parsedFdf.country).toBe(pdfDocText);
    expect(parsedFdf.plan_tier).toBe('Standard');

    const importedFromFdf = await importFormData(acroBytes, fdfPayload, 'fdf');
    expect(importedFromFdf.appliedCount).toBeGreaterThanOrEqual(5);

    const checkFdf = await qpdfCheck(importedFromFdf.bytes);
    expect(checkFdf.exitCode, checkFdf.stderr).toBe(0);

    const reparsedFdf = await parseAcroFormTree(importedFromFdf.bytes);
    expect(reparsedFdf.fields.find((f) => f.name === 'full_name')?.value).toBe(tamilText);
    expect(reparsedFdf.fields.find((f) => f.name === 'country')?.value).toBe(pdfDocText);
    expect(reparsedFdf.fields.find((f) => f.name === 'agree_terms')?.value).toBe(false);
    expect(
      reparsedFdf.fields.find((f) => f.name === 'plan_tier' && f.exportValue === 'Standard')?.value
    ).toBe(true);

    // JSON export -> import into PDF
    const jsonPayload = exportFormData(editedFields, 'json');
    const importedFromJson = await importFormData(acroBytes, jsonPayload, 'json');
    const reparsedJson = await parseAcroFormTree(importedFromJson.bytes);
    expect(reparsedJson.fields.find((f) => f.name === 'full_name')?.value).toBe(tamilText);
  });

  it('regenerates /AP /N streams and flattens AcroForm widgets cleanly', async () => {
    const acroPath = path.join(getDefaultFixturesDir(), 'acroform-rich.pdf');
    const acroBytes = new Uint8Array(await readFile(acroPath));

    const regen = await regenerateAllFormAppearances(acroBytes);
    expect(regen.regeneratedCount).toBeGreaterThanOrEqual(6);
    expect(regen.needAppearancesFallback).toBe(false);

    const flattened = await flattenForm(regen.bytes);
    expect(flattened.flattenedWidgetCount).toBeGreaterThanOrEqual(6);

    const checkFlat = await qpdfCheck(flattened.bytes);
    expect(checkFlat.exitCode, checkFlat.stderr).toBe(0);

    // Verify catalog has no /AcroForm and page has 0 Widget annotations
    const flatPdfLib = await loadPdfLibDocument(flattened.bytes);
    expect(flatPdfLib.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)).toBeUndefined();

    const pdfjsDoc = await openPdfjsDocument(flattened.bytes);
    try {
      const p1 = await pdfjsDoc.getPage(1);
      const annots = await p1.getAnnotations();
      expect(annots.filter((a) => a.subtype === 'Widget')).toHaveLength(0);
      p1.cleanup();
    } finally {
      await pdfjsDoc.destroy();
    }
  });
});
