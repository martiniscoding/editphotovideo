import Link from "next/link";
import Nav from "./Nav";
import Footer from "./Footer";

export default function EditorShell({
  kind,
  blurb,
}: {
  kind: string;
  blurb: string;
}) {
  return (
    <>
      <Nav />
      <main id="main" className="flex flex-1 items-center bg-paper">
        <div className="mx-auto w-full max-w-[1180px] px-5 py-28 sm:px-8">
          <h1 className="max-w-[16ch] font-display text-[clamp(2rem,5vw,3.25rem)] font-bold leading-[1.02] tracking-[-0.035em] text-ink">
            {kind}
          </h1>
          <p className="mt-6 max-w-[52ch] text-[1.0625rem] leading-[1.7] text-ink-soft">
            {blurb}
          </p>
          <p className="mt-6 max-w-[52ch] text-[1.0625rem] leading-[1.7] text-ink-soft">
            This is where the editor loads. It is still being built — the
            landing page is live first so the rest can be fitted behind it.
          </p>
          <Link
            href="/"
            className="mt-10 inline-flex items-center justify-center rounded-full bg-ink px-6 py-3 text-[0.9375rem] font-bold text-white transition-colors hover:bg-accent-soft"
          >
            Back to the home page
          </Link>
        </div>
      </main>
      <Footer />
    </>
  );
}
