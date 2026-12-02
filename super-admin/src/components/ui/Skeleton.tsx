export interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  className?: string;
}

export function Skeleton({
  width = '100%',
  height = 16,
  className = '',
}: SkeletonProps) {
  return (
    <span
      className={`sa-skeleton ${className}`.trim()}
      style={{ width, height }}
      aria-hidden="true"
    />
  );
}
