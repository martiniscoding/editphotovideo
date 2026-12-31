import HeroStickers from "./HeroStickers";

/**
 * The hero's backdrop, lit like the darkroom the palette came out of.
 *
 * Back to front: an enlarger lamp above the headline, two dichroic washes
 * drifting slowly beneath it, a halftone screen that opens where the light
 * falls and closes toward the rim, a scatter of editing stickers in the margins
 * either side of the column, and a printer's registration mark at each top
 * corner. Entirely decorative, so
 * the whole stack is hidden from assistive technology and never takes a
 * pointer event.
 */

function RegistrationMark({ className }: { className: string }) {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 26 26"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <circle cx="13" cy="13" r="7.4" stroke="currentColor" strokeWidth="1.1" />
      <path
        d="M13 0v8.2M13 17.8V26M0 13h8.2M17.8 13H26"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default function HeroBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
    >
      {/* The enlarger lamp: a cone of light over the headline. */}
      <div
        className="absolute inset-x-0 -top-[14rem] h-[44rem]"
        style={{
          backgroundImage:
            "radial-gradient(44rem 26rem at 50% 42%, rgb(255 255 255 / 0.96), rgb(255 255 255 / 0) 70%)",
        }}
      />

      {/* Two dichroic washes, drifting out of step with each other. */}
      <div
        className="epv-wash-a absolute -left-[14%] -top-[18%] h-[42rem] w-[46rem] rounded-full blur-[90px]"
        style={{
          backgroundImage:
            "radial-gradient(circle at 50% 50%, rgb(199 84 41 / 0.26), rgb(199 84 41 / 0) 68%)",
        }}
      />
      <div
        className="epv-wash-b absolute -right-[12%] -top-[14%] h-[40rem] w-[44rem] rounded-full blur-[90px]"
        style={{
          backgroundImage:
            "radial-gradient(circle at 50% 50%, rgb(90 70 214 / 0.26), rgb(90 70 214 / 0) 68%)",
        }}
      />
      <div
        className="epv-wash-a absolute -bottom-[26%] left-1/2 h-[34rem] w-[52rem] -translate-x-1/2 rounded-full blur-[100px]"
        style={{
          animationDelay: "-7s",
          backgroundImage:
            "radial-gradient(circle at 50% 50%, rgb(31 138 91 / 0.16), rgb(31 138 91 / 0) 70%)",
        }}
      />

      {/* The halftone screen, in two sizes. */}
      <div className="epv-screen-fine absolute inset-0" />
      <div className="epv-screen-coarse absolute inset-0" />

      {/* Last, so they float over the screen rather than under it. */}
      <HeroStickers />

      {/* Printer's marks. Hidden on small screens, where there is no margin
          to spare and they would crowd the type. */}
      <RegistrationMark className="absolute left-7 top-7 hidden text-coral/30 lg:block" />
      <RegistrationMark className="absolute right-7 top-7 hidden text-violet/30 lg:block" />
    </div>
  );
}
