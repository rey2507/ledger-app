/** The shape of the add screen while the form options load. */
export default function IntakeLoading() {
  return (
    <div className="mx-auto max-w-[960px] space-y-5" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading</span>

      <div className="space-y-2">
        <div className="skeleton h-7 w-36 rounded-lg" />
        <div className="skeleton h-2.5 w-72 max-w-full rounded-full" />
      </div>

      <div className="flex flex-wrap gap-1.5">
        {[0, 1, 2, 3, 4].map((index) => (
          <div key={index} className="skeleton h-9 w-24 rounded-full" />
        ))}
      </div>

      <div className="panel space-y-4 p-5">
        <div className="skeleton h-28 w-full rounded-field" />
        <div className="grid gap-3 sm:grid-cols-2">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="space-y-1.5">
              <div className="skeleton h-2.5 w-16 rounded-full" />
              <div className="skeleton h-10 w-full rounded-field" />
            </div>
          ))}
        </div>
        <div className="skeleton h-11 w-40 rounded-field" />
      </div>

      <div className="panel space-y-3 p-5">
        <div className="skeleton h-4 w-32 rounded-full" />
        <div className="skeleton h-3 w-full rounded-full" />
        <div className="skeleton h-3 w-4/5 rounded-full" />
      </div>
    </div>
  );
}
