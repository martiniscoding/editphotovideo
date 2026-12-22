/**
 * Icons the video editor needs and the photo editor does not.
 *
 * They live here rather than in `src/components/editor/ui.tsx` because that
 * file belongs to the photo editor; the stroke settings are copied from it so
 * the two sets sit together without anyone noticing the seam.
 */

const S = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export const VIcon = {
  Scissors: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <circle cx="6" cy="18" r="2.6" />
      <circle cx="6" cy="6" r="2.6" />
      <path d="M8 16.5 19 5M8 7.5 19 19" />
    </svg>
  ),
  Magnet: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M5 4v8a7 7 0 0 0 14 0V4h-4v8a3 3 0 0 1-6 0V4z" />
      <path d="M5 8h4M15 8h4" />
    </svg>
  ),
  Ripple: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M3 6h5v12H3zM11 6h3v12h-3z" />
      <path d="M17.5 9.5 21 12l-3.5 2.5" />
    </svg>
  ),
  ZoomIn: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 5 5M8 10.5h5M10.5 8v5" />
    </svg>
  ),
  ZoomOut: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 5 5M8 10.5h5" />
    </svg>
  ),
  Fit: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4" />
    </svg>
  ),
  Film: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M7 5v14M17 5v14M3 12h18M3 8.5h4M3 15.5h4M17 8.5h4M17 15.5h4" />
    </svg>
  ),
  Music: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M9 18V6l10-2v12" />
      <circle cx="6.5" cy="18" r="2.5" />
      <circle cx="16.5" cy="16" r="2.5" />
    </svg>
  ),
  Volume: ({ size = 15 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M4 9.5h3.5L12 5.5v13L7.5 14.5H4zM16 9.5a4 4 0 0 1 0 5M18.5 7a7.5 7.5 0 0 1 0 10" />
    </svg>
  ),
  VolumeOff: ({ size = 15 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M4 9.5h3.5L12 5.5v13L7.5 14.5H4zM16 10l4 4M20 10l-4 4" />
    </svg>
  ),
  More: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <circle cx="5.5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="18.5" cy="12" r="1.6" />
    </svg>
  ),
  Split: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M12 3v18M4 7h5v10H4zM15 7h5v10h-5z" />
    </svg>
  ),
  RotateLeft: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M4 11a8 8 0 1 1 2.3 5.7M4 5v6h6" />
    </svg>
  ),
  RotateRight: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" />
    </svg>
  ),
  FlipH: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M12 3v18M4 7l5 5-5 5zM20 7l-5 5 5 5z" />
    </svg>
  ),
  FlipV: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M3 12h18M7 4l5 5 5-5zM7 20l5-5 5 5z" />
    </svg>
  ),
  Wand: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="m4 20 10-10M15.5 8.5 19 5M17 3v3M20.5 6.5H18M6 4l.8 2L9 6.8 6.8 7.6 6 10l-.8-2.4L3 6.8l2.2-.8z" />
    </svg>
  ),
  Search: ({ size = 15 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 5 5" />
    </svg>
  ),
  Transition: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <rect x="2.5" y="6" width="9" height="12" rx="1.5" />
      <path d="M12.5 6h9v12h-9" strokeDasharray="2.6 2.4" />
    </svg>
  ),
  Speed: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M12 19a8 8 0 1 1 8-8" />
      <path d="m12 12 4.5-3.5" />
    </svg>
  ),
  Caption: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M9 10.5a2.5 2.5 0 1 0 0 3M16.5 10.5a2.5 2.5 0 1 0 0 3" />
    </svg>
  ),
  Sliders: ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M4 7h10M18 7h2M4 12h3M11 12h9M4 17h8M16 17h4" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="14" cy="17" r="2" />
    </svg>
  ),
  Check: ({ size = 15 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  ),
  Warning: ({ size = 15 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <path d="M12 4.5 21 19.5H3zM12 10v4M12 17h.01" />
    </svg>
  ),
  Track: ({ size = 15 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" {...S} aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="6" rx="1.5" />
      <rect x="3" y="13.5" width="12" height="6" rx="1.5" />
    </svg>
  ),
};
