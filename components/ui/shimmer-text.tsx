export function ShimmerText({ children, label }: { children: string; label?: string }) {
  return (
    <span aria-label={label ?? children} className="agent-progress-loading-text max-w-full truncate motion-reduce:animate-none">
      {children}
    </span>
  );
}
