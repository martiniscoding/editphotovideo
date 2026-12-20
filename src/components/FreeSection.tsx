const CLAIMS = ["No account to create", "No trial that runs out", "No feature behind a paywall"];

export default function FreeSection() {
  return (
    <section id="pricing" aria-labelledby="pricing-heading" className="scroll-mt-20">
      <div className="mx-auto w-full max-w-[1280px] px-5 py-6 sm:px-8 sm:py-10">
        <div className="relative overflow-hidden rounded-[26px] bg-violet px-7 py-12 sm:px-14 sm:py-16">
          {/* One ring, bled off the corner: the only ornament on the page. */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -right-10 -top-24 h-80 w-80 rounded-full border-[26px] border-on-violet/10"
          />

          <div className="relative flex flex-col items-start gap-8 sm:flex-row sm:items-center sm:gap-14">
            <p className="font-display text-[clamp(5rem,14vw,11rem)] font-extrabold leading-[0.78] tracking-[-0.05em] text-on-violet">
              $0
            </p>

            <div className="min-w-0">
              <h2
                id="pricing-heading"
                className="font-display text-[clamp(1.75rem,3.6vw,2.5rem)] font-extrabold leading-[1.08] tracking-[-0.03em] text-on-violet"
              >
                Free means free. For real.
              </h2>
              <ul className="mt-5 space-y-2.5">
                {CLAIMS.map((c) => (
                  <li
                    key={c}
                    className="flex items-center gap-3 text-[1rem] font-semibold text-on-violet"
                  >
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="shrink-0">
                      <path
                        d="M2.8 8.4 6.2 11.8 13.2 4.6"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    {c}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
