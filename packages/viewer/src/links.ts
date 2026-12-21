import type { LinkModel, PageModel, PdfDocumentModel } from '@chuvadi/document-model';
import type { ResolvedLinkAction } from './types';

const ALLOWED_URI_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function isSafeExternalUri(rawUri: string): boolean {
  try {
    const parsed = new URL(rawUri.trim());
    return ALLOWED_URI_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

export function resolveLinkAction(
  link: LinkModel,
  pages: readonly PageModel[],
  namedDestinations: PdfDocumentModel['namedDestinations'] = {}
): ResolvedLinkAction {
  if (link.kind === 'uri') {
    const uri = (link.uri ?? '').trim();
    if (!uri || !isSafeExternalUri(uri)) {
      return {
        kind: 'unresolved',
        linkId: link.id,
        reason: uri ? `Unsafe or unsupported URI scheme: ${uri}` : 'Missing URI',
      };
    }
    return {
      kind: 'uri',
      linkId: link.id,
      uri,
      requiresConfirmation: true,
    };
  }

  let resolvedPageId = link.targetPageId ?? null;
  let resolvedTop = link.top;

  if (!resolvedPageId && link.targetDestName) {
    const dest = namedDestinations[link.targetDestName];
    if (dest) {
      resolvedPageId = dest.pageId;
      resolvedTop = resolvedTop ?? dest.top;
    }
  }

  if (resolvedPageId) {
    const pageIndex = pages.findIndex((p) => p.id === resolvedPageId);
    if (pageIndex >= 0) {
      return {
        kind: 'goto',
        linkId: link.id,
        pageIndex,
        pageId: resolvedPageId,
        top: resolvedTop,
      };
    }
  }

  return {
    kind: 'unresolved',
    linkId: link.id,
    reason: 'Destination page not found in document',
  };
}
