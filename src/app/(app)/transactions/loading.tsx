/**
 * The shape of the activity screen while its list loads.
 *
 * A tap must show something at once. The rows are the same height as the real
 * ones, so the list does not jump when the data lands.
 */
export default function TransactionsLoading() {
  return (
    <div className="space-y-4 sm:space-y-5" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading</span>

      <div className="flex items-center justify-between gap-3">
        <div className="skeleton h-7 w-32 rounded-lg" />
        <div className="skeleton h-10 w-24 rounded-field" />
      </div>

      <div className="panel space-y-3 px-3 py-3 sm:px-4">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="space-y-1.5">
              <div className="skeleton h-2.5 w-14 rounded-full" />
              <div className="skeleton h-10 w-full rounded-field" />
            </div>
          ))}
        </div>
      </div>

      <div className="panel divide-y divide-line">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <div key={index} className="flex items-center gap-3 px-4 py-3 sm:px-5">
            <div className="skeleton size-8 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="skeleton h-3 w-2/3 rounded-full" />
              <div className="skeleton h-2.5 w-1/3 rounded-full" />
            </div>
            <div className="skeleton h-4 w-16 shrink-0 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
