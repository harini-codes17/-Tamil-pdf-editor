import type { FormFieldModel } from '@chuvadi/document-model';
import type { FormExportFormat, JsonFormExportPayload } from './types';

// ISO 32000-1 Annex D.2 PDFDocEncoding mapping for 0x80..0xA0 (0xA1..0xFF match Unicode except 0xAD soft hyphen)
const PDF_DOC_EXT_TO_UNICODE: Readonly<Record<number, number>> = {
  0x80: 0x2022, // bullet
  0x81: 0x2020, // dagger
  0x82: 0x2021, // daggerdbl
  0x83: 0x2026, // ellipsis
  0x84: 0x2014, // emdash
  0x85: 0x2013, // endash
  0x86: 0x0192, // florin
  0x87: 0x2044, // fraction
  0x88: 0x2039, // guilsinglleft
  0x89: 0x203a, // guilsinglright
  0x8a: 0x2212, // minus
  0x8b: 0x2030, // perthousand
  0x8c: 0x201e, // quotedblbase
  0x8d: 0x201c, // quotedblleft
  0x8e: 0x201d, // quotedblright
  0x8f: 0x2018, // quoteleft
  0x90: 0x2019, // quoteright
  0x91: 0x201a, // quotesinglbase
  0x92: 0x2122, // trademark
  0x93: 0xfb01, // fi
  0x94: 0xfb02, // fl
  0x95: 0x0141, // Lslash
  0x96: 0x0152, // OE
  0x97: 0x0160, // Scaron
  0x98: 0x0178, // Ydieresis
  0x99: 0x017d, // Zcaron
  0x9a: 0x0131, // dotlessi
  0x9b: 0x0142, // lslash
  0x9c: 0x0153, // oe
  0x9d: 0x0161, // scaron
  0x9e: 0x017e, // zcaron
  0xa0: 0x20ac, // Euro
};

const UNICODE_TO_PDF_DOC_EXT: ReadonlyMap<number, number> = new Map(
  Object.entries(PDF_DOC_EXT_TO_UNICODE).map(([byteStr, cp]) => [cp, Number(byteStr)])
);

export function decodePdfDocEncoding(bytes: Uint8Array): string {
  // Check UTF-16BE BOM (0xFE 0xFF)
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeUtf16BeBytes(bytes.subarray(2));
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
    } else if (b >= 0x80 && b <= 0xa0) {
      const cp = PDF_DOC_EXT_TO_UNICODE[b];
      out += cp !== undefined ? String.fromCharCode(cp) : String.fromCharCode(b);
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

export function encodePdfDocEncoding(text: string): Uint8Array | null {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      return null; // Surrogate pair -> requires UTF-16BE
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code >= 0xa1 && code <= 0xff && code !== 0xad) {
      bytes.push(code);
    } else {
      const ext = UNICODE_TO_PDF_DOC_EXT.get(code);
      if (ext === undefined) {
        return null;
      }
      bytes.push(ext);
    }
  }
  return new Uint8Array(bytes);
}

export function encodeUtf16BeHexString(text: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  }
  return `<${hex}>`;
}

export function decodeUtf16BeBytes(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const codeUnit = (bytes[i] << 8) | bytes[i + 1];
    out += String.fromCharCode(codeUnit);
  }
  return out;
}

/**
 * Serializes a string for FDF/PDF using PDFDocEncoding literal string when representable,
 * or UTF-16BE BOM (`FE FF`) hex string for Tamil and general Unicode.
 */
export function serializeFdfString(text: string): Uint8Array {
  const docBytes = encodePdfDocEncoding(text);
  if (docBytes === null) {
    return new TextEncoder().encode(encodeUtf16BeHexString(text));
  }

  const out: number[] = [0x28]; // '('
  for (let i = 0; i < docBytes.length; i++) {
    const b = docBytes[i];
    if (b === 0x28 || b === 0x29 || b === 0x5c) {
      // '(', ')', '\'
      out.push(0x5c, b);
    } else if (b === 0x0a) {
      out.push(0x5c, 0x6e); // \n
    } else if (b === 0x0d) {
      out.push(0x5c, 0x72); // \r
    } else if (b === 0x09) {
      out.push(0x5c, 0x74); // \t
    } else {
      out.push(b);
    }
  }
  out.push(0x29); // ')'
  return new Uint8Array(out);
}

function concatUint8Arrays(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

export function collapseFieldsToValueMap(
  fields: readonly FormFieldModel[]
): Record<string, string | boolean | string[]> {
  const result: Record<string, string | boolean | string[]> = {};
  for (const field of fields) {
    if (field.fieldType === 'BtnPush' || field.fieldType === 'Sig') continue;
    if (field.fieldType === 'BtnRadio') {
      if (field.radioGroupValue !== undefined) {
        result[field.name] = field.radioGroupValue;
      } else if (field.value === true && field.exportValue) {
        result[field.name] = field.exportValue;
      } else if (!(field.name in result)) {
        result[field.name] = '';
      }
    } else if (Array.isArray(field.value)) {
      result[field.name] = [...field.value];
    } else {
      result[field.name] = field.value as string | boolean;
    }
  }
  return result;
}

export function exportFormData(
  fields: readonly FormFieldModel[],
  format: 'json'
): string;
export function exportFormData(
  fields: readonly FormFieldModel[],
  format: 'fdf'
): Uint8Array;
export function exportFormData(
  fields: readonly FormFieldModel[],
  format: FormExportFormat
): string | Uint8Array;
export function exportFormData(
  fields: readonly FormFieldModel[],
  format: FormExportFormat
): string | Uint8Array {
  const valueMap = collapseFieldsToValueMap(fields);

  if (format === 'json') {
    const payload: JsonFormExportPayload = {
      format: 'chuvadi-form-json',
      version: 1,
      fields: valueMap,
    };
    return JSON.stringify(payload, null, 2);
  }

  const enc = new TextEncoder();
  const fieldLookup = new Map<string, FormFieldModel>();
  for (const f of fields) {
    if (!fieldLookup.has(f.name)) fieldLookup.set(f.name, f);
  }

  const parts: Uint8Array[] = [
    enc.encode('%FDF-1.2\n%\u00e2\u00e3\u00cf\u00d3\n1 0 obj\n<<\n/FDF <<\n/Fields [\n'),
  ];

  for (const [name, rawVal] of Object.entries(valueMap)) {
    const fieldMeta = fieldLookup.get(name);
    parts.push(enc.encode('<< /T '));
    parts.push(serializeFdfString(name));
    parts.push(enc.encode(' /V '));

    if (typeof rawVal === 'boolean') {
      const onName = fieldMeta?.exportValue || 'Yes';
      parts.push(enc.encode(rawVal ? `/${onName}` : '/Off'));
    } else if (Array.isArray(rawVal)) {
      parts.push(enc.encode('['));
      for (let i = 0; i < rawVal.length; i++) {
        if (i > 0) parts.push(enc.encode(' '));
        parts.push(serializeFdfString(String(rawVal[i])));
      }
      parts.push(enc.encode(']'));
    } else if (fieldMeta?.fieldType === 'BtnRadio') {
      const str = String(rawVal).trim();
      if (!str || str === 'Off') {
        parts.push(enc.encode('/Off'));
      } else if (/^[A-Za-z0-9_.-]+$/.test(str)) {
        parts.push(enc.encode(`/${str}`));
      } else {
        parts.push(serializeFdfString(str));
      }
    } else {
      parts.push(serializeFdfString(String(rawVal)));
    }
    parts.push(enc.encode(' >>\n'));
  }

  parts.push(
    enc.encode(']\n>>\n>>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')
  );
  return concatUint8Arrays(parts);
}

// --- FDF Binary Tokenizer & Recursive /Fields Parser ---

type FdfValue = string | string[] | FdfDictNode[];
interface FdfDictNode {
  [key: string]: FdfValue | undefined;
}

class FdfScanner {
  private pos = 0;
  constructor(private readonly bytes: Uint8Array) {}

  skipWhitespaceAndComments(): void {
    while (this.pos < this.bytes.length) {
      const b = this.bytes[this.pos];
      if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0c || b === 0x00) {
        this.pos += 1;
      } else if (b === 0x25) {
        // '%' comment until EOL
        while (this.pos < this.bytes.length && this.bytes[this.pos] !== 0x0a && this.bytes[this.pos] !== 0x0d) {
          this.pos += 1;
        }
      } else {
        break;
      }
    }
  }

  peekByte(): number | undefined {
    this.skipWhitespaceAndComments();
    return this.bytes[this.pos];
  }

  peekTwoBytes(): [number | undefined, number | undefined] {
    this.skipWhitespaceAndComments();
    return [this.bytes[this.pos], this.bytes[this.pos + 1]];
  }

  readLiteralString(): string {
    this.pos += 1; // skip '('
    const out: number[] = [];
    let depth = 1;
    while (this.pos < this.bytes.length && depth > 0) {
      const b = this.bytes[this.pos++];
      if (b === 0x28) {
        depth += 1;
        out.push(b);
      } else if (b === 0x29) {
        depth -= 1;
        if (depth > 0) out.push(b);
      } else if (b === 0x5c && this.pos < this.bytes.length) {
        const esc = this.bytes[this.pos++];
        if (esc === 0x6e) out.push(0x0a);
        else if (esc === 0x72) out.push(0x0d);
        else if (esc === 0x74) out.push(0x09);
        else if (esc === 0x62) out.push(0x08);
        else if (esc === 0x66) out.push(0x0c);
        else if (esc === 0x0d) {
          if (this.bytes[this.pos] === 0x0a) this.pos += 1;
        } else if (esc === 0x0a) {
          // line continuation
        } else if (esc >= 0x30 && esc <= 0x37) {
          let oct = String.fromCharCode(esc);
          for (let k = 0; k < 2 && this.pos < this.bytes.length; k++) {
            const d = this.bytes[this.pos];
            if (d >= 0x30 && d <= 0x37) {
              oct += String.fromCharCode(d);
              this.pos += 1;
            } else {
              break;
            }
          }
          out.push(Number.parseInt(oct, 8) & 0xff);
        } else {
          out.push(esc);
        }
      } else {
        out.push(b);
      }
    }
    return decodePdfDocEncoding(new Uint8Array(out));
  }

  readHexString(): string {
    this.pos += 1; // skip '<'
    let hex = '';
    while (this.pos < this.bytes.length) {
      const b = this.bytes[this.pos++];
      if (b === 0x3e) break; // '>'
      const ch = String.fromCharCode(b);
      if (/[0-9a-fA-F]/.test(ch)) {
        hex += ch;
      }
    }
    if (hex.length % 2 === 1) hex += '0';
    const raw = new Uint8Array(hex.length / 2);
    for (let i = 0; i < raw.length; i++) {
      raw[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return decodePdfDocEncoding(raw);
  }

  readName(): string {
    this.pos += 1; // skip '/'
    let name = '';
    while (this.pos < this.bytes.length) {
      const b = this.bytes[this.pos];
      if (
        b === 0x20 ||
        b === 0x09 ||
        b === 0x0a ||
        b === 0x0d ||
        b === 0x0c ||
        b === 0x2f ||
        b === 0x3c ||
        b === 0x3e ||
        b === 0x5b ||
        b === 0x5d ||
        b === 0x28 ||
        b === 0x29
      ) {
        break;
      }
      name += String.fromCharCode(b);
      this.pos += 1;
    }
    return name.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) =>
      String.fromCharCode(Number.parseInt(h, 16))
    );
  }

  readBareToken(): string {
    this.skipWhitespaceAndComments();
    let tok = '';
    while (this.pos < this.bytes.length) {
      const b = this.bytes[this.pos];
      if (
        b === 0x20 ||
        b === 0x09 ||
        b === 0x0a ||
        b === 0x0d ||
        b === 0x0c ||
        b === 0x2f ||
        b === 0x3c ||
        b === 0x3e ||
        b === 0x5b ||
        b === 0x5d ||
        b === 0x28 ||
        b === 0x29
      ) {
        break;
      }
      tok += String.fromCharCode(b);
      this.pos += 1;
    }
    return tok;
  }

  seekToFdfDict(): boolean {
    const ascii = new TextDecoder('latin1').decode(this.bytes);
    const idx = ascii.indexOf('/FDF');
    if (idx < 0) return false;
    this.pos = idx + 4;
    return true;
  }

  readDict(): FdfDictNode {
    this.skipWhitespaceAndComments();
    if (this.bytes[this.pos] === 0x3c && this.bytes[this.pos + 1] === 0x3c) {
      this.pos += 2;
    }
    const dict: FdfDictNode = {};
    while (this.pos < this.bytes.length) {
      const [b0, b1] = this.peekTwoBytes();
      if (b0 === undefined) break;
      if (b0 === 0x3e && b1 === 0x3e) {
        this.pos += 2;
        break;
      }
      if (b0 === 0x2f) {
        const key = this.readName();
        const val = this.readValue();
        dict[key] = val;
      } else {
        this.readBareToken();
      }
    }
    return dict;
  }

  readArray(): Array<string | FdfDictNode> {
    this.pos += 1; // skip '['
    const items: Array<string | FdfDictNode> = [];
    while (this.pos < this.bytes.length) {
      const b = this.peekByte();
      if (b === undefined) break;
      if (b === 0x5d) {
        this.pos += 1;
        break;
      }
      const val = this.readValue();
      if (Array.isArray(val)) {
        // flatten nested string arrays
        for (const v of val) items.push(v);
      } else {
        items.push(val);
      }
    }
    return items;
  }

  readValue(): FdfValue {
    const [b0, b1] = this.peekTwoBytes();
    if (b0 === 0x3c && b1 === 0x3c) {
      return [this.readDict()];
    }
    if (b0 === 0x3c) {
      return this.readHexString();
    }
    if (b0 === 0x28) {
      return this.readLiteralString();
    }
    if (b0 === 0x2f) {
      return this.readName();
    }
    if (b0 === 0x5b) {
      const arr = this.readArray();
      if (arr.length > 0 && typeof arr[0] === 'object') {
        return arr as FdfDictNode[];
      }
      return arr.map((item) => String(item));
    }
    return this.readBareToken();
  }
}

function collectFdfFields(
  nodes: readonly FdfDictNode[],
  prefix: string,
  out: Record<string, string | boolean | string[]>
): void {
  for (const node of nodes) {
    const localName = typeof node.T === 'string' ? node.T : '';
    const fullName = prefix && localName ? `${prefix}.${localName}` : localName || prefix;
    if (Array.isArray(node.Kids) && node.Kids.length > 0 && typeof node.Kids[0] === 'object') {
      collectFdfFields(node.Kids as FdfDictNode[], fullName, out);
    }
    if (fullName && node.V !== undefined) {
      if (Array.isArray(node.V) && (node.V.length === 0 || typeof node.V[0] === 'string')) {
        out[fullName] = node.V as string[];
      } else if (typeof node.V === 'string') {
        out[fullName] = node.V;
      }
    }
  }
}

export function parseFdfPayload(
  payload: Uint8Array | string
): Record<string, string | boolean | string[]> {
  const bytes =
    typeof payload === 'string' ? new TextEncoder().encode(payload) : payload;
  const scanner = new FdfScanner(bytes);
  if (!scanner.seekToFdfDict()) {
    throw new Error('Invalid FDF payload: missing /FDF dictionary');
  }
  const fdfDict = scanner.readDict();
  const fieldsVal = fdfDict.Fields;
  const out: Record<string, string | boolean | string[]> = {};
  if (Array.isArray(fieldsVal) && fieldsVal.length > 0 && typeof fieldsVal[0] === 'object') {
    collectFdfFields(fieldsVal as FdfDictNode[], '', out);
  }
  return out;
}

export function parseFormDataPayload(
  payload: string | Uint8Array,
  format: FormExportFormat
): Record<string, string | boolean | string[]> {
  if (format === 'json') {
    const text =
      typeof payload === 'string' ? payload : new TextDecoder('utf-8').decode(payload);
    const parsed = JSON.parse(text) as Partial<JsonFormExportPayload> | Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'fields' in parsed &&
      parsed.fields &&
      typeof parsed.fields === 'object'
    ) {
      return parsed.fields as Record<string, string | boolean | string[]>;
    }
    return parsed as Record<string, string | boolean | string[]>;
  }

  return parseFdfPayload(payload);
}
