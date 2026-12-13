/**
 * The shape of the overview while its numbers load.
 *
 * The skeleton mirrors the real page — greeting, the ledger cover, the profit
 * line, an action card and recent rows — so the layout does not jump when data
 * lands.
 */
export function DashboardSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading</span>

      <div className="space-y-2.5 px-0.5 pt-0.5">
        <div className="skeleton h-2.5 w-28 rounded-full" />
        <div className="skeleton h-8 w-56 max-w-full rounded-lg" />
        <div className="skeleton h-3.5 w-80 max-w-full rounded-full" />
      </div>

      <div className="overflow-hidden rounded-[20px] bg-cover">
        <div className="px-5 pb-4 pt-4">
          <div className="flex items-baseline justify-between">
            <div className="skeleton h-2.5 w-24 rounded-full bg-white/15" />
            <div className="skeleton h-2.5 w-24 rounded-full bg-white/15" />
          </div>
          <div className="skeleton mt-3 h-10 w-40 max-w-full rounded-lg bg-white/15" />
          <div className="mt-4 flex gap-5 border-t border-cover-line pt-3">
            <div className="skeleton h-2.5 w-24 rounded-full bg-white/15" />
            <div className="skeleton h-2.5 w-24 rounded-full bg-white/15" />
          </div>
        </div>
        <div className="border-t border-cover-line">
          {[0, 1].map((index) => (
            <div
              key={index}
              className={
                index === 1
                  ? "flex items-center justify-between gap-3 border-t border-cover-line px-5 py-3"
                  : "flex items-center justify-between gap-3 px-5 py-3"
              }
            >
              <div className="space-y-1.5">
                <div className="skeleton h-2.5 w-28 rounded-full bg-white/15" />
                <div className="skeleton h-2.5 w-36 rounded-full bg-white/10" />
              </div>
              <div className="skeleton h-4 w-16 rounded-full bg-white/15" />
            </div>
          ))}
        </div>
      </div>

      <div className="flex items-baseline justify-between gap-4 border-b border-line px-0.5 pb-3">
        <div className="min-w-0 space-y-1.5">
          <div className="skeleton h-3 w-28 rounded-full" />
          <div className="skeleton h-2.5 w-56 max-w-full rounded-full" />
        </div>
        <div className="skeleton h-4 w-16 shrink-0 rounded-full" />
      </div>

      <div className="grid gap-4">
        <div className="panel min-w-0 space-y-3 p-5">
          <div className="skeleton h-4 w-40 rounded-full" />
          {[0, 1, 2].map((index) => (
            <div key={index} className="flex items-center gap-3 border-b border-line pb-3 last:border-0 last:pb-0">
              <div className="skeleton size-8 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="skeleton h-3 w-2/3 rounded-full" />
                <div className="skeleton h-2.5 w-1/2 rounded-full" />
              </div>
              <div className="skeleton h-3.5 w-16 shrink-0 rounded-full" />
            </div>
          ))}
        </div>
        <div className="panel min-w-0 space-y-3 p-5">
          <div className="skeleton h-4 w-32 rounded-full" />
          <div className="skeleton h-20 w-full rounded-field" />
          <div className="skeleton h-9 w-full rounded-field" />
        </div>
      </div>

      <div className="panel min-w-0 space-y-3 p-5">
        <div className="skeleton h-4 w-32 rounded-full" />
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="flex items-center gap-4 border-b border-line pb-2.5 last:border-0 last:pb-0">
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
