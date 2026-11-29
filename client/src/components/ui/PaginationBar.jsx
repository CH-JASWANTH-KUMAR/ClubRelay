import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from './Button';

export function PaginationBar({
  pagination,
  onPageChange,
  itemLabel = 'total',
  className = '',
  compact = false,
}) {
  if (!pagination || pagination.totalPages <= 1) return null;

  const { page, totalPages, total, hasPrevPage, hasNextPage } = pagination;
  const canPrev = typeof hasPrevPage === 'boolean' ? hasPrevPage : page > 1;
  const canNext = typeof hasNextPage === 'boolean' ? hasNextPage : page < totalPages;

  return (
    <div
      className={`flex items-center justify-between gap-2 pt-3 border-t border-border text-xs ${className}`}
    >
      <span className="text-mutedSlate">
        {compact
          ? `Page ${page} / ${totalPages}`
          : `Page ${page} of ${totalPages} (${total} ${itemLabel})`}
      </span>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!canPrev}
          onClick={() => onPageChange(Math.max(1, page - 1))}
          aria-label="Previous page"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          {!compact && 'Previous'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!canNext}
          onClick={() => onPageChange(page + 1)}
          aria-label="Next page"
        >
          {!compact && 'Next'}
          <ChevronRight className="w-3.5 h-3.5" />
        </Button>
      </div>
    </div>
  );
}

