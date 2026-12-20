/**
 * A synthetic black-and-white "photograph" drawn as SVG, used in the hero demo.
 * `t` runs 0 -> 1 and carries the scene from a bright high-key midday to a
 * dark, moody dusk, which lets the same component stand in for a still photo
 * and for a frame of video. Every value is a pure neutral.
 * No external image files, so the hero costs nothing to load and every
 * frame of the filmstrip is free.
 */

type RGB = [number, number, number];

const DAY = {
  skyTop: [152, 152, 152] as RGB,
  skyMid: [192, 192, 192] as RGB,
  skyLow: [226, 226, 226] as RGB,
  sun: [253, 253, 253] as RGB,
  glow: [248, 248, 248] as RGB,
  cloud: [255, 255, 255] as RGB,
  far: [168, 168, 168] as RGB,
  ridge: [138, 138, 138] as RGB,
  hill: [96, 96, 96] as RGB,
  near: [42, 42, 42] as RGB,
  water: [176, 176, 176] as RGB,
};

const DUSK = {
  skyTop: [56, 56, 56] as RGB,
  skyMid: [96, 96, 96] as RGB,
  skyLow: [168, 168, 168] as RGB,
  sun: [236, 236, 236] as RGB,
  glow: [206, 206, 206] as RGB,
  cloud: [182, 182, 182] as RGB,
  far: [92, 92, 92] as RGB,
  ridge: [72, 72, 72] as RGB,
  hill: [50, 50, 50] as RGB,
  near: [16, 16, 16] as RGB,
  water: [98, 98, 98] as RGB,
};

const mix = (a: RGB, b: RGB, t: number) =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(" ")})`;

export default function Scene({
  t = 0.2,
  id,
  className,
}: {
  t?: number;
  id: string;
  className?: string;
}) {
  const k = Math.min(1, Math.max(0, t));
  const c = {
    skyTop: mix(DAY.skyTop, DUSK.skyTop, k),
    skyMid: mix(DAY.skyMid, DUSK.skyMid, k),
    skyLow: mix(DAY.skyLow, DUSK.skyLow, k),
    sun: mix(DAY.sun, DUSK.sun, k),
    glow: mix(DAY.glow, DUSK.glow, k),
    cloud: mix(DAY.cloud, DUSK.cloud, k),
    far: mix(DAY.far, DUSK.far, k),
    ridge: mix(DAY.ridge, DUSK.ridge, k),
    hill: mix(DAY.hill, DUSK.hill, k),
    near: mix(DAY.near, DUSK.near, k),
    water: mix(DAY.water, DUSK.water, k),
  };

  // The sun tracks down and to the left as the clip runs.
  const sunY = 54 + k * 94;
  const sunX = 302 - k * 26;
  // Birds drift across and the cloud bank slides, so neighbouring frames of
  // the filmstrip differ by more than colour alone.
  const birdX = 54 + k * 150;
  const cloudX = -k * 46;

  return (
    <svg
      viewBox="0 0 400 250"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`${id}-sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={c.skyTop} />
          <stop offset="58%" stopColor={c.skyMid} />
          <stop offset="100%" stopColor={c.skyLow} />
        </linearGradient>
        <radialGradient id={`${id}-glow`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={c.glow} stopOpacity="0.85" />
          <stop offset="100%" stopColor={c.glow} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}-water`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={c.water} />
          <stop offset="100%" stopColor={c.hill} />
        </linearGradient>
        <linearGradient id={`${id}-vignette`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#000" stopOpacity="0.22" />
          <stop offset="34%" stopColor="#000" stopOpacity="0" />
          <stop offset="72%" stopColor="#000" stopOpacity="0" />
          <stop offset="100%" stopColor="#000" stopOpacity="0.26" />
        </linearGradient>
        <clipPath id={`${id}-lake`}>
          <rect x="0" y="152" width="400" height="98" />
        </clipPath>
      </defs>

      <rect width="400" height="250" fill={`url(#${id}-sky)`} />

      {/* sun and its bloom */}
      <circle cx={sunX} cy={sunY} r="64" fill={`url(#${id}-glow)`} />
      <circle cx={sunX} cy={sunY} r="24" fill={c.sun} opacity="0.96" />

      {/* cloud bank */}
      <g fill={c.cloud} opacity={0.5 - k * 0.14} transform={`translate(${cloudX} 0)`}>
        <ellipse cx="86" cy="52" rx="44" ry="11" />
        <ellipse cx="118" cy="44" rx="30" ry="9" />
        <ellipse cx="238" cy="74" rx="52" ry="10" />
        <ellipse cx="276" cy="66" rx="28" ry="7" />
        <ellipse cx="392" cy="40" rx="40" ry="9" />
      </g>

      {/* birds */}
      <g
        stroke={c.near}
        strokeWidth="1.4"
        fill="none"
        opacity="0.55"
        strokeLinecap="round"
        transform={`translate(${birdX} ${28 + k * 10})`}
      >
        <path d="M0 6 L4 2 L8 6" />
        <path d="M14 13 L17.5 9.5 L21 13" />
        <path d="M7 19 L10 16 L13 19" />
      </g>

      {/* far range */}
      <path
        d="M0 152 L38 118 L72 138 L108 112 L152 140 L188 120 L226 142 L268 116 L312 144 L352 126 L400 148 L400 152 Z"
        fill={c.far}
        opacity="0.55"
      />
      {/* middle ridge */}
      <path
        d="M0 152 L46 126 L92 143 L140 112 L196 147 L242 124 L300 151 L348 132 L400 152 Z"
        fill={c.ridge}
        opacity="0.82"
      />
      {/* near hills */}
      <path
        d="M0 152 L62 134 L124 152 L186 129 L252 152 L318 138 L400 152 Z"
        fill={c.hill}
      />

      {/* treeline along the shore */}
      <g fill={c.near} opacity="0.92">
        {[8, 26, 40, 57, 300, 322, 340, 366, 388].map((x, i) => (
          <path
            key={x}
            d={`M${x} 152 L${x + 4.5} ${140 - (i % 3) * 3.5} L${x + 9} 152 Z`}
          />
        ))}
      </g>

      {/* lake */}
      <rect x="0" y="152" width="400" height="98" fill={`url(#${id}-water)`} />
      <g clipPath={`url(#${id}-lake)`}>
        <ellipse
          cx={sunX}
          cy={252 - (sunY - 54) * 0.2}
          rx="20"
          ry="8"
          fill={c.sun}
          opacity="0.52"
        />
        <rect x="0" y="170" width="400" height="1.6" fill="#ffffff" opacity="0.2" />
        <rect x="0" y="182" width="400" height="1.6" fill="#ffffff" opacity="0.14" />
        <rect x="0" y="199" width="400" height="2" fill="#ffffff" opacity="0.12" />
        <rect x="0" y="221" width="400" height="2" fill="#ffffff" opacity="0.09" />
        <rect x="0" y="240" width="400" height="2.4" fill="#ffffff" opacity="0.07" />
      </g>

      {/* foreground banks */}
      <path d="M0 250 L0 194 L74 211 L148 240 L190 250 Z" fill={c.near} />
      <path d="M400 250 L400 212 L344 225 L298 250 Z" fill={c.near} opacity="0.9" />

      {/* a reed or two, so the foreground has something to focus on */}
      <g stroke={c.near} strokeWidth="1.6" fill="none" strokeLinecap="round">
        <path d="M30 212 C 28 200, 27 194, 30 186" />
        <path d="M38 216 C 37 206, 37 199, 41 192" />
        <path d="M22 210 C 21 202, 21 198, 18 192" />
      </g>

      <rect width="400" height="250" fill={`url(#${id}-vignette)`} />
    </svg>
  );
}
