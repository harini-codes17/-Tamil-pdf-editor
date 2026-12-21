import type { FormFieldModel, FormFieldType, Rect } from '@chuvadi/document-model';

export interface ParsedAcroFormResult {
  readonly fields: FormFieldModel[];
  readonly needAppearances: boolean;
  readonly defaultAppearance?: string;
}

export interface CreateFormFieldInput {
  readonly id?: string;
  readonly pageId: string;
  readonly name: string;
  readonly label?: string;
  readonly fieldType: FormFieldType;
  readonly rect: Rect;
  readonly value?: string | boolean | readonly string[];
  readonly defaultValue?: string | boolean | readonly string[];
  readonly exportValue?: string;
  readonly options?: readonly string[];
  readonly radioGroupValue?: string;
  readonly required?: boolean;
  readonly readOnly?: boolean;
  readonly tabIndex?: number;
  readonly fontSize?: number;
  readonly fontName?: string;
  readonly color?: string;
  readonly maxLen?: number;
}

export type UpdateFormFieldPropsPatch = Partial<
  Pick<
    FormFieldModel,
    | 'name'
    | 'label'
    | 'exportValue'
    | 'required'
    | 'readOnly'
    | 'options'
    | 'rect'
    | 'fontSize'
    | 'fontName'
    | 'color'
    | 'defaultValue'
    | 'maxLen'
  >
>;

export interface FormCommandOptions {
  readonly syncPdf?: boolean;
}

export type FormExportFormat = 'json' | 'fdf';

export interface JsonFormExportPayload {
  readonly format: 'chuvadi-form-json';
  readonly version: 1;
  readonly fields: Record<string, string | boolean | string[]>;
}

export interface FlattenFormResult {
  readonly bytes: Uint8Array;
  readonly flattenedWidgetCount: number;
}

export interface RegenerateAppearancesResult {
  readonly bytes: Uint8Array;
  readonly regeneratedCount: number;
  readonly needAppearancesFallback: boolean;
}
