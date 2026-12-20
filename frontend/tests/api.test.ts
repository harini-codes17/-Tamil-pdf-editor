import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, extractFilename } from '../src/lib/api';

describe('api.ts unified error parsing and RFC 5987 filename extraction', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('extracts error.message, error.code, and status from unified error envelope', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            detail: 'Fallback detail message',
            error: {
              code: 'TAMIL_UNICODE_REQUIRED',
              message: 'No Tamil Unicode text detected in PDF.',
              details: { pageCount: 2 },
            },
          }),
          { status: 422, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    await expect(api.health()).rejects.toMatchObject({
      name: 'Error',
      status: 422,
      code: 'TAMIL_UNICODE_REQUIRED',
      detail: 'No Tamil Unicode text detected in PDF.',
      message: 'No Tamil Unicode text detected in PDF.',
      details: { pageCount: 2 },
    });
  });

  it('falls back to detail when error object is absent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: 'Legacy detail error' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );

    try {
      await api.health();
      throw new Error('Expected rejection');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(400);
      expect(apiErr.message).toBe('Legacy detail error');
      expect(apiErr.detail).toBe('Legacy detail error');
    }
  });

  it('decodes RFC 5987 UTF-8 filenames including Tamil script', () => {
    const encoded = encodeURIComponent('தமிழ்_tamil.docx');
    const res = new Response(null, {
      headers: {
        'Content-Disposition': `attachment; filename="download.docx"; filename*=UTF-8''${encoded}`,
      },
    });
    expect(extractFilename(res, 'fallback.docx')).toBe('தமிழ்_tamil.docx');
  });

  it('falls back to ASCII filename and default fallback when UTF-8 parameter is absent', () => {
    const asciiRes = new Response(null, {
      headers: { 'Content-Disposition': 'attachment; filename="chuvadi-merged.pdf"' },
    });
    expect(extractFilename(asciiRes, 'fallback.pdf')).toBe('chuvadi-merged.pdf');

    const emptyRes = new Response(null);
    expect(extractFilename(emptyRes, 'fallback.pdf')).toBe('fallback.pdf');
  });
});
