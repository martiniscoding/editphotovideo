/**
 * The mark: the EPV cat, then the domain set as the wordmark. The ".com" stays
 * coral so the name reads as an address, which is the whole promise —
 * somewhere you go, not something you install.
 *
 * The cat is a raster mark, so it ships at 256px and is drawn at 32: the ears
 * and the lens pupil are the first details to go, and they survive the
 * downscale at 2x. It is decorative here — the domain beside it already names
 * the site, and on the collapsed phone mark the link's own label carries the
 * name — so it takes an empty alt rather than repeating that to a screen
 * reader.
 *
 * `collapse` drops the lettering on a phone and keeps the cat, in either
 * variant. Set on a 390px screen the full mark is 204px wide — over half the
 * viewport — which pushed the two header buttons off the right edge of the
 * home page; the short "EPV" costs less but still overflowed a 320px screen
 * once both header buttons became pills.
 */
export default function Wordmark({
  tone = "bright",
  domain = true,
  collapse = false,
}: {
  tone?: "bright" | "ink";
  domain?: boolean;
  collapse?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/epv-mark.png"
        alt=""
        width={256}
        height={256}
        decoding="async"
        className="h-9 w-9 shrink-0"
      />
      {domain ? (
        <span
          className={`font-display text-[1.0625rem] font-extrabold tracking-[-0.025em] ${
            collapse ? "hidden sm:inline" : ""
          } ${tone === "ink" ? "text-on-violet" : "text-bright"}`}
        >
          editphotovideo<span className="text-coral">.com</span>
        </span>
      ) : (
        <span
          className={`font-display text-[1.25rem] font-extrabold tracking-[-0.03em] ${
            collapse ? "hidden sm:inline" : ""
          } ${tone === "ink" ? "text-on-violet" : "text-bright"}`}
        >
          EPV
        </span>
      )}
    </span>
  );
}
