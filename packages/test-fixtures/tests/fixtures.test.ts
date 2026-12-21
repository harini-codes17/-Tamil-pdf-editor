import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  extractPdfjsSummary,
  openWithQpdfRepairFallback,
  qpdfCheck,
} from '@chuvadi/pdf-engine-adapters';
import {
  FIXTURE_FILENAMES,
  generateAllFixtures,
  type FixtureFilename,
} from '../src/index';

describe('@chuvadi/test-fixtures', () => {
  let tempDir = '';
  let generated: Record<FixtureFilename, string>;

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'chuvadi-fixtures-'));
    generated = await generateAllFixtures(tempDir);
  }, 60_000);

  afterAll(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('generates all 14 synthetic fixtures cleanly', () => {
    expect(Object.keys(generated)).toHaveLength(FIXTURE_FILENAMES.length);
  });

  it('validates all non-damaged unencrypted fixtures with qpdfCheck exit code 0 and pdfjs-dist', async () => {
    const standardFixtures = FIXTURE_FILENAMES.filter(
      (n) => n !== 'encrypted-aes256.pdf' && n !== 'damaged-xref.pdf'
    );

    for (const name of standardFixtures) {
      const bytes = new Uint8Array(await readFile(generated[name]));
      const check = await qpdfCheck(bytes);
      expect(check.exitCode, `${name} qpdfCheck stderr: ${check.stderr}`).toBe(0);
      expect(check.ok).toBe(true);

      const summary = await extractPdfjsSummary(bytes);
      expect(summary.pageCount, `${name} pageCount`).toBeGreaterThan(0);
    }
  }, 60_000);

  it('verifies large-520p, mixed-rotated, tamil-unicode, vector-outline, and scanned-skewed invariants', async () => {
    const largeBytes = new Uint8Array(await readFile(generated['large-520p.pdf']));
    const largeSummary = await extractPdfjsSummary(largeBytes);
    expect(largeSummary.pageCount).toBe(520);
    expect(largeSummary.bookmarks.length).toBeGreaterThanOrEqual(4);

    const mixedBytes = new Uint8Array(await readFile(generated['mixed-rotated.pdf']));
    const mixedSummary = await extractPdfjsSummary(mixedBytes);
    expect(mixedSummary.pages.map((p) => p.rotation)).toEqual([0, 90, 180, 270]);
    expect(mixedSummary.pages[0].cropBox.x).toBe(20);
    expect(mixedSummary.pages[0].cropBox.y).toBe(30);

    const tamilBytes = new Uint8Array(await readFile(generated['tamil-unicode.pdf']));
    const tamilSummary = await extractPdfjsSummary(tamilBytes);
    expect(tamilSummary.pages[0].text).toContain('வணக்கம்');

    const vectorBytes = new Uint8Array(await readFile(generated['vector-outline.pdf']));
    const vectorSummary = await extractPdfjsSummary(vectorBytes);
    expect(vectorSummary.pages[0].hasTextLayer).toBe(false);

    const scannedBytes = new Uint8Array(await readFile(generated['scanned-skewed.pdf']));
    const scannedSummary = await extractPdfjsSummary(scannedBytes);
    expect(scannedSummary.pages[0].hasTextLayer).toBe(false);
  }, 60_000);

  it('verifies encrypted-aes256 password check and damaged-xref qpdfRepair fallback', async () => {
    const encBytes = new Uint8Array(await readFile(generated['encrypted-aes256.pdf']));
    const noPw = await qpdfCheck(encBytes);
    expect(noPw.ok).toBe(false);

    const withPw = await qpdfCheck(encBytes, 'chuvadi-user');
    expect(withPw.exitCode).toBe(0);
    const encSummary = await extractPdfjsSummary(encBytes, { password: 'chuvadi-user' });
    expect(encSummary.pages[0].text).toContain('Encrypted AES-256');

    const damagedBytes = new Uint8Array(await readFile(generated['damaged-xref.pdf']));
    const damagedCheck = await qpdfCheck(damagedBytes);
    expect(damagedCheck.ok).toBe(false);

    const repaired = await openWithQpdfRepairFallback(damagedBytes);
    expect(repaired.repairedOnOpen).toBe(true);
    const postCheck = await qpdfCheck(repaired.bytes);
    expect(postCheck.exitCode).toBe(0);
    const repairedSummary = await extractPdfjsSummary(repaired.bytes);
    expect(repairedSummary.pages[0].text).toContain('Recovered Document Body');
  });
});
