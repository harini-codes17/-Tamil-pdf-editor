import type { InkSmoothingAlgorithm, Point2D } from './types';

function distSq(a: Point2D, b: Point2D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

function perpendicularDistance(pt: Point2D, lineStart: Point2D, lineEnd: Point2D): number {
  const dx = lineEnd.x - lineStart.x;
  const dy = lineEnd.y - lineStart.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    return Math.sqrt(distSq(pt, lineStart));
  }
  const t = ((pt.x - lineStart.x) * dx + (pt.y - lineStart.y) * dy) / lenSq;
  const projX = lineStart.x + t * dx;
  const projY = lineStart.y + t * dy;
  return Math.hypot(pt.x - projX, pt.y - projY);
}

/**
 * Ramer-Douglas-Peucker polyline simplification preserving start & end points.
 */
export function simplifyPointsRdp(points: readonly Point2D[], tolerance: number): Point2D[] {
  if (points.length <= 2 || tolerance <= 0) {
    return points.map((p) => ({ x: p.x, y: p.y }));
  }

  let maxDist = 0;
  let splitIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];

  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }

  if (maxDist > tolerance) {
    const left = simplifyPointsRdp(points.slice(0, splitIdx + 1), tolerance);
    const right = simplifyPointsRdp(points.slice(splitIdx), tolerance);
    return [...left.slice(0, -1), ...right];
  }

  return [{ x: first.x, y: first.y }, { x: last.x, y: last.y }];
}

function chaikinPass(points: readonly Point2D[]): Point2D[] {
  if (points.length < 3) {
    return points.map((p) => ({ x: p.x, y: p.y }));
  }
  const out: Point2D[] = [{ x: points[0].x, y: points[0].y }];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    out.push({
      x: 0.75 * p0.x + 0.25 * p1.x,
      y: 0.75 * p0.y + 0.25 * p1.y,
    });
    out.push({
      x: 0.25 * p0.x + 0.75 * p1.x,
      y: 0.25 * p0.y + 0.75 * p1.y,
    });
  }
  out.push({ x: points[points.length - 1].x, y: points[points.length - 1].y });
  return out;
}

function catmullRomSample(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  t: number
): Point2D {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x:
      0.5 *
      (2 * p1.x +
        (-p0.x + p2.x) * t +
        (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
        (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
    y:
      0.5 *
      (2 * p1.y +
        (-p0.y + p2.y) * t +
        (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
        (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
  };
}

/**
 * Simplifies raw pointer samples with RDP (`tolerance`) and smooths via
 * `'catmull-rom'` spline interpolation or `'chaikin'` corner cutting.
 */
export function smoothInkStroke(
  points: readonly Point2D[],
  algorithm: InkSmoothingAlgorithm = 'catmull-rom',
  tolerance = 0.75
): Point2D[] {
  if (points.length === 0) return [];
  if (points.length === 1) return [{ x: points[0].x, y: points[0].y }];

  // Deduplicate adjacent identical samples
  const deduped: Point2D[] = [{ x: points[0].x, y: points[0].y }];
  for (let i = 1; i < points.length; i++) {
    const prev = deduped[deduped.length - 1];
    if (distSq(prev, points[i]) > 1e-8) {
      deduped.push({ x: points[i].x, y: points[i].y });
    }
  }
  if (deduped.length <= 2) return deduped;

  const simplified = simplifyPointsRdp(deduped, Math.max(0, tolerance));
  if (simplified.length <= 2) return simplified;

  if (algorithm === 'chaikin') {
    return chaikinPass(chaikinPass(simplified));
  }

  // Catmull-Rom uniform spline with phantom endpoint reflection
  const subdivisions = 4;
  const out: Point2D[] = [];
  for (let i = 0; i < simplified.length - 1; i++) {
    const p1 = simplified[i];
    const p2 = simplified[i + 1];
    const p0 =
      i === 0
        ? { x: 2 * p1.x - p2.x, y: 2 * p1.y - p2.y }
        : simplified[i - 1];
    const p3 =
      i + 2 >= simplified.length
        ? { x: 2 * p2.x - p1.x, y: 2 * p2.y - p1.y }
        : simplified[i + 2];

    for (let s = 0; s < subdivisions; s++) {
      out.push(catmullRomSample(p0, p1, p2, p3, s / subdivisions));
    }
  }
  const last = simplified[simplified.length - 1];
  out.push({ x: last.x, y: last.y });
  return out;
}

function segmentOutsideIntervals(
  a: Point2D,
  b: Point2D,
  center: Point2D,
  radius: number
): Array<[number, number]> {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const fx = a.x - center.x;
  const fy = a.y - center.y;
  const r2 = radius * radius;

  const aa = dx * dx + dy * dy;
  if (aa <= 1e-12) {
    return fx * fx + fy * fy > r2 ? [[0, 1]] : [];
  }

  const bb = 2 * (fx * dx + fy * dy);
  const cc = fx * fx + fy * fy - r2;
  const disc = bb * bb - 4 * aa * cc;

  if (disc <= 0) {
    // Line does not cross circle boundary; either wholly inside or wholly outside
    const midX = a.x + 0.5 * dx - center.x;
    const midY = a.y + 0.5 * dy - center.y;
    return midX * midX + midY * midY > r2 ? [[0, 1]] : [];
  }

  const sqrtDisc = Math.sqrt(disc);
  const t1 = (-bb - sqrtDisc) / (2 * aa);
  const t2 = (-bb + sqrtDisc) / (2 * aa);
  const enter = Math.max(0, Math.min(t1, t2));
  const exit = Math.min(1, Math.max(t1, t2));

  if (exit <= 0 || enter >= 1 || enter >= exit) {
    const midX = a.x + 0.5 * dx - center.x;
    const midY = a.y + 0.5 * dy - center.y;
    return midX * midX + midY * midY > r2 ? [[0, 1]] : [];
  }

  const intervals: Array<[number, number]> = [];
  if (enter > 1e-6) {
    intervals.push([0, enter]);
  }
  if (exit < 1 - 1e-6) {
    intervals.push([exit, 1]);
  }
  return intervals;
}

function lerpPoint(a: Point2D, b: Point2D, t: number): Point2D {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/**
 * Splits/trims ink subpaths intersecting an eraser circle `(eraserPoint, radius)`.
 */
export function eraseInkPaths(
  inkPaths: ReadonlyArray<ReadonlyArray<Point2D>>,
  eraserPoint: Point2D,
  radius: number
): { readonly paths: Point2D[][]; readonly modified: boolean } {
  const effectiveRadius = Math.max(0.5, radius);
  const r2 = effectiveRadius * effectiveRadius;
  const result: Point2D[][] = [];
  let modified = false;

  for (const path of inkPaths) {
    if (path.length === 0) continue;
    if (path.length === 1) {
      if (distSq(path[0], eraserPoint) > r2) {
        result.push([{ x: path[0].x, y: path[0].y }]);
      } else {
        modified = true;
      }
      continue;
    }

    let currentSubpath: Point2D[] = [];
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i];
      const b = path[i + 1];
      const intervals = segmentOutsideIntervals(a, b, eraserPoint, effectiveRadius);

      if (intervals.length === 0) {
        modified = true;
        if (currentSubpath.length >= 2) {
          result.push(currentSubpath);
        }
        currentSubpath = [];
        continue;
      }

      if (intervals.length === 1 && intervals[0][0] === 0 && intervals[0][1] === 1) {
        if (currentSubpath.length === 0) {
          currentSubpath.push({ x: a.x, y: a.y });
        }
        currentSubpath.push({ x: b.x, y: b.y });
        continue;
      }

      modified = true;
      for (const [tStart, tEnd] of intervals) {
        const pStart = tStart === 0 ? { x: a.x, y: a.y } : lerpPoint(a, b, tStart);
        const pEnd = tEnd === 1 ? { x: b.x, y: b.y } : lerpPoint(a, b, tEnd);
        if (tStart === 0 && currentSubpath.length > 0) {
          currentSubpath.push(pEnd);
        } else {
          if (currentSubpath.length >= 2) {
            result.push(currentSubpath);
          }
          currentSubpath = [pStart, pEnd];
        }
        if (tEnd < 1) {
          if (currentSubpath.length >= 2) {
            result.push(currentSubpath);
          }
          currentSubpath = [];
        }
      }
    }

    if (currentSubpath.length >= 2) {
      result.push(currentSubpath);
    }
  }

  return { paths: result, modified };
}
