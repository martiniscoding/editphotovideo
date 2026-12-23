import Link from "next/link";
import type { Tool } from "../../lib/site";

/* The point of the article. Someone searching "compress a photo to 100 KB"
   wants the thing done, not a essay about it — so the tools that do it sit in
   the body of the piece, not only in a footer nobody scrolls to. */
export default function ToolCta({ tools }: { tools: Tool[] }) {
  if (tools.length === 0) return null;
  const [lead, ...rest] = tools;

  return (
    <aside
      aria-label="Tools for this guide"
      className="my-10 rounded-2xl border border-edge bg-slab p-6 sm:p-7"
    >
      <p className="font-display text-[0.75rem] font-bold uppercase tracking-wide text-violet">
        Do it now, free
      </p>
      <h2 className="mt-2 font-display text-xl font-bold leading-snug text-bright">
        {lead.name}
      </h2>
      <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted">{lead.blurb}</p>
      <Link
        href={lead.path}
        className="mt-5 inline-flex rounded-full bg-bright px-5 py-2.5 text-[0.9375rem] font-semibold text-night transition-transform hover:scale-[1.03]"
      >
        Open the {lead.name.toLowerCase()}
      </Link>
      <p className="mt-3 text-[0.8125rem] text-muted">
        No sign-up, no watermark, and the file never leaves your device.
      </p>

      {rest.length > 0 && (
        <ul className="mt-6 flex flex-wrap gap-2 border-t border-edge pt-5">
          {rest.map((t) => (
            <li key={t.path}>
              <Link
                href={t.path}
                className="inline-flex rounded-full bg-night px-3.5 py-2 text-[0.8125rem] font-medium text-dim ring-1 ring-edge transition-colors hover:text-bright"
              >
                {t.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
