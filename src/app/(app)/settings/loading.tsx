/** The shape of the settings screen while its panels load. */
export default function SettingsLoading() {
  return (
    <div className="space-y-5" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading</span>

      <div className="skeleton h-7 w-32 rounded-lg" />

      <div className="panel flex items-center gap-3 px-5 py-4">
        <div className="skeleton size-11 shrink-0 rounded-full" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="skeleton h-3.5 w-32 rounded-full" />
          <div className="skeleton h-2.5 w-24 rounded-full" />
        </div>
      </div>

      {[0, 1, 2].map((index) => (
        <div key={index} className="panel space-y-3 p-5">
          <div className="skeleton h-4 w-28 rounded-full" />
          <div className="skeleton h-9 w-full rounded-field" />
          <div className="skeleton h-9 w-2/3 rounded-field" />
        </div>
      ))}
    </div>
  );
}
