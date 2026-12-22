/**
 * A still of the editor, drawn rather than screenshotted.
 *
 * It is a picture of the product, so it stays in step with the product by
 * being built from the same vocabulary: the same sliders, the same crop
 * handles, the same coral Download. The photograph inside it is vector art —
 * nothing to load, nothing to licence, and it reads at any size.
 */

function Slider({ label, value, fill }: { label: string; value: string; fill: number }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[0.8125rem] text-dim">{label}</span>
        <span className="font-mono text-[0.75rem] tabular-nums text-muted">{value}</span>
      </div>
      <div className="mt-2 h-1.5 w-full rounded-full bg-mist-deep">
        <div className="h-full rounded-full bg-violet" style={{ width: `${fill}%` }} />
      </div>
    </div>
  );
}

function RailIcon({ active, children }: { active?: boolean; children: React.ReactNode }) {
  return (
    <span
      className={`grid h-9 w-9 place-items-center rounded-[10px] ${
        active ? "bg-violet-dim text-violet" : "text-muted"
      }`}
    >
      {children}
    </span>
  );
}

/** A corner of the crop box. */
function Handle({ className }: { className: string }) {
  return <span className={`absolute h-2.5 w-2.5 bg-white ${className}`} />;
}

export default function AppPreview() {
  return (
    <div className="relative">
      {/* floating labels */}
      <span className="absolute -left-6 top-[13%] z-20 hidden -rotate-6 items-center gap-2 rounded-full bg-violet px-4 py-2 text-[0.8125rem] font-semibold text-on-violet shadow-[0_12px_30px_-12px_rgba(22,16,28,0.3)] sm:inline-flex">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M8 1.5 9.4 5.3 13.2 6.7 9.4 8.1 8 11.9 6.6 8.1 2.8 6.7 6.6 5.3z"
            fill="currentColor"
          />
          <path d="M13 11v3M11.5 12.5h3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        Background removed
      </span>

      <span className="absolute -right-6 bottom-[12%] z-20 hidden rotate-[5deg] items-center gap-2 rounded-full bg-coral px-4 py-2 text-[0.8125rem] font-semibold text-on-coral shadow-[0_12px_30px_-12px_rgba(22,16,28,0.3)] sm:inline-flex">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="4" cy="4" r="2.1" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="4" cy="12" r="2.1" stroke="currentColor" strokeWidth="1.4" />
          <path d="M5.8 5.4 14 12M14 4 5.8 10.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        Clip trimmed
      </span>

      <span className="absolute left-10 -bottom-5 z-20 hidden items-center gap-2 rounded-full bg-slab px-4 py-2.5 text-[0.8125rem] font-medium text-bright shadow-[0_12px_30px_-12px_rgba(22,16,28,0.3)] ring-1 ring-edge sm:inline-flex">
        <span className="h-2 w-2 rounded-full bg-mint" />
        Ready to download · $0.00
      </span>

      <div className="overflow-hidden rounded-[18px] bg-slab ring-1 ring-edge">
        {/* window bar */}
        <div className="flex items-center gap-3 px-5 py-4">
          <span aria-hidden="true" className="flex shrink-0 gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-mist-deep" />
            <span className="h-2.5 w-2.5 rounded-full bg-mist-deep" />
            <span className="h-2.5 w-2.5 rounded-full bg-mist-deep" />
          </span>
          <span className="truncate font-mono text-[0.8125rem] text-muted">golden-hour.jpg</span>

          <span className="mx-auto hidden rounded-full bg-night p-1 sm:flex">
            <span className="rounded-full bg-bright px-4 py-1.5 text-[0.8125rem] font-semibold text-night">
              Photo
            </span>
            <span className="rounded-full px-4 py-1.5 text-[0.8125rem] font-medium text-muted">
              Video
            </span>
          </span>

          <span className="ml-auto inline-flex shrink-0 items-center gap-2 rounded-full bg-coral px-4 py-2 text-[0.8125rem] font-semibold text-on-coral sm:ml-0">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 2v8m0 0L4.8 6.8M8 10l3.2-3.2M2.6 13h10.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Download
          </span>
        </div>

        <div className="flex border-t border-edge">
          {/* tool rail */}
          <div className="hidden shrink-0 flex-col items-center gap-2 border-r border-edge bg-slab-2 px-3 pb-5 pt-8 sm:flex">
            <RailIcon active>
              <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M4 3v4m0 0v8m0-8h4m6 8v-4m0 0V3m0 8h-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                <circle cx="4" cy="7" r="1.6" fill="currentColor" />
                <circle cx="14" cy="11" r="1.6" fill="currentColor" />
              </svg>
            </RailIcon>
            <RailIcon>
              <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M6 2.5 7 5.3 9.8 6.3 7 7.3 6 10.1 5 7.3 2.2 6.3 5 5.3z" fill="currentColor" />
                <path d="M12.5 8.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" fill="currentColor" />
              </svg>
            </RailIcon>
            <RailIcon>
              <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M9 2.2 10.6 6.5 15 8.1l-4.4 1.6L9 14l-1.6-4.3L3 8.1l4.4-1.6z" fill="currentColor" />
              </svg>
            </RailIcon>
            <RailIcon>
              <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M3.5 4h11M9 4v10M6.4 14h5.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </RailIcon>
            <RailIcon>
              <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <rect x="2.6" y="2.6" width="5.4" height="5.4" rx="1.4" stroke="currentColor" strokeWidth="1.5" />
                <rect x="10" y="2.6" width="5.4" height="5.4" rx="1.4" stroke="currentColor" strokeWidth="1.5" />
                <rect x="2.6" y="10" width="5.4" height="5.4" rx="1.4" stroke="currentColor" strokeWidth="1.5" />
                <rect x="10" y="10" width="5.4" height="5.4" rx="1.4" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </RailIcon>
          </div>

          {/* canvas */}
          <div className="min-w-0 flex-1 bg-slab-2 p-5 sm:p-7">
            <div className="relative">
              <svg
                viewBox="0 0 600 318"
                className="block h-auto w-full rounded-[3px]"
                role="img"
                aria-label="A sunset over hills, open in the photo editor"
              >
                <rect width="600" height="318" fill="#d1a792" />
                <rect y="133" width="600" height="53" fill="#c09183" />
                <circle cx="352" cy="113" r="38" fill="#efd7b5" />
                <path d="M0 205c90-23 150 12 232 9s150-37 236-27c56 7 100 20 132 27v104H0z" fill="#786cb3" />
                <path d="M0 253c104-18 168 9 262 5s168-26 246-17c42 5 72 12 92 16v61H0z" fill="#4d438b" />
                <path d="M78 237l13-23 13 23z" fill="#2f2a5c" />
                <path d="M106 242l11-19 11 19z" fill="#2f2a5c" />
              </svg>

              {/* crop overlay */}
              <div aria-hidden="true" className="absolute inset-0">
                <div className="absolute inset-x-[10%] inset-y-[8%] border border-white/85">
                  <span className="absolute left-1/3 top-0 h-full w-px bg-white/35" />
                  <span className="absolute left-2/3 top-0 h-full w-px bg-white/35" />
                  <span className="absolute left-0 top-1/3 h-px w-full bg-white/35" />
                  <span className="absolute left-0 top-2/3 h-px w-full bg-white/35" />
                  <Handle className="-left-[5px] -top-[5px]" />
                  <Handle className="-right-[5px] -top-[5px]" />
                  <Handle className="-bottom-[5px] -left-[5px]" />
                  <Handle className="-bottom-[5px] -right-[5px]" />
                </div>
              </div>
            </div>
          </div>

          {/* adjust panel */}
          <div className="hidden w-[248px] shrink-0 border-l border-edge px-5 py-5 lg:block">
            <h3 className="font-display text-[0.9375rem] font-bold text-bright">Adjust</h3>
            <div className="mt-4 space-y-4">
              <Slider label="Brightness" value="+12" fill={62} />
              <Slider label="Contrast" value="+8" fill={58} />
              <Slider label="Warmth" value="+24" fill={72} />
              <Slider label="Saturation" value="−5" fill={46} />
            </div>
            <div className="mt-6 flex flex-wrap gap-2">
              {["Auto-enhance", "Remove BG", "Vintage", "B&W"].map((c) => (
                <span
                  key={c}
                  className="rounded-full bg-mist px-3 py-1.5 text-[0.75rem] text-dim"
                >
                  {c}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
