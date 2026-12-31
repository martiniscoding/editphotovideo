const STEPS = [
  {
    n: "01",
    tone: "text-violet",
    title: "Drop it in",
    blurb: "Drag a photo or video onto the page. That's the whole onboarding.",
  },
  {
    n: "02",
    tone: "text-coral",
    title: "Make it yours",
    blurb: "Crop, cut, color, caption — every tool is already switched on.",
  },
  {
    n: "03",
    tone: "text-mint",
    title: "Take it home",
    blurb: 'Hit download. No checkout, no "upgrade to export" surprise.',
  },
];

export default function HowItWorks() {
  return (
    <section
      id="how"
      aria-labelledby="how-heading"
      className="scroll-mt-28 border-y border-edge bg-mist"
    >
      <div className="mx-auto w-full max-w-[1280px] px-5 py-20 sm:px-8 sm:py-24">
        <h2
          id="how-heading"
          className="max-w-[20ch] font-display text-[clamp(2rem,4.6vw,3.25rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-bright"
        >
          From file to finished in three steps. No login screen in sight.
        </h2>

        {/* The numbers are a sequence, so they are numbered. */}
        <ol className="mt-12 grid gap-6 md:grid-cols-3">
          {STEPS.map((s) => (
            <li
              key={s.n}
              className="rounded-[18px] border border-dashed border-edge-dash p-7"
            >
              <span
                className={`block font-display text-[4.25rem] font-extrabold leading-none tracking-[-0.045em] ${s.tone}`}
              >
                {s.n}
              </span>
              <h3 className="mt-7 font-display text-[1.0625rem] font-bold tracking-[-0.01em] text-bright">
                {s.title}
              </h3>
              <p className="mt-2.5 text-[0.9375rem] leading-[1.65] text-muted">{s.blurb}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
