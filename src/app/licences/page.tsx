import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Open-Source Licences",
  description:
    "The open-source software EPV uses, who wrote it, how it is licensed, and where each copy lives in the site it is served from.",
  alternates: { canonical: "/licences/" },
  robots: { index: true, follow: true },
};

/**
 * Attribution, and the LGPL obligation that comes with libheif.
 *
 * This page is not decoration. Using an LGPL library means saying so, naming
 * it, pointing at its licence text and at its source, and keeping it a
 * separate piece that someone could replace with their own build. The last of
 * those is a build decision rather than a sentence, so it is spelled out here
 * too — it is the part a reader would otherwise have to take on trust.
 */

type Entry = {
  name: string;
  version: string;
  author: string;
  licence: string;
  licenceHref: string;
  source: string;
  used: string;
  notes?: string;
};

const ENTRIES: Entry[] = [
  {
    name: "libheif (via libheif-js)",
    version: "1.23.7",
    author: "Dirk Farin / struktur AG, packaged for npm by Kiril Vatev",
    licence: "GNU Lesser General Public Licence v3.0",
    licenceHref: "/vendor/libheif/LICENSE",
    source: "https://github.com/strukturag/libheif",
    used: "Decoding HEIC and HEIF photos — the format an iPhone saves by default — in browsers that cannot decode them on their own.",
    notes:
      "Served unmodified from /vendor/libheif/ as libheif.js and libheif.wasm, exactly as published on npm. It is not bundled, minified or merged into the site's own JavaScript: a worker loads it from that fixed path at run time, and only the first time a HEIC file is opened. Replacing it with your own build of libheif means dropping a different pair of files into that directory; nothing else needs rebuilding.",
  },
  {
    name: "ONNX Runtime Web",
    version: "1.31.1",
    author: "Microsoft and the ONNX Runtime contributors",
    licence: "MIT",
    licenceHref: "https://github.com/microsoft/onnxruntime/blob/main/LICENSE",
    source: "https://github.com/microsoft/onnxruntime",
    used: "Running the small neural networks behind the background removal and upscaling tools, on your own device.",
  },
  {
    name: "MODNet",
    version: "ONNX export by Xenova",
    author: "Zhanghan Ke and the MODNet authors",
    licence: "Apache-2.0",
    licenceHref: "https://github.com/ZHKKKe/MODNet/blob/master/LICENSE",
    source: "https://huggingface.co/Xenova/modnet",
    used: "Separating a person from the background in the background removal tool. The weights are served from this site at /models/modnet/, never fetched from anyone else, and only after you ask for a cutout.",
    notes:
      "Apache-2.0 on both the upstream project and the ONNX export actually served here. The licence text ships alongside the weights at /models/modnet/LICENSE.txt.",
  },
  {
    name: "Next.js",
    version: "16.5.3",
    author: "Vercel",
    licence: "MIT",
    licenceHref: "https://github.com/vercel/next.js/blob/canary/license.md",
    source: "https://github.com/vercel/next.js",
    used: "Building the site into plain HTML, CSS and JavaScript.",
  },
  {
    name: "React",
    version: "19.3.1",
    author: "Meta and the React contributors",
    licence: "MIT",
    licenceHref: "https://github.com/facebook/react/blob/main/LICENSE",
    source: "https://github.com/facebook/react",
    used: "The interface.",
  },
  {
    name: "Tailwind CSS",
    version: "4.3.3",
    author: "Tailwind Labs",
    licence: "MIT",
    licenceHref: "https://github.com/tailwindlabs/tailwindcss/blob/main/LICENSE",
    source: "https://github.com/tailwindlabs/tailwindcss",
    used: "Styling.",
  },
  {
    name: "Bricolage Grotesque and Public Sans",
    version: "—",
    author: "Mathieu Triay; the United States Web Design System",
    licence: "SIL Open Font Licence 1.1 / Public domain",
    licenceHref: "https://openfontlicense.org/",
    source: "https://fonts.google.com/",
    used: "The typefaces.",
  },
];

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-edge py-2 last:border-0">
      <span className="w-[7.5rem] shrink-0 text-[0.875rem] text-muted">{label}</span>
      <span className="min-w-0 flex-1 break-words text-[0.875rem] text-bright">{children}</span>
    </div>
  );
}

export default function LicencesPage() {
  return (
    <>
      <header className="border-b border-edge bg-night">
        <div className="mx-auto flex h-16 w-full max-w-[1100px] items-center gap-3 px-5 sm:h-[72px] sm:gap-6 sm:px-8">
          <Link
            href="/"
            className="-my-3 shrink-0 py-3 text-[0.9375rem] text-dim hover:text-bright"
          >
            ← EPV
          </Link>
          <Link
            href="/photo/"
            className="ml-auto shrink-0 text-[0.9375rem] text-dim hover:text-bright"
          >
            All tools
          </Link>
        </div>
      </header>

      <main id="main" className="flex-1">
        <div className="mx-auto w-full max-w-[1100px] px-5 py-12 sm:px-8 sm:py-16">
          <h1 className="font-display text-[clamp(1.875rem,5vw,3rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-bright">
            Open-source licences
          </h1>
          <p className="mt-4 max-w-[62ch] text-[1.0625rem] leading-[1.65] text-dim">
            EPV is built on other people&rsquo;s work. This page names all of it, says how each
            piece is licensed and, where the licence asks for it, says how the code is kept
            separate so you could replace it with your own build.
          </p>

          <div className="mt-10 grid gap-5">
            {ENTRIES.map((e) => (
              <section key={e.name} className="rounded-[18px] bg-slab p-5 ring-1 ring-edge sm:p-6">
                <h2 className="mb-4 font-display text-[1.0625rem] font-bold tracking-[-0.01em] text-bright">
                  {e.name}
                  {e.version !== "—" && (
                    <span className="ml-2 font-sans text-[0.875rem] font-normal text-muted">
                      {e.version}
                    </span>
                  )}
                </h2>
                <Field label="Written by">{e.author}</Field>
                <Field label="Licence">
                  <a
                    href={e.licenceHref}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="underline underline-offset-2"
                  >
                    {e.licence}
                  </a>
                </Field>
                <Field label="Source">
                  <a
                    href={e.source}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="break-all underline underline-offset-2"
                  >
                    {e.source}
                  </a>
                </Field>
                <Field label="Used for">{e.used}</Field>
                {e.notes && <Field label="How it ships">{e.notes}</Field>}
              </section>
            ))}
          </div>

          <section className="mt-10 max-w-[68ch] rounded-[18px] border-l-[3px] border-violet bg-slab p-5 sm:p-6">
            <h2 className="mb-3 font-display text-[1.0625rem] font-bold tracking-[-0.01em] text-bright">
              About the LGPL part
            </h2>
            <p className="text-[0.9375rem] leading-[1.7] text-dim">
              libheif is covered by the GNU Lesser General Public Licence, which allows a project
              that is not itself LGPL to use it provided the library stays a separate work the
              user can swap out. EPV keeps to that literally: the published{" "}
              <code className="rounded bg-night px-1.5 py-0.5 font-mono text-[0.8125rem] text-bright">
                libheif.js
              </code>{" "}
              and{" "}
              <code className="rounded bg-night px-1.5 py-0.5 font-mono text-[0.8125rem] text-bright">
                libheif.wasm
              </code>{" "}
              files are served byte for byte as their authors released them, from{" "}
              <a
                href="/vendor/libheif/README.md"
                className="underline underline-offset-2"
                target="_blank"
                rel="noreferrer noopener"
              >
                /vendor/libheif/
              </a>
              , and are loaded at run time rather than compiled into this site. The full licence
              text sits next to them, and libheif&rsquo;s own source is linked above.
            </p>
          </section>
        </div>
      </main>
    </>
  );
}
