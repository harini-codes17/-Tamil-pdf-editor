import {
  BUNDLED_FONT_FILES,
  checkGlyphCoverage,
  loadBundledFontBytes,
  loadPdfLibDocument,
} from '@chuvadi/pdf-engine-adapters';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFName,
  PDFRawStream,
  PDFRef,
} from 'pdf-lib';
import type {
  BundledFontCandidate,
  EmbeddedFontCandidate,
  FontLadderResolution,
} from './types';

const TAMIL_CHAR_REGEX = /[\u0B80-\u0BFF]/;

let defaultBundledFontsPromise: Promise<readonly BundledFontCandidate[]> | null = null;

function stripSubsetPrefix(name: string): string {
  const plusIdx = name.indexOf('+');
  if (plusIdx === 6 && /^[A-Z]{6}\+/.test(name)) {
    return name.slice(7);
  }
  return name.replace(/^\//, '');
}

function normalizeFontKey(name: string): string {
  return stripSubsetPrefix(name)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function inferBoldItalic(name: string): { isBold: boolean; isItalic: boolean } {
  const lower = name.toLowerCase();
  return {
    isBold: /bold|bd|heavy|black|semibold/.test(lower),
    isItalic: /italic|oblique|slant/.test(lower),
  };
}

function checkCandidateCoverage(
  candidate: { readonly bytes?: Uint8Array; readonly coveredCodePoints?: ReadonlySet<number> },
  requiredText: string
): { readonly supported: boolean; readonly missingChars: readonly string[] } {
  if (candidate.bytes && candidate.bytes.byteLength > 0) {
    try {
      const cov = checkGlyphCoverage(candidate.bytes, requiredText);
      return { supported: cov.supported, missingChars: cov.missingChars };
    } catch {
      // Fallback to coveredCodePoints if bytes cannot be parsed as SFNT
    }
  }
  if (candidate.coveredCodePoints) {
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const ch of requiredText) {
      if (/\s/.test(ch)) continue;
      const cp = ch.codePointAt(0);
      if (cp !== undefined && !candidate.coveredCodePoints.has(cp) && !seen.has(ch)) {
        seen.add(ch);
        missing.push(ch);
      }
    }
    return { supported: missing.length === 0, missingChars: missing };
  }
  return { supported: false, missingChars: Array.from(requiredText.replace(/\s+/g, '')) };
}

function defaultMetricsCompatForFile(fileName: string): readonly string[] {
  switch (fileName) {
    case 'LiberationSans-Regular.ttf':
      return ['Helvetica', 'Arial', 'LiberationSans', 'LiberationSans-Regular', 'HelveticaNeue', 'SanFrancisco', 'F1'];
    case 'LiberationSans-Bold.ttf':
      return ['Helvetica-Bold', 'Arial-Bold', 'Arial-BoldMT', 'LiberationSans-Bold'];
    case 'LiberationSans-Italic.ttf':
      return ['Helvetica-Oblique', 'Arial-Italic', 'Arial-ItalicMT', 'LiberationSans-Italic'];
    case 'LiberationSans-BoldItalic.ttf':
      return ['Helvetica-BoldOblique', 'Arial-BoldItalic', 'LiberationSans-BoldItalic'];
    case 'NotoSansTamil-Regular.ttf':
      return ['NotoSansTamil', 'NotoSansTamil-Regular', 'NotoSansTamilSubset', 'Latha'];
    case 'NotoSansTamil-Bold.ttf':
      return ['NotoSansTamil-Bold', 'Latha-Bold'];
    case 'NotoSans-Regular.ttf':
      return ['NotoSans', 'NotoSans-Regular', 'SegoeUI', 'Roboto'];
    case 'NotoSans-Bold.ttf':
      return ['NotoSans-Bold', 'SegoeUI-Bold', 'Roboto-Bold'];
    default:
      return [];
  }
}

export async function loadDefaultBundledFonts(
  browserBaseUrl = '/fonts'
): Promise<readonly BundledFontCandidate[]> {
  if (!defaultBundledFontsPromise || browserBaseUrl !== '/fonts') {
    const loader = Promise.all(
      BUNDLED_FONT_FILES.map(async (fileName) => {
        const bytes = await loadBundledFontBytes(fileName, browserBaseUrl);
        const name = fileName.replace(/\.ttf$/i, '');
        const { isBold, isItalic } = inferBoldItalic(name);
        const script: 'tamil' | 'latin' | 'multi' = fileName.includes('Tamil')
          ? 'tamil'
          : fileName.startsWith('NotoSans-')
            ? 'multi'
            : 'latin';
        return {
          name,
          fileName,
          bytes,
          metricsCompatibleWith: defaultMetricsCompatForFile(fileName),
          script,
          isBold,
          isItalic,
        } satisfies BundledFontCandidate;
      })
    );
    if (browserBaseUrl === '/fonts') {
      defaultBundledFontsPromise = loader;
    }
    return loader;
  }
  return defaultBundledFontsPromise;
}

export async function extractEmbeddedFontsFromPdf(
  docBytes: Uint8Array
): Promise<readonly EmbeddedFontCandidate[]> {
  const doc = await loadPdfLibDocument(docBytes, { ignoreEncryption: true });
  const results: EmbeddedFontCandidate[] = [];
  const seenKeys = new Set<string>();

  const collectFromFontDict = (fontDict: PDFDict) => {
    const baseFontObj = fontDict.lookup(PDFName.of('BaseFont'));
    const baseFontName = baseFontObj instanceof PDFName
      ? baseFontObj.decodeText()
      : 'EmbeddedFont';

    const visitDescriptor = (descDict: PDFDict | undefined, nameHint: string) => {
      if (!descDict) return;
      const fontFileRef =
        descDict.get(PDFName.of('FontFile2')) ??
        descDict.get(PDFName.of('FontFile3')) ??
        descDict.get(PDFName.of('FontFile'));
      const resolvedStream = fontFileRef
        ? fontFileRef instanceof PDFRef
          ? doc.context.lookup(fontFileRef)
          : fontFileRef
        : undefined;
      const stream = resolvedStream instanceof PDFRawStream ? resolvedStream : undefined;
      if (!stream) return;

      const key = `${nameHint}::${fontFileRef instanceof PDFRef ? fontFileRef.objectNumber : results.length}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);

      let bytes: Uint8Array;
      try {
        bytes = decodePDFRawStream(stream).decode();
      } catch {
        bytes = stream.contents;
      }
      const { isBold, isItalic } = inferBoldItalic(nameHint);
      results.push({
        name: stripSubsetPrefix(nameHint),
        bytes,
        isBold,
        isItalic,
      });
    };

    const directDesc = fontDict.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
    if (directDesc) {
      visitDescriptor(directDesc, baseFontName);
    }

    const descendants = fontDict.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray);
    if (descendants) {
      for (let i = 0; i < descendants.size(); i++) {
        const cidRef = descendants.get(i);
        const cidDict = doc.context.lookupMaybe(cidRef, PDFDict);
        if (cidDict) {
          const cidDesc = cidDict.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
          visitDescriptor(cidDesc, baseFontName);
        }
      }
    }
  };

  for (const page of doc.getPages()) {
    const res = page.node.Resources();
    const fontDict = res?.lookupMaybe(PDFName.of('Font'), PDFDict);
    if (!fontDict) continue;
    for (const [, ref] of fontDict.entries()) {
      const fDict = doc.context.lookupMaybe(ref, PDFDict);
      if (fDict) {
        collectFromFontDict(fDict);
      }
    }
  }

  return results;
}

/**
 * 3-tier font resolution ladder:
 *   Tier 1: Requested embedded font whose `cmap` covers 100% of `requiredText`.
 *   Tier 2: Metric-compatible bundled font covering 100% of `requiredText` (with fallback notice).
 *   Tier 3: Bundled Unicode substitute (NotoSansTamil / NotoSans) covering `requiredText` (with fallback notice).
 */
export function resolveFontLadder(
  requestedFontName: string,
  requiredText: string,
  embeddedFonts: readonly EmbeddedFontCandidate[],
  bundledFonts: readonly BundledFontCandidate[]
): FontLadderResolution {
  const cleanRequested = stripSubsetPrefix(requestedFontName || 'NotoSans-Regular');
  const reqNorm = normalizeFontKey(cleanRequested);
  const { isBold: reqBold, isItalic: reqItalic } = inferBoldItalic(cleanRequested);
  const needsTamil = TAMIL_CHAR_REGEX.test(requiredText);

  let missingFromRequested: readonly string[] = [];

  // Tier 1: Embedded font matching requested name with full cmap coverage
  const matchingEmbedded = embeddedFonts.filter((ef) => {
    const eNorm = normalizeFontKey(ef.name);
    return eNorm === reqNorm || eNorm.includes(reqNorm) || reqNorm.includes(eNorm);
  });

  for (const ef of matchingEmbedded) {
    const cov = checkCandidateCoverage(ef, requiredText);
    if (cov.supported) {
      return {
        tier: 1,
        fontName: ef.name,
        fontBytes: ef.bytes,
        missingGlyphsBeforeFallback: [],
      };
    }
    if (cov.missingChars.length > 0 && missingFromRequested.length === 0) {
      missingFromRequested = cov.missingChars;
    }
  }

  // Also check if an embedded font wasn't matched by name when requestedFontName is a PDF resource alias (e.g., F1)
  if (matchingEmbedded.length === 0 && embeddedFonts.length > 0) {
    for (const ef of embeddedFonts) {
      const cov = checkCandidateCoverage(ef, requiredText);
      if (cov.supported && normalizeFontKey(ef.name) === reqNorm) {
        return {
          tier: 1,
          fontName: ef.name,
          fontBytes: ef.bytes,
          missingGlyphsBeforeFallback: [],
        };
      }
      if (cov.missingChars.length > 0 && missingFromRequested.length === 0) {
        missingFromRequested = cov.missingChars;
      }
    }
  }

  // Tier 2: Metric-compatible bundled font covering 100% of requiredText
  const tier2Candidates = bundledFonts.filter((bf) => {
    const compatList = bf.metricsCompatibleWith ?? defaultMetricsCompatForFile(bf.fileName);
    const bfNorm = normalizeFontKey(bf.name);
    if (bfNorm === reqNorm) return true;
    return compatList.some((alias) => {
      const aNorm = normalizeFontKey(alias);
      return aNorm === reqNorm || (reqNorm.length >= 4 && (aNorm.includes(reqNorm) || reqNorm.includes(aNorm)));
    });
  });

  // Sort Tier 2 by bold/italic match
  const sortedTier2 = [...tier2Candidates].sort((a, b) => {
    const scoreA = (Boolean(a.isBold) === reqBold ? 2 : 0) + (Boolean(a.isItalic) === reqItalic ? 1 : 0);
    const scoreB = (Boolean(b.isBold) === reqBold ? 2 : 0) + (Boolean(b.isItalic) === reqItalic ? 1 : 0);
    return scoreB - scoreA;
  });

  for (const bf of sortedTier2) {
    const cov = checkCandidateCoverage(bf, requiredText);
    if (cov.supported) {
      return {
        tier: 2,
        fontName: bf.name,
        fontBytes: bf.bytes,
        fileName: bf.fileName,
        substitutedFontNotice: {
          originalFont: cleanRequested,
          substituteFont: bf.name,
        },
        missingGlyphsBeforeFallback: missingFromRequested,
      };
    }
    if (cov.missingChars.length > 0 && missingFromRequested.length === 0) {
      missingFromRequested = cov.missingChars;
    }
  }

  // Tier 3: Bundled Unicode substitute (NotoSansTamil for Tamil, NotoSans otherwise)
  const prioritizedTier3 = [...bundledFonts].sort((a, b) => {
    const scriptScore = (f: BundledFontCandidate): number => {
      if (needsTamil) {
        if (f.fileName.includes('NotoSansTamil')) return 10;
        if (f.fileName.includes('NotoSans')) return 5;
        return 1;
      }
      if (f.fileName.includes('NotoSans-')) return 10;
      if (f.fileName.includes('LiberationSans')) return 6;
      return 2;
    };
    const styleScore = (f: BundledFontCandidate): number =>
      (Boolean(f.isBold) === reqBold ? 2 : 0) + (Boolean(f.isItalic) === reqItalic ? 1 : 0);
    return scriptScore(b) + styleScore(b) - (scriptScore(a) + styleScore(a));
  });

  for (const bf of prioritizedTier3) {
    const cov = checkCandidateCoverage(bf, requiredText);
    if (cov.supported) {
      return {
        tier: 3,
        fontName: bf.name,
        fontBytes: bf.bytes,
        fileName: bf.fileName,
        substitutedFontNotice: {
          originalFont: cleanRequested,
          substituteFont: bf.name,
        },
        missingGlyphsBeforeFallback: missingFromRequested,
      };
    }
  }

  // Best-effort partial coverage fallback if a rare glyph is missing everywhere
  let bestCandidate: BundledFontCandidate | undefined = prioritizedTier3[0];
  let bestRatio = -1;
  for (const bf of prioritizedTier3) {
    const cov = checkGlyphCoverage(bf.bytes, requiredText);
    if (cov.coverageRatio > bestRatio) {
      bestRatio = cov.coverageRatio;
      bestCandidate = bf;
    }
  }

  if (!bestCandidate) {
    throw new Error(`No bundled fonts available to resolve "${requestedFontName}"`);
  }

  return {
    tier: 3,
    fontName: bestCandidate.name,
    fontBytes: bestCandidate.bytes,
    fileName: bestCandidate.fileName,
    substitutedFontNotice: {
      originalFont: cleanRequested,
      substituteFont: bestCandidate.name,
    },
    missingGlyphsBeforeFallback: missingFromRequested,
  };
}
