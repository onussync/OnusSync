export interface PaginationInfo {
  currentPage: number;
  totalPages: number;
  hasPrevious: boolean;
  hasNext: boolean;
}

export function computePaginationInfo(
  offset: number,
  limit: number,
  total: number,
): PaginationInfo {
  const safeLimit = Math.max(1, limit);
  const safeOffset = Math.max(0, offset);
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  const currentPage = Math.min(totalPages, Math.floor(safeOffset / safeLimit) + 1);

  return {
    currentPage,
    totalPages,
    hasPrevious: safeOffset > 0,
    hasNext: safeOffset + safeLimit < total,
  };
}

export function getPreviousOffset(offset: number, limit: number): number {
  return Math.max(0, offset - Math.max(1, limit));
}

export function getNextOffset(offset: number, limit: number, total: number): number {
  const safeLimit = Math.max(1, limit);
  const next = offset + safeLimit;
  return next < total ? next : offset;
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

