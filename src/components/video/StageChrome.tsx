"use client";

/**
 * The chrome the stage layer draws: the selection frame with its handles, and
 * the box you type a title into.
 *
 * Both sit over arbitrary footage, so every grip carries a dark hairline the
 * way the crop tool's do — a violet square on a violet shirt is invisible.
 */

import { useCallback, useEffect, useRef } from "react";
import type { Overlay, TextOverlay } from "@/video/types";
import { updateOverlay } from "@/video/timeline.annotations";
import { ACCENT, CURSORS, HANDLES, SIGN, STALK, type Box } from "./stage-geometry";
import type { Editor } from "./useEditor";

/* ---------------------------------------------------------------------------
   The selection frame

   Handles sit over arbitrary footage, so each carries a dark hairline the way
   the crop tool's do — a violet square on a violet shirt is invisible.
--------------------------------------------------------------------------- */

export function SelectionFrame({
  box,
  kx,
  ky,
  locked,
  onGrip,
}: {
  box: Box;
  kx: number;
  ky: number;
  locked: boolean;
  onGrip: (e: React.PointerEvent<HTMLButtonElement>) => void;
}) {
  const w = Math.max(2, box.w * kx);
  const h = Math.max(2, box.h * ky);
  return (
    <div
      className="pointer-events-none absolute"
      style={{
        left: box.cx * kx - w / 2,
        top: box.cy * ky - h / 2,
        width: w,
        height: h,
        transform: `rotate(${box.rot}deg)`,
        transformOrigin: "50% 50%",
        outline: locked
          ? "1.5px dashed rgba(255,255,255,0.7)"
          : "1.5px solid var(--color-green-on-shell)",
        boxShadow: "0 0 0 1px rgba(0,0,0,0.45)",
      }}
    >
      {!locked && (
        <>
          <button
            type="button"
            data-grip="move"
            aria-label="Move. Arrow keys nudge, shift for ten pixels."
            onPointerDown={onGrip}
            className="pointer-events-auto absolute inset-0 h-full w-full cursor-move bg-transparent"
          />

          {/* rotation stalk */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bg-green-on-shell"
            style={{ left: "50%", top: -STALK, width: 1, height: STALK }}
          />
          <button
            type="button"
            data-grip="rotate"
            aria-label="Rotate. Hold shift for fifteen degree steps."
            onPointerDown={onGrip}
            style={{ left: "50%", top: -STALK - 7, marginLeft: -7, cursor: "grab" }}
            className="pointer-events-auto absolute h-[14px] w-[14px] rounded-full bg-green-on-shell shadow-[0_0_0_1px_rgba(0,0,0,0.45)] focus-visible:ring-2 focus-visible:ring-focus-on-shell"
          />

          {HANDLES.map((grip) => {
            const s = SIGN[grip];
            const left = s.x < 0 ? 0 : s.x > 0 ? w : w / 2;
            const top = s.y < 0 ? 0 : s.y > 0 ? h : h / 2;
            const size = s.x !== 0 && s.y !== 0 ? 10 : 8;
            return (
              <button
                key={grip}
                type="button"
                data-grip={grip}
                aria-label={`Resize from the ${grip} handle`}
                onPointerDown={onGrip}
                style={{ left: left - 9, top: top - 9, width: 18, height: 18, cursor: CURSORS[grip] }}
                className="pointer-events-auto absolute grid place-items-center rounded-[3px] focus-visible:ring-2 focus-visible:ring-focus-on-shell"
              >
                <span
                  aria-hidden="true"
                  className="block rounded-[2px] bg-green-on-shell shadow-[0_0_0_1px_rgba(0,0,0,0.5)]"
                  style={{ width: size, height: size }}
                />
              </button>
            );
          })}
        </>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Typing on the stage

   The monitor stops drawing this one overlay while the box is open (Preview
   passes `editingId` down and hides it before `drawOverlays`), so the textarea
   is the only copy of the text on screen and there is nothing to double up
   against. It is styled from the overlay's own fields, so what is typed is
   already what the frame will carry. Every keystroke is an `api.preview` and
   closing commits once, which makes the whole edit one undo entry.
--------------------------------------------------------------------------- */

export function TextEditor({
  api,
  overlay,
  box,
  kx,
  ky,
  height,
  onDone,
}: {
  api: Editor;
  overlay: TextOverlay;
  box: Box;
  kx: number;
  ky: number;
  height: number;
  onDone: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = overlay.id;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    // A fresh title reads "Text": selecting it means the first keystroke
    // replaces the placeholder instead of appending to it.
    el.select();
  }, []);

  const close = useCallback(() => {
    api.commit("Edit text");
    onDone();
  }, [api, onDone]);

  const w = Math.max(40, box.w * kx);
  const h = Math.max(20, box.h * ky);

  return (
    <textarea
      ref={ref}
      value={overlay.text}
      aria-label="Edit this title"
      spellCheck={false}
      onChange={(e) => {
        const text = e.target.value;
        api.preview((p) => updateOverlay(p, id, { text } as Partial<Overlay>));
      }}
      onBlur={close}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
      }}
      style={{
        left: box.cx * kx - w / 2,
        top: box.cy * ky - h / 2,
        width: w,
        height: h,
        transform: `rotate(${box.rot}deg)`,
        transformOrigin: "50% 50%",
        fontFamily: overlay.family,
        fontWeight: overlay.weight,
        fontStyle: overlay.italic ? "italic" : "normal",
        fontSize: overlay.size * height,
        lineHeight: overlay.lineHeight,
        letterSpacing: `${overlay.letterSpacing}em`,
        textAlign: overlay.align,
        color: overlay.color,
        caretColor: ACCENT,
        outline: "1.5px solid var(--color-green-on-shell)",
        boxShadow: "0 0 0 1px rgba(0,0,0,0.45)",
      }}
      className="pointer-events-auto absolute resize-none overflow-hidden whitespace-pre-wrap break-words bg-transparent p-0"
    />
  );
}
