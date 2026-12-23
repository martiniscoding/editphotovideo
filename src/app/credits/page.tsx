import type { Metadata } from "next";
import Link from "next/link";

/**
 * Third-party credits.
 *
 * EPV is otherwise dependency-free and everything it does is its own code.
 * The background remover is the exception: it ships a trained model and a
 * wasm runtime that other people wrote and licensed, and both licences
 * require that the attribution travel with the thing. This page is where it
 * travels, rather than a comment nobody reads.
 */

export const metadata: Metadata = {
  title: "Credits and Open-Source Licences",
  description:
    "The open-source model and runtime behind EPV's background remover, with their licences: MODNet and onnxruntime-web, both permissively licensed.",
  alternates: { canonical: "/credits/" },
  robots: { index: true, follow: true },
};

const ENTRIES = [
  {
    name: "MODNet",
    what: "The portrait matting model behind /photo/remove-background/. Ships as two ONNX exports — full precision and 8-bit — both served from this site and run on your own device.",
    licence: "Apache License 2.0",
    links: [
      { label: "Project", href: "https://github.com/ZHKKKe/MODNet" },
      {
        label: "Paper — MODNet: Real-Time Trimap-Free Portrait Matting via Objective Decomposition (AAAI 2022)",
        href: "https://arxiv.org/abs/2011.11961",
      },
      { label: "ONNX export used here", href: "https://huggingface.co/Xenova/modnet" },
      { label: "Licence text as shipped", href: "/models/modnet/LICENSE.txt" },
    ],
    note: "The upstream repository states that its code, models and demos are released under the Apache License 2.0, and the ONNX export carries the same licence.",
  },
  {
    name: "onnxruntime-web",
    what: "Microsoft's ONNX Runtime, compiled to WebAssembly. It executes the model. The wasm binary is served from this site, not from a CDN.",
    licence: "MIT License",
    links: [
      { label: "Project", href: "https://github.com/microsoft/onnxruntime" },
      { label: "Package", href: "https://www.npmjs.com/package/onnxruntime-web" },
    ],
    note: "Copyright (c) Microsoft Corporation. Licensed under the MIT License.",
  },
] as const;

export default function CreditsPage() {
  return (
    <>
      <header className="border-b border-edge bg-night">
        <div className="mx-auto flex h-16 w-full max-w-[1100px] items-center gap-3 px-5 sm:h-[72px] sm:gap-6 sm:px-8">
          <Link href="/" className="-my-3 shrink-0 py-3 text-[0.9375rem] text-dim hover:text-bright">
            ← EPV
          </Link>
        </div>
      </header>

      <main id="main" className="flex-1">
        <div className="mx-auto w-full max-w-[1100px] px-5 py-12 sm:px-8 sm:py-16">
          <h1 className="font-display text-[clamp(1.875rem,5vw,3rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-bright">
            Credits and open-source licences
          </h1>
          <p className="mt-4 max-w-[62ch] text-[1.0625rem] leading-[1.65] text-dim">
            Almost all of EPV is its own code with no dependencies. The background remover is the
            exception: it runs a trained model that other people published. Here is whose work it
            is and under what terms.
          </p>

          <div className="mt-10 grid max-w-[68ch] gap-5">
            {ENTRIES.map((e) => (
              <section key={e.name} className="rounded-[18px] bg-slab p-5 ring-1 ring-edge sm:p-6">
                <h2 className="font-display text-[1.25rem] font-bold tracking-[-0.015em] text-bright">
                  {e.name}
                </h2>
                <p className="mt-1 inline-block rounded-full border border-edge px-3 py-1 text-[0.8125rem] font-semibold text-dim">
                  {e.licence}
                </p>
                <p className="mt-3 text-[0.9375rem] leading-[1.65] text-dim">{e.what}</p>
                <p className="mt-2 text-[0.875rem] leading-[1.6] text-muted">{e.note}</p>
                <ul className="mt-3 grid gap-1.5">
                  {e.links.map((l) => (
                    <li key={l.href}>
                      <a
                        href={l.href}
                        className="text-[0.875rem] text-dim underline underline-offset-2 hover:text-bright"
                        rel="noopener noreferrer"
                      >
                        {l.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>

          <p className="mt-8 max-w-[62ch] text-[0.9375rem] leading-[1.65] text-muted">
            Both licences permit commercial use and redistribution. Neither model nor runtime sends
            anything anywhere: they are static files served from this domain and executed in your
            browser.
          </p>
        </div>
      </main>
    </>
  );
}
