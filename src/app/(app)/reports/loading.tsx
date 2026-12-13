/** The shape of the reports screen while its figures load. */
export default function ReportsLoading() {
  return (
    <div className="space-y-5" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading</span>

      <div className="space-y-2">
        <div className="skeleton h-7 w-32 rounded-lg" />
        <div className="skeleton h-2.5 w-64 max-w-full rounded-full" />
      </div>

      <div className="panel flex flex-wrap gap-2 px-4 py-3">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="skeleton h-9 w-32 rounded-field" />
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {[0, 1, 2, 3, 4].map((index) => (
          <div key={index} className="panel space-y-2 p-4">
            <div className="skeleton h-2.5 w-16 rounded-full" />
            <div className="skeleton h-5 w-24 rounded-md" />
          </div>
        ))}
      </div>

      <div className="panel space-y-3 p-5">
        <div className="skeleton h-4 w-32 rounded-full" />
        <div className="skeleton h-[170px] w-full rounded-field" />
      </div>

      <div className="panel divide-y divide-line">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="flex items-center justify-between gap-3 px-5 py-3">
            <div className="skeleton h-3 w-32 rounded-full" />
            <div className="skeleton h-3.5 w-20 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
