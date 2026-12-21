import type { DocumentCommand } from '@chuvadi/commands';
import {
  withUpdatedPage,
  type FormFieldModel,
  type PageModel,
  type PdfDocumentModel,
} from '@chuvadi/document-model';
import { parseFormDataPayload } from './fdf';
import { parseAcroFormTree } from './parser';
import { writeFormFieldsToPdf } from './pdf-writer';
import type {
  CreateFormFieldInput,
  FormCommandOptions,
  FormExportFormat,
  UpdateFormFieldPropsPatch,
} from './types';

let fieldSeq = 0;

function nextFieldId(): string {
  fieldSeq += 1;
  return `form_field_${Date.now()}_${fieldSeq}`;
}

async function maybeSyncPdfBytes(
  doc: PdfDocumentModel,
  options?: FormCommandOptions
): Promise<PdfDocumentModel> {
  if (!options?.syncPdf || doc.workingBytes.byteLength === 0) {
    return doc;
  }
  const { bytes } = await writeFormFieldsToPdf(doc.workingBytes, doc.pages);
  return { ...doc, workingBytes: bytes };
}

function findFieldPage(
  doc: PdfDocumentModel,
  fieldId: string
): { page: PageModel; field: FormFieldModel } | undefined {
  for (const page of doc.pages) {
    const field = page.formFields.find((f) => f.id === fieldId);
    if (field) return { page, field };
  }
  return undefined;
}

export function setFieldValueCommand(
  fieldId: string,
  value: string | boolean | readonly string[],
  options: FormCommandOptions = {}
): DocumentCommand {
  return {
    id: `cmd_form_set_${fieldId}_${Date.now()}`,
    label: 'Set form field value',
    timestamp: Date.now(),
    async apply(doc) {
      const found = findFieldPage(doc, fieldId);
      if (!found) return doc;
      const target = found.field;

      let nextDoc = doc;
      if (target.fieldType === 'BtnRadio') {
        const selectedVal =
          typeof value === 'string'
            ? value
            : value === true
              ? (target.exportValue ?? '')
              : '';
        // Update all radio buttons sharing the same field name across pages
        for (const page of doc.pages) {
          if (page.formFields.some((f) => f.fieldType === 'BtnRadio' && f.name === target.name)) {
            nextDoc = withUpdatedPage(nextDoc, page.id, (p) => ({
              ...p,
              formFields: p.formFields.map((f) =>
                f.fieldType === 'BtnRadio' && f.name === target.name
                  ? {
                      ...f,
                      radioGroupValue: selectedVal,
                      value: Boolean(selectedVal && f.exportValue === selectedVal),
                    }
                  : f
              ),
              contentRevision: p.contentRevision + 1,
            }));
          }
        }
      } else {
        const normalizedVal =
          target.fieldType === 'BtnCheck'
            ? value === true || (typeof value === 'string' && value !== 'Off' && value !== 'false' && value !== '')
            : Array.isArray(value)
              ? [...value]
              : value;
        nextDoc = withUpdatedPage(doc, found.page.id, (p) => ({
          ...p,
          formFields: p.formFields.map((f) =>
            f.id === fieldId ? { ...f, value: normalizedVal } : f
          ),
          contentRevision: p.contentRevision + 1,
        }));
      }

      return maybeSyncPdfBytes(nextDoc, options);
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        pages: docBefore.pages,
        workingBytes: docBefore.workingBytes,
        dirtyPageIds: docBefore.dirtyPageIds,
        revision: docBefore.revision,
      };
    },
  };
}

export function normalizeCreateFormField(
  input: CreateFormFieldInput,
  existingCountOnPage: number
): FormFieldModel {
  const defaultVal =
    input.value !== undefined
      ? input.value
      : input.fieldType === 'BtnCheck' || input.fieldType === 'BtnRadio'
        ? false
        : input.fieldType === 'ChList'
          ? []
          : '';
  return {
    id: input.id ?? nextFieldId(),
    pageId: input.pageId,
    name: input.name,
    label: input.label,
    fieldType: input.fieldType,
    rect: input.rect,
    value: Array.isArray(defaultVal) ? [...defaultVal] : (defaultVal as string | boolean),
    defaultValue: Array.isArray(input.defaultValue)
      ? [...input.defaultValue]
      : (input.defaultValue as string | boolean | undefined),
    exportValue:
      input.exportValue ??
      (input.fieldType === 'BtnCheck'
        ? 'Yes'
        : input.fieldType === 'BtnRadio'
          ? 'Choice1'
          : undefined),
    options: input.options ? [...input.options] : undefined,
    radioGroupValue:
      input.fieldType === 'BtnRadio'
        ? (input.radioGroupValue ?? (defaultVal === true ? (input.exportValue ?? 'Choice1') : ''))
        : undefined,
    required: input.required ?? false,
    readOnly: input.readOnly ?? false,
    tabIndex: input.tabIndex ?? existingCountOnPage,
    fontSize: input.fontSize ?? 11,
    fontName: input.fontName ?? 'Helv',
    color: input.color ?? '#000000',
    maxLen: input.maxLen,
  };
}

export function createFormFieldCommand(
  input: CreateFormFieldInput,
  options: FormCommandOptions = {}
): DocumentCommand {
  const assignedId = input.id ?? nextFieldId();
  return {
    id: `cmd_form_create_${assignedId}`,
    label: `Create ${input.fieldType} form field`,
    timestamp: Date.now(),
    async apply(doc) {
      const nextDoc = withUpdatedPage(doc, input.pageId, (page) => {
        const model = normalizeCreateFormField(
          { ...input, id: assignedId },
          page.formFields.length
        );
        return {
          ...page,
          formFields: [...page.formFields, model],
          contentRevision: page.contentRevision + 1,
        };
      });
      return maybeSyncPdfBytes(nextDoc, options);
    },
    async invert(docAfter, docBefore) {
      const prevPage = docBefore.pages.find((p) => p.id === input.pageId);
      if (!prevPage) return docAfter;
      return withUpdatedPage(docAfter, input.pageId, () => prevPage, docBefore.workingBytes);
    },
  };
}

export function updateFormFieldPropsCommand(
  fieldId: string,
  props: UpdateFormFieldPropsPatch,
  options: FormCommandOptions = {}
): DocumentCommand {
  return {
    id: `cmd_form_update_${fieldId}_${Date.now()}`,
    label: 'Update form field properties',
    timestamp: Date.now(),
    async apply(doc) {
      const found = findFieldPage(doc, fieldId);
      if (!found) return doc;
      const nextDoc = withUpdatedPage(doc, found.page.id, (page) => ({
        ...page,
        formFields: page.formFields.map((f) =>
          f.id === fieldId
            ? {
                ...f,
                ...props,
                options: props.options ? [...props.options] : f.options,
              }
            : f
        ),
        contentRevision: page.contentRevision + 1,
      }));
      return maybeSyncPdfBytes(nextDoc, options);
    },
    async invert(docAfter, docBefore) {
      const found = findFieldPage(docBefore, fieldId);
      if (!found) return docAfter;
      return withUpdatedPage(docAfter, found.page.id, () => found.page, docBefore.workingBytes);
    },
  };
}

export function deleteFormFieldCommand(
  fieldId: string,
  options: FormCommandOptions = {}
): DocumentCommand {
  return {
    id: `cmd_form_delete_${fieldId}_${Date.now()}`,
    label: 'Delete form field',
    timestamp: Date.now(),
    async apply(doc) {
      const found = findFieldPage(doc, fieldId);
      if (!found) return doc;
      const nextDoc = withUpdatedPage(doc, found.page.id, (page) => {
        const remaining = page.formFields
          .filter((f) => f.id !== fieldId)
          .map((f, idx) => ({ ...f, tabIndex: idx }));
        return {
          ...page,
          formFields: remaining,
          contentRevision: page.contentRevision + 1,
        };
      });
      return maybeSyncPdfBytes(nextDoc, options);
    },
    async invert(docAfter, docBefore) {
      const found = findFieldPage(docBefore, fieldId);
      if (!found) return docAfter;
      return withUpdatedPage(docAfter, found.page.id, () => found.page, docBefore.workingBytes);
    },
  };
}

export function reorderFormTabOrderCommand(
  pageId: string,
  orderedFieldIds: readonly string[],
  options: FormCommandOptions = {}
): DocumentCommand {
  return {
    id: `cmd_form_taborder_${pageId}_${Date.now()}`,
    label: 'Reorder form tab order',
    timestamp: Date.now(),
    async apply(doc) {
      const orderMap = new Map<string, number>();
      orderedFieldIds.forEach((id, idx) => orderMap.set(id, idx));
      const nextDoc = withUpdatedPage(doc, pageId, (page) => {
        const reordered = [...page.formFields].sort((a, b) => {
          const oa = orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER;
          const ob = orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER;
          if (oa !== ob) return oa - ob;
          return a.tabIndex - b.tabIndex;
        });
        return {
          ...page,
          formFields: reordered.map((f, idx) => ({ ...f, tabIndex: idx })),
          contentRevision: page.contentRevision + 1,
        };
      });
      return maybeSyncPdfBytes(nextDoc, options);
    },
    async invert(docAfter, docBefore) {
      const prevPage = docBefore.pages.find((p) => p.id === pageId);
      if (!prevPage) return docAfter;
      return withUpdatedPage(docAfter, pageId, () => prevPage, docBefore.workingBytes);
    },
  };
}

export function applyFormValueMapToFields(
  fields: readonly FormFieldModel[],
  values: Readonly<Record<string, string | boolean | string[]>>
): { readonly fields: FormFieldModel[]; readonly appliedCount: number } {
  let appliedCount = 0;
  const updated = fields.map((f) => {
    if (!Object.prototype.hasOwnProperty.call(values, f.name)) {
      return f;
    }
    const incoming = values[f.name];
    appliedCount += 1;

    if (f.fieldType === 'BtnCheck') {
      const checked =
        incoming === true ||
        (typeof incoming === 'string' &&
          incoming !== 'Off' &&
          incoming !== 'false' &&
          incoming !== '');
      return { ...f, value: checked };
    }

    if (f.fieldType === 'BtnRadio') {
      const selected =
        typeof incoming === 'string'
          ? incoming
          : incoming === true
            ? (f.exportValue ?? '')
            : '';
      return {
        ...f,
        radioGroupValue: selected,
        value: Boolean(selected && f.exportValue === selected),
      };
    }

    if (f.fieldType === 'ChList') {
      const arr = Array.isArray(incoming)
        ? incoming.map(String)
        : typeof incoming === 'string' && incoming
          ? [incoming]
          : [];
      return { ...f, value: arr };
    }

    return {
      ...f,
      value: Array.isArray(incoming) ? (incoming[0] ?? '') : String(incoming),
    };
  });

  return { fields: updated, appliedCount };
}

/**
 * Imports JSON or FDF (including UTF-16BE Tamil & PDFDocEncoding) form data into `docBytes`,
 * regenerating `/AP /N` streams for every updated widget.
 */
export async function importFormData(
  docBytes: Uint8Array,
  payload: string | Uint8Array,
  format: FormExportFormat
): Promise<{
  readonly bytes: Uint8Array;
  readonly fields: FormFieldModel[];
  readonly appliedCount: number;
}> {
  const valueMap = parseFormDataPayload(payload, format);
  const parsed = await parseAcroFormTree(docBytes);
  const { fields: updatedFields, appliedCount } = applyFormValueMapToFields(
    parsed.fields,
    valueMap
  );

  const { loadPdfLibDocument } = await import('@chuvadi/pdf-engine-adapters');
  const pdfDoc = await loadPdfLibDocument(docBytes, { ignoreEncryption: true });
  const pageCount = pdfDoc.getPageCount();
  const pageModels: PageModel[] = Array.from({ length: pageCount }, (_, idx) => {
    const pageId = `page_${idx + 1}`;
    return {
      id: pageId,
      pageNumber: idx + 1,
      mediaBox: { x: 0, y: 0, width: 595, height: 842 },
      cropBox: { x: 0, y: 0, width: 595, height: 842 },
      rotation: 0,
      hasTextLayer: true,
      isScannedCandidate: false,
      textBlocks: [],
      images: [],
      annotations: [],
      formFields: updatedFields.filter((f) => f.pageId === pageId),
      links: [],
      redactionMarks: [],
      contentRevision: 1,
    };
  });

  const { bytes } = await writeFormFieldsToPdf(docBytes, pageModels);
  return { bytes, fields: updatedFields, appliedCount };
}
