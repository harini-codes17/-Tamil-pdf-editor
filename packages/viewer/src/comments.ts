import type { PdfDocumentModel } from '@chuvadi/document-model';
import type {
  CommentSummaryItem,
  CommentsFilterOptions,
  CommentsSummaryViewModel,
} from './types';

export function buildCommentsSummaryViewModel(
  doc: PdfDocumentModel,
  filter: CommentsFilterOptions = {}
): CommentsSummaryViewModel {
  const status = filter.status ?? 'all';
  const query = (filter.query ?? '').trim().toLowerCase();
  const sortBy = filter.sortBy ?? 'page';
  const authorFilter = filter.author?.trim();

  const allItems: CommentSummaryItem[] = [];
  const authorSet = new Set<string>();
  let openCount = 0;
  let resolvedCount = 0;

  for (let pageIndex = 0; pageIndex < doc.pages.length; pageIndex++) {
    const page = doc.pages[pageIndex];
    for (const annot of page.annotations) {
      if (annot.author && annot.author.trim().length > 0) {
        authorSet.add(annot.author.trim());
      }
      if (annot.resolved) resolvedCount += 1;
      else openCount += 1;

      allItems.push({
        annotation: annot,
        pageIndex,
        pageNumber: page.pageNumber,
        pageId: page.id,
        jumpTarget: {
          pageIndex,
          pageId: page.id,
          rect: annot.rect,
        },
      });
    }
  }

  let filtered = allItems.filter((item) => {
    if (status === 'open' && item.annotation.resolved) return false;
    if (status === 'resolved' && !item.annotation.resolved) return false;
    if (filter.pageId && item.pageId !== filter.pageId) return false;
    if (authorFilter && (item.annotation.author ?? '').trim() !== authorFilter) {
      return false;
    }
    if (query.length > 0) {
      const hay = [
        item.annotation.contents ?? '',
        item.annotation.author ?? '',
        item.annotation.subtype,
        item.annotation.stampText ?? '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  filtered = [...filtered].sort((a, b) => {
    if (sortBy === 'recent') {
      return b.annotation.modifiedAt.localeCompare(a.annotation.modifiedAt);
    }
    if (sortBy === 'author') {
      return (a.annotation.author ?? '').localeCompare(b.annotation.author ?? '');
    }
    if (a.pageNumber !== b.pageNumber) {
      return a.pageNumber - b.pageNumber;
    }
    return a.annotation.modifiedAt.localeCompare(b.annotation.modifiedAt);
  });

  return {
    totalCount: allItems.length,
    openCount,
    resolvedCount,
    authors: Array.from(authorSet).sort(),
    items: filtered,
  };
}
