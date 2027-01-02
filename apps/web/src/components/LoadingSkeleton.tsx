export function LoadingSkeleton({ label }: { label: string }) {
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className="page-loading"
      role="status"
    >
      <span className="page-loading-label">{label}</span>
      <span aria-hidden="true" className="page-loading-lines">
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}
