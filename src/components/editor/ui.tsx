"use client";

import { useId, useState, type CSSProperties, type ReactNode } from "react";

/* ---------------------------------------------------------------------------
   Slider

   The whole 24px-tall control is the hit target (the visible 6px stripe is the
   input's own runnable track, painted through --epv-fill), and the filled part
   reads out sign and magnitude: bipolar sliders fill from the centre, one-sided
   sliders fill from the left.
--------------------------------------------------------------------------- */

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  suffix = "",
  disabled,
  onChange,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  disabled?: boolean;
  onChange: (v: number) => void;
  onCommit?: () => void;
}) {
  const id = useId();
  const bipolar = min < 0;
  const base = bipolar ? 0 : min;
  const span = max - min || 1;
  const pct = ((value - min) / span) * 100;
  const zero = ((base - min) / span) * 100;
  const from = Math.max(0, Math.min(pct, zero));
  const to = Math.min(100, Math.max(pct, zero));
  const fill =
    `linear-gradient(to right, var(--color-shell-line) 0 ${from}%, ` +
    `var(--color-green-on-shell) ${from}% ${to}%, var(--color-shell-line) ${to}% 100%)`;
  const shown = `${value > 0 && bipolar ? "+" : ""}${Math.round(value * 100) / 100}${suffix}`;
  const changed = value !== base;

  return (
    <div className={`select-none py-1 ${disabled ? "opacity-40" : ""}`}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[0.8125rem] text-shell-text">
          {label}
        </label>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${label} is ${shown}. Reset to default.`}
          onClick={() => {
            onChange(base);
            onCommit?.();
          }}
          className={`min-w-[48px] rounded-[5px] px-1.5 py-1 text-right font-mono text-[0.75rem] tabular-nums transition-colors ${
            changed
              ? "text-green-on-shell hover:bg-shell-ink/10 hover:text-shell-ink"
              : "text-shell-text/55 hover:bg-shell-ink/10 hover:text-shell-text"
          }`}
        >
          {shown}
        </button>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
        style={{ "--epv-fill": fill } as CSSProperties}
        className="epv-range"
      />
    </div>
  );
}

/**
 * A slider for values whose useful range is bunched at the bottom — brush and
 * type sizes against a 6000-pixel photo, where a linear track would hide every
 * sensible value in its first few per cent.
 */
export function LogSlider({
  label,
  value,
  min,
  max,
  suffix = " px",
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  onChange: (v: number) => void;
}) {
  const id = useId();
  const lo = Math.log(Math.max(1, min));
  const hi = Math.log(Math.max(Math.max(1, min) + 1, max));
  const span = hi - lo;
  const clamped = Math.min(max, Math.max(min, value));
  const pos = ((Math.log(Math.max(1, clamped)) - lo) / span) * 1000;
  const fill =
    `linear-gradient(to right, var(--color-green-on-shell) 0 ${pos / 10}%, ` +
    `var(--color-shell-line) ${pos / 10}% 100%)`;
  const shown = `${Math.round(clamped)}${suffix}`;

  return (
    <div className="select-none py-1">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[0.8125rem] text-shell-text">
          {label}
        </label>
        <button
          type="button"
          aria-label={`${label} is ${shown}. Reset to default.`}
          onClick={() => onChange(Math.round(Math.exp(lo + span * 0.25)))}
          className="min-w-[48px] rounded-[5px] px-1.5 py-1 text-right font-mono text-[0.75rem] tabular-nums text-green-on-shell transition-colors hover:bg-shell-ink/10 hover:text-shell-ink"
        >
          {shown}
        </button>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={1000}
        step={1}
        value={Number.isFinite(pos) ? Math.round(pos) : 0}
        aria-label={label}
        aria-valuetext={shown}
        onChange={(e) =>
          onChange(Math.round(Math.exp(lo + (Number(e.target.value) / 1000) * span)))
        }
        style={{ "--epv-fill": fill } as CSSProperties}
        className="epv-range"
      />
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Panel sections
--------------------------------------------------------------------------- */

export function Group({
  title,
  children,
  right,
  collapsible = false,
  defaultOpen = true,
}: {
  title: string;
  children: ReactNode;
  right?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <section className="border-b border-shell-line/70 px-4 py-3.5 last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        {collapsible ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen((v) => !v)}
            className="-ml-1 flex items-center gap-1.5 rounded px-1 py-0.5 font-display text-[0.8125rem] font-extrabold uppercase tracking-[0.1em] text-shell-ink hover:text-green-on-shell"
          >
            <svg
              width="10"
              height="10"
              viewBox="0 0 10 10"
              aria-hidden="true"
              className={`transition-transform ${open ? "rotate-90" : ""}`}
            >
              <path d="M3 1.5 7 5 3 8.5z" fill="currentColor" />
            </svg>
            {title}
          </button>
        ) : (
          <h3 className="font-display text-[0.8125rem] font-extrabold uppercase tracking-[0.1em] text-shell-ink">
            {title}
          </h3>
        )}
        {right}
      </div>
      {(!collapsible || open) && (
        <div id={id} className="mt-2.5">
          {children}
        </div>
      )}
    </section>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="mb-3 text-[0.8125rem] leading-[1.55] text-shell-text/85">{children}</p>;
}

/* ---------------------------------------------------------------------------
   Buttons
--------------------------------------------------------------------------- */

export function Chip({
  active,
  children,
  onClick,
  title,
  disabled,
  grow,
}: {
  active?: boolean;
  children: ReactNode;
  onClick: () => void;
  title?: string;
  disabled?: boolean;
  grow?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={`inline-flex min-h-[40px] items-center justify-center rounded-[8px] border px-2.5 text-[0.8125rem] leading-tight transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
        grow ? "flex-1" : ""
      } ${
        active
          ? "border-green-on-shell bg-green-on-shell font-semibold text-shell"
          : "border-shell-line bg-shell-3 text-shell-text hover:border-green-on-shell/70 hover:text-shell-ink"
      }`}
    >
      {children}
    </button>
  );
}

export function BarButton({
  children,
  onClick,
  disabled,
  title,
  primary,
  danger,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  primary?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex h-10 shrink-0 items-center gap-2 rounded-full px-4 text-[0.8125rem] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
        primary
          ? "bg-green text-green-ink hover:bg-green-bright"
          : danger
            ? "border border-red-500/40 text-red-300 hover:bg-red-500/20 hover:text-red-100"
            : "text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
      }`}
    >
      {children}
    </button>
  );
}

export function ToolButton({
  active,
  label,
  shortcut,
  onClick,
  disabled,
  children,
}: {
  active: boolean;
  label: string;
  shortcut: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      disabled={disabled}
      title={`${label} (${shortcut})`}
      className={`group relative grid h-12 w-12 shrink-0 place-items-center rounded-[10px] transition-colors disabled:cursor-not-allowed disabled:opacity-25 ${
        active ? "bg-green-on-shell text-shell" : "text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
      }`}
    >
      {children}
      <span className="sr-only">{label}</span>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-full top-1/2 z-30 ml-2 hidden -translate-y-1/2 whitespace-nowrap rounded-[8px] bg-ink px-2.5 py-1.5 text-[0.75rem] font-medium text-paper opacity-0 shadow-lg ring-1 ring-ink transition-opacity group-hover:opacity-100 lg:block"
      >
        {label} <span className="ml-1 font-mono text-shell-text">{shortcut}</span>
      </span>
    </button>
  );
}

/* ---------------------------------------------------------------------------
   Fields
--------------------------------------------------------------------------- */

export function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

export function ColorField({
  label,
  value,
  onChange,
  onPick,
  allowNone,
}: {
  label: string;
  value: string | null;
  onChange: (v: string | null) => void;
  onPick?: () => void;
  allowNone?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      {/* The swatch keeps a visible border so a white colour is still a shape. */}
      <span className="relative inline-block h-10 w-11 shrink-0 overflow-hidden rounded-[8px] border border-shell-line bg-shell-3">
        <input
          id={id}
          type="color"
          value={value ?? "#000000"}
          aria-label={label}
          onChange={(e) => onChange(e.target.value)}
          className="absolute -left-1 -top-1 h-12 w-13 cursor-pointer border-0 bg-transparent p-0"
        />
        {value === null && (
          <span className="pointer-events-none absolute inset-0 grid place-items-center bg-shell-3 text-[0.6875rem] text-shell-text">
            off
          </span>
        )}
      </span>
      <label htmlFor={id} className="cursor-pointer text-[0.8125rem] text-shell-text">
        {label}
      </label>
      {onPick && (
        <button
          type="button"
          onClick={onPick}
          title="Pick a colour from the photo"
          className="grid h-10 w-10 place-items-center rounded-[8px] border border-shell-line text-shell-text hover:border-green-on-shell hover:text-green-on-shell"
        >
          <Icon.Dropper />
        </button>
      )}
      {allowNone && (
        <button
          type="button"
          onClick={() => onChange(value === null ? "#000000" : null)}
          className="min-h-[40px] rounded-[8px] border border-shell-line px-2.5 text-[0.75rem] text-shell-text hover:border-green-on-shell hover:text-green-on-shell"
        >
          {value === null ? "Add" : "None"}
        </button>
      )}
    </div>
  );
}

export function NumberField({
  label,
  value,
  min,
  max,
  onChange,
  suffix,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  suffix?: string;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <label htmlFor={id} className="shrink-0 text-[0.8125rem] text-shell-text">
        {label}
      </label>
      <span className="relative flex min-w-0 flex-1 items-center">
        <input
          id={id}
          type="number"
          value={Math.round(value)}
          min={min}
          max={max}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, Math.round(n))));
          }}
          className="h-10 w-full min-w-0 rounded-[8px] border border-shell-line bg-shell-3 px-2.5 font-mono text-[0.8125rem] tabular-nums text-shell-ink outline-none focus:border-green-on-shell"
        />
        {suffix && (
          <span className="pointer-events-none absolute right-2.5 font-mono text-[0.6875rem] text-shell-text/70">
            {suffix}
          </span>
        )}
      </span>
    </div>
  );
}

export function TextInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="text-[0.8125rem] text-shell-text">
      <label htmlFor={id} className="mb-1.5 block">
        {label}
      </label>
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-10 w-full rounded-[8px] border border-shell-line bg-shell-3 px-2.5 text-[0.875rem] text-shell-ink outline-none focus:border-green-on-shell"
      />
    </div>
  );
}

export function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex min-h-[40px] cursor-pointer items-center gap-2 text-[0.8125rem] text-shell-text">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4.5 w-4.5 shrink-0 accent-green-on-shell"
      />
      {label}
    </label>
  );
}

/* ---------------------------------------------------------------------------
   Icons
--------------------------------------------------------------------------- */

const S = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export const Icon = {
  Pan: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11m0-1.5a1.5 1.5 0 0 1 3 0V12m0-1a1.5 1.5 0 0 1 3 0v5a5 5 0 0 1-5 5h-1.6a5 5 0 0 1-3.9-1.9L6 15.5a1.5 1.5 0 0 1 2.4-1.8L9 14.5" />
    </svg>
  ),
  Crop: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <path d="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14" />
    </svg>
  ),
  Brush: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <path d="M4 20c0-2 1-3 3-3 1.7 0 3 1.3 3 3 0 1.7-1.7 2-3 2H3M9.5 16.5 19 7a2.1 2.1 0 0 0-3-3l-9.5 9.5" />
    </svg>
  ),
  Shapes: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <rect x="3" y="12" width="9" height="9" rx="1.5" />
      <circle cx="16.5" cy="7.5" r="4.5" />
    </svg>
  ),
  Text: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <path d="M4 6V4h16v2M12 4v16M8.5 20h7" />
    </svg>
  ),
  Undo: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M4 9h11a5 5 0 0 1 0 10H9M4 9l4-4M4 9l4 4" />
    </svg>
  ),
  Redo: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M20 9H9a5 5 0 0 0 0 10h6M20 9l-4-4M20 9l-4 4" />
    </svg>
  ),
  Download: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  ),
  Copy: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <rect x="9" y="9" width="12" height="12" rx="2.5" />
      <path d="M5.5 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v.5" />
    </svg>
  ),
  Eye: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
      <circle cx="12" cy="12" r="2.6" />
    </svg>
  ),
  EyeOff: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M3 3l18 18M10.6 6.1A9.9 9.9 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3.3 4M6.4 8.1A16.6 16.6 0 0 0 2 12s3.6 6 10 6a9.9 9.9 0 0 0 3.6-.7M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </svg>
  ),
  Dropper: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" {...S}>
      <path d="m13 7 4 4M3.5 20.5l1-3.5 8-8 2.5 2.5-8 8-3.5 1ZM14.5 5.5l1.6-1.6a2.3 2.3 0 0 1 3.3 3.3L17.8 8.8" />
    </svg>
  ),
  Trash: () => (
    <svg width="15" height="15" viewBox="0 0 24 24" {...S}>
      <path d="M4 7h16M10 11v6M14 11v6M5.5 7l1 12a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2l1-12M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
    </svg>
  ),
  Up: () => (
    <svg width="15" height="15" viewBox="0 0 24 24" {...S}>
      <path d="M12 19V5M12 5 5.5 11.5M12 5l6.5 6.5" />
    </svg>
  ),
  Down: () => (
    <svg width="15" height="15" viewBox="0 0 24 24" {...S}>
      <path d="M12 5v14M12 19l6.5-6.5M12 19l-6.5-6.5" />
    </svg>
  ),
  Close: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  ),
  Plus: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  ),
  Keyboard: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <rect x="2" y="5.5" width="20" height="13" rx="2.5" />
      <path d="M6 9.5h.01M9.5 9.5h.01M13 9.5h.01M16.5 9.5h.01M6 13h.01M18 13h.01M9 15.8h6" />
    </svg>
  ),
  Lock: () => (
    <svg width="15" height="15" viewBox="0 0 24 24" {...S}>
      <rect x="4.5" y="10" width="15" height="11" rx="2.5" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </svg>
  ),
  Unlock: () => (
    <svg width="15" height="15" viewBox="0 0 24 24" {...S}>
      <rect x="4.5" y="10" width="15" height="11" rx="2.5" />
      <path d="M8 10V7a4 4 0 0 1 7.5-2" />
    </svg>
  ),
  Reset: () => (
    <svg width="15" height="15" viewBox="0 0 24 24" {...S}>
      <path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" />
    </svg>
  ),
  Image: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <circle cx="8.5" cy="10" r="1.6" />
      <path d="m4 17 5-4.5 4.5 4 3-2.5L20 18" />
    </svg>
  ),
  Zoom: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 5 5" />
    </svg>
  ),
};
