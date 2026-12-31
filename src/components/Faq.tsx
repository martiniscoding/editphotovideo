import { FAQ } from "./faqData";

export default function Faq() {
  return (
    <section
      id="faq"
      aria-labelledby="faq-heading"
      className="scroll-mt-28 border-y border-edge bg-mist"
    >
      <div className="mx-auto w-full max-w-[860px] px-5 py-20 sm:px-8 sm:py-24">
        <h2
          id="faq-heading"
          className="text-center font-display text-[clamp(2rem,4.6vw,3rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-bright"
        >
          Questions, answered
        </h2>

        <div className="mt-10 space-y-3">
          {FAQ.map(({ q, a }, i) => (
            <details
              key={q}
              open={i === 0}
              className="epv-faq group rounded-[14px] bg-slab px-6 py-5 ring-1 ring-edge"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-5 font-display text-[1rem] font-bold tracking-[-0.01em] text-bright">
                {q}
                <span
                  aria-hidden="true"
                  className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-muted transition-transform duration-300 group-open:rotate-45"
                >
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                    <path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                </span>
              </summary>
              <p className="max-w-[72ch] pt-3 text-[0.9375rem] leading-[1.7] text-muted">{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
