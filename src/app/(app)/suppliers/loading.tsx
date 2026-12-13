/** The shape of the supplier screen while the contact list loads. */
export default function SuppliersLoading() {
  return (
    <div className="space-y-5" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading</span>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-2">
          <div className="skeleton h-7 w-36 rounded-lg" />
          <div className="skeleton h-2.5 w-56 max-w-full rounded-full" />
        </div>
        <div className="flex gap-2">
          <div className="skeleton h-9 w-24 rounded-field" />
          <div className="skeleton h-9 w-28 rounded-field" />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="panel space-y-2 p-3.5">
            <div className="skeleton h-2.5 w-16 rounded-full" />
            <div className="skeleton h-4 w-20 rounded-md" />
          </div>
        ))}
      </div>

      <div className="panel flex items-center gap-2 px-4 py-3">
        <div className="skeleton h-9 flex-1 rounded-field" />
        <div className="skeleton h-9 w-16 rounded-field" />
      </div>

      <div className="panel divide-y divide-line">
        {[0, 1, 2, 3, 4].map((index) => (
          <div key={index} className="flex items-start gap-3 px-4 py-3 sm:px-5">
            <div className="skeleton mt-0.5 size-9 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="skeleton h-3 w-2/5 rounded-full" />
              <div className="skeleton h-2.5 w-3/5 rounded-full" />
              <div className="skeleton h-2.5 w-1/2 rounded-full" />
            </div>
            <div className="skeleton h-3.5 w-16 shrink-0 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
