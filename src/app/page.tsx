import type { Metadata } from "next";
import Nav from "../components/Nav";
import Hero from "../components/Hero";
import InsideTheEditor from "../components/InsideTheEditor";
import Capabilities from "../components/Capabilities";
import HowItWorks from "../components/HowItWorks";
import FreeSection from "../components/FreeSection";
import Faq from "../components/Faq";
import CtaBand from "../components/CtaBand";
import Footer from "../components/Footer";
import LatestGuides from "../components/blog/LatestGuides";
import { FAQ } from "../components/faqData";
import { SITE } from "../lib/site";

export const metadata: Metadata = {
  // Set here rather than in the root layout: Next merges `alternates` field by
  // field, so a canonical on the layout is inherited by every page that does
  // not set its own, quietly telling Google that each of them is the homepage.
  alternates: { canonical: "/" },
};

// Mirrors the visible FAQ section exactly; Google requires the two to match.
const faqJsonLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "@id": `${SITE}/#faq`,
  mainEntity: FAQ.map(({ q, a }) => ({
    "@type": "Question",
    name: q,
    acceptedAnswer: { "@type": "Answer", text: a },
  })),
};

export default function Home() {
  return (
    <>
      <Nav />
      <main id="main" className="flex-1">
        <Hero />
        <InsideTheEditor />
        <Capabilities />
        <HowItWorks />
        <FreeSection />
        <LatestGuides />
        <Faq />
        <CtaBand />
      </main>
      <Footer />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
      />
    </>
  );
}
