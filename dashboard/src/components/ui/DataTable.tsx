import type { ReactNode } from 'react';
import { cn } from '../../utils/cn';
import { Alert } from './Alert';
import { Button } from './Button';
import { EmptyState } from './EmptyState';
import type { IconName } from './Icons';
import { Skeleton } from './Skeleton';
import './DataTable.css';

export interface DataTableColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right' | 'center';
  className?: string;
  render: (row: T) => ReactNode;
}

export interface DataTableProps<T> {
  columns: ReadonlyArray<DataTableColumn<T>>;
  rows: ReadonlyArray<T>;
  rowKey: (row: T) => string;
  loading?: boolean;
  loadingRows?: number;
  error?: string | null;
  onRetry?: () => void;
  emptyIcon?: IconName;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  selectedRowKey?: string | null;
  onRowClick?: (row: T) => void;
  className?: string;
  ariaLabel?: string;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  loadingRows = 4,
  error = null,
  onRetry,
  emptyIcon = 'fileText',
  emptyTitle = 'No records found',
  emptyDescription,
  emptyAction,
  selectedRowKey,
  onRowClick,
  className,
  ariaLabel,
}: DataTableProps<T>) {
  if (error) {
    return (
      <div className={cn('ui-data-table__state', className)}>
        <Alert tone="danger">
          <div className="ui-data-table__error-row">
            <span>{error}</span>
            {onRetry && (
              <Button variant="secondary" size="sm" onClick={onRetry}>
                Retry
              </Button>
            )}
          </div>
        </Alert>
      </div>
    );
  }

  if (loading && rows.length === 0) {
    return (
      <div className={cn('ui-table-wrap', className)} aria-busy="true">
        <table className="ui-table" aria-label={ariaLabel}>
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col.key} scope="col" className={col.className}>
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: loadingRows }).map((_, idx) => (
              <tr key={idx}>
                {columns.map((col) => (
                  <td key={col.key}>
                    <Skeleton height={16} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (!loading && rows.length === 0) {
    return (
      <EmptyState
        icon={emptyIcon}
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
        compact
        className={className}
      />
    );
  }

  return (
    <div className={cn('ui-table-wrap', className)}>
      <table className="ui-table" aria-label={ariaLabel}>
        <thead>
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className={cn(col.align && `ui-data-table__align-${col.align}`, col.className)}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const key = rowKey(row);
            const selected = selectedRowKey !== undefined && selectedRowKey === key;
            return (
              <tr
                key={key}
                className={cn(
                  onRowClick && 'ui-data-table__row--interactive',
                  selected && 'ui-data-table__row--selected',
                )}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={cn(col.align && `ui-data-table__align-${col.align}`, col.className)}
                  >
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
