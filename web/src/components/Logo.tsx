export function Logo({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight text-slate-900 ${className}`}>
      <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="6" className="fill-emerald-600" />
        <path d="M8 8.5h8M8 12h8M8 15.5h4.5" stroke="white" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="16.5" cy="15.7" r="1.6" className="fill-emerald-200" />
      </svg>
      Sourced
    </span>
  );
}
