import type { AnnotationModel, Rect } from '@chuvadi/document-model';
import type { AnnotationAppearanceResult, AnnotationPageContext } from './types';

export function parseHexColorRgb(hex: string | undefined, fallback: readonly [number, number, number] = [0.06, 0.46, 0.43]): [number, number, number] {
  if (!hex) return [fallback[0], fallback[1], fallback[2]];
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r / 255, g / 255, b / 255];
    }
  } else if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r / 255, g / 255, b / 255];
    }
  }
  return [fallback[0], fallback[1], fallback[2]];
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(3).replace(/\.?0+$/, '') || '0' : '0';
}

export function escapePdfLiteralString(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (ch === '\\') out += '\\\\';
    else if (ch === '(') out += '\\(';
    else if (ch === ')') out += '\\)';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code >= 32 && code <= 126) out += ch;
    else out += ' ';
  }
  return out;
}

export function normalizeRectQuads(rect: Rect, quadPoints?: readonly number[]): Rect[] {
  if (!quadPoints || quadPoints.length < 8) {
    return [rect];
  }
  const boxes: Rect[] = [];
  for (let i = 0; i + 7 < quadPoints.length; i += 8) {
    const xs = [quadPoints[i], quadPoints[i + 2], quadPoints[i + 4], quadPoints[i + 6]];
    const ys = [quadPoints[i + 1], quadPoints[i + 3], quadPoints[i + 5], quadPoints[i + 7]];
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    boxes.push({
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    });
  }
  return boxes.length > 0 ? boxes : [rect];
}

export function rectToQuadPoints(rect: Rect): number[] {
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.width;
  const y1 = rect.y + rect.height;
  // ISO 32000 QuadPoints order: top-left, top-right, bottom-left, bottom-right
  return [x0, y1, x1, y1, x0, y0, x1, y0];
}

/**
 * Generates an ISO 32000 Form XObject appearance stream body (`/AP << /N ... >>`)
 * in local annotation coordinates `[0, 0, w, h]`.
 */
export function generateAnnotationAppearanceStream(
  annot: AnnotationModel,
  context: AnnotationPageContext = {}
): AnnotationAppearanceResult {
  const w = Math.max(4, annot.rect.width);
  const h = Math.max(4, annot.rect.height);
  const bbox: readonly [number, number, number, number] = [0, 0, w, h];
  const fontRes = context.fontResourceName ?? 'F1';
  const gsName = context.extGStateName ?? 'GS0';

  const [sr, sg, sb] = parseHexColorRgb(annot.color, [0.06, 0.46, 0.43]);
  const hasFill = Boolean(annot.fillColor);
  const [fr, fg, fb] = parseHexColorRgb(annot.fillColor, [sr, sg, sb]);
  const opacity = Math.max(0, Math.min(1, annot.opacity ?? 1));
  const strokeW = Math.max(0.5, annot.strokeWidth || 1.5);
  const usesOpacity = opacity < 0.999 || annot.subtype === 'Highlight';

  const ops: string[] = ['q'];
  if (usesOpacity) {
    ops.push(`/${gsName} gs`);
  }

  let usesFont = false;
  let fontText = '';

  const localBoxes = normalizeRectQuads(annot.rect, annot.quadPoints).map((b) => ({
    x: b.x - annot.rect.x,
    y: b.y - annot.rect.y,
    width: b.width,
    height: b.height,
  }));

  switch (annot.subtype) {
    case 'Highlight': {
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} rg`);
      for (const box of localBoxes) {
        ops.push(`${fmt(box.x)} ${fmt(box.y)} ${fmt(box.width)} ${fmt(box.height)} re f`);
      }
      break;
    }

    case 'Underline': {
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG`);
      ops.push(`${fmt(Math.min(strokeW, 2))} w 1 J`);
      for (const box of localBoxes) {
        const y = Math.max(1, box.y + 1.5);
        ops.push(`${fmt(box.x)} ${fmt(y)} m ${fmt(box.x + box.width)} ${fmt(y)} l S`);
      }
      break;
    }

    case 'StrikeOut': {
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG`);
      ops.push(`${fmt(Math.min(strokeW, 2))} w 1 J`);
      for (const box of localBoxes) {
        const y = box.y + box.height * 0.5;
        ops.push(`${fmt(box.x)} ${fmt(y)} m ${fmt(box.x + box.width)} ${fmt(y)} l S`);
      }
      break;
    }

    case 'Squiggly': {
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG`);
      ops.push(`${fmt(Math.min(strokeW, 1.5))} w 1 J 1 j`);
      for (const box of localBoxes) {
        const step = 4;
        const amp = Math.min(2.5, Math.max(1.2, box.height * 0.14));
        const baseY = box.y + amp + 0.5;
        let x = box.x;
        let up = true;
        ops.push(`${fmt(x)} ${fmt(baseY)} m`);
        while (x < box.x + box.width) {
          x = Math.min(box.x + box.width, x + step);
          const py = up ? baseY + amp : baseY - amp;
          ops.push(`${fmt(x)} ${fmt(py)} l`);
          up = !up;
        }
        ops.push('S');
      }
      break;
    }

    case 'Ink': {
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG`);
      ops.push(`${fmt(strokeW)} w 1 J 1 j`);
      const paths = annot.inkPaths ?? [];
      for (const path of paths) {
        if (path.length === 0) continue;
        if (path.length === 1) {
          const px = path[0].x - annot.rect.x;
          const py = path[0].y - annot.rect.y;
          ops.push(`${fmt(px)} ${fmt(py)} m ${fmt(px + 0.1)} ${fmt(py)} l S`);
          continue;
        }
        const first = path[0];
        ops.push(`${fmt(first.x - annot.rect.x)} ${fmt(first.y - annot.rect.y)} m`);
        for (let i = 1; i < path.length; i++) {
          ops.push(`${fmt(path[i].x - annot.rect.x)} ${fmt(path[i].y - annot.rect.y)} l`);
        }
        ops.push('S');
      }
      break;
    }

    case 'Line': {
      const pad = Math.max(2, strokeW);
      const x1 = pad;
      const y1 = h / 2;
      const x2 = Math.max(pad + 2, w - pad);
      const y2 = h / 2;
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG`);
      ops.push(`${fmt(strokeW)} w 1 J 1 j`);
      ops.push(`${fmt(x1)} ${fmt(y1)} m ${fmt(x2)} ${fmt(y2)} l S`);
      if (annot.arrowEnd && annot.arrowEnd !== 'none') {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const headLen = Math.min(12, Math.max(6, strokeW * 4));
        const spread = Math.PI / 6;
        const wx1 = x2 - headLen * Math.cos(angle - spread);
        const wy1 = y2 - headLen * Math.sin(angle - spread);
        const wx2 = x2 - headLen * Math.cos(angle + spread);
        const wy2 = y2 - headLen * Math.sin(angle + spread);
        if (annot.arrowEnd === 'closed') {
          ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} rg`);
          ops.push(`${fmt(x2)} ${fmt(y2)} m ${fmt(wx1)} ${fmt(wy1)} l ${fmt(wx2)} ${fmt(wy2)} l h B`);
        } else {
          ops.push(`${fmt(wx1)} ${fmt(wy1)} m ${fmt(x2)} ${fmt(y2)} l ${fmt(wx2)} ${fmt(wy2)} l S`);
        }
      }
      break;
    }

    case 'Square': {
      const half = strokeW / 2;
      const rx = half;
      const ry = half;
      const rw = Math.max(1, w - strokeW);
      const rh = Math.max(1, h - strokeW);
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG`);
      ops.push(`${fmt(strokeW)} w`);
      if (hasFill) {
        ops.push(`${fmt(fr)} ${fmt(fg)} ${fmt(fb)} rg`);
        ops.push(`${fmt(rx)} ${fmt(ry)} ${fmt(rw)} ${fmt(rh)} re B`);
      } else {
        ops.push(`${fmt(rx)} ${fmt(ry)} ${fmt(rw)} ${fmt(rh)} re S`);
      }
      break;
    }

    case 'Circle': {
      const half = strokeW / 2;
      const cx = w / 2;
      const cy = h / 2;
      const rx = Math.max(1, w / 2 - half);
      const ry = Math.max(1, h / 2 - half);
      const k = 0.5522847498;
      const ox = rx * k;
      const oy = ry * k;
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG`);
      ops.push(`${fmt(strokeW)} w`);
      if (hasFill) {
        ops.push(`${fmt(fr)} ${fmt(fg)} ${fmt(fb)} rg`);
      }
      ops.push(`${fmt(cx + rx)} ${fmt(cy)} m`);
      ops.push(`${fmt(cx + rx)} ${fmt(cy + oy)} ${fmt(cx + ox)} ${fmt(cy + ry)} ${fmt(cx)} ${fmt(cy + ry)} c`);
      ops.push(`${fmt(cx - ox)} ${fmt(cy + ry)} ${fmt(cx - rx)} ${fmt(cy + oy)} ${fmt(cx - rx)} ${fmt(cy)} c`);
      ops.push(`${fmt(cx - rx)} ${fmt(cy - oy)} ${fmt(cx - ox)} ${fmt(cy - ry)} ${fmt(cx)} ${fmt(cy - ry)} c`);
      ops.push(`${fmt(cx + ox)} ${fmt(cy - ry)} ${fmt(cx + rx)} ${fmt(cy - oy)} ${fmt(cx + rx)} ${fmt(cy)} c`);
      ops.push(hasFill ? 'B' : 'S');
      break;
    }

    case 'Text': {
      // Sticky note icon badge with corner fold and resolved checkmark when resolved
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} rg`);
      ops.push(`0.2 0.2 0.2 RG 1 w 1 J 1 j`);
      const fold = Math.min(w, h) * 0.28;
      ops.push(`1 1 m ${fmt(w - 1)} 1 l ${fmt(w - 1)} ${fmt(h - 1 - fold)} l ${fmt(w - 1 - fold)} ${fmt(h - 1)} l 1 ${fmt(h - 1)} l h B`);
      ops.push(`${fmt(w - 1 - fold)} ${fmt(h - 1)} m ${fmt(w - 1 - fold)} ${fmt(h - 1 - fold)} l ${fmt(w - 1)} ${fmt(h - 1 - fold)} l S`);
      if (annot.resolved) {
        ops.push(`0.05 0.45 0.35 RG 1.8 w`);
        ops.push(`${fmt(w * 0.25)} ${fmt(h * 0.42)} m ${fmt(w * 0.42)} ${fmt(h * 0.25)} l ${fmt(w * 0.72)} ${fmt(h * 0.62)} l S`);
      } else {
        ops.push(`${fmt(w * 0.22)} ${fmt(h * 0.62)} m ${fmt(w * 0.72)} ${fmt(h * 0.62)} l S`);
        ops.push(`${fmt(w * 0.22)} ${fmt(h * 0.42)} m ${fmt(w * 0.72)} ${fmt(h * 0.42)} l S`);
      }
      break;
    }

    case 'Stamp': {
      usesFont = true;
      fontText = (annot.stampText ?? annot.contents ?? 'APPROVED').toUpperCase();
      const pad = 2;
      const fontSize = Math.max(8, Math.min(18, h * 0.45));
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG`);
      ops.push(`${fmt(Math.max(1.5, strokeW))} w`);
      if (hasFill) {
        ops.push(`${fmt(fr)} ${fmt(fg)} ${fmt(fb)} rg`);
        ops.push(`${fmt(pad)} ${fmt(pad)} ${fmt(Math.max(1, w - pad * 2))} ${fmt(Math.max(1, h - pad * 2))} re B`);
      } else {
        ops.push(`${fmt(pad)} ${fmt(pad)} ${fmt(Math.max(1, w - pad * 2))} ${fmt(Math.max(1, h - pad * 2))} re S`);
      }
      ops.push('BT');
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} rg`);
      ops.push(`/${fontRes} ${fmt(fontSize)} Tf`);
      ops.push(`1 0 0 1 ${fmt(6)} ${fmt((h - fontSize * 0.72) / 2)} Tm`);
      ops.push(`(${escapePdfLiteralString(fontText)}) Tj`);
      ops.push('ET');
      break;
    }

    case 'FreeText': {
      usesFont = true;
      fontText = annot.contents ?? '';
      const fontSize = 11;
      if (hasFill) {
        ops.push(`${fmt(fr)} ${fmt(fg)} ${fmt(fb)} rg`);
        ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG ${fmt(strokeW)} w`);
        ops.push(`0.5 0.5 ${fmt(Math.max(1, w - 1))} ${fmt(Math.max(1, h - 1))} re B`);
      } else if (strokeW > 0) {
        ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG ${fmt(strokeW)} w`);
        ops.push(`0.5 0.5 ${fmt(Math.max(1, w - 1))} ${fmt(Math.max(1, h - 1))} re S`);
      }
      ops.push('BT');
      ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} rg`);
      ops.push(`/${fontRes} ${fmt(fontSize)} Tf`);
      ops.push(`1 0 0 1 4 ${fmt(Math.max(3, h - fontSize - 3))} Tm`);
      ops.push(`(${escapePdfLiteralString(fontText)}) Tj`);
      ops.push('ET');
      break;
    }

    case 'Link': {
      // Subtle invisible or thin underline appearance so /AP /N exists on Link annotations
      if (strokeW > 0) {
        ops.push(`${fmt(sr)} ${fmt(sg)} ${fmt(sb)} RG ${fmt(Math.min(strokeW, 1))} w`);
        ops.push(`0 0.5 m ${fmt(w)} 0.5 l S`);
      }
      break;
    }
  }

  ops.push('Q');

  return {
    streamOperators: ops.join('\n'),
    bbox,
    usesOpacity,
    usesFont,
    fontText,
  };
}
