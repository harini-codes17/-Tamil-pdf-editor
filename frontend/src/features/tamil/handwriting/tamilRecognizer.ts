import {
  TAMIL_PROTOTYPES,
  getPrototypeStrokeVariants,
  type Stroke,
  type StrokePoint,
  type TamilCharCategory,
} from './tamilPrototypes';

export interface RecognitionCandidate {
  text: string;
  score: number; // 0..1 confidence
  category: TamilCharCategory;
}

const GRID = 32;
const GRID_AREA = GRID * GRID;
const INF = 1e6;

interface CompiledVariant {
  text: string;
  category: TamilCharCategory;
  aspectHint: number;
  strokeRange: [number, number];
  variantStrokes: number;
  points: number[]; // flat indices y * GRID + x
  dt: Float32Array; // 32x32 Chamfer distance transform
  hog: Float32Array; // 64-dim L2-normalized 4x4x4 directional histogram
  centerMassX: number;
  centerMassY: number;
}

function strokeLength(stroke: Stroke): number {
  let len = 0;
  for (let i = 1; i < stroke.length; i++) {
    len += Math.hypot(stroke[i].x - stroke[i - 1].x, stroke[i].y - stroke[i - 1].y);
  }
  return len;
}

function computeBounds(strokes: Stroke[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const s of strokes) {
    for (const p of s) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      count++;
    }
  }
  return { minX, maxX, minY, maxY, count };
}

function normalizeStrokes(strokes: Stroke[]): {
  norm: Stroke[];
  rawWidth: number;
  rawHeight: number;
  aspect: number;
} {
  const { minX, maxX, minY, maxY } = computeBounds(strokes);
  const rawWidth = Math.max(0, maxX - minX);
  const rawHeight = Math.max(0, maxY - minY);
  const span = Math.max(rawWidth, rawHeight, 1e-4);
  const offX = (span - rawWidth) / 2;
  const offY = (span - rawHeight) / 2;

  const norm: Stroke[] = strokes.map((s) =>
    s.map((p) => ({
      x: Math.max(0, Math.min(1, (p.x - minX + offX) / span)),
      y: Math.max(0, Math.min(1, (p.y - minY + offY) / span)),
    }))
  );

  const aspect = rawHeight > 1e-3 ? rawWidth / rawHeight : 1.0;
  return { norm, rawWidth, rawHeight, aspect };
}

function rasterizeStrokes(normStrokes: Stroke[]): {
  grid: Uint8Array;
  points: number[];
  centerMassX: number;
  centerMassY: number;
} {
  const grid = new Uint8Array(GRID_AREA);
  const pad = 2;
  const active = GRID - 1 - pad * 2; // 27

  const plot = (gx: number, gy: number) => {
    const ix = Math.max(0, Math.min(GRID - 1, Math.round(gx)));
    const iy = Math.max(0, Math.min(GRID - 1, Math.round(gy)));
    grid[iy * GRID + ix] = 1;
  };

  for (const s of normStrokes) {
    if (s.length === 0) continue;
    if (s.length === 1) {
      plot(pad + s[0].x * active, pad + s[0].y * active);
      continue;
    }
    for (let i = 1; i < s.length; i++) {
      const a = s[i - 1];
      const b = s[i];
      const x0 = pad + a.x * active;
      const y0 = pad + a.y * active;
      const x1 = pad + b.x * active;
      const y1 = pad + b.y * active;
      const dist = Math.hypot(x1 - x0, y1 - y0);
      const steps = Math.max(1, Math.ceil(dist * 2));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        plot(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
      }
    }
  }

  const points: number[] = [];
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const idx = y * GRID + x;
      if (grid[idx]) {
        points.push(idx);
        sumX += x / (GRID - 1);
        sumY += y / (GRID - 1);
      }
    }
  }
  const n = Math.max(1, points.length);
  return { grid, points, centerMassX: sumX / n, centerMassY: sumY / n };
}

function computeDistanceTransform(grid: Uint8Array): Float32Array {
  const dt = new Float32Array(GRID_AREA);
  for (let i = 0; i < GRID_AREA; i++) {
    dt[i] = grid[i] ? 0 : INF;
  }
  const diag = 1.4142135;

  // Forward pass
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const idx = y * GRID + x;
      let d = dt[idx];
      if (d === 0) continue;
      if (x > 0) d = Math.min(d, dt[idx - 1] + 1);
      if (y > 0) d = Math.min(d, dt[idx - GRID] + 1);
      if (x > 0 && y > 0) d = Math.min(d, dt[idx - GRID - 1] + diag);
      if (x < GRID - 1 && y > 0) d = Math.min(d, dt[idx - GRID + 1] + diag);
      dt[idx] = d;
    }
  }

  // Backward pass
  for (let y = GRID - 1; y >= 0; y--) {
    for (let x = GRID - 1; x >= 0; x--) {
      const idx = y * GRID + x;
      let d = dt[idx];
      if (d === 0) continue;
      if (x < GRID - 1) d = Math.min(d, dt[idx + 1] + 1);
      if (y < GRID - 1) d = Math.min(d, dt[idx + GRID] + 1);
      if (x < GRID - 1 && y < GRID - 1) d = Math.min(d, dt[idx + GRID + 1] + diag);
      if (x > 0 && y < GRID - 1) d = Math.min(d, dt[idx + GRID - 1] + diag);
      dt[idx] = d;
    }
  }
  return dt;
}

/**
 * 4x4 spatial x 4-orientation unsigned directional histogram (64-dim).
 * Unsigned orientation [0, pi) makes matching invariant to stroke drawing direction
 * (e.g. left-to-right vs right-to-left) while sharply separating loops vs straight bars.
 */
function computeDirectionalHistogram(normStrokes: Stroke[]): Float32Array {
  const hist = new Float32Array(64);
  for (const s of normStrokes) {
    for (let i = 1; i < s.length; i++) {
      const a = s[i - 1];
      const b = s[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const segLen = Math.hypot(dx, dy);
      if (segLen < 1e-5) continue;

      let angle = Math.atan2(dy, dx);
      if (angle < 0) angle += Math.PI;
      if (angle >= Math.PI) angle -= Math.PI;
      const oriFloat = (angle / Math.PI) * 4;
      const ori0 = Math.floor(oriFloat) % 4;
      const ori1 = (ori0 + 1) % 4;
      const w1 = oriFloat - Math.floor(oriFloat);
      const w0 = 1 - w1;

      const steps = Math.max(1, Math.ceil(segLen / 0.04));
      const stepWeight = segLen / steps;
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) / steps;
        const mx = Math.max(0, Math.min(0.9999, a.x + dx * t));
        const my = Math.max(0, Math.min(0.9999, a.y + dy * t));
        const cx = Math.min(3, Math.floor(mx * 4));
        const cy = Math.min(3, Math.floor(my * 4));
        const base = (cy * 4 + cx) * 4;
        hist[base + ori0] += stepWeight * w0;
        hist[base + ori1] += stepWeight * w1;
      }
    }
  }

  let normSq = 0;
  for (let i = 0; i < 64; i++) normSq += hist[i] * hist[i];
  const norm = Math.sqrt(normSq);
  if (norm > 1e-6) {
    for (let i = 0; i < 64; i++) hist[i] /= norm;
  }
  return hist;
}

function cosineSim(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Math.max(0, Math.min(1, dot));
}

function isAythamCluster(strokes: Stroke[]): boolean {
  if (strokes.length !== 3) return false;
  const { minX, maxX, minY, maxY } = computeBounds(strokes);
  const fullW = Math.max(1e-3, maxX - minX);
  const fullH = Math.max(1e-3, maxY - minY);
  const fullSpan = Math.max(fullW, fullH);
  if (fullSpan < 8) return false;

  const stats = strokes.map((s) => {
    const b = computeBounds([s]);
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const sp = Math.max(b.maxX - b.minX, b.maxY - b.minY);
    return { cx, cy, sp };
  });

  // Each dot must be relatively compact compared to total triangle span
  if (stats.some((st) => st.sp > fullSpan * 0.42)) return false;

  // One top dot, two lower dots separated horizontally
  const sortedY = [...stats].sort((a, b) => a.cy - b.cy);
  const top = sortedY[0];
  const b1 = sortedY[1];
  const b2 = sortedY[2];
  const yGap = (b1.cy + b2.cy) / 2 - top.cy;
  const xGap = Math.abs(b1.cx - b2.cx);
  return yGap > fullH * 0.25 && xGap > fullW * 0.3;
}

// Precompile all prototypes once at module initialization
const COMPILED_VARIANTS: CompiledVariant[] = (() => {
  const out: CompiledVariant[] = [];
  for (const proto of TAMIL_PROTOTYPES) {
    const strokeVariants = getPrototypeStrokeVariants(proto);
    for (const rawVariant of strokeVariants) {
      const { norm } = normalizeStrokes(rawVariant);
      const { grid, points, centerMassX, centerMassY } = rasterizeStrokes(norm);
      const dt = computeDistanceTransform(grid);
      const hog = computeDirectionalHistogram(norm);
      out.push({
        text: proto.text,
        category: proto.category,
        aspectHint: proto.aspectHint,
        strokeRange: proto.strokeRange,
        variantStrokes: rawVariant.length,
        points,
        dt,
        hog,
        centerMassX,
        centerMassY,
      });
    }
  }
  return out;
})();

export function recognizeTamilStrokes(
  strokes: Stroke[],
  topK = 5
): RecognitionCandidate[] {
  const validStrokes = strokes.filter((s) => s.length > 0);
  if (validStrokes.length === 0) return [];

  let totalLen = 0;
  for (const s of validStrokes) {
    totalLen += strokeLength(s);
  }

  // Ignore accidental micro-clicks (< 3px total movement with 1 stroke)
  if (validStrokes.length === 1 && totalLen < 3) {
    return [];
  }

  const { minX, maxX, minY, maxY } = computeBounds(validStrokes);
  const rawW = maxX - minX;
  const rawH = maxY - minY;
  const rawDiag = Math.hypot(rawW, rawH);

  // Deliberate compact dot stroke -> pulli (்)
  if (
    validStrokes.length === 1 &&
    totalLen >= 3 &&
    ((rawW <= 16 && rawH <= 16) || (rawDiag <= 20 && totalLen <= 65))
  ) {
    const dotCandidates: RecognitionCandidate[] = [
      { text: '்', score: 0.94, category: 'pulli' },
      { text: 'ஃ', score: 0.42, category: 'aytham' },
      { text: 'ு', score: 0.35, category: 'vowel_sign' },
      { text: 'ட', score: 0.28, category: 'mei' },
      { text: 'ர', score: 0.22, category: 'mei' },
    ];
    return dotCandidates.slice(0, Math.max(1, topK));
  }

  const aythamDetected = isAythamCluster(validStrokes);
  const { norm, aspect } = normalizeStrokes(validStrokes);
  const { grid, points: inputPts, centerMassX, centerMassY } = rasterizeStrokes(norm);
  const inputDT = computeDistanceTransform(grid);
  const inputHog = computeDirectionalHistogram(norm);
  const strokeCount = validStrokes.length;

  const bestByChar = new Map<string, RecognitionCandidate>();

  for (const variant of COMPILED_VARIANTS) {
    if (variant.points.length === 0 || inputPts.length === 0) continue;

    // 1) Bidirectional Chamfer distance-transform similarity
    let fwdSum = 0;
    for (let i = 0; i < inputPts.length; i++) {
      fwdSum += variant.dt[inputPts[i]];
    }
    const fwdMean = fwdSum / inputPts.length;

    let bwdSum = 0;
    for (let i = 0; i < variant.points.length; i++) {
      bwdSum += inputDT[variant.points[i]];
    }
    const bwdMean = bwdSum / variant.points.length;

    const bidirDist = 0.5 * (fwdMean + bwdMean);
    const chamferSim = Math.exp(-bidirDist / 2.75);

    // 2) 4x4 spatial x 4-orientation directional histogram cosine similarity
    const hogSim = cosineSim(inputHog, variant.hog);

    // 3) Structural features: stroke range, aspect ratio, center of mass
    let structBonus = 0;
    const [minS, maxS] = variant.strokeRange;
    if (strokeCount >= minS && strokeCount <= maxS) {
      structBonus += 0.05;
    } else {
      const sDist = strokeCount < minS ? minS - strokeCount : strokeCount - maxS;
      structBonus -= Math.min(0.08, sDist * 0.025);
    }

    if (rawW > 10 && rawH > 10 && variant.aspectHint > 0) {
      const aspectDiff = Math.abs(Math.log(Math.max(0.2, aspect) / variant.aspectHint));
      structBonus -= Math.min(0.07, aspectDiff * 0.045);
    }

    const cmDist = Math.hypot(centerMassX - variant.centerMassX, centerMassY - variant.centerMassY);
    structBonus += Math.max(-0.04, 0.03 - cmDist * 0.14);

    // Slight preference for primary base letters over complex uyirmei unless stroke matches ligature closely
    const catPrior =
      variant.category === 'uyir' ||
      variant.category === 'mei' ||
      variant.category === 'aytham' ||
      variant.category === 'grantha'
        ? 0.015
        : variant.category === 'vowel_sign'
          ? 0.005
          : 0.0;

    let combined = 0.55 * chamferSim + 0.37 * hogSim + structBonus + catPrior;

    if (aythamDetected && variant.text === 'ஃ') {
      combined = Math.max(combined, 0.92);
    } else if (!aythamDetected && variant.text === 'ஃ' && strokeCount !== 3) {
      combined -= 0.15;
    }

    // Penalize pulli if user drew a large multi-stroke character
    if (variant.text === '்' && (strokeCount > 1 || rawDiag > 35)) {
      combined -= 0.35;
    }

    const clamped = Math.max(0, Math.min(0.99, Number(combined.toFixed(4))));
    const prev = bestByChar.get(variant.text);
    if (!prev || clamped > prev.score) {
      bestByChar.set(variant.text, {
        text: variant.text,
        score: clamped,
        category: variant.category,
      });
    }
  }

  return Array.from(bestByChar.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, topK));
}

export function getStrokeLength(stroke: Stroke): number {
  return strokeLength(stroke);
}

export type { Stroke, StrokePoint, TamilCharCategory };
