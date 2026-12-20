import Link from "next/link";

export default function CtaBand() {
  return (
    <section aria-labelledby="cta-heading">
      <div className="mx-auto w-full max-w-[1280px] px-5 pb-20 sm:px-8 sm:pb-24">
        <div className="rounded-[22px] bg-slab px-7 py-12 text-center ring-1 ring-edge sm:px-12 sm:py-16">
          <h2
            id="cta-heading"
            className="mx-auto max-w-[22ch] font-display text-[clamp(1.75rem,3.8vw,2.75rem)] font-extrabold leading-[1.06] tracking-[-0.03em] text-bright"
          >
            Open it, drop a file in, and see.
          </h2>
          <p className="mx-auto mt-4 max-w-[48ch] text-[1.0625rem] leading-[1.65] text-muted">
            No account, no download, no card. The editor is one click away and every tool in
            it is already yours.
          </p>

          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              href="/photo"
              className="inline-flex w-full items-center justify-center rounded-full bg-coral px-7 py-3.5 text-[1rem] font-bold text-on-coral transition-transform hover:scale-[1.03] sm:w-auto"
            >
              Open the photo editor
            </Link>
            <Link
              href="/video"
              className="inline-flex w-full items-center justify-center rounded-full bg-night px-7 py-3.5 text-[1rem] font-bold text-bright ring-1 ring-edge transition-colors hover:bg-[#1f1f2a] sm:w-auto"
            >
              Open the video editor
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
