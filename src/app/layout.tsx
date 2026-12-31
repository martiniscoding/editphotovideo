import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, Public_Sans } from "next/font/google";
import "./globals.css";
import { SITE } from "../lib/site";

const display = Bricolage_Grotesque({
  variable: "--font-bricolage",
  subsets: ["latin"],
  display: "swap",
});

const sans = Public_Sans({
  variable: "--font-public",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: {
    default: "EPV — Free Online Photo and Video Editor, No Sign-Up, No Watermark",
    template: "%s | EPV",
  },
  description:
    "Edit photos and video free in your browser. No sign-up, no watermark, no upload — EPV runs on your own device and stays free forever.",
  applicationName: "EPV",
  keywords: [
    "free online photo editor",
    "free online video editor",
    "photo editor no watermark",
    "video editor no watermark",
    "video editor without sign up",
    "browser photo editor",
    "browser video editor",
    "free video trimmer",
    "edit photos online free",
    "no login video editor",
  ],
  authors: [{ name: "EPV" }],
  creator: "EPV",
  publisher: "EPV",
  category: "technology",
  /* No `alternates` here on purpose. Metadata merges field by field, so a
     canonical set on the root layout is inherited by every page that does not
     declare its own — which made the 404 artefacts claim to be the homepage,
     and would silently canonicalise away the next page added without one.
     Each route sets its own, via lib/metadata.ts for content pages. */
  openGraph: {
    type: "website",
    url: SITE,
    siteName: "EPV",
    locale: "en_US",
    title: "EPV — Free Online Photo and Video Editor",
    description:
      "Edit photos and video free in your browser. No sign-up, no watermark, no upload. Free forever.",
  },
  twitter: {
    card: "summary_large_image",
    title: "EPV — Free Online Photo and Video Editor",
    description:
      "Edit photos and video free in your browser. No sign-up, no watermark, no upload. Free forever.",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  formatDetection: { telephone: false, address: false, email: false },
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  colorScheme: "light",
};

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": `${SITE}/#website`,
      url: SITE,
      name: "EPV",
      description:
        "Free photo and video editor that runs entirely in your browser.",
      inLanguage: "en",
      publisher: { "@id": `${SITE}/#org` },
    },
    {
      "@type": "Organization",
      "@id": `${SITE}/#org`,
      name: "EPV",
      url: SITE,
      description:
        "EPV builds free, browser-based photo and video editing tools that keep your files on your own device.",
      /* publisher.logo is recommended on Article, and every BlogPosting on the
         site references this node rather than restating it. This is the cat
         on a white ground at exactly the 600x600 declared below — Google
         rejects SVG for structured-data images, and a transparent PNG is
         composited on whatever ground the consumer picks. */
      logo: {
        "@type": "ImageObject",
        "@id": `${SITE}/#logo`,
        url: `${SITE}/epv-logo.png`,
        contentUrl: `${SITE}/epv-logo.png`,
        width: 600,
        height: 600,
        caption: "EPV",
      },
      image: { "@id": `${SITE}/#logo` },
    },
    {
      "@type": "WebApplication",
      "@id": `${SITE}/#app`,
      name: "EPV Photo and Video Editor",
      url: SITE,
      applicationCategory: "MultimediaApplication",
      applicationSubCategory: "Photo and video editing",
      operatingSystem: "Any browser (Windows, macOS, Linux, Android, iOS)",
      browserRequirements: "Requires a modern browser with WebGL and WebCodecs",
      isAccessibleForFree: true,
      publisher: { "@id": `${SITE}/#org` },
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "USD",
        availability: "https://schema.org/InStock",
      },
      featureList: [
        "Crop, rotate and straighten photos",
        "Exposure and colour adjustment",
        "Trim and join video clips",
        "Captions and text overlays",
        "Export without a watermark",
        "Runs on your device, with no file uploads",
      ],
    },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      // Next 16 no longer overrides `scroll-behavior: smooth` during route
      // changes; this opts back in, so /photo and /video jump to the top
      // instead of smooth-scrolling there.
      data-scroll-behavior="smooth"
      className={`${display.variable} ${sans.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col bg-night">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-violet focus:text-on-violet focus:px-5 focus:py-3 focus:text-sm focus:font-semibold"
        >
          Skip to content
        </a>
        {children}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </body>
    </html>
  );
}
