declare module 'opentype.js' {
  export interface Glyph {
    readonly index: number;
    readonly unicode?: number;
    readonly unicodes?: number[];
    name: string | null;
    readonly advanceWidth?: number;
    readonly leftSideBearing?: number;
    readonly path: unknown;
  }

  export interface GlyphSet {
    readonly length: number;
    get(index: number): Glyph;
  }

  export interface FontOptions {
    readonly familyName: string;
    readonly styleName: string;
    readonly unitsPerEm: number;
    readonly ascender: number;
    readonly descender: number;
    readonly glyphs: Glyph[];
  }

  export class Font {
    readonly unitsPerEm: number;
    readonly ascender: number;
    readonly descender: number;
    readonly numGlyphs: number;
    readonly glyphs: GlyphSet;
    readonly names: {
      readonly fontFamily?: Record<string, string>;
      readonly fontSubfamily?: Record<string, string>;
    };
    readonly tables: {
      readonly hhea?: { readonly lineGap?: number };
    };
    constructor(options: FontOptions);
    charToGlyph(char: string): Glyph;
    charToGlyphIndex(char: string): number;
    toArrayBuffer(): ArrayBuffer;
  }

  export function parse(buffer: ArrayBuffer): Font;

  const opentypeDefault: {
    Font: typeof Font;
    parse: typeof parse;
  };
  export default opentypeDefault;
}
