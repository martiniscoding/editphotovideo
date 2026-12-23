"use client";

import { runChecks, scoreOf, type Check, type Draft } from "../../lib/seo-check";

const TONE: Record<Check["status"], { dot: string; text: string; word: string }> = {
  pass: { dot: "bg-mint", text: "text-mint", word: "Pass" },
  warn: { dot: "bg-coral", text: "text-coral", word: "Warn" },
  fail: { dot: "bg-ink", text: "text-bright", word: "Fail" },
};

export default function SeoPanel({ draft }: { draft: Draft }) {
  const checks = runChecks(draft);
  const score = scoreOf(checks);
  const failing = checks.filter((c) => c.status === "fail").length;

  return (
    <section
      aria-labelledby="seo-panel-heading"
      className="rounded-2xl border border-edge bg-slab p-5"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2
          id="seo-panel-heading"
          className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted"
        >
          SEO check
        </h2>
        <span className="font-display text-2xl font-bold tabular-nums text-bright">
          {score}
          <span className="text-[0.8125rem] font-medium text-muted">/100</span>
        </span>
      </div>

      <div
        className="mt-3 h-1.5 overflow-hidden rounded-full bg-slab-2"
        role="img"
        aria-label={`Score ${score} out of 100, ${failing} failing checks`}
      >
        <div
          className={`h-full rounded-full ${score >= 80 ? "bg-mint" : score >= 55 ? "bg-coral" : "bg-ink"}`}
          style={{ width: `${score}%` }}
        />
      </div>

      <ul className="mt-5 space-y-3">
        {checks.map((c) => {
          const tone = TONE[c.status];
          return (
            <li key={c.id} className="flex gap-3">
              <span
                aria-hidden="true"
                className={`mt-[0.45rem] h-2 w-2 shrink-0 rounded-full ${tone.dot}`}
              />
              <div className="min-w-0">
                <p className="text-[0.875rem] font-semibold text-bright">
                  {c.label}{" "}
                  <span className={`text-[0.75rem] font-medium ${tone.text}`}>
                    {tone.word}
                  </span>
                </p>
                <p className="text-[0.8125rem] leading-relaxed text-muted">{c.detail}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export type { Draft };
