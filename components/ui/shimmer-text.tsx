export function ShimmerText({ children, label }: { children: string; label?: string }) {
  return (
    <span aria-label={label ?? children} className="agent-progress-loading-text inline-flex h-5 max-w-full items-center truncate leading-5 motion-reduce:animate-none">
      {children}
    </span>
  );
}
