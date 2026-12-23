/**
 * The mark: a coral tile carrying the initials, then the domain set as the
 * wordmark. The ".com" stays coral so the name reads as an address, which is
 * the whole promise — somewhere you go, not something you install.
 *
 * `collapse` drops the domain on a phone and keeps the tile. Set on a 390px
 * screen the full mark is 204px wide — over half the viewport — which pushed
 * the two header buttons off the right edge of the home page.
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
    <span className="inline-flex items-center gap-2.5">
      <span
        aria-hidden="true"
        className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-coral font-display text-[0.6875rem] font-extrabold tracking-[-0.01em] text-on-coral"
      >
        EPV
      </span>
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
            tone === "ink" ? "text-on-violet" : "text-bright"
          }`}
        >
          EPV
        </span>
      )}
    </span>
  );
}
