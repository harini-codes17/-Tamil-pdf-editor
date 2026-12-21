import { inferTextDirection } from '@chuvadi/pdf-engine-adapters';
import { extractPageGeometry, openPdfjsDocument } from '@chuvadi/pdf-engine-adapters';
import type {
  ExtractedTextBlock,
  OperatorListLike,
  PageGeometryInput,
  PdfMatrix,
  Rect,
  TextContentItemLike,
  TextContentLike,
  TextRunModel,
} from './types';

interface RawRunItem {
  readonly run: TextRunModel;
  readonly baselineY: number;
  readonly xStart: number;
  readonly xEnd: number;
  readonly rotationDeg: number;
}

interface LineCluster {
  readonly baselineY: number;
  readonly fontSize: number;
  readonly xStart: number;
  readonly xEnd: number;
  readonly bbox: Rect;
  readonly runs: TextRunModel[];
  readonly text: string;
  readonly rotationDeg: number;
}

function unionRects(rects: readonly Rect[]): Rect {
  if (rects.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function parseRawRun(
  item: TextContentItemLike,
  styles: TextContentLike['styles'],
  seq: number
): RawRunItem | null {
  const str = item.str ?? '';
  if (str.length === 0) return null;
  const tx = item.transform;
  if (!tx || tx.length < 6) return null;

  const [a, b, c, d, e, f] = tx;
  const fontSize = Math.max(4, Math.hypot(c, d) || Math.abs(item.height ?? 0) || 11);
  const width = Math.max(0.5, Math.abs(item.width ?? str.length * fontSize * 0.5));
  const height = Math.max(fontSize, Math.abs(item.height ?? fontSize));
  const rotationDeg = Math.round((Math.atan2(b, a) * 180) / Math.PI);

  const fontKey = item.fontName ?? 'Helvetica';
  const styleFamily = styles?.[fontKey]?.fontFamily;
  const resolvedFontName = styleFamily && styleFamily !== 'sans-serif' ? styleFamily : fontKey;

  const matrix: PdfMatrix = { a, b, c, d, e, f };
  const bbox: Rect = { x: e, y: f - fontSize * 0.2, width, height };

  const run: TextRunModel = {
    id: `run_${seq}`,
    text: str,
    fontName: resolvedFontName,
    fontSize,
    color: '#000000',
    matrix,
    bbox,
    charSpacing: 0,
    wordSpacing: 0,
    renderMode: 0,
    streamSource: { kind: 'page', streamIndex: 0 },
    operatorRange: { startIndex: seq - 1, endIndex: seq },
  };

  return {
    run,
    baselineY: f,
    xStart: e,
    xEnd: e + width,
    rotationDeg,
  };
}

function clusterRunsIntoLines(rawRuns: readonly RawRunItem[]): LineCluster[] {
  if (rawRuns.length === 0) return [];
  const sorted = [...rawRuns].sort((a, b) => b.baselineY - a.baselineY || a.xStart - b.xStart);

  const groups: RawRunItem[][] = [];
  for (const item of sorted) {
    let targetGroup: RawRunItem[] | undefined;
    for (const g of groups) {
      const ref = g[0];
      const tol = Math.max(2, 0.3 * Math.max(ref.run.fontSize, item.run.fontSize));
      if (Math.abs(ref.baselineY - item.baselineY) <= tol) {
        targetGroup = g;
        break;
      }
    }
    if (targetGroup) {
      targetGroup.push(item);
    } else {
      groups.push([item]);
    }
  }

  const lineClusters: LineCluster[] = [];
  for (const g of groups) {
    g.sort((a, b) => a.xStart - b.xStart);
    const subLines: RawRunItem[][] = [[g[0]]];
    for (let i = 1; i < g.length; i++) {
      const prev = g[i - 1];
      const cur = g[i];
      const gap = cur.xStart - prev.xEnd;
      if (gap > Math.max(18, cur.run.fontSize * 2.5)) {
        subLines.push([cur]);
      } else {
        subLines[subLines.length - 1].push(cur);
      }
    }

    for (const sub of subLines) {
      let text = '';
      let prevEnd = sub[0].xStart;
      for (let i = 0; i < sub.length; i++) {
        const cur = sub[i];
        if (i > 0) {
          const gap = cur.xStart - prevEnd;
          if (gap > cur.run.fontSize * 0.18 && !text.endsWith(' ') && !cur.run.text.startsWith(' ')) {
            text += ' ';
          }
        }
        text += cur.run.text;
        prevEnd = Math.max(prevEnd, cur.xEnd);
      }
      const trimmed = text.trimEnd();
      if (!trimmed) continue;
      const bbox = unionRects(sub.map((x) => x.run.bbox));
      const avgSize = sub.reduce((s, x) => s + x.run.fontSize, 0) / sub.length;
      lineClusters.push({
        baselineY: sub[0].baselineY,
        fontSize: avgSize,
        xStart: bbox.x,
        xEnd: bbox.x + bbox.width,
        bbox,
        runs: sub.map((x) => x.run),
        text: trimmed,
        rotationDeg: sub[0].rotationDeg,
      });
    }
  }
  return lineClusters;
}

/**
 * Simple XY-cut / x-gap column clustering: splits lines into columns if a
 * clean vertical gutter (>= 18pt) separates non-overlapping horizontal line groups.
 */
function assignColumns(lines: readonly LineCluster[]): Map<number, LineCluster[]> {
  const columns = new Map<number, LineCluster[]>();
  if (lines.length === 0) return columns;

  const sortedByX = [...lines].sort((a, b) => a.xStart - b.xStart);
  const splitXs: number[] = [];

  // Project horizontal intervals onto X to find clear vertical gutters
  let currentMaxEnd = sortedByX[0].xEnd;
  for (let i = 1; i < sortedByX.length; i++) {
    const l = sortedByX[i];
    if (l.xStart - currentMaxEnd >= 18) {
      splitXs.push((currentMaxEnd + l.xStart) / 2);
    }
    currentMaxEnd = Math.max(currentMaxEnd, l.xEnd);
  }

  for (const l of lines) {
    const cx = l.xStart + l.bbox.width / 2;
    let col = 0;
    for (const sx of splitXs) {
      if (cx > sx) col += 1;
    }
    const list = columns.get(col) ?? [];
    list.push(l);
    columns.set(col, list);
  }
  return columns;
}

function detectVectorOrRasterOnly(opList: OperatorListLike | undefined): 'raster_image' | 'vector_outline' | null {
  if (!opList || opList.fnArray.length === 0) return null;
  // pdfjs OPS: paintImageXObject=85, paintInlineImageXObject=86, paintImageMaskXObject=83
  const hasImages = opList.fnArray.some((fn) => fn === 83 || fn === 85 || fn === 86);
  if (hasImages) return 'raster_image';
  // stroke=20, closeStroke=21, fill=22, eoFill=23, fillStroke=24, constructPath=91
  const hasPaths = opList.fnArray.some((fn) => fn >= 20 && fn <= 26 || fn === 91);
  if (hasPaths) return 'vector_outline';
  return null;
}

export function extractTextBlocksFromContent(
  textContent: TextContentLike,
  operatorList: OperatorListLike | undefined,
  page: PageGeometryInput
): ExtractedTextBlock[] {
  const rawRuns: RawRunItem[] = [];
  let seq = 0;
  for (const item of textContent.items) {
    seq += 1;
    const parsed = parseRawRun(item, textContent.styles, seq);
    if (parsed) rawRuns.push(parsed);
  }

  if (rawRuns.length === 0) {
    const nonEditable = detectVectorOrRasterOnly(operatorList);
    if (nonEditable) {
      return [
        {
          id: `${page.pageId}_noneditable_1`,
          pageId: page.pageId,
          bbox: { ...page.cropBox },
          rotation: page.rotation,
          columnIndex: 0,
          runs: [],
          plainText: '',
          align: 'left',
          lineHeight: 1.2,
          charSpacing: 0,
          editable: false,
          nonEditableReason: nonEditable,
          offerOcr: true,
        },
      ];
    }
    return [];
  }

  const lines = clusterRunsIntoLines(rawRuns);
  const cols = assignColumns(lines);
  const blocks: ExtractedTextBlock[] = [];
  let blockSeq = 0;

  const sortedColIndices = Array.from(cols.keys()).sort((a, b) => a - b);
  for (const colIdx of sortedColIndices) {
    const colLines = (cols.get(colIdx) ?? []).sort((a, b) => b.baselineY - a.baselineY);
    if (colLines.length === 0) continue;

    const paraGroups: LineCluster[][] = [[colLines[0]]];
    for (let i = 1; i < colLines.length; i++) {
      const prev = colLines[i - 1];
      const cur = colLines[i];
      const avgFontSize = (prev.fontSize + cur.fontSize) / 2;
      const baselineGap = prev.baselineY - cur.baselineY;
      const fontSizeDiff = Math.abs(prev.fontSize - cur.fontSize);
      const indentDiff = Math.abs(prev.xStart - cur.xStart);

      const sameParagraph =
        baselineGap >= 0 &&
        baselineGap <= avgFontSize * 1.85 &&
        fontSizeDiff <= avgFontSize * 0.35 &&
        indentDiff <= 24;

      if (sameParagraph) {
        paraGroups[paraGroups.length - 1].push(cur);
      } else {
        paraGroups.push([cur]);
      }
    }

    for (const pLines of paraGroups) {
      blockSeq += 1;
      const allRuns = pLines.flatMap((l) => l.runs);
      const bbox = unionRects(pLines.map((l) => l.bbox));
      const avgSize = pLines.reduce((s, l) => s + l.fontSize, 0) / pLines.length;
      const avgGap =
        pLines.length > 1
          ? pLines
              .slice(1)
              .reduce((s, l, idx) => s + Math.max(avgSize, pLines[idx].baselineY - l.baselineY), 0) /
            (pLines.length - 1)
          : avgSize * 1.25;

      blocks.push({
        id: `${page.pageId}_block_${blockSeq}`,
        pageId: page.pageId,
        bbox,
        rotation: pLines[0].rotationDeg || page.rotation,
        columnIndex: colIdx,
        runs: allRuns,
        plainText: pLines.map((l) => l.text).join('\n'),
        align: 'left',
        lineHeight: Number(Math.max(1.0, avgGap / Math.max(1, avgSize)).toFixed(2)),
        charSpacing: 0,
        editable: true,
      });
    }
  }

  return blocks;
}

export async function extractTextBlocksFromPdf(
  pdfBytes: Uint8Array,
  pageNumber?: number
): Promise<ExtractedTextBlock[]> {
  const doc = await openPdfjsDocument(pdfBytes);
  try {
    const startPage = pageNumber ?? 1;
    const endPage = pageNumber ?? doc.numPages;
    const allBlocks: ExtractedTextBlock[] = [];

    for (let p = startPage; p <= endPage; p++) {
      const page = await doc.getPage(p);
      try {
        const geom = extractPageGeometry(page);
        const textContent = await page.getTextContent();
        let opList: OperatorListLike | undefined;
        try {
          opList = await page.getOperatorList();
        } catch {
          opList = undefined;
        }
        const pageBlocks = extractTextBlocksFromContent(
          textContent as TextContentLike,
          opList,
          {
            pageId: `page_${p}`,
            mediaBox: geom.mediaBox,
            cropBox: geom.cropBox,
            rotation: geom.rotation,
          }
        );
        allBlocks.push(...pageBlocks);
      } finally {
        page.cleanup();
      }
    }

    return allBlocks;
  } finally {
    await doc.destroy();
  }
}
