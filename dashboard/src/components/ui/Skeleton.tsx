import { cn } from '../../utils/cn';
import './Skeleton.css';

interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  className?: string;
}

/** Accessible loading placeholder for cards, lists, and tables. */
export function Skeleton({ width = '100%', height = 16, className }: SkeletonProps) {
  return (
    <span
      aria-hidden="true"
      className={cn('ui-skeleton', className)}
      style={{ width, height }}
    />
  );
}
