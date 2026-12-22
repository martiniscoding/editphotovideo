"use client";

import { useEffect, useRef, useState } from "react";
import type { TransitionKind } from "@/video/types";
import { Slider, Toggle } from "../editor/ui";
import { TRANSITIONS } from "./util";

/**
 * The timeline's context menu and the little speed sheet it opens.
 *
 * It is a fixed-position popover rather than a native context menu so the same
 * component can be opened by right-click and by the keyboard-reachable `⋯`
 * button on every clip — a right-click-only menu would hide half the editor
 * from anyone not using a mouse.
 */

export type MenuAction =
  | { kind: "split" }
  | { kind: "delete" }
  | { kind: "rippleDelete" }
  | { kind: "duplicate" }
  | { kind: "detachAudio" }
  | { kind: "speed" }
  | { kind: "reverse" }
  | { kind: "transition"; transition: TransitionKind }
  | { kind: "crop" }
  | { kind: "resetLook" }
  | { kind: "lock" };

type Item =
  | { id: string; label: string; action: MenuAction; danger?: boolean; disabled?: boolean }
  | { id: string; separator: true }
  | { id: string; label: string; submenu: Array<{ label: string; action: MenuAction }> };

export function ClipMenu({
  x,
  y,
  locked,
  hasAudio,
  onAction,
  onClose,
}: {
  x: number;
  y: number;
  locked: boolean;
  hasAudio: boolean;
  onAction: (a: MenuAction) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [openSub, setOpenSub] = useState<string | null>(null);

  const items: Item[] = [
    { id: "split", label: "Split at playhead", action: { kind: "split" }, disabled: locked },
    { id: "duplicate", label: "Duplicate", action: { kind: "duplicate" }, disabled: locked },
    { id: "sep1", separator: true },
    {
      id: "transition",
      label: "Add transition",
      submenu: TRANSITIONS.map((t) => ({ label: t.label, action: { kind: "transition", transition: t.id } as MenuAction })),
    },
    { id: "speed", label: "Speed…", action: { kind: "speed" }, disabled: locked },
    { id: "reverse", label: "Reverse", action: { kind: "reverse" }, disabled: locked },
    { id: "crop", label: "Crop…", action: { kind: "crop" }, disabled: locked },
    { id: "resetLook", label: "Reset look", action: { kind: "resetLook" }, disabled: locked },
    { id: "sep2", separator: true },
    {
      id: "detach",
      label: "Detach audio",
      action: { kind: "detachAudio" },
      disabled: locked || !hasAudio,
    },
    { id: "lock", label: locked ? "Unlock" : "Lock", action: { kind: "lock" } },
    { id: "sep3", separator: true },
    { id: "ripple", label: "Ripple delete", action: { kind: "rippleDelete" }, danger: true, disabled: locked },
    { id: "delete", label: "Delete", action: { kind: "delete" }, danger: true, disabled: locked },
  ];

  useEffect(() => {
    const el = ref.current;
    el?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [onClose]);

  // Keep the card on screen: flip it up or left near an edge.
  const W = 208;
  const H = 400;
  const left = typeof window !== "undefined" ? Math.min(x, window.innerWidth - W - 8) : x;
  const top = typeof window !== "undefined" ? Math.min(y, Math.max(8, window.innerHeight - H - 8)) : y;

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Clip actions"
      className="epv-shell fixed z-[60] w-52 overflow-visible rounded-[10px] border border-shell-line bg-shell-2 py-1 shadow-[0_24px_60px_-18px_rgba(0,0,0,0.9)]"
      style={{ left, top }}
    >
      {items.map((item) => {
        if ("separator" in item) {
          return <div key={item.id} role="separator" className="my-1 h-px bg-shell-line/70" />;
        }
        if ("submenu" in item) {
          const open = openSub === item.id;
          return (
            <div key={item.id} className="relative">
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpenSub(open ? null : item.id)}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[0.8125rem] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink focus-visible:bg-shell-ink/10 focus-visible:text-shell-ink focus-visible:outline-none"
              >
                {item.label}
                <span aria-hidden="true">›</span>
              </button>
              {open && (
                <div
                  role="menu"
                  aria-label={item.label}
                  className="absolute left-full top-0 ml-1 max-h-72 w-44 overflow-y-auto rounded-[10px] border border-shell-line bg-shell-2 py-1 shadow-[0_24px_60px_-18px_rgba(0,0,0,0.9)] epv-scroll"
                >
                  {item.submenu.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      role="menuitem"
                      onClick={() => onAction(s.action)}
                      className="block w-full px-3 py-1.5 text-left text-[0.8125rem] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink focus-visible:bg-shell-ink/10 focus-visible:text-shell-ink focus-visible:outline-none"
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        }
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => onAction(item.action)}
            className={`block w-full px-3 py-1.5 text-left text-[0.8125rem] disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-none ${
              item.danger
                ? "text-coral hover:bg-coral-dim focus-visible:bg-coral-dim"
                : "text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink focus-visible:bg-shell-ink/10 focus-visible:text-shell-ink"
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export function SpeedSheet({
  speed,
  preservePitch,
  onChange,
  onClose,
}: {
  speed: number;
  preservePitch: boolean;
  onChange: (speed: number, preservePitch: boolean) => void;
  onClose: () => void;
}) {
  const [v, setV] = useState(speed);
  const [pitch, setPitch] = useState(preservePitch);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    ref.current?.querySelector<HTMLInputElement>("input")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-[rgba(6,5,10,0.72)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Clip speed"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        className="epv-shell w-full max-w-[20rem] rounded-[14px] border border-shell-line bg-shell-2 p-4 shadow-[0_30px_80px_-24px_rgba(0,0,0,0.85)]"
      >
        <h2 className="font-display text-[1rem] font-bold text-shell-ink">Speed</h2>
        <Slider
          label="Playback rate"
          value={Math.round(v * 100) / 100}
          min={0.1}
          max={8}
          step={0.05}
          suffix="×"
          onChange={setV}
        />
        <div className="mt-1 flex flex-wrap gap-1.5">
          {[0.25, 0.5, 1, 1.5, 2, 4].map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setV(s)}
              className={`min-h-[32px] rounded-[7px] border px-2 text-[0.75rem] ${
                Math.abs(v - s) < 0.001
                  ? "border-green-on-shell bg-green-on-shell font-semibold text-shell"
                  : "border-shell-line bg-shell-3 text-shell-text hover:text-shell-ink"
              }`}
            >
              {s}×
            </button>
          ))}
        </div>
        <Toggle label="Preserve pitch" checked={pitch} onChange={setPitch} />
        <p className="mb-3 text-[0.75rem] leading-[1.5] text-shell-text/85">
          The clip keeps its in and out points; only its length on the timeline changes.
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full px-3 text-[0.8125rem] font-semibold text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onChange(v, pitch);
              onClose();
            }}
            className="h-9 rounded-full bg-green px-4 text-[0.8125rem] font-semibold text-green-ink hover:bg-green-bright"
          >
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
