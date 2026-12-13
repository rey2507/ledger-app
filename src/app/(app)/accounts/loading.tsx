/** The shape of the accounts screen while the balances load. */
export default function AccountsLoading() {
  return (
    <div className="space-y-5" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading</span>

      <div className="space-y-2">
        <div className="skeleton h-7 w-32 rounded-lg" />
        <div className="skeleton h-2.5 w-60 max-w-full rounded-full" />
      </div>

      <div className="panel divide-y divide-line">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="flex items-center justify-between gap-3 px-5 py-4">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="skeleton h-3.5 w-32 rounded-full" />
              <div className="skeleton h-2.5 w-24 rounded-full" />
            </div>
            <div className="skeleton h-4 w-20 shrink-0 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
