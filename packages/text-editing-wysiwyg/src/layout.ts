import { inferTextDirection } from '@chuvadi/pdf-engine-adapters';
import type { Rect } from '@chuvadi/document-model';
import { shapeTextWithHarfBuzz } from './shaping';
import type {
  LayoutLine,
  LayoutParagraphResult,
  ParagraphFontMetrics,
} from './types';

interface WordToken {
  readonly text: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly width: number;
}

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('en', { granularity: 'grapheme' })
    : null;

function splitGraphemes(str: string): string[] {
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(str), (s) => s.segment);
  }
  return Array.from(str);
}

async function createWidthMeasurer(
  metrics: ParagraphFontMetrics
): Promise<(s: string) => Promise<number>> {
  const cache = new Map<string, number>();
  const charSpacing = metrics.charSpacing ?? 0;

  return async (s: string): Promise<number> => {
    if (s.length === 0) return 0;
    const cached = cache.get(s);
    if (cached !== undefined) return cached;

    let width: number;
    if (metrics.measureTextWidth) {
      width = await metrics.measureTextWidth(s);
    } else if (metrics.fontBytes && metrics.fontBytes.byteLength > 0) {
      const shaped = await shapeTextWithHarfBuzz(s, metrics.fontBytes, 'auto');
      const upem = shaped.unitsPerEm || metrics.unitsPerEm || 1000;
      width = (shaped.totalAdvanceX / upem) * metrics.fontSize;
    } else {
      width = s.length * metrics.fontSize * 0.52;
    }

    if (charSpacing !== 0) {
      const graphemes = splitGraphemes(s);
      width += Math.max(0, graphemes.length - 1) * charSpacing;
    }

    cache.set(s, width);
    return width;
  };
}

function tokenizeLineParagraph(
  paraText: string,
  baseOffset: number
): Array<{ text: string; startOffset: number; endOffset: number }> {
  const tokens: Array<{ text: string; startOffset: number; endOffset: number }> = [];
  const regex = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(paraText)) !== null) {
    tokens.push({
      text: match[0],
      startOffset: baseOffset + match.index,
      endOffset: baseOffset + match.index + match[0].length,
    });
  }
  return tokens;
}

async function breakOversizedWord(
  word: WordToken,
  maxWidth: number,
  measure: (s: string) => Promise<number>
): Promise<WordToken[]> {
  if (word.width <= maxWidth || maxWidth <= 0) {
    return [word];
  }
  const graphemes = splitGraphemes(word.text);
  if (graphemes.length <= 1) {
    return [word];
  }

  const out: WordToken[] = [];
  let curText = '';
  let curStart = word.startOffset;

  for (const g of graphemes) {
    const candidate = curText + g;
    const w = await measure(candidate);
    if (curText.length > 0 && w > maxWidth) {
      const curW = await measure(curText);
      out.push({
        text: curText,
        startOffset: curStart,
        endOffset: curStart + curText.length,
        width: curW,
      });
      curStart += curText.length;
      curText = g;
    } else {
      curText = candidate;
    }
  }
  if (curText.length > 0) {
    out.push({
      text: curText,
      startOffset: curStart,
      endOffset: word.endOffset,
      width: await measure(curText),
    });
  }
  return out;
}

function greedyWrap(
  tokens: readonly WordToken[],
  maxWidth: number,
  spaceWidth: number
): Array<readonly WordToken[]> {
  const lines: Array<WordToken[]> = [];
  let current: WordToken[] = [];
  let currentWidth = 0;

  for (const tok of tokens) {
    if (current.length === 0) {
      current.push(tok);
      currentWidth = tok.width;
    } else if (currentWidth + spaceWidth + tok.width <= maxWidth + 1e-3) {
      current.push(tok);
      currentWidth += spaceWidth + tok.width;
    } else {
      lines.push(current);
      current = [tok];
      currentWidth = tok.width;
    }
  }
  if (current.length > 0) {
    lines.push(current);
  }
  return lines;
}

function knuthPlassWrap(
  tokens: readonly WordToken[],
  maxWidth: number,
  spaceWidth: number
): Array<readonly WordToken[]> {
  const n = tokens.length;
  if (n === 0) return [];
  if (n === 1) return [tokens];

  // Prefix sums of word widths so lineWidth(i..j) is O(1)
  const prefixWidth = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefixWidth[i + 1] = prefixWidth[i] + tokens[i].width;
  }

  const lineWidth = (i: number, j: number): number => {
    const wordsW = prefixWidth[j + 1] - prefixWidth[i];
    const spacesW = (j - i) * spaceWidth;
    return wordsW + spacesW;
  };

  // dp[i] = minimum total demerits to break tokens[i..n-1]
  const dp = new Float64Array(n + 1);
  const nextBreak = new Int32Array(n + 1);
  dp.fill(Number.POSITIVE_INFINITY);
  dp[n] = 0;
  nextBreak[n] = n;

  for (let i = n - 1; i >= 0; i--) {
    for (let j = i; j < n; j++) {
      const w = lineWidth(i, j);
      if (w > maxWidth + 1e-3 && j > i) {
        break;
      }
      const isLastLine = j === n - 1;
      let cost = 0;
      if (!isLastLine) {
        const slack = Math.max(0, maxWidth - w);
        const stretch = Math.max(spaceWidth * 0.5, 1);
        const ratio = slack / stretch;
        const badness = Math.min(10000, 100 * Math.pow(ratio, 3));
        cost = Math.pow(1 + badness, 2) + dp[j + 1];
      } else {
        // Last line: slight penalty if forced overflow on a single word, otherwise zero raggedness penalty
        cost = w > maxWidth ? 1e9 : 0;
      }

      if (cost < dp[i]) {
        dp[i] = cost;
        nextBreak[i] = j + 1;
      }
    }

    // Safety fallback if first token alone exceeded maxWidth
    if (!Number.isFinite(dp[i])) {
      dp[i] = 1e9 + dp[i + 1];
      nextBreak[i] = i + 1;
    }
  }

  const lines: Array<readonly WordToken[]> = [];
  let idx = 0;
  while (idx < n) {
    const end = nextBreak[idx];
    lines.push(tokens.slice(idx, end));
    idx = end;
  }
  return lines;
}

/**
 * Reflows a paragraph into `boxRect` using real HarfBuzz/fontkit advance widths
 * (`greedy` or `knuth-plass`), supporting `left | center | right | justify` alignment
 * and vertical overflow detection (`overflowDetected`, `spilledText`).
 */
export async function layoutParagraph(
  text: string,
  boxRect: Rect,
  fontMetrics: ParagraphFontMetrics,
  align: 'left' | 'center' | 'right' | 'justify' = 'left',
  mode: 'greedy' | 'knuth-plass' = 'greedy'
): Promise<LayoutParagraphResult> {
  const normalized = text.normalize('NFC');
  const measure = await createWidthMeasurer(fontMetrics);
  const spaceWidth = await measure(' ');
  const lineHeightFactor = fontMetrics.lineHeight ?? 1.25;
  const lineHeightPt = fontMetrics.fontSize * lineHeightFactor;
  const maxWidth = Math.max(1, boxRect.width);

  const rawParagraphs = normalized.split('\n');
  const rawLines: Array<{
    tokens: readonly WordToken[];
    isParagraphLast: boolean;
    emptyOffset?: number;
  }> = [];

  let offsetCursor = 0;
  for (let p = 0; p < rawParagraphs.length; p++) {
    const paraStr = rawParagraphs[p];
    const baseTokens = tokenizeLineParagraph(paraStr, offsetCursor);

    if (baseTokens.length === 0) {
      rawLines.push({ tokens: [], isParagraphLast: true, emptyOffset: offsetCursor });
    } else {
      const measuredTokens: WordToken[] = [];
      for (const bt of baseTokens) {
        const w = await measure(bt.text);
        const split = await breakOversizedWord(
          { ...bt, width: w },
          maxWidth,
          measure
        );
        measuredTokens.push(...split);
      }

      const wrapped =
        mode === 'knuth-plass'
          ? knuthPlassWrap(measuredTokens, maxWidth, spaceWidth)
          : greedyWrap(measuredTokens, maxWidth, spaceWidth);

      for (let li = 0; li < wrapped.length; li++) {
        rawLines.push({
          tokens: wrapped[li],
          isParagraphLast: li === wrapped.length - 1,
        });
      }
    }
    offsetCursor += paraStr.length + 1; // +1 for '\n'
  }

  const startY = boxRect.y + boxRect.height - fontMetrics.fontSize;
  const layoutLines: LayoutLine[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const entry = rawLines[i];
    const y = startY - i * lineHeightPt;
    if (entry.tokens.length === 0) {
      layoutLines.push({
        text: '',
        x: boxRect.x,
        y,
        width: 0,
        wordSpacing: 0,
        direction: 'ltr',
        startOffset: entry.emptyOffset ?? 0,
        endOffset: entry.emptyOffset ?? 0,
      });
      continue;
    }

    const lineText = entry.tokens.map((t) => t.text).join(' ');
    const lineWidth = await measure(lineText);
    const dir = inferTextDirection(lineText, 'auto');
    const gapCount = Math.max(0, entry.tokens.length - 1);

    let x = boxRect.x;
    let wordSpacing = 0;

    if (align === 'center') {
      x = boxRect.x + Math.max(0, (boxRect.width - lineWidth) / 2);
    } else if (align === 'right') {
      x = boxRect.x + Math.max(0, boxRect.width - lineWidth);
    } else if (align === 'justify') {
      if (!entry.isParagraphLast && gapCount > 0 && boxRect.width > lineWidth) {
        wordSpacing = (boxRect.width - lineWidth) / gapCount;
      } else if (dir === 'rtl') {
        x = boxRect.x + Math.max(0, boxRect.width - lineWidth);
      }
    } else if (align === 'left' && dir === 'rtl') {
      x = boxRect.x + Math.max(0, boxRect.width - lineWidth);
    }

    layoutLines.push({
      text: lineText,
      x,
      y,
      width: align === 'justify' && !entry.isParagraphLast && gapCount > 0
        ? Math.max(lineWidth, boxRect.width)
        : lineWidth,
      wordSpacing,
      direction: dir,
      startOffset: entry.tokens[0].startOffset,
      endOffset: entry.tokens[entry.tokens.length - 1].endOffset,
    });
  }

  const totalHeightPt = layoutLines.length * lineHeightPt;
  let overflowDetected = false;
  let spilledText: string | undefined;

  if (boxRect.height > 0 && totalHeightPt > boxRect.height + 1e-3) {
    overflowDetected = true;
    const maxVisibleLines = Math.max(0, Math.floor((boxRect.height + 1e-3) / lineHeightPt));
    const spilledLines = layoutLines.slice(maxVisibleLines);
    if (spilledLines.length > 0) {
      const firstOffset = spilledLines[0].startOffset;
      spilledText = normalized.slice(firstOffset).trimStart();
      if (!spilledText) {
        spilledText = spilledLines.map((l) => l.text).join('\n');
      }
    }
  }

  return {
    lines: layoutLines,
    lineHeightPt,
    totalHeightPt,
    overflowDetected,
    spilledText,
  };
}
