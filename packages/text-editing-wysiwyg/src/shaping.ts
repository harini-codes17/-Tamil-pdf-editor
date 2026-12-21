import {
  shapeTextWithHarfBuzz as adapterShapeTextWithHarfBuzz,
  type ShapedGlyph,
  type ShapedTextResult,
} from '@chuvadi/pdf-engine-adapters';
import type { BidiShapedRun, BiDiShapedTextResult } from './types';

const RTL_STRONG_REGEX = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LTR_STRONG_REGEX = /[A-Za-z\u00C0-\u024F\u0B80-\u0BFF\u0900-\u097F]/;
const DIGIT_REGEX = /[0-9\u0660-\u0669\u06F0-\u06F9]/;

export interface DirectionalSegment {
  readonly text: string;
  readonly direction: 'ltr' | 'rtl';
}

function classifyChar(ch: string): 'R' | 'L' | 'N' | 'D' {
  if (RTL_STRONG_REGEX.test(ch)) return 'R';
  if (LTR_STRONG_REGEX.test(ch)) return 'L';
  if (DIGIT_REGEX.test(ch)) return 'D';
  return 'N';
}

/**
 * Splits a paragraph line into directional runs following UAX #9 strong/neutral resolution
 * and orders runs visually according to the base paragraph direction.
 */
export function splitBidiRuns(
  text: string,
  requestedDirection: 'auto' | 'ltr' | 'rtl' = 'auto'
): { readonly baseDirection: 'ltr' | 'rtl'; readonly runs: readonly DirectionalSegment[] } {
  const normalized = text.normalize('NFC');
  if (normalized.length === 0) {
    return {
      baseDirection: requestedDirection === 'rtl' ? 'rtl' : 'ltr',
      runs: [],
    };
  }

  const chars = Array.from(normalized);
  let baseDirection: 'ltr' | 'rtl' = requestedDirection === 'rtl' ? 'rtl' : 'ltr';
  if (requestedDirection === 'auto') {
    for (const ch of chars) {
      const cls = classifyChar(ch);
      if (cls === 'R') {
        baseDirection = 'rtl';
        break;
      }
      if (cls === 'L') {
        baseDirection = 'ltr';
        break;
      }
    }
  }

  // Resolve each character's embedding direction
  const resolved: Array<'ltr' | 'rtl'> = new Array(chars.length);
  for (let i = 0; i < chars.length; i++) {
    const cls = classifyChar(chars[i]);
    if (cls === 'R') {
      resolved[i] = 'rtl';
    } else if (cls === 'L' || cls === 'D') {
      resolved[i] = 'ltr';
    } else {
      // Neutral character: adopt surrounding strong direction if identical, else baseDirection
      let prevStrong: 'ltr' | 'rtl' | null = null;
      for (let p = i - 1; p >= 0; p--) {
        const pc = classifyChar(chars[p]);
        if (pc === 'R') {
          prevStrong = 'rtl';
          break;
        }
        if (pc === 'L') {
          prevStrong = 'ltr';
          break;
        }
      }
      let nextStrong: 'ltr' | 'rtl' | null = null;
      for (let n = i + 1; n < chars.length; n++) {
        const nc = classifyChar(chars[n]);
        if (nc === 'R') {
          nextStrong = 'rtl';
          break;
        }
        if (nc === 'L') {
          nextStrong = 'ltr';
          break;
        }
      }
      if (prevStrong && prevStrong === nextStrong) {
        resolved[i] = prevStrong;
      } else {
        resolved[i] = baseDirection;
      }
    }
  }

  const logicalRuns: DirectionalSegment[] = [];
  let buf = chars[0];
  let curDir = resolved[0];
  for (let i = 1; i < chars.length; i++) {
    if (resolved[i] === curDir) {
      buf += chars[i];
    } else {
      logicalRuns.push({ text: buf, direction: curDir });
      buf = chars[i];
      curDir = resolved[i];
    }
  }
  logicalRuns.push({ text: buf, direction: curDir });

  // UAX #9 L2 visual reordering: for RTL base direction, reverse the run order
  const visualRuns = baseDirection === 'rtl' ? [...logicalRuns].reverse() : logicalRuns;
  return { baseDirection, runs: visualRuns };
}

/**
 * Shapes text using HarfBuzz WASM with Tamil GSUB/GPOS shaping and UAX #9 BiDi run splitting.
 */
export async function shapeTextWithHarfBuzz(
  text: string,
  fontBytes: Uint8Array,
  direction: 'auto' | 'ltr' | 'rtl' = 'auto'
): Promise<ShapedTextResult> {
  const normalized = text.normalize('NFC');
  const { baseDirection, runs } = splitBidiRuns(normalized, direction);

  if (runs.length <= 1) {
    return adapterShapeTextWithHarfBuzz(
      normalized,
      fontBytes,
      runs[0]?.direction ?? baseDirection
    );
  }

  const combinedGlyphs: ShapedGlyph[] = [];
  let totalAdvanceX = 0;
  let unitsPerEm = 1000;
  let primaryScript = 'Latn';
  let clusterOffset = 0;

  for (const run of runs) {
    const shapedRun = await adapterShapeTextWithHarfBuzz(run.text, fontBytes, run.direction);
    unitsPerEm = shapedRun.unitsPerEm;
    if (shapedRun.script === 'Taml' || shapedRun.script === 'Arab') {
      primaryScript = shapedRun.script;
    }
    totalAdvanceX += shapedRun.totalAdvanceX;
    for (const g of shapedRun.glyphs) {
      combinedGlyphs.push({
        ...g,
        cluster: g.cluster + clusterOffset,
      });
    }
    clusterOffset += run.text.length;
  }

  return {
    text: normalized,
    direction: baseDirection,
    script: primaryScript,
    unitsPerEm,
    totalAdvanceX,
    glyphs: combinedGlyphs,
  };
}

export async function shapeBiDiRunsWithHarfBuzz(
  text: string,
  fontBytes: Uint8Array,
  direction: 'auto' | 'ltr' | 'rtl' = 'auto'
): Promise<BiDiShapedTextResult> {
  const normalized = text.normalize('NFC');
  const { baseDirection, runs } = splitBidiRuns(normalized, direction);
  const shapedRuns: BidiShapedRun[] = [];
  let unitsPerEm = 1000;
  let totalAdvanceX = 0;

  for (const run of runs) {
    const shaped = await adapterShapeTextWithHarfBuzz(run.text, fontBytes, run.direction);
    unitsPerEm = shaped.unitsPerEm;
    totalAdvanceX += shaped.totalAdvanceX;
    shapedRuns.push({
      text: run.text,
      direction: run.direction,
      script: shaped.script,
      shaped,
    });
  }

  return {
    text: normalized,
    baseDirection,
    unitsPerEm,
    totalAdvanceX,
    runs: shapedRuns,
  };
}
