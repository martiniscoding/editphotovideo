"use client";

import { useEffect, useRef } from "react";
import type { Histogram as Hist } from "../../editor/render";

const W = 256;
const H = 72;

/**
 * A live RGB histogram of exactly what is on the canvas. Channels are drawn
 * with `lighter` so overlaps go white, the way they do in a real editor —
 * grey means all three channels agree. That additive blend only reads on a
 * dark plot, so the well behind the trace stays near-black even though the
 * panel around it is white.
 */
export default function Histogram({ data }: { data: Hist | null }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // Grid: quarter stops, the reference marks you actually use.
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const x = (W / 4) * i;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, H);
      ctx.stroke();
    }

    if (!data) {
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.font = "11px ui-sans-serif, system-ui";
      ctx.textAlign = "center";
      ctx.fillText("No image", W / 2, H / 2 + 4);
      return;
    }

    // A soft ceiling: the very top bin is often a spike that flattens the rest.
    const sorted = Array.from(data.l).sort((a, b) => b - a);
    const ceiling = Math.max(1, sorted[Math.min(4, sorted.length - 1)] * 1.08, data.max * 0.25);

    ctx.globalCompositeOperation = "lighter";
    const channels: Array<[Uint32Array, string]> = [
      [data.r, "rgba(255,74,74,0.75)"],
      [data.g, "rgba(74,235,130,0.75)"],
      [data.b, "rgba(86,140,255,0.75)"],
    ];
    for (const [bins, color] of channels) {
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let i = 0; i < 256; i++) {
        const v = Math.min(1, bins[i] / ceiling);
        ctx.lineTo((i / 255) * W, H - v * (H - 2));
      }
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  }, [data]);

  return (
    <div className="overflow-hidden rounded-[7px] border border-shell-line bg-shell-2">
      <canvas
        ref={ref}
        role="img"
        aria-label="Histogram of the current image"
        style={{ width: "100%", height: H }}
        className="block bg-ink"
      />
      <div className="flex justify-between border-t border-shell-line px-2 py-1 font-mono text-[0.6875rem] text-shell-text/70">
        <span>blacks</span>
        <span>midtones</span>
        <span>whites</span>
      </div>
    </div>
  );
}
